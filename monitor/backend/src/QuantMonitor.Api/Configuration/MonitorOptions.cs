namespace QuantMonitor.Api.Configuration;

public sealed class MonitorOptions
{
    public const string SectionName = "Monitor";

    public const string ModeDemo = "Demo";
    public const string ModeLive = "Live";
    public const string ModeRealMt5 = "RealMt5";

    public static readonly string[] KnownModes = [ModeDemo, ModeLive, ModeRealMt5];

    /// <summary>
    /// REQUIRED. "RealMt5" (London MT5 investor bridge), "Live" (native MT5 Manager API) or "Demo" (simulator).
    /// There is deliberately no default: a missing or misspelled mode is a startup error, never a silent
    /// fallback to simulated data.
    /// </summary>
    public string Mode { get; set; } = string.Empty;

    /// <summary>Live push interval in milliseconds for SignalR portfolio ticks.</summary>
    public int TickIntervalMs { get; set; } = 2000;

    /// <summary>SQLite WAL path for persisting daily equity snapshots & strategy tags.</summary>
    public string SnapshotDbPath { get; set; } = "data/quant_monitor.db";

    /// <summary>Days of strategy_snapshots rows kept (pruned once a day); 0 or less keeps everything.</summary>
    public int SnapshotRetentionDays { get; set; } = 90;

    /// <summary>Number of simulated strategies when Mode == Demo (supports 10 to 120).</summary>
    public int DemoStrategyCount { get; set; } = 16;

    /// <summary>
    /// Explicit opt-in to run with NO authentication outside the Development environment.
    /// Anonymous callers are never administrators outside Development.
    /// </summary>
    public bool AllowAnonymous { get; set; }

    /// <summary>Supabase user ids (JWT <c>sub</c>) that are administrators.</summary>
    public List<string> AdminUserIds { get; set; } = [];

    /// <summary>Verified e-mail addresses (JWT <c>email</c>) that are administrators.</summary>
    public List<string> AdminEmails { get; set; } = [];

    /// <summary>
    /// Strategy allowlist. When non-empty, non-admin callers only ever see these strategy ids
    /// (list, detail, deals, trades, candles, compare, overview, SignalR snapshot). The arena only ever
    /// shows strategies from this list (in Demo mode an empty list publishes the simulated strategies).
    /// </summary>
    public List<string> PublishedStrategyIds { get; set; } = [];

    /// <summary>Exact CORS origins (scheme + host + port). No wildcards. Development falls back to localhost.</summary>
    public List<string> AllowedOrigins { get; set; } = [];

    /// <summary>MT5 trade server names that may be stored in the account pool. Empty = pool mutations rejected.</summary>
    public List<string> AllowedMt5Servers { get; set; } = [];

    /// <summary>Maximum number of accounts in the MT5 investor pool.</summary>
    public int MaxPoolAccounts { get; set; } = 50;

    /// <summary>Pool mutations (POST/DELETE) allowed per administrator per minute.</summary>
    public int PoolMutationsPerMinute { get; set; } = 10;

    public Operator.OwnerDeskOptions OwnerDesk { get; set; } = new();

    public AuthOptions Auth { get; set; } = new();
    public CorsOptions Cors { get; set; } = new();
    public Mt5ManagerOptions Mt5Manager { get; set; } = new();
    public RealMt5BridgeOptions RealMt5 { get; set; } = new();

    /// <summary>Real / test money labels of strategy accounts (see <see cref="AccountClassifier"/>).</summary>
    public AccountClassificationOptions AccountClassification { get; set; } = new();

    public bool IsDemoMode => string.Equals(Mode, ModeDemo, StringComparison.OrdinalIgnoreCase);
    public bool IsLiveMode => string.Equals(Mode, ModeLive, StringComparison.OrdinalIgnoreCase);
    public bool IsRealMt5Mode => string.Equals(Mode, ModeRealMt5, StringComparison.OrdinalIgnoreCase);

    public bool IsKnownMode() =>
        KnownModes.Any(m => string.Equals(m, Mode, StringComparison.OrdinalIgnoreCase));
}

/// <summary>
/// RealMt5 mode (section Monitor:RealMt5): the monitor reads the files the MQL5 exporter
/// (mql5/TradingX_RealMt5Exporter.mq5 or TradingX_RealMt5Service.mq5) writes, one tradingx_account_&lt;login&gt;.json per
/// logged-in terminal. There is no Python poller.
/// </summary>
public sealed class RealMt5BridgeOptions
{
    /// <summary>
    /// Folder holding tradingx_account_*.json (the terminals' Common\Files). Empty =
    /// %APPDATA%\MetaQuotes\Terminal\Common\Files of the service account.
    /// </summary>
    public string? ExportDir { get; set; }

