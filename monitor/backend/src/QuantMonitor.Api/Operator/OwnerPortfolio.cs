using System.Security.Cryptography;
using System.Text.Json;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Library;
using QuantMonitor.Api.Analytics;

namespace QuantMonitor.Api.Operator;

public sealed class OwnerDeskOptions
{
    // Explicit per-binding private terminal directories. No implicit access from a market-data subscription.
    public Dictionary<string, string> CloseInboxes { get; set; } = [];
    public bool EnableMarketOpen { get; set; }
    public bool Enabled { get; set; }
    public string Server { get; set; } = "";
    public string Group { get; set; } = "";
    public string Currency { get; set; } = "USD";
    public DateTimeOffset HistoryFromUtc { get; set; }
    public List<OwnerBinding> Strategies { get; set; } = [];
    public List<PublishedStudyDto> Studies { get; set; } = [];
    public StudyCorrelationDto? Correlation { get; set; }
}

public sealed record OwnerBinding(long Magic, string StrategyId, string Name, ulong Login, string Symbol,
    string Timeframe, ulong FundingDealTicket, DateTimeOffset EffectiveFromUtc)
{
    // Only the exact original deployment may keep using its v1 note key. A changed binding
    // cannot inherit those notes, even if an operator accidentally leaves this setting in place.
    public string? LegacyReviewFingerprint { get; init; }

    public string Fingerprint(OwnerDeskOptions desk) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            desk.Server, desk.Group, desk.Currency, Login, Magic, StrategyId, Symbol, Timeframe,
            FundingDealTicket, EffectiveFromUtc.UtcTicks
        })));

    public string ReviewKey(OwnerDeskOptions desk)
    {
        var id = Fingerprint(desk);
        return id == LegacyReviewFingerprint
            ? $"{desk.Server}/{Login}/{Magic}/{StrategyId}/{EffectiveFromUtc.ToUnixTimeSeconds()}" : id;
    }
}

public sealed record ReviewNote(string Note, DateOnly? NextReviewDate, int Version, DateTimeOffset? UpdatedUtc)
{
    public string? BindingId { get; init; }
    public static readonly ReviewNote Empty = new("", null, 0, null);
}

internal sealed record BrokerBook(ulong Login, string Server, string Group, string Currency, DateTimeOffset AsOfUtc,
    bool Complete, double Balance, double Equity, IReadOnlyList<MqDealDto> Deals, IReadOnlyList<OpenPositionDto> Positions, bool AccountSnapshotComplete = true);

internal sealed record EaDrawdown(double PeakEquity, double CurrentPct, double MaxPct);
internal sealed record SampledDrawdown(double PeakEquity, double? CurrentPct, double? MaxPct, long Samples,
    DateTimeOffset SinceUtc, DateTimeOffset AsOfUtc, double LongestGapSeconds);
internal sealed record OwnerReading(IReadOnlyList<OwnerRow> Rows, SampledDrawdown? Drawdown);

internal sealed record OwnerRow(long Magic, string StrategyId, string Name, string Symbol, string Timeframe, ulong Login,
    string Group, string Server, string Currency, string State, string Reason, bool Online, DateTimeOffset? HeartbeatUtc,
    DateTimeOffset? BrokerAsOfUtc, string? ExecutionStatus, bool? Halted, bool? DayBlocked, bool? QuotesFresh,
    ReviewNote Review)
{
    public bool BrokerVerified { get; init; }
    public bool AccountVerified { get; init; }
    public double? AccountBalance { get; init; }
    public double? AccountEquity { get; init; }
    public IReadOnlyList<OpenPositionDto> AccountPositions { get; init; } = [];
    public double? Balance { get; init; }
    public double? Equity { get; init; }
    public double? RealizedPnl { get; init; }
    public double? Rolling30DayRealizedPnl { get; init; }
    public DateTimeOffset? Rolling30DayFromUtc { get; init; }
    public DateTimeOffset? Rolling30DayToUtc { get; init; }
    public double? FloatingPnl { get; init; }
    public double? TotalPnl { get; init; }
    public double? ReturnPct { get; init; }
    public SampledDrawdown? Drawdown { get; init; }
    public EaDrawdown? EaDrawdown { get; init; }
    public double? Commission { get; init; }
    public double? Swap { get; init; }
    public double? RealizedSwap { get; init; }
    public double? OpenSwap { get; init; }
    public double? Fee { get; init; }
    public double? NetFunding { get; init; }
    public double? NetFundingAfterBinding { get; init; }
    public double? OpeningBalance { get; init; }
    public int? ClosedTrades { get; init; }
    public IReadOnlyList<OpenPositionDto> Positions { get; init; } = [];
    public IReadOnlyList<MqTradeRoundTripDto> RecentTrades { get; init; } = [];
}

