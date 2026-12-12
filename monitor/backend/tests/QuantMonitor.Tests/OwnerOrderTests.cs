using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Operator;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class OwnerOrderTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-12-12T09:30:10Z");
    private static OwnerDeskOptions Desk() => new ConfigurationBuilder().SetBasePath(AppContext.BaseDirectory)
        .AddJsonFile("Fixtures/appsettings.Operator.json").Build()
        .GetRequiredSection("Monitor:OwnerDesk").Get<OwnerDeskOptions>()!;
    private static readonly OwnerDeskOptions Config = Desk();
    private static readonly OwnerBinding B = Config.Strategies.Single(b => b.Magic == 20263230);
    private static readonly MarketOpen Order = new("open", Guid.NewGuid().ToString("D"), B.Magic, B.Fingerprint(Config),
        0.02, "LONG", 3000.10, 2998.10, 3005.10, Now);
    private static readonly OwnerRow Row = new(B.Magic, B.StrategyId, B.Name, B.Symbol, B.Timeframe, B.Login, Config.Group,
        Config.Server, "USD", "VERIFIED", "", true, Now, Now, "ACTIVE", false, false, true, ReviewNote.Empty)
        { AccountVerified = true, BrokerVerified = true };
    private static readonly OwnerQuote Quote = new(B.Magic, B.Symbol, 3000, 3000.10, Now, true, 2);
    private static readonly OpenPositionDto Position = new(ulong.MaxValue, B.Login, (ulong)B.Magic, B.Symbol,
        Order.Side, Order.Lots, Order.Price, Quote.Bid, Order.StopLoss, Order.TakeProfit, 0, 0, Now.ToUnixTimeSeconds(), "");

    [Fact]
    public void ExactThreeDedicatedBindingsOnly()
    {
        var desk = Desk();
        Assert.True(desk.EnableMarketOpen);
        Assert.Equal(3, desk.CloseInboxes.Count);
        foreach (var b in desk.Strategies)
            Assert.EndsWith($@"\{b.Login}\MQL5\Files\TradingX.Close", desk.CloseInboxes[b.Fingerprint(desk)]);
        Assert.Equal(OperatingSystem.IsWindows(), OwnerExecution.Configured(desk));
        desk.Group = "Other";
        Assert.False(OwnerExecution.Configured(desk));
        desk = Desk();
        desk.CloseInboxes[B.Fingerprint(desk)] = desk.CloseInboxes[desk.Strategies.Last().Fingerprint(desk)];
        Assert.False(OwnerExecution.Configured(desk));
        desk = Desk();
        desk.Strategies.RemoveAt(0);
        Assert.False(OwnerExecution.Configured(desk));
    }

    [Fact]
    public void OpenRequiresUsableBookProtectivePricesAndMatchingSide()
    {
        bool Ok(MarketOpen o) => OwnerExecution.Matches(o, B, Config, Row, Quote, Now);
        Assert.True(Ok(Order));
        Assert.True(Ok(Order with { Side = "SHORT", Price = 3000, StopLoss = 3002, TakeProfit = 2995 }));
        foreach (var invalid in new[] {
            Order with { Magic = 23 }, Order with { Side = "SHORT" }, Order with { BindingId = new string('0', 64) },
            Order with { StopLoss = 3000 }, Order with { StopLoss = 0 }, Order with { Price = 3000.22 },
            Order with { TakeProfit = 3001 }, Order with { TakeProfit = 3005.103 }, Order with { Lots = 0.000000001 },
            Order with { Lots = double.NaN }, Order with { Price = double.PositiveInfinity },
            Order with { IssuedUtc = Now.AddSeconds(-6) }, Order with { Type = "close" } })
            Assert.False(Ok(invalid));
        foreach (var row in new[] {
            Row with { AccountPositions = [Position] }, Row with { Positions = [Position] }, Row with { QuotesFresh = null },
            Row with { ExecutionStatus = "OUTSIDE_WINDOW" }, Row with { DayBlocked = true }, Row with { Halted = true },
            Row with { State = "UNRECONCILED" }, Row with { BrokerAsOfUtc = Now.AddSeconds(-11) },
            Row with { HeartbeatUtc = Now.AddSeconds(-31) }, Row with { Online = false } })
            Assert.False(OwnerExecution.Matches(Order, B, Config, row, Quote, Now));
        Assert.False(OwnerExecution.Matches(Order, B, Config, Row, Quote with { Fresh = false }, Now));
    }

    [Fact]
    public void StrictWssMessagesAndNoTicketOrAccountOverride()
    {
        string json = JsonSerializer.Serialize(Order, JsonSerializerOptions.Web);
        OwnerOrder? Read(string msg) => OwnerStream.ParseCommand(Encoding.UTF8.GetBytes(msg));
        Assert.Equal(Order, Read(json));
        foreach (var extra in new[] { "\"positionTicket\":\"4\"", "\"login\":12", "\"Side\":\"LONG\"", "\"side\":\"LONG\"" })
            Assert.Null(Read("{" + extra + "," + json[1..]));
        Assert.Null(Read(json.Replace("\"open\"", "\"close\"")));
        Assert.Null(Read(json.Replace("\"lots\":0.02", "\"lots\":\"0.02\"")));
    }

    [Fact]
    public void OnlyMatchedProtectedFillsMayReportOpened()
    {
        var book = new BrokerBook(B.Login, Config.Server, Config.Group, "USD", Now, true, 10000, 10000, [], []);
        var leg = new MqDealDto(1, 2, Position.PositionId, B.Login, (ulong)B.Magic, B.Symbol, "BUY", "IN", Order.Lots,
            Order.Price, Order.StopLoss, Order.TakeProfit, 0, 0, 0, 0, 0, Now.ToUnixTimeSeconds(), "EXPERT",
            "TXO-" + Order.RequestId.Replace("-", "")[..20]);
        var after = book with { AsOfUtc = Now.AddSeconds(1), Positions = [Position], Deals = [leg] };
        Assert.True(OwnerExecution.ConfirmedOpen(book, after, Order, B));
        foreach (var invalid in new[] {
            after with { Positions = [] }, after with { AccountSnapshotComplete = false },
            after with { Positions = [Position with { StopLoss = 0 }] }, after with { Deals = [leg with { Comment = "auto" }] },
            after with { Deals = [leg with { Lots = 0.01 }] }, after with { Deals = [leg with { Side = "SELL" }] },
            after with { Positions = [Position with { MagicNumber = 1 }] }, after with { Deals = [leg with { PositionId = 2 }] } })
            Assert.False(OwnerExecution.ConfirmedOpen(book, invalid, Order, B));
        Assert.False(OwnerExecution.ConfirmedOpen(book with { Deals = [leg] }, after, Order, B));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void DurableLocksReleaseOnlyForTheMatchingPreSendRefusal(bool opening)
    {
        OwnerOrder order = opening ? Order : new TicketClose("close", Order.RequestId, B.Magic, Order.BindingId,
            Position.PositionTicket, Order.Lots, Order.Side, Now);
        var dir = Directory.CreateTempSubdirectory();
        var id = order.RequestId;
        string P(string file) => Path.Combine(dir.FullName, file);
        try
        {
            Assert.True(OwnerExecution.Reserve(dir.FullName, "owner", order, B, Now));
            string marker = P((opening ? "open" : Position.PositionTicket) + ".reserved");
            if (opening)
                Assert.Equal($"OPEN|{id}|{Order.BindingId}|{B.Login}|{B.Magic}|XAUUSD.|LONG|0.02000000|3000.10000000|2998.10000000|3005.10000000|{Now.ToUnixTimeSeconds()+5}",
                    File.ReadAllText(P("pending")));
            else File.WriteAllText(P(Position.PositionTicket + ".consumed"), id);
            File.Move(P("pending"), P(id + ".claimed"));
            OwnerExecution.PersistResult(dir.FullName, order, new(id, "UNKNOWN", ""));
            Assert.True(File.Exists(marker));
            Assert.False(OwnerExecution.Reserve(dir.FullName, "owner", order with { RequestId = Guid.NewGuid().ToString() }, B, Now));
            Assert.Null(OwnerExecution.Refusal(dir.FullName, id));
            File.WriteAllText(P(id + ".refused"), "PRICE_OR_STOPS");
            Assert.NotNull(OwnerExecution.Refusal(dir.FullName, id));
            OwnerExecution.PersistResult(dir.FullName, order, new(id, "REJECTED", ""));
            Assert.False(File.Exists(marker));
            Assert.False(File.Exists(P(Position.PositionTicket + ".consumed")));
            Assert.False(OwnerExecution.Reserve(dir.FullName, "owner", order, B, Now));
        }
        finally { dir.Delete(true); }
    }
}