    /// <summary>Admin-managed list of the accounts expected to export (name, server, timeframe, tag).</summary>
    public string AccountsPath { get; set; } = @"C:\MT5-Quant\Monitor\data\real_mt5_accounts.json";
    public bool GroupByMagic { get; set; } = true;

    /// <summary>An account file whose updatedUtc is older than this is OFFLINE (the exporter writes every 2 s).</summary>
    public int StaleThresholdSeconds { get; set; } = 120;

    /// <summary>
    /// B5: fallback broker server time minus UTC for the exporter's deal / position / bar times. EA-provided values
    /// win: an offset in the account files (serverGmtOffsetSec), else the MarketFeed EA's server_gmt_offset_sec
    /// (tx_market_symbols.json, follows DST). null and no EA value = 0.
    /// </summary>
    public int? ServerUtcOffsetSeconds { get; set; }

    public string ResolveExportDir() =>
        !string.IsNullOrWhiteSpace(ExportDir)
            ? ExportDir.Trim()
            : Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "MetaQuotes", "Terminal", "Common", "Files");
}

public sealed class AuthOptions
{
    public bool RequireApiKey { get; set; }
    public string ApiKey { get; set; } = string.Empty;
    public bool RequireSupabaseAuth { get; set; }
    public string SupabaseProjectUrl { get; set; } = string.Empty;
    public int JwksCacheMinutes { get; set; } = 10;

    /// <summary>An unknown <c>kid</c> triggers at most one JWKS refetch per this many minutes.</summary>
    public int UnknownKidRefreshMinutes { get; set; } = 5;

    /// <summary>
    /// Lets signed-out visitors read the public arena pages (markets, trenches, terminal bars, published traders,
    /// callouts, leaderboard, replay). Never covers accounts, orders, monitor routes, the pool or the hub.
    /// </summary>
    public bool AllowPublicArenaRead { get; set; } = true;

    public bool ApiKeyEnabled => RequireApiKey;
    public bool SupabaseEnabled => RequireSupabaseAuth;
    public bool AnyAuthEnabled => RequireApiKey || RequireSupabaseAuth;
}

/// <summary>Legacy section. <see cref="AllowedOrigins"/> is still honoured as a list of exact origins.</summary>
public sealed class CorsOptions
{
    public List<string> AllowedOrigins { get; set; } = [];

    /// <summary>Obsolete and ignored: wildcard <c>*.netlify.app</c> origins are no longer accepted.</summary>
    public bool AllowNetlifyPreviewSubdomains { get; set; }
}

public sealed class Mt5ManagerOptions
{
    public string Server { get; set; } = string.Empty;
    public string ServerLabel { get; set; } = "GoldenRiverHolding-Trade";
    public ulong Login { get; set; }
    public string Password { get; set; } = string.Empty;
    public string GroupMask { get; set; } = @"GR\Test\STP_TEST";
    public List<ulong> ExplicitLogins { get; set; } = [];
    public int HistoryDays { get; set; } = 365;
    public uint ConnectTimeoutMs { get; set; } = 30000;
    public bool GroupByMagic { get; set; } = true;
    public string SdkDllDirectory { get; set; } = "libs/mt5";
    public Dictionary<string, StrategyLabelOverride> StrategyLabels { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

public sealed class StrategyLabelOverride
{
    public string Name { get; set; } = string.Empty;
    public string Tag { get; set; } = string.Empty;
    public string Timeframe { get; set; } = "M30";
    public string? PrimarySymbol { get; set; }
    /// <summary>
    /// Only needed when this login's Manager-API magic differs from the magic of its TxCore EA's telemetry
    /// (tx_strategy_&lt;magic&gt;.json). A TxCore EA that trades with its telemetry magic on this login (S1 20262101 on
    /// 500090, S2 20262102 on 500091) is matched automatically: the arena then lists it once, as lib-&lt;magic&gt;.
    /// Without that telemetry the account stays on the arena as its monitor trader, whatever this says.
    /// </summary>
    public ulong? LibraryMagic { get; set; }

    /// <summary>
    /// Capital of a strategy (magic) that shares its MT5 account with other magics. Unset = the account's capital is
    /// split equally between the magics of the account.
    /// </summary>
    public double? AllocatedCapital { get; set; }
}