internal static class OwnerPortfolio
{
    internal static OwnerRow Evaluate(OwnerDeskOptions desk, OwnerBinding b, TxStrategyFile? ea, BrokerBook? book,
        DateTimeOffset now, ReviewNote review)
    {
        var heartbeat = DateTimeOffset.TryParse(ea?.UpdatedUtc, System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.AssumeUniversal, out var stamp) ? stamp : (DateTimeOffset?)null;
        var online = heartbeat is { } t && t >= now.AddSeconds(-120) && t <= now.AddSeconds(10);
        var row = new OwnerRow(b.Magic, b.StrategyId, b.Name, b.Symbol, b.Timeframe, b.Login, desk.Group, desk.Server,
            desk.Currency, "AWAITING_LIVE", "等待本账户的生产 EA 心跳", online, heartbeat, book?.AsOfUtc,
            null, null, null, null, review with { BindingId = b.Fingerprint(desk) });
        bool freshBook = book is not null && book.AccountSnapshotComplete && book.AsOfUtc >= now.AddSeconds(-90) && book.AsOfUtc <= now.AddSeconds(10);
        bool rightAccount = book is not null && book.Login == b.Login && book.Group == desk.Group &&
            book.Server == desk.Server && book.Currency == desk.Currency;
        if (freshBook && rightAccount && book!.Positions.All(p => p.Login == b.Login) &&
            book.Positions.DistinctBy(p => p.PositionId).Count() == book.Positions.Count &&
            double.IsFinite(book.Balance) && double.IsFinite(book.Equity))
            row = row with { AccountVerified = true, AccountBalance = book.Balance, AccountEquity = book.Equity, AccountPositions = book.Positions };
        if (ea is null || heartbeat is null || heartbeat < b.EffectiveFromUtc) return row with { Online = false };
        if (ea.Magic != b.Magic || ea.Login != (long)b.Login || ea.Server != desk.Server || ea.StrategyId != b.StrategyId ||
            ea.Symbol != b.Symbol || ea.Timeframe != b.Timeframe)
            return row with { State = "IDENTITY_MISMATCH", Reason = "EA 心跳与登记的账户、服务器或策略配置不符", Online = false };
        if (ea.RunMode != "LIVE" || ea.AccountMode != "REAL" || ea.RealAccountUnlocked != true) return row;
        row = row with
        {
            ExecutionStatus = online ? ExecutionStatus(ea) : "STALE_HEARTBEAT",
            Halted = online ? ea.Halted : null,
            DayBlocked = online ? ea.DayBlocked : null,
            QuotesFresh = online ? ea.QuotesFresh : null
        };
        if (!freshBook || book is null || !book.Complete || book.AsOfUtc < b.EffectiveFromUtc)
            return row with { State = "BROKER_UNAVAILABLE", Reason = "等待完整、新鲜的柜台账户、成交和持仓快照" };
        if (!rightAccount)
            return row with { State = "IDENTITY_MISMATCH", Reason = "柜台账户组、币种或服务器与绑定不符" };
        OwnerRow Reject(string reason) => row with { State = "UNRECONCILED", Reason = reason };
        if (!row.AccountVerified || book.Deals.Any(d => d.TimeUnix > book.AsOfUtc.ToUnixTimeSeconds()) ||
            book.Deals.DistinctBy(d => d.Ticket).Count() != book.Deals.Count)
            return Reject("柜台数据包含快照之后的成交或重复的成交、持仓记录");
        var genesis = book.Deals.FirstOrDefault(d => d.Ticket == b.FundingDealTicket);
        var since = b.EffectiveFromUtc.ToUnixTimeSeconds();
        if (genesis is not { Side: "BALANCE", NetProfit: > 0 } || genesis.TimeUnix >= since ||
            book.Deals.Any(d => d.Login != b.Login || d.Side is not ("BALANCE" or "BUY" or "SELL")))
            return Reject("初始资金流水缺失或账本包含未归类的变动");
        if (!Agrees(book.Balance, book.Deals.Sum(d => d.NetProfit)))
            return Reject("柜台余额与资金及成交流水不一致");
        var period = book.Deals.Where(d => d.TimeUnix >= since).ToArray();
        var executions = period.Where(d => d.Side is "BUY" or "SELL").ToArray();
        var ownedPositions = executions.Where(d => d.MagicNumber == (ulong)b.Magic && d.EntryType is "IN" or "INOUT")
            .Select(d => d.PositionId).ToHashSet();
        if (executions.Any(d => d.Symbol != b.Symbol || (d.MagicNumber != (ulong)b.Magic &&
                !(d.MagicNumber == 0 && d.EntryType is ("OUT" or "OUT_BY") && ownedPositions.Contains(d.PositionId)))) ||
            book.Positions.Any(p => p.Login != b.Login || p.MagicNumber != (ulong)b.Magic || p.Symbol != b.Symbol ||
                !ownedPositions.Contains(p.PositionId)))
            return Reject("存在其他策略的成交或缺少对应入场的持仓");
        // A missed zero-P&L open/close can balance in cash. Reconcile signed volume for each position too.
        var openLots = book.Positions.ToDictionary(p => p.PositionId, p => p.Side == "LONG" ? p.Lots : -p.Lots);
        foreach (var legs in executions.GroupBy(d => d.PositionId))
        {
            if (Math.Abs(legs.Sum(d => d.Side == "BUY" ? d.Lots : -d.Lots) - openLots.GetValueOrDefault(legs.Key)) > 0.000001)
                return Reject("柜台持仓量与逐笔成交流水不一致");
        }
        var floating = book.Positions.Sum(p => p.FloatingProfit + p.Swap);
        if (!Agrees(book.Equity, book.Balance + floating)) return Reject("柜台净值与余额及持仓估值不一致");
        var opening = book.Deals.Where(d => d.TimeUnix < since).Sum(d => d.NetProfit);
        if (opening <= 0) return Reject("绑定生效时的账户资金无法核实");
        var trades = TradeReconstructor.BuildRoundTrips(executions, opening);
        if (trades.Any(t => !t.CostBasisComplete)) return Reject("平仓缺少完整的开仓成本");
        var realized = executions.Sum(d => d.NetProfit);
        var total = realized + floating;
        var rollingFrom = book.AsOfUtc.AddDays(-30);
        if (rollingFrom < b.EffectiveFromUtc) rollingFrom = b.EffectiveFromUtc;
        var rollingNet = executions.Where(d => d.TimeUnix >= rollingFrom.ToUnixTimeSeconds() &&
            d.TimeUnix <= book.AsOfUtc.ToUnixTimeSeconds()).Sum(d => d.NetProfit);
        double realizedSwap = Money(executions.Sum(d => d.Swap)), openSwap = Money(book.Positions.Sum(p => p.Swap));
        return row with
        {
            State = online ? "VERIFIED" : "STALE_HEARTBEAT",
            Reason = online ? "已核对 MT5 Manager 资金、成交与持仓" : "EA 心跳已过期，柜台账本已核对",
            BrokerVerified = true,
            EaDrawdown = online && heartbeat >= b.EffectiveFromUtc && ea.PeakEquity is > 0 and double peak &&
                double.IsFinite(peak) && ea.HasDrawdown && ea.HasMaxDrawdown && ea.DrawdownPct >= 0 &&
                ea.MaxDrawdownPct >= ea.DrawdownPct && double.IsFinite(ea.MaxDrawdownPct)
                ? new(peak, ea.DrawdownPct, ea.MaxDrawdownPct) : null,
            Balance = book.Balance,
            Rolling30DayFromUtc = rollingFrom,
            Rolling30DayToUtc = book.AsOfUtc,
            Rolling30DayRealizedPnl = Money(rollingNet),
            Equity = book.Equity,
            RealizedPnl = Money(realized),
            FloatingPnl = Money(floating),
            TotalPnl = Money(total),
            ReturnPct = period.Any(d => d.Side == "BALANCE" && d.NetProfit != 0) ? null : Percent(total, opening),
            OpeningBalance = Money(opening),
            NetFunding = Money(book.Deals.Where(d => d.Side == "BALANCE").Sum(d => d.NetProfit)),
            NetFundingAfterBinding = Money(period.Where(d => d.Side == "BALANCE").Sum(d => d.NetProfit)),
            Commission = Money(executions.Sum(d => d.Commission)),
            Swap = Money(realizedSwap + openSwap),
            RealizedSwap = realizedSwap,
            OpenSwap = openSwap,
            Fee = Money(executions.Sum(d => d.Fee)),
            ClosedTrades = trades.Count,
            Positions = book.Positions,
            RecentTrades = trades.OrderByDescending(t => t.ExitTimeUnix).ThenByDescending(t => t.ExitDealTicket).Take(100).ToArray()
        };
    }

