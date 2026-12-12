using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Storage;

/// <summary>
/// Lightweight SQLite WAL repository storing historical equity snapshots
/// so strategy curves persist cleanly across Windows Service restarts.
/// </summary>
public sealed partial class SnapshotRepository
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

                CREATE TABLE IF NOT EXISTS operator_reviews (
                    owner TEXT NOT NULL, binding TEXT NOT NULL, note TEXT NOT NULL, next_review TEXT NULL,
                    version INTEGER NOT NULL, updated_utc TEXT NOT NULL, PRIMARY KEY (owner, binding)
                );

                CREATE TABLE IF NOT EXISTS operator_drawdowns (
                    scope TEXT PRIMARY KEY, composition TEXT NOT NULL,
                    since_ticks INTEGER NOT NULL, last_ticks INTEGER NOT NULL,
                    samples INTEGER NOT NULL, longest_gap INTEGER NOT NULL,
                    peak_cents INTEGER NOT NULL, last_cents INTEGER NOT NULL, max_pct REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS strategy_drawdown_marks (
                    strategy_id TEXT PRIMARY KEY,
                    max_drawdown_pct REAL NOT NULL,
                    max_drawdown_usd REAL NOT NULL,
                    peak_norm_equity REAL NOT NULL DEFAULT 100.0,
                    peak_net_profit REAL NOT NULL DEFAULT 0.0,
                    day_key TEXT NULL,
                    day_start_equity REAL NULL,
                    updated_unix INTEGER NOT NULL,
                    basis TEXT NULL,
                    confirmed INTEGER NOT NULL DEFAULT 0
                );
                """;
            await cmd.ExecuteNonQueryAsync(ct);

            // Non-destructive column upgrades for existing databases. Rows that predate `confirmed` get 0: they were
            // written before the snapshot-completeness checks and may hold fake peaks (see LoadDrawdownMarksDetailedAsync).
            foreach (var alter in new[]
            {
                "ALTER TABLE strategy_drawdown_marks ADD COLUMN peak_norm_equity REAL NOT NULL DEFAULT 100.0;",
                "ALTER TABLE strategy_drawdown_marks ADD COLUMN peak_net_profit REAL NOT NULL DEFAULT 0.0;",
                "ALTER TABLE strategy_drawdown_marks ADD COLUMN day_key TEXT NULL;",
                "ALTER TABLE strategy_drawdown_marks ADD COLUMN day_start_equity REAL NULL;",
                "ALTER TABLE strategy_drawdown_marks ADD COLUMN basis TEXT NULL;",
                "ALTER TABLE strategy_drawdown_marks ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 0;"
            })
            {
                try
                {
                    await using var alterCmd = conn.CreateCommand();
                    alterCmd.CommandText = alter;
                    await alterCmd.ExecuteNonQueryAsync(ct);
                }
                catch (SqliteException)
                {
                    // Column already exists
                }
            }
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
                if (!s.SnapshotComplete || !s.PositionsComplete) continue;   // never store a failed login as history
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

    /// <summary>
    /// B6 / M1: the worst drawdown, high-water mark, and day-start equity per strategy, kept across restarts.
    /// Repair path: only rows confirmed by complete snapshots load. Rows written before the completeness checks
    /// (confirmed = 0) may carry a fake peak or a 1.0 day start from a failed login, and stored peaks only ratchet,
    /// so they are ignored (left in place for inspection) and replaced wholesale by the next save. The trade-history
    /// drawdown is recomputed from the complete deal history every round, so what is lost is only the floating
    /// excursions observed before the upgrade.
    /// </summary>
    public async Task<IReadOnlyList<Analytics.DrawdownMarkRecord>> LoadDrawdownMarksDetailedAsync(CancellationToken ct = default)
    {
        await InitializeAsync(ct);
        var result = new List<Analytics.DrawdownMarkRecord>();
        if (!_initialized) return result;

        try
        {
            await using var conn = new SqliteConnection(_connectionString);
            await conn.OpenAsync(ct);
            await using (var count = conn.CreateCommand())
            {
                count.CommandText = "SELECT COUNT(*) FROM strategy_drawdown_marks WHERE confirmed = 0;";
                var unconfirmed = Convert.ToInt64(await count.ExecuteScalarAsync(ct) ?? 0L);
                if (unconfirmed > 0)
                {
                    _logger.LogWarning(
                        "Ignoring {Count} stored drawdown marks written before snapshot-completeness checks; they are rebuilt from complete snapshots.",
                        unconfirmed);
                }
            }

            await using var cmd = conn.CreateCommand();
            cmd.CommandText = """
                SELECT strategy_id, max_drawdown_pct, max_drawdown_usd,
                       COALESCE(peak_norm_equity, 100.0), COALESCE(peak_net_profit, 0.0),
                       day_key, day_start_equity, basis
                FROM strategy_drawdown_marks
                WHERE confirmed = 1;
                """;
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                result.Add(new Analytics.DrawdownMarkRecord(
                    StrategyId: reader.GetString(0),
                    MaxDrawdownPct: reader.GetDouble(1),
                    MaxDrawdownUsd: reader.GetDouble(2),
                    PeakNormalizedEquity: reader.GetDouble(3),
                    PeakNetProfit: reader.GetDouble(4),
                    DayKey: reader.IsDBNull(5) ? null : reader.GetString(5),
                    DayStartEquity: reader.IsDBNull(6) ? null : reader.GetDouble(6),
                    Basis: reader.IsDBNull(7) ? null : reader.GetString(7)));
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not load drawdown marks.");
        }

        return result;
    }

    public async Task<IReadOnlyList<(string StrategyId, double Pct, double Usd)>> LoadDrawdownMarksAsync(CancellationToken ct = default)
    {
        var detailed = await LoadDrawdownMarksDetailedAsync(ct);
        return detailed.Select(m => (m.StrategyId, m.MaxDrawdownPct, m.MaxDrawdownUsd)).ToList();
    }

    public async Task SaveDrawdownMarksAsync(IReadOnlyList<(string StrategyId, double Pct, double Usd)> marks, CancellationToken ct = default)
    {
        await SaveDrawdownMarksAsync(marks.Select(m => new Analytics.DrawdownMarkRecord(m.StrategyId, m.Pct, m.Usd)).ToList(), ct);
    }

    public async Task SaveDrawdownMarksAsync(IReadOnlyList<Analytics.DrawdownMarkRecord> marks, CancellationToken ct = default)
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
            // In-memory marks only ever come from complete snapshots or confirmed rows, so every write is confirmed.
            // An unconfirmed row is replaced, never merged; peaks only merge on the same deal-history basis.
            cmd.CommandText = """
                INSERT INTO strategy_drawdown_marks
                    (strategy_id, max_drawdown_pct, max_drawdown_usd, peak_norm_equity, peak_net_profit, day_key, day_start_equity,
                     basis, confirmed, updated_unix)
                VALUES ($sid, $pct, $usd, $pnorm, $ppnl, $dkey, $deq, $basis, 1, $ts)
                ON CONFLICT(strategy_id) DO UPDATE SET
                    max_drawdown_pct = CASE WHEN confirmed = 1 THEN MAX(max_drawdown_pct, excluded.max_drawdown_pct) ELSE excluded.max_drawdown_pct END,
                    max_drawdown_usd = CASE WHEN confirmed = 1 THEN MAX(max_drawdown_usd, excluded.max_drawdown_usd) ELSE excluded.max_drawdown_usd END,
                    peak_norm_equity = CASE WHEN confirmed = 1 AND basis IS excluded.basis
                        THEN MAX(peak_norm_equity, excluded.peak_norm_equity) ELSE excluded.peak_norm_equity END,
                    peak_net_profit = CASE WHEN confirmed = 1 AND basis IS excluded.basis
                        THEN MAX(peak_net_profit, excluded.peak_net_profit) ELSE excluded.peak_net_profit END,
                    day_key = CASE WHEN confirmed = 1 AND excluded.day_key IS NULL THEN day_key ELSE excluded.day_key END,
                    day_start_equity = CASE WHEN confirmed = 1 AND excluded.day_key IS NULL THEN day_start_equity ELSE excluded.day_start_equity END,
                    basis = excluded.basis,
                    confirmed = 1,
                    updated_unix = excluded.updated_unix;
                """;
            var pSid = cmd.Parameters.Add("$sid", SqliteType.Text);
            var pPct = cmd.Parameters.Add("$pct", SqliteType.Real);
            var pUsd = cmd.Parameters.Add("$usd", SqliteType.Real);
            var pNorm = cmd.Parameters.Add("$pnorm", SqliteType.Real);
            var pPnl = cmd.Parameters.Add("$ppnl", SqliteType.Real);
            var pDkey = cmd.Parameters.Add("$dkey", SqliteType.Text);
            var pDeq = cmd.Parameters.Add("$deq", SqliteType.Real);
            var pBasis = cmd.Parameters.Add("$basis", SqliteType.Text);
            cmd.Parameters.AddWithValue("$ts", DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            foreach (var m in marks)
            {
                pSid.Value = m.StrategyId;
                pPct.Value = m.MaxDrawdownPct;
                pUsd.Value = m.MaxDrawdownUsd;
                pNorm.Value = m.PeakNormalizedEquity;
                pPnl.Value = m.PeakNetProfit;
                pDkey.Value = (object?)m.DayKey ?? DBNull.Value;
                pDeq.Value = (object?)m.DayStartEquity ?? DBNull.Value;
                pBasis.Value = (object?)m.Basis ?? DBNull.Value;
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
