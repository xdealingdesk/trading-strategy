namespace QuantMonitor.Api.Models;

public sealed record MonitorHealthDto(
    string Status,
    string Mode,
    bool Mt5SdkCompiled,
    bool Mt5Connected,
    string? Mt5Server,
    int StrategyCount,
    int ActivePositionsCount,
    string DotNetRuntime,
    DateTimeOffset ServerTimeUtc,
    string? LastError);

public sealed record PortfolioOverviewDto(
    double TotalInitialCapital,
    double TotalBalance,
    double TotalEquity,
    double TotalFloatingPnl,
    double TodayRealizedPnl,
    double TodayTotalPnl,
    double TodayReturnPct,
    double CumulativeNetProfit,
    double CumulativeReturnPct,
    double PortfolioMaxDrawdownPct,
    double AverageWinRatePct,
    double AverageProfitFactor,
    int TotalStrategies,
    int OnlineStrategies,
    int OpenPositionsCount,
    int TotalClosedTrades,
    double TotalSwapPaid,
    int ZeroSwapViolations,
    DateTimeOffset UpdatedAtUtc,
    // Strategies left out of TodayTotalPnl / TodayRealizedPnl / TodayReturnPct because their today figure is not
    // available (overnight position without a day-start baseline, or an incomplete snapshot).
    int TodayPnlUnavailableCount = 0);

public sealed record StrategySummaryDto(
    string StrategyId,
    string Name,
    ulong AccountLogin,
    string AccountGroup,
    ulong MagicNumber,
    string PrimarySymbol,
    string Timeframe,
    string Tag,
    string Status,
    double InitialCapital,
    double Balance,
    double Equity,
    double FloatingPnl,
    double TodayPnl,
    double TodayReturnPct,
    double NetProfit,
    double ReturnPct,
    double MaxDrawdownUsd,
    double MaxDrawdownPct,
    double WinRatePct,
    double ProfitFactor,
    double ExpectancyUsd,
    double SharpeRatio,
    double SortinoRatio,
    double CalmarRatio,
    int TotalTrades,
    int OpenPositionsCount,
    double TotalCommission,
    double TotalSwap,
    bool ZeroOvernightCompliant,
    double[] Sparkline,
    DateTimeOffset LastUpdatedUtc,
    double? RealizedProfit = null,
    string AccountTradeMode = "UNKNOWN",
    string AccountCurrency = "USD",
    double NormalizedEquity = 100.0,
    bool PositionsComplete = true,
    long SnapshotSequence = 0,
    bool TodayPnlAvailable = true,
    // Every input of this summary (account, positions, deal history) was read successfully this round. Only complete
    // snapshots may move drawdown peaks or the day-start baseline, or initialise / close copy-trade state.
    bool SnapshotComplete = true,
    // Net P&L of the round trips closed since 00:00 UTC (part of TodayPnl).
    double TodayRealizedPnl = 0.0,
    // Equity the today return is measured against (start-of-day equity plus today's deposits); 0 when unknown.
    double TodayBaseEquity = 0.0);

public sealed record StrategyDetailDto(
    StrategySummaryDto Summary,
    IReadOnlyList<EquityPointDto> EquityCurve,
    IReadOnlyList<MonthlyReturnCellDto> MonthlyReturns,
    IReadOnlyList<OpenPositionDto> OpenPositions,
    IReadOnlyList<MqTradeRoundTripDto> RecentTrades,
    double AvgWinUsd,
    double AvgLossUsd,
    double BestTradeUsd,
    double WorstTradeUsd,
    double AvgHoldMinutes,
    int MaxConsecutiveWins,
    int MaxConsecutiveLosses,
    double GrossProfitUsd,
    double GrossLossUsd);

public sealed record EquityPointDto(
    long TimeUnix,
    string DateLabel,
    double Balance,
    double Equity,
    double NormalizedEquity,
    double CumulativePnl,
    double DrawdownPct,
    double DrawdownUsd);

public sealed record MonthlyReturnCellDto(
    int Year,
    int Month,
    double ReturnPct,
    double NetProfitUsd,
    int TradeCount);

