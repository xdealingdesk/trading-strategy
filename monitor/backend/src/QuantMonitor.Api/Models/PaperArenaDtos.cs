namespace QuantMonitor.Api.Models;

// ================= GMGN-STYLE CFD PAPER TRADING & ARENA DTOs =================

/// <summary>Every field is computed from live state (quotes, real bars, real open positions, settings).</summary>
public sealed record CfdAuditDto(
    double SpreadPts,            // current spread in points (1 point = TickSize)
    bool SpreadHealthy,          // fresh quote and spread within 2.5x the symbol's typical spread
    double LongCrowdingPct,      // long share of all open lots (paper users + published strategies); 50 = no open interest
    string EaResonanceLabel,     // published strategies currently holding the symbol
    bool EaResonancePositive,    // true when at least one strategy holds it and all are on the same side
    double SmartMoneyNetLots,    // net lots (long - short) of published strategies
    double AdrUsedPct,           // today's range vs the average daily range of the previous days (0 = not enough bars)
    string SessionQuality,       // trading session derived from the clock
    double OvernightSwapLong,    // USD per lot per night (setting)
    double OvernightSwapShort);

public sealed record CfdMarketTickerDto(
    string Symbol,
    string DisplayName,
    string Category,         // "METALS" | "INDICES" | "FOREX" | "ENERGY"
    double Bid,
    double Ask,
    double Mid,
    double SpreadPts,
    double Change5mPct,
    double Change1hPct,
    double Change6hPct,
    double Change24hPct,
    double DayHigh,
    double DayLow,
    double Atr14,
    double Vol24hUsd,
    int Tx24h,
    int Buys24h,
    int Sells24h,
    int OnlineViewers,
    int ActiveTradersCount,
    double LongRatioPct,
    double ContractSize,
    string ContractUnitLabel,
    double PipValuePerLotUsd,
    double MarginPerLot100xUsd,
    double MinLot,
    double LotStep,
    double MaxLot,
    string QuoteSource,      // "LONDON_MT5" (broker feed) | "DELAYED_PROXY" | "SIMULATED" (Demo mode only)
    double TickSize,
    int Digits,
    double[] Sparkline,
    CfdAuditDto Audit,
    DateTimeOffset UpdatedAtUtc,
    long QuoteAgeMs,         // age of the quote in ms; -1 = no quote received yet
    bool Tradable,           // false = orders for this symbol are rejected right now
    string MarketStatus,     // "OPEN" | "CLOSED" | "STALE"
    double PipSize,          // price move that PipValuePerLotUsd refers to
    string QuoteCurrency,    // currency the price (and raw PnL) is expressed in
    double QuoteToUsd,       // live conversion rate quote currency -> USD (0 = unavailable)
    double MinStopDistancePoints = 0);

public sealed record TrenchCardDto(
    string CardId,
    string Column,           // "SETUP" (新·酝酿) | "BREAKOUT" (满·逼近突破) | "LIVE" (开·主浪启动)
    string Symbol,
    string DisplayName,
    string Category,
    string DirectionBias,    // "LONG" | "SHORT" | "NEUTRAL"
    string SetupTitle,
    string CatalystTag,
    int AgeSeconds,
    double ProgressPct,      // 0-100 breakout / momentum completion bar
    double Price,
    double ChangePct,
    double VolUsd,
    int TxCount,
    int Viewers,
    int SmartMoneyCount,
    string PrimaryEaName,
    CfdAuditDto Audit);

public sealed record TrenchesBoardDto(
    IReadOnlyList<TrenchCardDto> Setup,
    IReadOnlyList<TrenchCardDto> Breakout,
    IReadOnlyList<TrenchCardDto> Live,
    DateTimeOffset UpdatedAtUtc);

public sealed record SmartMoneyAvatarMarkerDto(
    string MarkerId,
    string TraderId,
    string Handle,
    string Badge,            // "EA" | "TOP1" | "WHALE" | "KOL" | "SELF"
    string AvatarColor,
    string Initials,
    double WinRatePct,
    string Symbol,
    string Side,             // "BUY" | "SELL" | "CLOSE"
    double Lots,
    double Price,
    double PnlUsd,
    long TimeUnix,
    string Note);

public sealed record ArenaActivityItemDto(
    string ActivityId,
    long TimeUnix,
    string Symbol,
    string Action,           // "LONG" | "SHORT" | "CLOSE_LONG" | "CLOSE_SHORT" | "TP" | "SL"
    double Price,
    double Lots,
    double NotionalUsd,
    double SpreadCostUsd,
    double? RealizedPnlUsd,
    string TraderId,
    string TraderHandle,
    string TraderBadge,      // "EA" | "TOP" | "WHALE" | "KOL" | "SELF"
    string AvatarColor,
    int TraderTxCount);

