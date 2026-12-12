using System.Text.Json.Serialization;

namespace QuantMonitor.Api.Arena;

/// <summary>Per-user settings shared by all of the user's paper accounts.</summary>
public sealed class UserProfile
{
    public string UserKey { get; set; } = string.Empty;

    /// <summary>Public handle chosen by the user. Never derived from the e-mail address.</summary>
    public string? Handle { get; set; }

    /// <summary>Opt-in: show this user (handle + stats + fills) in traders, tape and as a copy target.</summary>
    public bool PublicProfile { get; set; }

    public string ActiveMode { get; set; } = string.Empty;
    public bool ZeroOvernightDefault { get; set; } = true;
    public int ArenaPoints { get; set; }
    public int FlashBets { get; set; }
    public int FlashWins { get; set; }
    public int FlashStreak { get; set; }
    public long CreatedAtUnix { get; set; }
}

/// <summary>One paper account: a user in one account mode.</summary>
public sealed class AccountState
{
    public string UserKey { get; set; } = string.Empty;
    public string Mode { get; set; } = string.Empty;
    public int Leverage { get; set; }
    public double InitialCapital { get; set; }
    public double Balance { get; set; }
    public double PeakEquity { get; set; }
    public double MaxDrawdownPct { get; set; }
    public int ClosedCount { get; set; }
    public int WinCount { get; set; }
    public double GrossProfit { get; set; }
    public double GrossLoss { get; set; }
    public double RealizedNet { get; set; }
    public double TotalCommission { get; set; }

    /// <summary>Signed sum of realised swap (negative = charged).</summary>
    public double TotalSwap { get; set; }

    public int LongTrades { get; set; }
    public double LongLots { get; set; }
    public int ShortTrades { get; set; }
    public double ShortLots { get; set; }
    public string DayKey { get; set; } = string.Empty;
    public double DayStartEquity { get; set; }
    public long CreatedAtUnix { get; set; }

    [JsonIgnore]
    public List<PositionState> Positions { get; } = [];
}

public sealed class PositionState
{
    public string PositionId { get; set; } = string.Empty;
    public string UserKey { get; set; } = string.Empty;
    public string Mode { get; set; } = string.Empty;
    public string Symbol { get; set; } = string.Empty;
    public bool IsLong { get; set; }
    public double Lots { get; set; }
    public double EntryPrice { get; set; }
    public double StopLoss { get; set; }
    public double TakeProfit { get; set; }

    /// <summary>Margin reserved at entry, in USD.</summary>
    public double MarginUsd { get; set; }

    /// <summary>Commission already charged for the open side (positive number).</summary>
    public double CommissionPaid { get; set; }

    /// <summary>Accrued swap, signed (negative = charged).</summary>
    public double Swap { get; set; }

    public bool ZeroOvernight { get; set; }

    /// <summary>
    /// Exit reason of a close the engine owes this position ("ZERO_OVERNIGHT" after the cutoff, "COPY_EXIT" after
    /// the leader closed). It is executed at the next tradable quote; null = nothing pending.
    /// </summary>
    public string? PendingCloseReason { get; set; }

    /// <summary>
    /// Lots this position is owed down to after the leader's partial closes (copy trading). Leader reductions compound
    /// on it; the tradable part is executed at the next tradable quote, and a part smaller than the minimum lot waits
    /// until later reductions add up to a tradable size. Null = no reduction owed.
    /// </summary>
    public double? PendingReduceToLots { get; set; }

    /// <summary>Exit reason recorded for the trades that execute <see cref="PendingReduceToLots"/>.</summary>
    public string? PendingReduceReason { get; set; }

    public string Preset { get; set; } = "P1";
    public string SourceTag { get; set; } = "MANUAL";
    public string Comment { get; set; } = string.Empty;
    public long OpenTimeUnix { get; set; }

    // Copy trading link (null for manual positions)
    public string? CopyTaskId { get; set; }
    public string? LeaderTraderId { get; set; }
    public string? LeaderPositionKey { get; set; }
    public bool MirrorLeaderExit { get; set; }

    public string Side => IsLong ? "LONG" : "SHORT";
}

public sealed class CopyTaskState
{
    public string TaskId { get; set; } = string.Empty;
    public string UserKey { get; set; } = string.Empty;
    public string TargetTraderId { get; set; } = string.Empty;
    public string SizingMode { get; set; } = "FIXED_LOT";
    public double FixedLots { get; set; }
    public double MaxRiskUsd { get; set; }
    public string ExitMode { get; set; } = "MIRROR_AUTO";
    public double? CustomTpPct { get; set; }
    public double? CustomSlPct { get; set; }
    public bool ForceZeroOvernight { get; set; }
    public bool Active { get; set; } = true;
    public int CopiedTradesCount { get; set; }
    public double CopiedNetPnlUsd { get; set; }
    public int SkippedCount { get; set; }
    public string? LastSkipReason { get; set; }
    public long? LastSkipUnix { get; set; }
    public long CreatedAtUnix { get; set; }
}

public sealed class CalloutState
{
    public string CalloutId { get; set; } = string.Empty;
    public string UserKey { get; set; } = string.Empty;
    public string Symbol { get; set; } = string.Empty;
    public bool IsLong { get; set; }
    public string Content { get; set; } = string.Empty;
    public string? PositionId { get; set; }

    /// <summary>The author really held the referenced position when posting.</summary>
    public bool Verified { get; set; }

    public double EntryPrice { get; set; }
    public double Lots { get; set; }
    public int Likes { get; set; }
    public int Views { get; set; }
    public long CreatedUnix { get; set; }
}

/// <summary>A real execution: a strategy deal or a paper fill. Source of tape, chart markers and market stats.</summary>
public sealed class FillRecord
{
    public string FillId { get; set; } = string.Empty;
    public long TimeUnix { get; set; }
    public string Symbol { get; set; } = string.Empty;

    /// <summary>Side of the position ("LONG" | "SHORT").</summary>
    public bool IsLong { get; set; }

    public bool IsClose { get; set; }
    public double Lots { get; set; }
    public double Price { get; set; }
    public double NotionalUsd { get; set; }
    public double SpreadCostUsd { get; set; }
    public double? RealizedPnlUsd { get; set; }

    /// <summary>"TP" | "SL" | "STOP_OUT" | "ZERO_OVERNIGHT" | "MANUAL" | ... (close fills).</summary>
    public string Reason { get; set; } = string.Empty;

    public string TraderId { get; set; } = string.Empty;

    /// <summary>Paper user that produced the fill (never sent to clients); null for strategy deals.</summary>
    public string? UserKey { get; set; }

    /// <summary>Strategy deals and fills of users with a public profile may be shown with the trader's identity.</summary>
    public bool Public { get; set; }

    /// <summary>True for a buy deal (open long / close short).</summary>
    [JsonIgnore]
    public bool IsBuyDeal => IsLong != IsClose;
}

/// <summary>Raised by the trading engine after every paper execution.</summary>
public sealed record PaperFillEvent(
    AccountState Account,
    PositionState Position,
    bool IsClose,
    bool FullyClosed,
    double Lots,
    double Price,
    double NotionalUsd,
    double SpreadCostUsd,
    double? NetPnlUsd,
    string Reason,
    long TimeUnix);
