using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// Per-user paper accounts, write-through persisted to SQLite.
/// Key = (user key, account mode); the user key is the JWT <c>sub</c>, "service" for API-key callers and
/// "dev-local" for the unauthenticated Development mode. All members must be called while holding <see cref="Gate"/>.
/// </summary>
public sealed class AccountStore
{
    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    private readonly ArenaDatabase _db;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;
    private readonly Dictionary<(string UserKey, string Mode), AccountState> _accounts = new();
    private readonly Dictionary<string, UserProfile> _profiles = new(StringComparer.Ordinal);
    private readonly Dictionary<string, PositionState> _positions = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _userKeyByTraderId = new(StringComparer.Ordinal);

    public AccountStore(ArenaDatabase db, IOptions<ArenaOptions> options, TimeProvider time) : this(db, options.Value, time)
    {
    }

    public AccountStore(ArenaDatabase db, ArenaOptions options, TimeProvider time)
    {
        _db = db;
        _options = options;
        _time = time;
        Load();
    }

    /// <summary>The single lock of the arena engine: every mutation of accounts, positions and tasks happens under it.</summary>
    public object Gate { get; } = new();

    public IReadOnlyCollection<AccountState> Accounts => _accounts.Values;
    public IReadOnlyCollection<UserProfile> Profiles => _profiles.Values;
    public IReadOnlyCollection<PositionState> OpenPositions => _positions.Values;

    public static T FromJson<T>(string json) => JsonSerializer.Deserialize<T>(json, Json)!;
    public static string ToJson<T>(T value) => JsonSerializer.Serialize(value, Json);

    /// <summary>Opaque public id of a paper user: never the JWT subject, never the e-mail.</summary>
    public static string TraderIdOf(string userKey) =>
        "u-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("tx-user:" + userKey)))[..12];

    public string? UserKeyOfTrader(string traderId) =>
        _userKeyByTraderId.TryGetValue(traderId, out var key) ? key : null;

    // ---------------- profiles ----------------

    public UserProfile GetOrCreateProfile(string userKey)
    {
        if (_profiles.TryGetValue(userKey, out var profile)) return profile;

        profile = new UserProfile
        {
            UserKey = userKey,
            ActiveMode = _options.ResolveDefaultAccountMode().Mode,
            ArenaPoints = Math.Max(0, _options.Points.Starting),
            CreatedAtUnix = _time.GetUtcNow().ToUnixTimeSeconds()
        };
        _profiles[userKey] = profile;
        _userKeyByTraderId[TraderIdOf(userKey)] = userKey;
        SaveProfile(profile);
        return profile;
    }

    public UserProfile? FindProfile(string userKey) => _profiles.GetValueOrDefault(userKey);

    public bool IsHandleTaken(string handle, string exceptUserKey) =>
        _profiles.Values.Any(p => p.UserKey != exceptUserKey
                                  && string.Equals(p.Handle, handle, StringComparison.OrdinalIgnoreCase));

    public void SaveProfile(UserProfile profile) =>
        _db.Execute(
            """
            INSERT INTO arena_profiles(user_key, handle, public_profile, data) VALUES ($u, $h, $p, $d)
            ON CONFLICT(user_key) DO UPDATE SET handle = excluded.handle, public_profile = excluded.public_profile, data = excluded.data
            """,
            ("$u", profile.UserKey), ("$h", profile.Handle), ("$p", profile.PublicProfile ? 1 : 0), ("$d", ToJson(profile)));

    // ---------------- accounts ----------------

    /// <summary>The account of the user's active mode (created on first use with the mode's configured capital).</summary>
    public AccountState GetActiveAccount(string userKey)
    {
        var profile = GetOrCreateProfile(userKey);
        var mode = _options.FindAccountMode(profile.ActiveMode) ?? _options.ResolveDefaultAccountMode();
        if (!string.Equals(profile.ActiveMode, mode.Mode, StringComparison.Ordinal))
        {
            profile.ActiveMode = mode.Mode;
            SaveProfile(profile);
        }

        return GetOrCreateAccount(userKey, mode);
    }