public sealed record SmartTraderProfileDto(
    string TraderId,
    string Handle,
    string DisplayName,
    string Badge,            // "EA" | "TOP1" | "WHALE" | "KOL"
    string AvatarColor,
    string Initials,
    string PrimarySymbol,
    bool IsOfficialEa,
    string? LinkedStrategyId,
    double EquityUsd,
    double Return30dPct,
    double RealizedPnlUsd,
    double UnrealizedPnlUsd,
    double WinRatePct,
    double ProfitFactor,
    double MaxDrawdownPct,
    int FollowersCount,
    int TotalTrades,
    double AvgLongLots,
    double AvgShortLots,
    bool ZeroOvernightCompliant,
    string AccountKind,      // "LIVE_STRATEGY" | "TEST_STRATEGY" | "SHADOW_STRATEGY" | "PAPER_USER" | "UNVERIFIED"
    bool Copyable = true,
    string? CopyBlockedReason = null);

/// <summary>GET /api/arena/leaderboard – real ranking of ranked paper accounts by return %.</summary>
public sealed record LeaderboardEntryDto(
    int Rank,
    string? TraderId,        // null for users without a public profile
    string Handle,
    string AccountKind,
    double ReturnPct,
    double NetPnl,
    int Trades,
    double WinRatePct,
    double MaxDrawdownPct,
    bool IsSelf);

/// <summary>GET/PUT /api/arena/profile – the caller's public identity in the arena (handle only, never e-mail).</summary>
public sealed record ArenaProfileDto(
    string TraderId,
    string? Handle,
    bool PublicProfile,
    bool ZeroOvernightDefault,
    int ArenaPoints,
    string ActiveAccountMode);

public sealed record UpdateArenaProfileRequest(
    string? Handle = null,
    bool? PublicProfile = null,
    bool? ZeroOvernightDefault = null);

public sealed record CalloutPostDto(
    string CalloutId,
    string TraderId,
    string Handle,
    string Badge,
    string AvatarColor,
    string Initials,
    int FollowersCount,
    string Symbol,
    string Side,             // "LONG" | "SHORT"
    double EntryPrice,
    double CurrentPnlUsd,
    double CurrentReturnPct,
    double Lots,
    string Content,
    int Likes,
    int Views,
    long CreatedUnix,
    bool VerifiedPosition,
    bool LikedByMe = false,
    bool CanDelete = false);

public sealed record PaperAccountDto(
    string AccountMode,      // "SANDBOX" | "RANKED_100X" | "PRO_500X"
    int Leverage,
    double InitialCapital,
    double Balance,
    double Equity,
    double FloatingPnl,
    double UsedMargin,
    double FreeMargin,
    double MarginLevelPct,
    double TodayPnl,
    double TodayReturnPct,
    double CumulativeReturnPct,
    double MaxDrawdownPct,
    double WinRatePct,
    double ProfitFactor,
    double TotalCommissionPaid,
    double TotalSwapPaid,
    bool ZeroOvernightDefault,
    int OpenPositionsCount,
    int ClosedTradesCount,
    int RankPosition,
    int ArenaPoints,
    DateTimeOffset UpdatedAtUtc);

public sealed record PaperPositionDto(
    string PositionId,
    string Symbol,
    string Side,             // "LONG" | "SHORT"
    double Lots,
    double EntryPrice,
    double CurrentPrice,
    double StopLoss,
    double TakeProfit,
    double UsedMargin,
    double FloatingPnl,
    double ReturnOnMarginPct,
    double Commission,
    double Swap,
    bool ZeroOvernight,
    string PresetUsed,       // "P1" | "P2" | "P3" | "COPY"
    string SourceTag,        // "MANUAL" | "COPY:@Handle"
    long OpenTimeUnix,
    string Comment);

public sealed record PaperClosedTradeDto(
    string TradeId,
    string PositionId,
    string Symbol,
    string Side,
    double Lots,
    double EntryPrice,
    double ExitPrice,
    double StopLoss,
    double TakeProfit,
    double GrossPnl,
    double Commission,
    double Swap,
    double NetPnl,
    double ReturnPct,
    double HoldMinutes,
    string ExitReason,       // "MANUAL" | "PARTIAL" | "TP" | "SL" | "ZERO_OVERNIGHT" | "STOP_OUT" | "COPY_EXIT"
    string SourceTag,
    long EntryTimeUnix,
    long ExitTimeUnix);

