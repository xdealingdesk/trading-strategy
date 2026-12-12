using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Operator;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class OwnerExecutionTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-12-12T09:30:10Z");
    private static readonly OwnerBinding Binding = new(11, "alpha", "Alpha", 123, "ABC.", "H1", 1, Now.AddDays(-1));
    private static readonly OwnerDeskOptions Desk = new() { Server = "Broker", Group = "Test", Strategies = [Binding] };
    private static readonly OwnerQuote Quote = new(11, "ABC.", 100, 101, Now, true);
    private static readonly OpenPositionDto Ticket = new(ulong.MaxValue, 123, 11, "ABC.", "LONG", 0.25, 100, 101, 90, 120, 1, 0, 1, "");
    private static readonly TicketClose Request = new("close", Guid.NewGuid().ToString("D"), 11,
        Binding.Fingerprint(Desk), Ticket.PositionTicket, 0.25, "LONG", Now);
    private static readonly OwnerRow Row = new(11, "alpha", "Alpha", "ABC.", "H1", 123, "Test", "Broker", "USD",
        "VERIFIED", "", true, Now, Now, "ACTIVE", false, false, true, ReviewNote.Empty)
    {
        AccountVerified = true, BrokerVerified = true, Positions = [Ticket], AccountPositions = [Ticket]
    };

    [Fact]
    public void RefusesForeignStaleOrAlteredClose()
    {
        bool Accept(TicketClose c, OwnerRow row, OwnerQuote? q) => OwnerExecution.Matches(c, Binding, Desk, row, q, Now);
        Assert.True(Accept(Request, Row, Quote));
        foreach (var c in new[] {
            Request with { Type = "buy" }, Request with { BindingId = "changed" }, Request with { Magic = 12 },
            Request with { RequestId = "../escape" }, Request with { IssuedUtc = Now.AddSeconds(1) },
            Request with { IssuedUtc = Now.AddSeconds(-6) }, Request with { PositionTicket = "1" },
            Request with { Side = "SHORT" }, Request with { Lots = 0.2 } })
            Assert.False(Accept(c, Row, Quote));
        foreach (var row in new[] {
            Row with { AccountVerified = false }, Row with { ExecutionStatus = "ALGO_DISABLED" },
            Row with { BrokerVerified = false }, Row with { Online = false }, Row with { Login = 321 },
            Row with { Positions = [] }, Row with { AccountPositions = [Ticket, Ticket] },
            Row with { HeartbeatUtc = Now.AddSeconds(-31) }, Row with { BrokerAsOfUtc = Now.AddSeconds(-11) } })
            Assert.False(Accept(Request, row, Quote));
        Assert.False(Accept(Request, Row, null));
        Assert.False(Accept(Request, Row, Quote with { TimeUtc = Now.AddSeconds(-6) }));
        Assert.False(Accept(Request, Row, Quote with { Symbol = "ABC" }));
    }

    [Fact]
    public void DurableIdAndTicketReservationsSurviveInboxConsumption()
    {
        var root = Directory.CreateTempSubdirectory("tx-close-test-");
        try
        {
            Assert.True(OwnerExecution.Reserve(root.FullName, "user", Request, Binding, Now));
            var pending = Path.Combine(root.FullName, "pending");
            Assert.Equal($"CLOSE|{Request.RequestId}|{Request.BindingId}|123|11|ABC.|{ulong.MaxValue}|LONG|0.25000000|{Now.ToUnixTimeSeconds()+5}",
                File.ReadAllText(pending));
            File.Move(pending, pending + ".claimed");
            Assert.False(OwnerExecution.Reserve(root.FullName, "user", Request, Binding, Now));
            Assert.False(OwnerExecution.Reserve(root.FullName, "user", Request with { PositionTicket = "2" }, Binding, Now));
            Assert.False(OwnerExecution.Reserve(root.FullName, "user", Request with { RequestId = Guid.NewGuid().ToString("D") }, Binding, Now));
            Assert.False(File.Exists(pending));
        }
        finally { root.Delete(true); }
    }

    [Fact]
    public void OnlyNewMatchingFullExitAndFlatBookConfirmClosure()
    {
        var before = new BrokerBook(123, "Broker", "Test", "USD", Now, true, 10000, 10001, [], [Ticket]);
        var deal = new MqDealDto(45, 45, Ticket.PositionId, 123, 11, "ABC.", "SELL", "OUT",
            0.25, 101, 0, 0, 1, 0, 0, 0, 1, Now.ToUnixTimeSeconds(), "EXPERT", "");
        var after = before with { AsOfUtc = Now.AddSeconds(1), Positions = [], Deals = [deal] };
        Assert.True(OwnerExecution.Confirmed(before, after, Ticket.PositionId));
        foreach (var invalid in new[] {
            after with { Login = 124 }, after with { Complete = false }, after with { AsOfUtc = Now },
            after with { Positions = [Ticket] }, after with { Deals = [] },
            after with { Deals = [deal with { Lots = 0.20 }] }, after with { Deals = [deal with { Side = "BUY" }] } })
            Assert.False(OwnerExecution.Confirmed(before, invalid, Ticket.PositionId));
        Assert.False(OwnerExecution.Confirmed(before with { Deals = [deal] }, after, Ticket.PositionId));
    }
}