    public AccountState GetOrCreateAccount(string userKey, AccountModeOptions mode)
    {
        if (_accounts.TryGetValue((userKey, mode.Mode), out var account))
        {
            // Leverage follows the mode's configuration; balances are never touched by a config change.
            account.Leverage = mode.Leverage;
            return account;
        }

        var now = _time.GetUtcNow();
        account = new AccountState
        {
            UserKey = userKey,
            Mode = mode.Mode,
            Leverage = mode.Leverage,
            InitialCapital = mode.InitialCapital,
            Balance = mode.InitialCapital,
            PeakEquity = mode.InitialCapital,
            DayKey = now.UtcDateTime.ToString("yyyy-MM-dd"),
            DayStartEquity = mode.InitialCapital,
            CreatedAtUnix = now.ToUnixTimeSeconds()
        };
        _accounts[(userKey, mode.Mode)] = account;
        SaveAccount(account);
        return account;
    }

    public AccountState? FindAccount(string userKey, string mode) => _accounts.GetValueOrDefault((userKey, mode));

    public void SaveAccount(AccountState account) =>
        _db.Execute(
            """
            INSERT INTO arena_accounts(user_key, mode, data, updated_at) VALUES ($u, $m, $d, $t)
            ON CONFLICT(user_key, mode) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
            """,
            ("$u", account.UserKey), ("$m", account.Mode), ("$d", ToJson(account)),
            ("$t", _time.GetUtcNow().ToUnixTimeSeconds()));

    /// <summary>Sandbox reset: wipes positions and history of one account and restores the configured capital.</summary>
    public void ResetAccount(AccountState account, AccountModeOptions mode)
    {
        foreach (var position in account.Positions) _positions.Remove(position.PositionId);
        account.Positions.Clear();

        var now = _time.GetUtcNow();
        account.Leverage = mode.Leverage;
        account.InitialCapital = mode.InitialCapital;
        account.Balance = mode.InitialCapital;
        account.PeakEquity = mode.InitialCapital;
        account.MaxDrawdownPct = 0;
        account.ClosedCount = account.WinCount = 0;
        account.GrossProfit = account.GrossLoss = account.RealizedNet = 0;
        account.TotalCommission = account.TotalSwap = 0;
        account.LongTrades = account.ShortTrades = 0;
        account.LongLots = account.ShortLots = 0;
        account.DayKey = now.UtcDateTime.ToString("yyyy-MM-dd");
        account.DayStartEquity = mode.InitialCapital;

        _db.InTransaction(() =>
        {
            _db.Execute("DELETE FROM arena_positions WHERE user_key = $u AND mode = $m", ("$u", account.UserKey), ("$m", account.Mode));
            _db.Execute("DELETE FROM arena_closed_trades WHERE user_key = $u AND mode = $m", ("$u", account.UserKey), ("$m", account.Mode));
            SaveAccount(account);
        });
    }

    // ---------------- positions ----------------

    public PositionState? FindPosition(string positionId) => _positions.GetValueOrDefault(positionId);

    public AccountState AccountOf(PositionState position) => _accounts[(position.UserKey, position.Mode)];

    public void AddPosition(AccountState account, PositionState position)
    {
        account.Positions.Add(position);
        _positions[position.PositionId] = position;
        SavePosition(position);
    }

    public void SavePosition(PositionState position) =>
        _db.Execute(
            """
            INSERT INTO arena_positions(position_id, user_key, mode, symbol, data) VALUES ($id, $u, $m, $s, $d)
            ON CONFLICT(position_id) DO UPDATE SET data = excluded.data
            """,
            ("$id", position.PositionId), ("$u", position.UserKey), ("$m", position.Mode), ("$s", position.Symbol),
            ("$d", ToJson(position)));

