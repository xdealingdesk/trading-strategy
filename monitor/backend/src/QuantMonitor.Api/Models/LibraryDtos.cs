namespace QuantMonitor.Api.Models;

// Strategy library API contract v1 (GET /api/library/*). Times are ISO-8601 UTC strings ("2026-12-11T14:05:00Z").
// Nothing is invented: missing data = null / 0 / empty array. Shadow results carry isSimulated = true.

public sealed record LibraryStatusDto(bool Configured, int Strategies, int Online, string? LastUpdateUtc);

public sealed record LibraryBacktestGroupDto(long Magic, string Ea, string StrategyId, string Symbol, string Timeframe, IReadOnlyList<LibraryBacktestDto> Runs);
public sealed record LibraryCoverageGapDto(long Magic, string StrategyId, string Ea, string Symbol, string Timeframe,
    string Status, string Reason, string From, string To);
// Deliberately independent from account bindings. This allowlist is served on the public archive.
public sealed record PublishedStudyDto(long Magic, string Id, string Title, string Symbol, string Timeframe,
    string Expert, string Inputs, int Deposit, int Leverage, bool Benchmark);
public sealed record StudyPairDto(long Left, long Right, int ActiveDays, double MtmRho, double OverlapPctUnion);
public sealed class StudyCorrelationDto
{
    public string FromDate { get; set; } = "";
    public string ThroughDate { get; set; } = "";
    public string Note { get; set; } = "";
    public List<StudyPairDto> Pairs { get; set; } = [];
}
public sealed record LibraryArchiveDto(int RejectedRows, IReadOnlyList<LibraryBacktestGroupDto> Groups,
    IReadOnlyList<LibraryCoverageGapDto> CoverageGaps, IReadOnlyList<PublishedStudyDto>? Studies = null,
    StudyCorrelationDto? Correlation = null);

public sealed record LibraryBacktestDto(
    string Label,
    string FromUtc,
    string ToUtc,
    string Engine,           // "TESTER" | "TESTER_SHADOW"
    string Model,
    int Trades,
    double WinRatePct,
    double NetPnl,
    double? ReturnPct,       // realized netPnl / deposit * 100 (legacy field)
    double ProfitFactor,
    double MaxDrawdownPct,
    bool Halted,
    double? EndFloatingPnl,
    double? EquityChangePnl,
    double? EquityReturnPct,
    double? Deposit,
    string? ExpertSha256 = null,
    string? InputsSha256 = null,
    int? Leverage = null,
    string StrategyId = "",
    double? HistoryQualityPct = null,
    string? HtmlSha256 = null);

public sealed record LibraryPositionSummaryDto(string Side, int Layers, double Lots, double? AvgPrice, double FloatingPnl);

public sealed record LibraryLastSignalDto(string Action, string Utc, double Price, string Reason);

public sealed record LibraryExecutionDto(
    string Status, string? CoreVersion, bool? QuotesFresh, bool? EntryWindowOpen,
    bool? DayBlocked, bool? TerminalAlgoAllowed, bool? EaAlgoAllowed);

public sealed record LibraryStrategyDto(
    long Magic,
    string StrategyId,
    string Name,
    string Family,           // "TREND" | "MOMENTUM" | "BREAKOUT" | "MEAN_REVERSION" | "MARTINGALE" | "GRID"
    string RiskClass,        // "MEDIUM" | "HIGH" | "EXTREME"
    string RunMode,          // "SHADOW" | "LIVE"
    bool IsSimulated,
    string AccountKind,
    string Symbol,           // canonical arena symbol, broker suffix stripped
    string Timeframe,
    bool Online,
    string UpdatedUtc,
    string Stage,            // "IDLE" | "SETUP" | "ARMED" | "IN_POSITION" | "COOLDOWN" | "HALTED"
    double Score,
    string Bias,             // "LONG" | "SHORT" | "NEUTRAL"
    double? TriggerPrice,
    string Note,
    bool Halted,
    string? HaltReason,
    LibraryPositionSummaryDto Position,
    double AllocatedCapital,
    double Equity,
    double RealizedPnl,
    double ReturnPct,
    double TodayPnl,
    int TodayTrades,
    int TotalTrades,
    double WinRatePct,
    double ProfitFactor,
    double DrawdownPct,
    double MaxDrawdownPct,
    LibraryLastSignalDto? LastSignal,
    string TraderId,
    IReadOnlyList<LibraryBacktestDto> Backtests,
    bool Copyable = true,
    string? CopyBlockedReason = null,
    LibraryExecutionDto? Execution = null,
    bool? HasGrossLoss = null,
    bool? HasGrossProfit = null);

public sealed record LibraryPositionDto(
    long Ticket, string Side, double Lots, double Price, double? Sl, double? Tp, string OpenedUtc, double Pnl);

public sealed record LibrarySignalDto(
    string Utc,
    long Seq,
    long Magic,
    string StrategyId,
    string Name,
    string Symbol,
    string Action,           // "OPEN_LONG" | "OPEN_SHORT" | "CLOSE_LONG" | "CLOSE_SHORT"
    double Price,
    double Lots,
    double? Sl,
    double? Tp,
    string Reason,
    long? Ticket,
    bool IsSimulated,
    string AccountKind);

public sealed record LibraryTradeDto(
    string ExitUtc,
    long Magic,
    string StrategyId,
    string Symbol,
    long Ticket,
    string Side,             // "LONG" | "SHORT"
    double Lots,
    string EntryUtc,
    double EntryPrice,
    double ExitPrice,
    double? Sl,
    double? Tp,
    double Gross,
    double Commission,
    double Swap,
    double Net,
    string Reason,
    bool IsSimulated,
    string AccountKind);

public sealed record LibraryEquityPointDto(string T, double Equity);

public sealed record LibraryStrategyDetailDto(
    LibraryStrategyDto Strategy,
    IReadOnlyList<LibraryPositionDto> Positions,
    IReadOnlyList<LibrarySignalDto> Signals,     // newest first, max 100
    IReadOnlyList<LibraryTradeDto> Trades,       // newest first, max 200
    IReadOnlyList<LibraryEquityPointDto> EquityCurve);