public sealed record PaperCopyTaskDto(
    string TaskId,
    string TargetTraderId,
    string TargetHandle,
    string TargetBadge,
    string SizingMode,       // "FIXED_LOT" | "RISK_PCT" | "PROPORTIONAL"
    double FixedLots,
    double MaxRiskUsd,
    string ExitMode,         // "MIRROR_AUTO" | "CUSTOM_TPSL" | "MANUAL"
    double? CustomTpPct,
    double? CustomSlPct,
    bool ForceZeroOvernight,
    bool Active,
    int CopiedTradesCount,
    double CopiedNetPnlUsd,
    DateTimeOffset CreatedAtUtc,
    int SkippedCount = 0,            // leader trades that could not be mirrored
    string? LastSkipReason = null,   // e.g. insufficient free margin
    long? LastSkipUnix = null);

public sealed record BattleTerminalResponseDto(
    CfdMarketTickerDto Market,
    string Timeframe,
    IReadOnlyList<OhlcBarDto> Bars,
    IReadOnlyList<SmartMoneyAvatarMarkerDto> AvatarMarkers,
    IReadOnlyList<ArenaActivityItemDto> RecentActivity,
    IReadOnlyList<SmartTraderProfileDto> TopTradersOnSymbol,
    IReadOnlyList<PaperPositionDto> UserOpenPositions,
    IReadOnlyList<PaperClosedTradeDto> UserClosedTrades,
    IReadOnlyList<CalloutPostDto> SymbolCallouts);

public sealed record PlacePaperOrderRequest(
    string Symbol,
    string Side,             // "LONG" | "SHORT"
    double Lots,
    double? StopLoss = null,
    double? TakeProfit = null,
    bool ZeroOvernight = true,
    string Preset = "P1",
    string? Comment = null);

public sealed record ClosePaperPositionRequest(
    double ClosePercent = 100.0,
    string Reason = "MANUAL");

public sealed record ModifyPaperPositionRequest(
    double? StopLoss,
    double? TakeProfit,
    bool? ZeroOvernight);

public sealed record SwitchAccountModeRequest(
    string AccountMode,      // "SANDBOX" | "RANKED_100X" | "PRO_500X"
    bool ResetBalance = false);

public sealed record CreateCopyTaskRequest(
    string TargetTraderId,
    string SizingMode = "FIXED_LOT",
    double FixedLots = 0.5,
    double MaxRiskUsd = 500,
    string ExitMode = "MIRROR_AUTO",
    double? CustomTpPct = null,
    double? CustomSlPct = null,
    bool ForceZeroOvernight = true);

public sealed record CreateCalloutRequest(
    string Symbol,
    string Side,
    string Content,
    string? PositionId = null);

public sealed record ArenaLiveTickDto(
    IReadOnlyList<CfdMarketTickerDto> Markets,
    PaperAccountDto PaperAccount,
    IReadOnlyList<PaperPositionDto> OpenPositions,
    ArenaActivityItemDto? LatestActivity,
    string? SurgeToastMessage,
    DateTimeOffset EmittedAtUtc);

// ================= PHASE 3: 5M FLASH PREDICT & WEEKEND BAR REPLAY DTOs =================

public sealed record FlashSettledRoundDto(
    long RoundNumber,
    string Symbol,
    double OpenPrice,
    double ClosePrice,
    string Outcome,          // "UP" | "DOWN" | "FLAT"
    long SettledUnix);

public sealed record FlashBetDto(
    string BetId,
    long RoundNumber,
    string Symbol,
    string Direction,        // "UP" | "DOWN"
    int StakePts,
    double StrikePrice,
    double LockedMultiplier,
    string Status,           // "OPEN" | "WON" | "LOST" | "PUSH"
    int PayoutPts,
    long PlacedUnix);

public sealed record FlashArenaStateDto(
    string Symbol,
    long CurrentRoundNumber,
    long RoundStartUnix,
    long RoundEndUnix,
    int SecondsRemaining,
    double StrikePrice,
    double CurrentPrice,
    double PriceDelta,
    double PriceDeltaPct,
    int UpPoolPts,
    int DownPoolPts,
    double UpMultiplier,
    double DownMultiplier,
    int ArenaPoints,
    int WinStreak,
    int TotalWins,
    int TotalBets,
    IReadOnlyList<FlashBetDto> ActiveBets,
    IReadOnlyList<FlashBetDto> RecentBets,
    IReadOnlyList<FlashSettledRoundDto> RecentRounds,
    DateTimeOffset UpdatedAtUtc);

public sealed record PlaceFlashBetRequest(
    string Symbol,
    string Direction,        // "UP" | "DOWN"
    int StakePts);

public sealed record BarReplayDatasetDto(
    string Symbol,
    string DisplayName,
    string Timeframe,
    double ContractSize,
    string ContractUnitLabel,
    double PipValuePerLotUsd,
    double SpreadPts,
    double TickSize,
    int Digits,
    IReadOnlyList<OhlcBarDto> Bars);
