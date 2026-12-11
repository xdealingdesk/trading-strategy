using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Storage;

/// <summary>
/// Lightweight SQLite WAL repository storing historical equity snapshots
/// so strategy curves persist cleanly across Windows Service restarts.
/// </summary>
public sealed class SnapshotRepository
{
    private readonly string _connectionString;
    private readonly int _retentionDays;
    private readonly ILogger<SnapshotRepository> _logger;
    private readonly SemaphoreSlim _initLock = new(1, 1);
    private bool _initialized;
    private DateTimeOffset _lastPruneUtc = DateTimeOffset.MinValue;

    public SnapshotRepository(IOptions<MonitorOptions> options, ILogger<SnapshotRepository> logger)
    {
        _logger = logger;
        _retentionDays = options.Value.SnapshotRetentionDays;
        var dbPath = options.Value.SnapshotDbPath;
        if (string.IsNullOrWhiteSpace(dbPath))
        {
            dbPath = "data/quant_monitor.db";
        }

        var fullPath = Path.IsPathRooted(dbPath)
            ? dbPath
            : Path.Combine(AppContext.BaseDirectory, dbPath);

        var dir = Path.GetDirectoryName(fullPath);
        if (!string.IsNullOrWhiteSpace(dir))
        {
            Directory.CreateDirectory(dir);
        }

        _connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = fullPath,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Cache = SqliteCacheMode.Shared
        }.ToString();
    }

    public async Task InitializeAsync(CancellationToken ct = default)
    {
        if (_initialized) return;

        await _initLock.WaitAsync(ct);
        try
        {
            if (_initialized) return;
            await using var conn = new SqliteConnection(_connectionString);
            await conn.OpenAsync(ct);

            await using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;

                CREATE TABLE IF NOT EXISTS strategy_snapshots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    strategy_id TEXT NOT NULL,
                    captured_unix INTEGER NOT NULL,
                    balance REAL NOT NULL,
                    equity REAL NOT NULL,
                    floating_pnl REAL NOT NULL,
                    today_pnl REAL NOT NULL,
                    return_pct REAL NOT NULL,
                    drawdown_pct REAL NOT NULL,
                    open_positions INTEGER NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_snapshots_strategy_time
                    ON strategy_snapshots(strategy_id, captured_unix);

                CREATE INDEX IF NOT EXISTS idx_snapshots_time
                    ON strategy_snapshots(captured_unix);

                CREATE TABLE IF NOT EXISTS strategy_drawdown_marks (
                    strategy_id TEXT PRIMARY KEY,
                    max_drawdown_pct REAL NOT NULL,
                    max_drawdown_usd REAL NOT NULL,
                    updated_unix INTEGER NOT NULL
                );
                """;
            await cmd.ExecuteNonQueryAsync(ct);
            _initialized = true;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to initialize SQLite snapshot database; continuing in-memory.");
        }
        finally
        {
            _initLock.Release();
        }
    }

    public async Task SaveSnapshotsAsync(IReadOnlyList<StrategySummaryDto> strategies, CancellationToken ct = default)
    {
        await InitializeAsync(ct);
        if (!_initialized || strategies.Count == 0) return;

        try
        {
            await using var conn = new SqliteConnection(_connectionString);
            await conn.OpenAsync(ct);
            await using var tx = (SqliteTransaction)await conn.BeginTransactionAsync(ct);

            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = """
                INSERT INTO strategy_snapshots
                    (strategy_id, captured_unix, balance, equity, floating_pnl, today_pnl, return_pct, drawdown_pct, open_positions)
                VALUES
                    ($sid, $ts, $bal, $eq, $flt, $tod, $ret, $dd, $pos);
                """;

            var pSid = cmd.Parameters.Add("$sid", SqliteType.Text);
            var pTs = cmd.Parameters.Add("$ts", SqliteType.Integer);
            var pBal = cmd.Parameters.Add("$bal", SqliteType.Real);
            var pEq = cmd.Parameters.Add("$eq", SqliteType.Real);
            var pFlt = cmd.Parameters.Add("$flt", SqliteType.Real);
            var pTod = cmd.Parameters.Add("$tod", SqliteType.Real);
            var pRet = cmd.Parameters.Add("$ret", SqliteType.Real);
            var pDd = cmd.Parameters.Add("$dd", SqliteType.Real);
            var pPos = cmd.Parameters.Add("$pos", SqliteType.Integer);

            var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            foreach (var s in strategies)
            {
                pSid.Value = s.StrategyId;
                pTs.Value = nowUnix;
                pBal.Value = s.Balance;
                pEq.Value = s.Equity;
                pFlt.Value = s.FloatingPnl;
                pTod.Value = s.TodayPnl;
                pRet.Value = s.ReturnPct;
                pDd.Value = s.MaxDrawdownPct;
                pPos.Value = s.OpenPositionsCount;
                await cmd.ExecuteNonQueryAsync(ct);
            }

            await tx.CommitAsync(ct);
            await PruneIfDueAsync(conn, ct);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Skipped snapshot write cycle.");
        }
    }

    /// <summary>Retention: rows older than Monitor:SnapshotRetentionDays go, checked at most once a day.</summary>
    private async Task PruneIfDueAsync(SqliteConnection conn, CancellationToken ct)
    {
        if (_retentionDays <= 0 || DateTimeOffset.UtcNow - _lastPruneUtc < TimeSpan.FromDays(1)) return;
        _lastPruneUtc = DateTimeOffset.UtcNow;

        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "DELETE FROM strategy_snapshots WHERE captured_unix < $cut;";
        cmd.Parameters.AddWithValue("$cut", DateTimeOffset.UtcNow.AddDays(-_retentionDays).ToUnixTimeSeconds());
        var removed = await cmd.ExecuteNonQueryAsync(ct);
        if (removed > 0)
        {
            _logger.LogInformation("Pruned {Count} strategy snapshots older than {Days} days.", removed, _retentionDays);
        }
    }

    /// <summary>B6: the worst drawdown seen per strategy (floating P&amp;L included), kept across restarts.</summary>
    public async Task<IReadOnlyList<(string StrategyId, double Pct, double Usd)>> LoadDrawdownMarksAsync(CancellationToken ct = default)
    {
        await InitializeAsync(ct);
        var result = new List<(string, double, double)>();
        if (!_initialized) return result;

        try
        {
            await using var conn = new SqliteConnection(_connectionString);
            await conn.OpenAsync(ct);
            await using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT strategy_id, max_drawdown_pct, max_drawdown_usd FROM strategy_drawdown_marks;";
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                result.Add((reader.GetString(0), reader.GetDouble(1), reader.GetDouble(2)));
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not load drawdown marks.");
        }

        return result;
    }

    public async Task SaveDrawdownMarksAsync(IReadOnlyList<(string StrategyId, double Pct, double Usd)> marks, CancellationToken ct = default)
    {
        await InitializeAsync(ct);
        if (!_initialized || marks.Count == 0) return;

        try
        {
            await using var conn = new SqliteConnection(_connectionString);
            await conn.OpenAsync(ct);
            await using var tx = (SqliteTransaction)await conn.BeginTransactionAsync(ct);
            await using var cmd = conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = """
                INSERT INTO strategy_drawdown_marks (strategy_id, max_drawdown_pct, max_drawdown_usd, updated_unix)
                VALUES ($sid, $pct, $usd, $ts)
                ON CONFLICT(strategy_id) DO UPDATE SET
                    max_drawdown_pct = MAX(max_drawdown_pct, excluded.max_drawdown_pct),
                    max_drawdown_usd = MAX(max_drawdown_usd, excluded.max_drawdown_usd),
                    updated_unix = excluded.updated_unix;
                """;
            var pSid = cmd.Parameters.Add("$sid", SqliteType.Text);
            var pPct = cmd.Parameters.Add("$pct", SqliteType.Real);
            var pUsd = cmd.Parameters.Add("$usd", SqliteType.Real);
            cmd.Parameters.AddWithValue("$ts", DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            foreach (var (id, pct, usd) in marks)
            {
                pSid.Value = id;
                pPct.Value = pct;
                pUsd.Value = usd;
                await cmd.ExecuteNonQueryAsync(ct);
            }

            await tx.CommitAsync(ct);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Skipped drawdown mark write.");
        }
    }
}
