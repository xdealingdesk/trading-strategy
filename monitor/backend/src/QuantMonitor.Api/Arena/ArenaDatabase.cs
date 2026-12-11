using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// SQLite persistence of the arena (same WAL style as the snapshot repository, idempotent schema).
/// One long-lived connection guarded by a lock: writes are tiny and the engine is single-threaded.
/// Simulated (Demo) and live data never share a file: arena_demo.db vs arena_live.db.
/// </summary>
public sealed class ArenaDatabase : IDisposable
{
    private const string Schema = """
        CREATE TABLE IF NOT EXISTS arena_meta (
            key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS arena_profiles (
            user_key TEXT PRIMARY KEY, handle TEXT, public_profile INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS ux_arena_profiles_handle
            ON arena_profiles(handle COLLATE NOCASE) WHERE handle IS NOT NULL;
        CREATE TABLE IF NOT EXISTS arena_accounts (
            user_key TEXT NOT NULL, mode TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
            PRIMARY KEY (user_key, mode));
        CREATE TABLE IF NOT EXISTS arena_positions (
            position_id TEXT PRIMARY KEY, user_key TEXT NOT NULL, mode TEXT NOT NULL, symbol TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS arena_closed_trades (
            trade_id TEXT PRIMARY KEY, user_key TEXT NOT NULL, mode TEXT NOT NULL, symbol TEXT NOT NULL,
            exit_time INTEGER NOT NULL, net_pnl REAL NOT NULL, data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS ix_arena_closed_user ON arena_closed_trades(user_key, mode, exit_time);
        CREATE TABLE IF NOT EXISTS arena_copy_tasks (
            task_id TEXT PRIMARY KEY, user_key TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS arena_callouts (
            callout_id TEXT PRIMARY KEY, user_key TEXT NOT NULL, symbol TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS arena_callout_likes (
            callout_id TEXT NOT NULL, user_key TEXT NOT NULL, PRIMARY KEY (callout_id, user_key));
        CREATE TABLE IF NOT EXISTS arena_fills (
            fill_id TEXT PRIMARY KEY, time INTEGER NOT NULL, symbol TEXT NOT NULL, data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS ix_arena_fills_time ON arena_fills(time);
        CREATE TABLE IF NOT EXISTS arena_flash_bets (
            bet_id TEXT PRIMARY KEY, user_key TEXT NOT NULL, symbol TEXT NOT NULL, round_number INTEGER NOT NULL,
            status TEXT NOT NULL, data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS ix_arena_flash_bets_user ON arena_flash_bets(user_key, symbol);
        CREATE TABLE IF NOT EXISTS arena_flash_rounds (
            symbol TEXT NOT NULL, round_number INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (symbol, round_number));
        CREATE TABLE IF NOT EXISTS arena_bars_m1 (
            symbol TEXT NOT NULL, time INTEGER NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL,
            close REAL NOT NULL, volume REAL NOT NULL, source TEXT NOT NULL,
            PRIMARY KEY (symbol, time)) WITHOUT ROWID;
        """;

    private readonly object _gate = new();
    private readonly SqliteConnection _connection;

    public ArenaDatabase(IOptions<ArenaOptions> arenaOptions, IOptions<MonitorOptions> monitorOptions)
        : this(ResolvePath(arenaOptions.Value, monitorOptions.Value))
    {
    }

    /// <param name="path">File path, or ":memory:" for an isolated in-memory database.</param>
    public ArenaDatabase(string path)
    {
        Path = path;
        var inMemory = string.Equals(path, ":memory:", StringComparison.OrdinalIgnoreCase);
        if (!inMemory)
        {
            var dir = System.IO.Path.GetDirectoryName(path);
            if (!string.IsNullOrWhiteSpace(dir)) Directory.CreateDirectory(dir);
        }

        // ":memory:" is a private database that lives as long as this single connection.
        _connection = new SqliteConnection(inMemory
            ? "Data Source=:memory:"
            : new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadWriteCreate }.ToString());
        _connection.Open();

        if (!inMemory)
        {
            Execute("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
        }

        Execute(Schema);
    }

    public string Path { get; }

    public static string ResolvePath(ArenaOptions arena, MonitorOptions monitor)
    {
        if (!string.IsNullOrWhiteSpace(arena.DbPath))
        {
            var configured = arena.DbPath.Trim();
            if (string.Equals(configured, ":memory:", StringComparison.OrdinalIgnoreCase)) return ":memory:";
            return System.IO.Path.IsPathRooted(configured)
                ? configured
                : System.IO.Path.Combine(AppContext.BaseDirectory, configured);
        }

        var snapshot = string.IsNullOrWhiteSpace(monitor.SnapshotDbPath) ? "data/quant_monitor.db" : monitor.SnapshotDbPath;
        var snapshotFull = System.IO.Path.IsPathRooted(snapshot)
            ? snapshot
            : System.IO.Path.Combine(AppContext.BaseDirectory, snapshot);
        var dir = System.IO.Path.GetDirectoryName(snapshotFull) ?? AppContext.BaseDirectory;
        return System.IO.Path.Combine(dir, monitor.IsDemoMode ? "arena_demo.db" : "arena_live.db");
    }

    public int Execute(string sql, params (string Name, object? Value)[] args)
    {
        lock (_gate)
        {
            using var cmd = CreateCommand(sql, args);
            return cmd.ExecuteNonQuery();
        }
    }

    public T? Scalar<T>(string sql, params (string Name, object? Value)[] args)
    {
        lock (_gate)
        {
            using var cmd = CreateCommand(sql, args);
            var value = cmd.ExecuteScalar();
            if (value is null or DBNull) return default;
            return (T)Convert.ChangeType(value, Nullable.GetUnderlyingType(typeof(T)) ?? typeof(T));
        }
    }

    public List<T> Query<T>(string sql, Func<SqliteDataReader, T> map, params (string Name, object? Value)[] args)
    {
        lock (_gate)
        {
            using var cmd = CreateCommand(sql, args);
            using var reader = cmd.ExecuteReader();
            var rows = new List<T>();
            while (reader.Read()) rows.Add(map(reader));
            return rows;
        }
    }

    /// <summary>
    /// Runs several statements atomically. The lock is re-entrant, so Execute/Query may be used inside;
    /// a nested call joins the transaction that is already open.
    /// </summary>
    public void InTransaction(Action work)
    {
        lock (_gate)
        {
            if (_ambient is not null)
            {
                work();
                return;
            }

            using var tx = _connection.BeginTransaction();
            _ambient = tx;
            try
            {
                work();
                tx.Commit();
            }
            catch
            {
                tx.Rollback();
                throw;
            }
            finally
            {
                _ambient = null;
            }
        }
    }

    private SqliteTransaction? _ambient;

    private SqliteCommand CreateCommand(string sql, (string Name, object? Value)[] args)
    {
        var cmd = _connection.CreateCommand();
        cmd.CommandText = sql;
        cmd.Transaction = _ambient;
        foreach (var (name, value) in args)
        {
            cmd.Parameters.AddWithValue(name, value ?? DBNull.Value);
        }

        return cmd;
    }

    public string? GetMeta(string key) =>
        Scalar<string>("SELECT value FROM arena_meta WHERE key = $k", ("$k", key));

    public void SetMeta(string key, string value) =>
        Execute(
            "INSERT INTO arena_meta(key, value) VALUES ($k, $v) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            ("$k", key), ("$v", value));

    public void Dispose()
    {
        lock (_gate)
        {
            _connection.Dispose();
        }
    }
}
