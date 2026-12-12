using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Operator;

internal abstract record OwnerOrder(string Type, string RequestId, long Magic, string BindingId,
    double Lots, string Side, DateTimeOffset IssuedUtc);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record TicketClose(string Type, string RequestId, long Magic, string BindingId,
    string PositionTicket, double Lots, string Side, DateTimeOffset IssuedUtc)
    : OwnerOrder(Type, RequestId, Magic, BindingId, Lots, Side, IssuedUtc);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record MarketOpen(string Type, string RequestId, long Magic, string BindingId,
    double Lots, string Side, double Price, double StopLoss, double TakeProfit, DateTimeOffset IssuedUtc)
    : OwnerOrder(Type, RequestId, Magic, BindingId, Lots, Side, IssuedUtc);

internal sealed record ExecutionReply(string RequestId, string Status, string Reason)
{
    public string Type => "execution";
}

// The Manager adapter is read only. Only the bound EA may execute a request.
internal sealed class OwnerExecution(IOptions<MonitorOptions> options, LiveMt5ManagerDataSource manager,
    OwnerDeskReader reader, TimeProvider clock, ILogger<OwnerExecution> logger)
{
    private readonly OwnerDeskOptions _desk = options.Value.OwnerDesk;
    private readonly SemaphoreSlim _gate = new(1, 1);
    internal bool Enabled { get; } = Configured(options.Value.OwnerDesk);
    internal bool OpenEnabled => Enabled && _desk.EnableMarketOpen;

    internal static bool Configured(OwnerDeskOptions desk)
    {
        if (!desk.Enabled || desk.Group != @"GR\Test\STP_TEST" || desk.Server != "GoldenRiverHolding-Trade" ||
            desk.Currency != "USD" || desk.Strategies.Count != 3 || desk.CloseInboxes.Count != 3 ||
            desk.Strategies.Select(b => b.Login).Distinct().Count() != 3) return false;
        foreach (var b in desk.Strategies)
        {
            if (b.Timeframe != "H1" || DeviationPoints(b) == 0 ||
                !desk.CloseInboxes.TryGetValue(b.Fingerprint(desk), out var path) ||
                string.IsNullOrEmpty(path) || !Path.IsPathFullyQualified(path) ||
                !path.EndsWith($@"\{b.Login}\MQL5\Files\TradingX.Close", StringComparison.OrdinalIgnoreCase) ||
                !Path.GetFullPath(path).Equals(path, StringComparison.OrdinalIgnoreCase)) return false;
        }
        return true;
    }

    private static int DeviationPoints(OwnerBinding b) => (b.Login, b.Magic, b.Symbol, b.StrategyId) switch
    {
        (988812497, 20263230, "XAUUSD.", "tx-trend-pullback") => 10,
        (988812498, 20263418, "US30.", "tx-dow-morning") => 12,
        (988812499, 20263423, "NAS100.", "tx-monday-nas") => 8,
        _ => 0
    };

    internal static bool Matches(OwnerOrder request, OwnerBinding b, OwnerDeskOptions desk, OwnerRow row,
        OwnerQuote? quote, DateTimeOffset now)
    {
        if (!Guid.TryParseExact(request.RequestId, "D", out var id) || id == Guid.Empty ||
            request.RequestId != id.ToString("D") || request.BindingId != b.Fingerprint(desk) ||
            request.Magic != b.Magic || row.Login != b.Login || row.Magic != b.Magic || row.Symbol != b.Symbol ||
            row.Server != desk.Server || row.Group != desk.Group || row.StrategyId != b.StrategyId ||
            row.Timeframe != b.Timeframe || row.Currency != desk.Currency ||
            !row.BrokerVerified || !row.AccountVerified || !row.Online || row.State != "VERIFIED" ||
            row.ExecutionStatus is null or "ALGO_DISABLED" or "UNKNOWN" ||
            request.Side is not ("LONG" or "SHORT") || !Positive(request.Lots, 8) ||
            !ValidTime(request.IssuedUtc, now, 5) || !ValidTime(row.BrokerAsOfUtc, now, 10) ||
            !ValidTime(row.HeartbeatUtc, now, 30) ||
            quote is not { Fresh: true } || quote.Symbol != b.Symbol || quote.Magic != b.Magic ||
            !ValidTime(quote.TimeUtc, now, 5) || !(quote.Bid > 0 && quote.Ask >= quote.Bid && double.IsFinite(quote.Ask)))
            return false;
        if (request is MarketOpen { Type: "open" } entry)
        {
            if (row.ExecutionStatus != "ACTIVE" || row.Halted != false || row.DayBlocked != false ||
                row.QuotesFresh != true || row.AccountPositions.Count != 0 || row.Positions.Count != 0 ||
                quote.Digits is not (>= 0 and <= 8) || DeviationPoints(b) == 0) return false;
            var digits = quote.Digits.Value;
            if (!Positive(entry.Price, digits) || !Positive(entry.StopLoss, digits) ||
                !Positive(entry.TakeProfit, digits)) return false;
            bool buy = entry.Side == "LONG";
            var market = buy ? quote.Ask : quote.Bid;
            if (Math.Abs(market - entry.Price) * Math.Pow(10, digits) > DeviationPoints(b) + 1e-7) return false;
            var worst = buy ? Math.Max(entry.Price, market) : Math.Min(entry.Price, market);
            return buy
                ? entry.StopLoss < quote.Bid && entry.TakeProfit - worst > worst - entry.StopLoss
                : entry.StopLoss > quote.Ask && worst - entry.TakeProfit > entry.StopLoss - worst;
        }
        if (request is not TicketClose { Type: "close" } close ||
            row.AccountPositions.Count != 1 || row.Positions.Count != 1) return false;
        var p = row.Positions[0];
        return p == row.AccountPositions[0] && p.Login == b.Login && p.MagicNumber == (ulong)b.Magic &&
            p.Symbol == b.Symbol && p.PositionId != 0 && p.PositionTicket == close.PositionTicket &&
            p.Side == close.Side && p.Lots == close.Lots;
    }

    private static bool Positive(double value, int digits) =>
        value > 0 && value < 1e12 && Math.Round(value, digits) == value;
    private static bool ValidTime(DateTimeOffset? value, DateTimeOffset now, double maxAge) =>
        value is { } t && t <= now.AddMilliseconds(500) && t >= now.AddSeconds(-maxAge);

    internal static bool InboxReady(string path, string bindingId, bool opening, DateTimeOffset now)
    {
        var ready = Path.Combine(path, opening ? "open.ready" : "ready");
        return File.Exists(ready) && ValidTime(File.GetLastWriteTimeUtc(ready), now, 12)
            && File.ReadAllText(ready, Encoding.ASCII) == bindingId;
    }

    internal (bool Open, bool Close) Readiness(OwnerRow row, DateTimeOffset now)
    {
        if (!Enabled || row.Review.BindingId is not { } id ||
            !_desk.CloseInboxes.TryGetValue(id, out var path)) return (false, false);
        try
        {
            return (OpenEnabled && InboxReady(path, id, true, now) && !File.Exists(Path.Combine(path, "open.reserved")),
                    InboxReady(path, id, false, now));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return (false, false); }
    }

    internal async Task<(ExecutionReply Reply, Task<ExecutionReply>? Follow)> SubmitAsync(
        OwnerOrder command, string actor, CancellationToken ct)
    {
        var id = command.RequestId;
        var opening = command is MarketOpen;
        (ExecutionReply, Task<ExecutionReply>?) Reject(string reason)
        {
            logger.LogWarning(new EventId(4144, "OrderRejected"),
                "Rejected actor={Actor} id={Id} action={Action} magic={Magic} reason={Reason}", actor, id, command.Type, command.Magic, reason);
            return (new(id, "REJECTED", reason), null);
        }
        if (!Enabled || opening && !OpenEnabled) return Reject("当前绑定未开放此项交易权限。");
        if (!_gate.Wait(0)) return Reject("另一条指令正在核验，请先查账。");
        try
        {
            var b = _desk.Strategies.SingleOrDefault(x => x.Magic == command.Magic);
            if (b is null) return Reject("策略未登记。");
            var reading = await reader.ReadAsync(clock.GetUtcNow(), ct);
            var row = reading.Rows.Single(x => x.Magic == command.Magic);
            var now = clock.GetUtcNow();
            var quote = manager.ReadOwnerQuotes(now).SingleOrDefault(x => x.Magic == command.Magic);
            var book = manager.OwnerBooks.GetValueOrDefault(b.Login);
            if (!Matches(command, b, _desk, row, quote, now) || book is null || !book.Complete ||
                !book.AccountSnapshotComplete || book.AsOfUtc != row.BrokerAsOfUtc ||
                !book.Positions.SequenceEqual(row.Positions))
                return Reject("账户、持仓、报价、交易时段或指令参数未通过核验。");
            var path = _desk.CloseInboxes[b.Fingerprint(_desk)];
            if (!InboxReady(path, command.BindingId, opening, now)) return Reject("专户 EA 未就绪。");
            ct.ThrowIfCancellationRequested();
            if (!Reserve(path, actor, command, b, now)) return Reject("存在相同请求或未核清指令，先核对柜台。");
            logger.LogInformation(new EventId(4145, "OrderRequested"),
                "Submitted actor={Actor} id={Id} action={Action} magic={Magic}", actor, id, command.Type, b.Magic);
            // Broker observation outlives the requesting WSS connection.
            return (new(id, "PENDING", "已交给专户 EA，正在核对柜台成交。"),
                FollowAsync(command, b, book, path));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return Reject("本地执行通道不可用，请检查专户状态。");
        }
        finally { _gate.Release(); }
    }

    private static string Marker(OwnerOrder command) =>
        command is TicketClose close ? close.PositionTicket + ".reserved" : "open.reserved";

    internal static bool Reserve(string path, string actor, OwnerOrder command, OwnerBinding b, DateTimeOffset now)
    {
        var request = Path.Combine(path, command.RequestId + ".json");
        var once = Path.Combine(path, Marker(command));
        var pending = Path.Combine(path, "pending");
        if (File.Exists(request) || File.Exists(once) || File.Exists(pending)) return false;
        using (var audit = new FileStream(request, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(audit, new { actor, now, command = (object)command, b.Login, b.Symbol });
            audit.Flush(true);
        }
        using (var marker = new FileStream(once, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            marker.Write(Encoding.ASCII.GetBytes(command.RequestId));
            marker.Flush(true);
        }
        var tmp = request + ".tmp";
        var expiry = Math.Min(command.IssuedUtc.ToUnixTimeSeconds() + 5, now.ToUnixTimeSeconds() + 5);
        var payload = command switch
        {
            MarketOpen o => FormattableString.Invariant($"OPEN|{o.RequestId}|{o.BindingId}|{b.Login}|{b.Magic}|{b.Symbol}|{o.Side}|{o.Lots:F8}|{o.Price:F8}|{o.StopLoss:F8}|{o.TakeProfit:F8}|{expiry}"),
            TicketClose c => FormattableString.Invariant($"CLOSE|{c.RequestId}|{c.BindingId}|{b.Login}|{b.Magic}|{b.Symbol}|{c.PositionTicket}|{c.Side}|{c.Lots:F8}|{expiry}"),
            _ => throw new ArgumentException("Unknown action")
        };
        File.WriteAllText(tmp, payload, Encoding.ASCII);
        File.Move(tmp, pending, overwrite: false);
        return true;
    }
    internal static bool Confirmed(BrokerBook before, BrokerBook? after, ulong ticket)
    {
        if (after is null || !after.Complete || !after.AccountSnapshotComplete || after.AsOfUtc <= before.AsOfUtc ||
            after.Login != before.Login || after.Server != before.Server || after.Group != before.Group ||
            after.Positions.Any(p => p.PositionId == ticket)) return false;
        var position = before.Positions.SingleOrDefault(p => p.PositionId == ticket);
        if (position is null) return false;
        var closed = after.Deals.Where(d => d.PositionId == ticket && d.Symbol == position.Symbol &&
            d.Login == position.Login && d.EntryType is "OUT" or "OUT_BY" &&
            d.Side == (position.Side == "LONG" ? "SELL" : "BUY") &&
            !before.Deals.Any(old => old.Ticket == d.Ticket)).Sum(d => d.Lots);
        return Math.Abs(closed - position.Lots) < 1e-8;
    }

    internal static bool ConfirmedOpen(BrokerBook before, BrokerBook? after, MarketOpen command, OwnerBinding b)
    {
        if (!before.Complete || !before.AccountSnapshotComplete || before.Positions.Count != 0 ||
            before.Login != b.Login || after is null || !after.Complete || !after.AccountSnapshotComplete ||
            after.AsOfUtc <= before.AsOfUtc || after.Login != b.Login || after.Server != before.Server ||
            after.Group != before.Group || after.Currency != before.Currency || after.Positions.Count != 1) return false;
        var p = after.Positions[0];
        if (p.Login != b.Login || p.PositionId == 0 || p.Symbol != b.Symbol || p.Side != command.Side ||
            p.MagicNumber != (ulong)b.Magic || p.Lots != command.Lots || p.StopLoss != command.StopLoss ||
            p.TakeProfit != command.TakeProfit) return false;
        var comment = "TXO-" + command.RequestId.Replace("-", "")[..20];
        var legs = after.Deals.Where(d => d.PositionId == p.PositionId && d.Symbol == b.Symbol &&
            d.Login == b.Login && d.EntryType == "IN" && d.MagicNumber == (ulong)b.Magic &&
            d.Side == (command.Side == "LONG" ? "BUY" : "SELL") && d.Comment == comment &&
            !before.Deals.Any(old => old.Ticket == d.Ticket)).ToArray();
        return legs.Length > 0 && legs.All(d => d.Lots > 0) &&
            legs.DistinctBy(d => d.Ticket).Count() == legs.Length &&
            Math.Abs(legs.Sum(d => d.Lots) - command.Lots) < 1e-8;
    }

    internal static string? Refusal(string path, string id)
    {
        var file = Path.Combine(path, id + ".refused");
        if (!File.Exists(file) || !File.Exists(Path.Combine(path, id + ".claimed"))) return null;
        var code = File.ReadAllText(file, Encoding.ASCII);
        if (code.Length is < 1 or > 48 || code.Any(c => !char.IsAsciiLetterUpper(c) && c != '_')) return null;
        var explanation = code switch
        {
            "SESSION" => "不在 EA 允许的交易时段",
            "RISK_BUDGET" => "超过单笔、日损或账户回撤预算",
            "VOLUME" => "手数超限或不符合步长",
            "MARGIN" => "可用保证金不足或无法核算",
            "BAR_COOLDOWN" => "本小时已执行或尝试过交易",
            "PRICE_OR_STOPS" or "TICK_SIZE" => "价格变化、点差或保护价不符合要求",
            "REWARD_RISK" => "扣除成本后盈亏比不足",
            "STOP_ATR" => "止损距离超过波动率限制",
            "ORDER_CHECK" => "MT5 订单预检未通过",
            _ => "请核对持仓、报价和 EA 日志"
        };
        return $"EA 已拒绝，{explanation}（{code}）。";
    }

    internal static void PersistResult(string path, OwnerOrder order, ExecutionReply result)
    {
        if (result.RequestId != order.RequestId) return;
        File.WriteAllText(Path.Combine(path, order.RequestId + ".result"), result.Status, Encoding.ASCII);
        // UNKNOWN always keeps the interlock. The immutable request journal remains after release.
        if (result.Status != "REJECTED" && !(order is MarketOpen && result.Status == "OPENED")) return;
        var marker = Path.Combine(path, Marker(order));
        if (File.ReadAllText(marker, Encoding.ASCII) != order.RequestId) return;
        if (result.Status == "REJECTED")
        {
            if (Refusal(path, order.RequestId) is null) return;
            // The EA rechecks the quote after taking the ticket guard. Archive it only on
            // a positive, pre-send refusal for this exact request. Never release on timeout.
            if (order is TicketClose close)
            {
                var consumed = Path.Combine(path, close.PositionTicket + ".consumed");
                if (File.Exists(consumed))
                {
                    if (File.ReadAllText(consumed, Encoding.ASCII) != order.RequestId) return;
                    File.Move(consumed, Path.Combine(path, order.RequestId + ".not-sent"), overwrite: false);
                }
            }
        }
        File.Move(marker, Path.Combine(path, order.RequestId + ".released"), overwrite: false);
    }

    private async Task<ExecutionReply> FollowAsync(OwnerOrder order, OwnerBinding b, BrokerBook before, string path)
    {
        var id = order.RequestId;
        var result = new ExecutionReply(id, "UNKNOWN", "尚无完整回报，先核对柜台持仓及成交，勿重复提交。");
        try
        {
            for (int i = 0; i < 50; i++)
            {
                await Task.Delay(200);
                if (Refusal(path, id) is { } reason)
                {
                    result = new(id, "REJECTED", reason);
                    break;
                }
                var latest = manager.OwnerBooks.GetValueOrDefault(b.Login);
                if (order is MarketOpen entry && ConfirmedOpen(before, latest, entry, b))
                {
                    result = new(id, "OPENED", "柜台已确认开仓成交、持仓手数和保护价。");
                    break;
                }
                if (order is TicketClose && Confirmed(before, latest, before.Positions.Single().PositionId))
                {
                    result = new(id, "CLOSED", "柜台已确认该票持仓全部平仓。");
                    break;
                }
            }
            PersistResult(path, order, result);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            logger.LogError(new EventId(4147, "OrderJournalError"), "Inspect order journal id={Id} magic={Magic}", id, b.Magic);
        }
        logger.LogInformation(new EventId(4146, "OrderObserved"),
            "Observed id={Id} action={Action} magic={Magic} state={State}", id, order.Type, b.Magic, result.Status);
        return result;
    }
}