    internal static object Aggregate(IReadOnlyList<OwnerRow> rows, string currency, DateTimeOffset now,
        SampledDrawdown? drawdown = null)
    {
        int verified = rows.Count(r => r.BrokerVerified);
        var synchronized = rows.Count > 0 && rows[0].BrokerAsOfUtc.HasValue && rows.All(r => r.BrokerAsOfUtc == rows[0].BrokerAsOfUtc)
            && rows.DistinctBy(r => r.Login).Count() == rows.Count;
        var complete = synchronized && verified == rows.Count;
        double? Sum(Func<OwnerRow, double?> value) => complete ? Money(rows.Sum(r => value(r)!.Value)) : null;
        var accountsComplete = synchronized && rows.All(r => r.AccountVerified);
        return new
        {
            asOfUtc = now,
            brokerAsOfUtc = accountsComplete ? rows[0].BrokerAsOfUtc : null,
            currency,
            complete,
            accountsComplete,
            verifiedCount = verified,
            totalCount = rows.Count,
            balance = accountsComplete ? Money(rows.Sum(r => r.AccountBalance!.Value)) : (double?)null,
            equity = accountsComplete ? Money(rows.Sum(r => r.AccountEquity!.Value)) : (double?)null,
            realizedPnl = Sum(r => r.RealizedPnl),
            floatingPnl = Sum(r => r.FloatingPnl),
            totalPnl = Sum(r => r.TotalPnl),
            drawdown = complete ? drawdown : null,
            returnPct = complete && rows.All(r => r.ReturnPct.HasValue) ? Percent(rows.Sum(r => r.TotalPnl!.Value), rows.Sum(r => r.OpeningBalance!.Value)) : (double?)null,
            strategies = rows
        };
    }

    private static bool Agrees(double a, double b) => double.IsFinite(a) && double.IsFinite(b) && Math.Abs(a - b) < 0.011;
    private static double Money(double v) => Math.Round(v, 2, MidpointRounding.AwayFromZero);
    private static double Percent(double net, double capital) => Math.Round(100 * net / capital, 4);
    private static string ExecutionStatus(TxStrategyFile ea) => ea.Halted ? "HALTED" : ea.DayBlocked == true ? "DAY_BLOCKED" :
        ea.EaAlgoAllowed != true || ea.TerminalAlgoAllowed != true ? "ALGO_DISABLED" : ea.EntryWindowOpen == false ?
        "OUTSIDE_WINDOW" : ea.QuotesFresh != true ? "STALE_QUOTES" : ea.EntryWindowOpen == true && ea.DayBlocked == false ? "ACTIVE" : "UNKNOWN";
}