/// <summary>Native MetaQuotes MT5 Deal record (authoritative server-calculated PnL/Commission/Swap/Fee).</summary>
public sealed record MqDealDto(
    ulong Ticket,
    ulong OrderTicket,
    ulong PositionId,
    ulong Login,
    ulong MagicNumber,
    string Symbol,
    string Side,       // "BUY" | "SELL" | "BALANCE"
    string EntryType,  // "IN" | "OUT" | "INOUT" | "OUT_BY"
    double Lots,
    double Price,
    double StopLoss,
    double TakeProfit,
    double Profit,
    double Commission,
    double Swap,
    double Fee,
    double NetProfit,
    long TimeUnix,
    string Reason,
    string Comment);

/// <summary>Paired Open -> Close trade round-trip reconstructed from MQ Deals by PositionId for K-line overlays & auditing.</summary>
public sealed record MqTradeRoundTripDto(
    ulong PositionId,
    ulong EntryDealTicket,
    ulong ExitDealTicket,
    ulong Login,
    ulong MagicNumber,
    string Symbol,
    string Side,        // "LONG" | "SHORT"
    double Lots,
    long EntryTimeUnix,
    long ExitTimeUnix,
    double EntryPrice,
    double ExitPrice,
    double StopLoss,
    double TakeProfit,
    double GrossProfit,
    double Commission,
    double Swap,
    double Fee,
    double NetProfit,
    double ReturnOnEquityPct,
    double HoldMinutes,
    string ExitReason,
    string Comment,
    bool CostBasisComplete = true);

public sealed record OpenPositionDto(
    ulong PositionId,
    ulong Login,
    ulong MagicNumber,
    string Symbol,
    string Side,        // "LONG" | "SHORT"
    double Lots,
    double PriceOpen,
    double PriceCurrent,
    double StopLoss,
    double TakeProfit,
    double FloatingProfit,
    double Swap,
    long OpenTimeUnix,
    string Comment)
{
    // JavaScript numbers cannot represent every MT5 ulong ticket.
    public string PositionTicket => PositionId.ToString(System.Globalization.CultureInfo.InvariantCulture);
}

public sealed record OhlcBarDto(
    long Time,          // Unix seconds (UTC), compatible directly with TradingView Lightweight Charts v5
    double Open,
    double High,
    double Low,
    double Close,
    double Volume);

public sealed record StrategyCandlesResponseDto(
    string StrategyId,
    string Symbol,
    string Timeframe,
    IReadOnlyList<OhlcBarDto> Bars,
    IReadOnlyList<MqTradeRoundTripDto> TradesInRange,
    IReadOnlyList<OpenPositionDto> OpenPositions);

public sealed record StrategyComparisonSeriesDto(
    string StrategyId,
    string Name,
    string Symbol,
    string Tag,
    double ReturnPct,
    double MaxDrawdownPct,
    double SharpeRatio,
    IReadOnlyList<EquityPointDto> Points);

public sealed record StrategyComparisonResponseDto(
    IReadOnlyList<StrategyComparisonSeriesDto> Series,
    CorrelationMatrixDto Correlation);

public sealed record CorrelationMatrixDto(
    IReadOnlyList<string> StrategyIds,
    IReadOnlyList<string> StrategyNames,
    double[][] Matrix);

public sealed record LiveSnapshotBroadcastDto(
    PortfolioOverviewDto Overview,
    IReadOnlyList<StrategySummaryDto> Strategies,
    DateTimeOffset EmittedAtUtc);

/// <summary>Public read-only view of an MT5 account in the real strategy pool (never exposes password).</summary>
public sealed record Mt5PoolAccountDto(
    ulong Login,
    string Name,
    string Group,
    string Server,
    string Timeframe,
    string Tag,
    bool Connected,
    string TradeMode,
    int Leverage,
    double Balance,
    double Equity,
    int DealsCount,
    int OpenPositionsCount,
    string? Error);

public sealed record AddMt5PoolAccountRequest(
    ulong Login,
    string Password,
    string Server,
    string? Name,
    string? Group,
    string? Timeframe,
    string? Tag);
