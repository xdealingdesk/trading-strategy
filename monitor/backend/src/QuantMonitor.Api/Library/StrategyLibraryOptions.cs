namespace QuantMonitor.Api.Library;

/// <summary>Strategy library telemetry (section "StrategyLibrary"): files written by the TradingX EAs.</summary>
public sealed class StrategyLibraryOptions
{
    public const string SectionName = "StrategyLibrary";

    /// <summary>
    /// Folder with tx_strategy_*.json, tx_signals_*.csv, tx_trades_*.csv, tx_backtests.json, tx_market_symbols.json and
    /// tradingx_live_quotes.json. Empty = %APPDATA%\MetaQuotes\Terminal\Common\Files of the service account.
    /// </summary>
    public string? TelemetryDir { get; set; }

    /// <summary>null = enabled when the folder exists.</summary>
    public bool? Enabled { get; set; }

    /// <summary>A strategy whose updated_utc is older than this is offline.</summary>
    public int StaleSeconds { get; set; } = 90;

    public int PollSeconds { get; set; } = 5;

    /// <summary>
    /// Legacy: operator-designated test logins. Merged into Monitor:AccountClassification:TestAccountLogins, the one
    /// account rule of both the library and the monitor accounts (see <see cref="Configuration.AccountClassifier"/>).
    /// </summary>
    public HashSet<long> TestAccountLogins { get; set; } = [];

    /// <summary>Signals / trades kept in memory per strategy (newest).</summary>
    public int MaxSignalsPerStrategy { get; set; } = 500;
    public int MaxTradesPerStrategy { get; set; } = 1000;

    public string ResolveTelemetryDir() =>
        !string.IsNullOrWhiteSpace(TelemetryDir)
            ? TelemetryDir.Trim()
            : Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "MetaQuotes", "Terminal", "Common", "Files");

    public bool IsEnabled() => Enabled ?? Directory.Exists(ResolveTelemetryDir());
}
