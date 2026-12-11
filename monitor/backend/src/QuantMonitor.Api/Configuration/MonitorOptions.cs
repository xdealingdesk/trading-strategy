namespace QuantMonitor.Api.Configuration;

public sealed class MonitorOptions
{
    public const string SectionName = "Monitor";

    /// <summary>"RealMt5" (Golden River London MT5 real bridge), "Live" (native MT5 Manager API), or "Demo" (simulator).</summary>
    public string Mode { get; set; } = "Demo";

    /// <summary>Live push interval in milliseconds for SignalR portfolio ticks.</summary>
    public int TickIntervalMs { get; set; } = 2000;

    /// <summary>SQLite WAL path for persisting daily equity snapshots & strategy tags.</summary>
    public string SnapshotDbPath { get; set; } = "data/quant_monitor.db";

    /// <summary>Number of simulated strategies when Mode == Demo (supports 10 to 120).</summary>
    public int DemoStrategyCount { get; set; } = 16;

    public AuthOptions Auth { get; set; } = new();
    public CorsOptions Cors { get; set; } = new();
    public Mt5ManagerOptions Mt5Manager { get; set; } = new();
    public RealMt5BridgeOptions RealMt5 { get; set; } = new();
}

public sealed class RealMt5BridgeOptions
{
    public string SnapshotPath { get; set; } = @"C:\MT5-Quant\Monitor\data\real_mt5_snapshot.json";
    public string AccountsPath { get; set; } = @"C:\MT5-Quant\Monitor\data\real_mt5_accounts.json";
    public bool GroupByMagic { get; set; } = true;
    public int StaleThresholdSeconds { get; set; } = 120;
    public bool AutoManagePoller { get; set; } = true;
    public string PythonExePath { get; set; } = @"C:\MT5-Quant\Monitor\python312\python.exe";
    public string PollerScriptPath { get; set; } = @"C:\MT5-Quant\Monitor\mt5_real_poller.py";
}

public sealed class AuthOptions
{
    public bool RequireApiKey { get; set; }
    public string ApiKey { get; set; } = string.Empty;
    public bool RequireSupabaseAuth { get; set; }
    public string SupabaseProjectUrl { get; set; } = string.Empty;
    public int JwksCacheMinutes { get; set; } = 10;
}

public sealed class CorsOptions
{
    public List<string> AllowedOrigins { get; set; } =
    [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173"
    ];

    public bool AllowNetlifyPreviewSubdomains { get; set; } = true;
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
}