    public void RemovePosition(AccountState account, PositionState position)
    {
        account.Positions.Remove(position);
        _positions.Remove(position.PositionId);
        _db.Execute("DELETE FROM arena_positions WHERE position_id = $id", ("$id", position.PositionId));
    }

    // ---------------- closed trades ----------------

    public void InsertClosedTrade(AccountState account, PaperClosedTradeDto trade) =>
        _db.Execute(
            """
            INSERT INTO arena_closed_trades(trade_id, user_key, mode, symbol, exit_time, net_pnl, data)
            VALUES ($id, $u, $m, $s, $t, $n, $d)
            """,
            ("$id", trade.TradeId), ("$u", account.UserKey), ("$m", account.Mode), ("$s", trade.Symbol),
            ("$t", trade.ExitTimeUnix), ("$n", trade.NetPnl), ("$d", ToJson(trade)));

    public IReadOnlyList<PaperClosedTradeDto> GetClosedTrades(string userKey, string mode, int limit, string? symbol = null)
    {
        limit = Math.Clamp(limit, 1, 2000);
        return symbol is null
            ? _db.Query(
                "SELECT data FROM arena_closed_trades WHERE user_key = $u AND mode = $m ORDER BY exit_time DESC, rowid DESC LIMIT $l",
                r => FromJson<PaperClosedTradeDto>(r.GetString(0)), ("$u", userKey), ("$m", mode), ("$l", limit))
            : _db.Query(
                "SELECT data FROM arena_closed_trades WHERE user_key = $u AND mode = $m AND symbol = $s ORDER BY exit_time DESC, rowid DESC LIMIT $l",
                r => FromJson<PaperClosedTradeDto>(r.GetString(0)), ("$u", userKey), ("$m", mode), ("$s", symbol), ("$l", limit));
    }

    /// <summary>Net realised PnL of an account since <paramref name="sinceUnix"/> (for 30-day returns).</summary>
    public double RealizedNetSince(string userKey, string mode, long sinceUnix) =>
        _db.Scalar<double>(
            "SELECT COALESCE(SUM(net_pnl), 0) FROM arena_closed_trades WHERE user_key = $u AND mode = $m AND exit_time >= $t",
            ("$u", userKey), ("$m", mode), ("$t", sinceUnix));

    public string? MostTradedSymbol(string userKey, string mode) =>
        _db.Scalar<string>(
            "SELECT symbol FROM arena_closed_trades WHERE user_key = $u AND mode = $m GROUP BY symbol ORDER BY COUNT(*) DESC, symbol LIMIT 1",
            ("$u", userKey), ("$m", mode));

    // ---------------- ids ----------------

    /// <summary>Monotonic, persisted id sequence per prefix ("TX-1001", "TR-1002", ...).</summary>
    public string NextId(string prefix)
    {
        var key = "seq:" + prefix;
        var next = (long.TryParse(_db.GetMeta(key), out var current) ? current : 1000) + 1;
        _db.SetMeta(key, next.ToString());
        return $"{prefix}-{next}";
    }

    private void Load()
    {
        foreach (var profile in _db.Query("SELECT data FROM arena_profiles", r => FromJson<UserProfile>(r.GetString(0))))
        {
            _profiles[profile.UserKey] = profile;
            _userKeyByTraderId[TraderIdOf(profile.UserKey)] = profile.UserKey;
        }

        foreach (var account in _db.Query("SELECT data FROM arena_accounts", r => FromJson<AccountState>(r.GetString(0))))
        {
            _accounts[(account.UserKey, account.Mode)] = account;
        }

        foreach (var position in _db.Query("SELECT data FROM arena_positions", r => FromJson<PositionState>(r.GetString(0))))
        {
            if (!_accounts.TryGetValue((position.UserKey, position.Mode), out var account)) continue;
            account.Positions.Add(position);
            _positions[position.PositionId] = position;
        }
    }
}
