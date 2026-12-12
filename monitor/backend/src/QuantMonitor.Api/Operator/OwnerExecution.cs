using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Operator;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record TicketClose(string Type, string RequestId, long Magic, string BindingId,
    string PositionTicket, double Lots, string Side, DateTimeOffset IssuedUtc);
internal sealed record ExecutionReply(string RequestId, string Status, string Reason)
{
    public string Type => "execution";
}

// No Manager/dealer order API. The last hop is an atomic write into a local
// terminal sandbox. Only the same EA that owns the ticket can act on it.
internal sealed class OwnerExecution(IOptions<MonitorOptions> options, LiveMt5ManagerDataSource manager,
    OwnerDeskReader reader, TimeProvider clock, ILogger<OwnerExecution> logger)
{
    private readonly OwnerDeskOptions _desk = options.Value.OwnerDesk;
    private readonly SemaphoreSlim _gate = new(1, 1);

    internal bool Enabled => _desk.CloseInboxes.Count > 0 && _desk.Group == @"GR\Test\STP_TEST"
        && _desk.Server == "GoldenRiverHolding-Trade" && _desk.Strategies.Count > 0
        && _desk.Strategies.All(b => _desk.CloseInboxes.ContainsKey(b.Fingerprint(_desk)));

    internal static bool Matches(TicketClose request, OwnerBinding b, OwnerDeskOptions desk, OwnerRow row,
        OwnerQuote? quote, DateTimeOffset now)
    {
        if (request.Type != "close" || !Guid.TryParseExact(request.RequestId, "D", out var id) ||
            id == Guid.Empty || request.RequestId != id.ToString("D") || request.BindingId != b.Fingerprint(desk) ||
            request.Magic != b.Magic || row.Login != b.Login || row.Magic != b.Magic || row.Symbol != b.Symbol ||
            row.Server != desk.Server || row.Group != desk.Group || row.StrategyId != b.StrategyId ||
            !row.BrokerVerified || !row.AccountVerified || !row.Online || row.State != "VERIFIED" ||
            row.ExecutionStatus is null or "ALGO_DISABLED" or "UNKNOWN" ||
            !ValidTime(request.IssuedUtc, now, 5) || !ValidTime(row.BrokerAsOfUtc, now, 10) ||
            !ValidTime(row.HeartbeatUtc, now, 30) ||
            quote is not { Fresh: true } || quote.Symbol != b.Symbol || quote.Magic != b.Magic ||
            !ValidTime(quote.TimeUtc, now, 5) ||
            row.AccountPositions.Count != 1 || row.Positions.Count != 1) return false;
        var p = row.Positions[0];
        return p == row.AccountPositions[0] && p.Login == b.Login && p.MagicNumber == (ulong)b.Magic &&
            p.Symbol == b.Symbol && p.PositionId != 0 && p.PositionTicket == request.PositionTicket &&
            p.Side == request.Side && p.Side is "LONG" or "SHORT" && p.Lots > 0 && p.Lots == request.Lots;
    }

    private static bool ValidTime(DateTimeOffset? value, DateTimeOffset now, double maxAge) =>
        value is { } t && t <= now.AddMilliseconds(500) && t >= now.AddSeconds(-maxAge);

    private static bool InboxReady(string path, string bindingId, DateTimeOffset now)
    {
        if (!Path.IsPathFullyQualified(path) || !Path.GetFullPath(path).EndsWith(
            @"\MQL5\Files\TradingX.Close", StringComparison.OrdinalIgnoreCase)) return false;
        var ready = Path.Combine(path, "ready");
        return File.Exists(ready) && ValidTime(File.GetLastWriteTimeUtc(ready), now, 12)
            && File.ReadAllText(ready, Encoding.ASCII) == bindingId;
    }

    internal async Task<(ExecutionReply Reply, Task<ExecutionReply>? Follow)> SubmitAsync(
        TicketClose command, string actor, CancellationToken ct)
    {
        var id = command.RequestId;
        (ExecutionReply, Task<ExecutionReply>?) Reject(string reason)
        {
            logger.LogWarning(new EventId(4144, "CloseRejected"),
                "Close rejected actor={Actor} magic={Magic} reason={Reason}", actor, command.Magic, reason);
            return (new(id, "REJECTED", reason), null);
        }
        if (!Enabled) return Reject("当前绑定不允许远程平仓。");
        if (!_gate.Wait(0)) return Reject("另一条指令正在核验，请先查账。");
        try
        {
            var b = _desk.Strategies.SingleOrDefault(x => x.Magic == command.Magic);
            if (b is null) return Reject("策略未登记。");
            var now = clock.GetUtcNow();
            var reading = await reader.ReadAsync(now, ct);
            var row = reading.Rows.Single(x => x.Magic == command.Magic);
            now = clock.GetUtcNow();
            var quote = manager.ReadOwnerQuotes(now).SingleOrDefault(x => x.Magic == command.Magic);
            var book = manager.OwnerBooks.GetValueOrDefault(b.Login);
            if (!Matches(command, b, _desk, row, quote, now) || book is null || !book.Complete ||
                !book.AccountSnapshotComplete || book.AsOfUtc != row.BrokerAsOfUtc ||
                !book.Positions.SequenceEqual(row.Positions))
                return Reject("账户、持仓或行情已变化，已拒绝平仓。");
            var path = _desk.CloseInboxes[b.Fingerprint(_desk)];
            if (!InboxReady(path, command.BindingId, now)) return Reject("专户 EA 未就绪。");
            ct.ThrowIfCancellationRequested();
            var ticket = row.Positions[0].PositionId;
            if (!Reserve(path, actor, command, b, now)) return Reject("该请求或持仓已处理，先核对柜台。");
            logger.LogInformation(new EventId(4145, "CloseRequested"),
                "Close submitted actor={Actor} id={Id} magic={Magic} ticket={Ticket}", actor, id, b.Magic, ticket);
            // Follow the broker book even if the requesting client disconnects.
            return (new(id, "PENDING", "已交给专户 EA，正在核对柜台成交。"),
                FollowAsync(id, b, ticket, book, path));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return Reject("本地执行通道不可用，请检查专户状态。");
        }
        finally { _gate.Release(); }
    }

    internal static bool Reserve(string path, string actor, TicketClose command, OwnerBinding b, DateTimeOffset now)
    {
        // Durable reservations are never released automatically, including after
        // an ambiguous terminal response, process failure or service restart.
        var request = Path.Combine(path, command.RequestId + ".json");
        var once = Path.Combine(path, command.PositionTicket + ".reserved");
        var pending = Path.Combine(path, "pending");
        if (File.Exists(request) || File.Exists(once) || File.Exists(pending)) return false;
        using (var audit = new FileStream(request, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(audit, new { actor, now, command, b.Login, b.Symbol });
            audit.Flush(true);
        }
        using (var marker = new FileStream(once, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            marker.Write(Encoding.ASCII.GetBytes(command.RequestId));
            marker.Flush(true);
        }
        var tmp = request + ".tmp";
        var expiry = Math.Min(command.IssuedUtc.ToUnixTimeSeconds() + 5, now.ToUnixTimeSeconds() + 5);
        var payload = FormattableString.Invariant($"CLOSE|{command.RequestId}|{command.BindingId}|{b.Login}|{b.Magic}|{b.Symbol}|{command.PositionTicket}|{command.Side}|{command.Lots:F8}|{expiry}");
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

    private async Task<ExecutionReply> FollowAsync(string id, OwnerBinding b, ulong ticket, BrokerBook before, string path)
    {
        var result = new ExecutionReply(id, "UNKNOWN", "尚无完整平仓回报，请核对柜台，勿重复提交。");
        for (int i = 0; i < 50; i++)
        {
            await Task.Delay(200);
            if (!Confirmed(before, manager.OwnerBooks.GetValueOrDefault(b.Login), ticket)) continue;
            result = new ExecutionReply(id, "CLOSED", "柜台已确认该票持仓全部平仓。");
            break;
        }
        logger.LogInformation(new EventId(4146, "CloseObserved"),
            "Close observation id={Id} magic={Magic} ticket={Ticket} state={State}", id, b.Magic, ticket, result.Status);
        try { File.WriteAllText(Path.Combine(path, id + ".result"), result.Status, Encoding.ASCII); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        return result;
    }
}
