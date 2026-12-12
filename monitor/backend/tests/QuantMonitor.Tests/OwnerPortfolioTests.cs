using Xunit;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Library;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Operator;
using QuantMonitor.Api.Storage;

namespace QuantMonitor.Tests;

public class OwnerPortfolioTests
{
    static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-12-12T10:00:00Z");
    static readonly OwnerBinding Binding = new(123, "alpha", "Alpha", 88, "XAUUSD.", "H1", 1, Now.AddHours(-1));
    static readonly OwnerDeskOptions Desk = new() { Enabled = true, Server = "Broker", Group = "Test", Currency = "USD", HistoryFromUtc = Now.AddDays(-3), Strategies = [Binding] };
    static TxStrategyFile Ea() => new()
    {
        Magic = 123,
        Login = 88,
        Symbol = "XAUUSD.",
        Timeframe = "H1",
        Server = "Broker",
        StrategyId = "alpha",
        AccountMode = "REAL",
        RealAccountUnlocked = true,
        RunMode = "LIVE",
        UpdatedUtc = Now.ToString("O"),
        QuotesFresh = false,
        EntryWindowOpen = false,
        DayBlocked = false,
        TerminalAlgoAllowed = true,
        EaAlgoAllowed = true
    };
    static MqDealDto Deal(ulong ticket, string side, string entry, double pnl, double commission = 0, double swap = 0, double fee = 0)
        => new(ticket, ticket, 77, 88, 123, "XAUUSD.", side, entry, 1, 100, 0, 0, pnl, commission, swap, fee, pnl + commission + swap + fee,
            Now.AddMinutes(ticket == 1 ? -120 : -20 + (int)ticket).ToUnixTimeSeconds(), "EXPERT", "");
    static BrokerBook Book() => new(88, "Broker", "Test", "USD", Now, true, 10000, 10000, [Deal(1, "BALANCE", "", 10000)], []);
    static OwnerRow Build(BrokerBook? b, TxStrategyFile? ea) => OwnerPortfolio.Evaluate(Desk, Binding, ea, b, Now, ReviewNote.Empty);

    [Fact]
    public void EmptyFundedAccountIsVerifiedAndZeroWhileMarketsAreClosed()
    {
        var result = Build(Book(), Ea());
        Assert.Equal("VERIFIED", result.State); Assert.Equal(10000d, result.Equity); Assert.Equal(0d, result.TotalPnl);
        Assert.Equal("OUTSIDE_WINDOW", result.ExecutionStatus); Assert.Equal(0, result.ClosedTrades);
    }

    [Fact]
    public void ProfitAndCostsComeOnlyFromBrokerAndDepositsDoNotCount()
    {
        var ea = Ea(); ea.RealizedPnl = 99999;
        var book = Book() with
        {
            Balance = 11091,
            Equity = 11091,
            Deals = [Deal(1,"BALANCE","",10000),Deal(2,"BUY","IN",0,-3,0,-1),
            Deal(3,"SELL","OUT",100,-2,-3) with {MagicNumber=0},Deal(4,"BALANCE","",1000)]
        };
        var result = Build(book, ea);
        Assert.Equal(91d, result.Rolling30DayRealizedPnl); Assert.Equal(Binding.EffectiveFromUtc, result.Rolling30DayFromUtc);
        Assert.Equal(91d, result.TotalPnl); Assert.Equal(-5d, result.Commission); Assert.Equal(-3d, result.Swap);
        Assert.Equal(-1d, result.Fee); Assert.Equal(11000d, result.NetFunding); Assert.Null(result.ReturnPct); Assert.Single(result.RecentTrades);
    }

    [Fact]
    public void RollingWindowIncludesAllDealsAndExcludesOlderThanThirtyDays()
    {
        var since = Now.AddDays(-50);
        var funding = Deal(1, "BALANCE", "", 10000) with { TimeUnix = since.AddDays(-1).ToUnixTimeSeconds() };
        var deals = new List<MqDealDto> { funding };
        for (int i = 0; i < 101; i++)
        {
            var day = Now.AddDays(i == 0 ? -40 : -2).ToUnixTimeSeconds();
            deals.Add(Deal((ulong)(i * 2 + 2), "BUY", "IN", 0) with { TimeUnix = day, PositionId = (ulong)(100 + i) });
            deals.Add(Deal((ulong)(i * 2 + 3), "SELL", "OUT", 1) with { TimeUnix = day + 1, PositionId = (ulong)(100 + i) });
        }
        var result = OwnerPortfolio.Evaluate(Desk, Binding with { EffectiveFromUtc = since }, Ea(),
            Book() with { Balance = 10101, Equity = 10101, Deals = deals }, Now, ReviewNote.Empty);
        Assert.Equal(101d, result.RealizedPnl); Assert.Equal(100d, result.Rolling30DayRealizedPnl);
        Assert.Equal(Now.AddDays(-30), result.Rolling30DayFromUtc); Assert.Equal(Now, result.Rolling30DayToUtc);
        Assert.Equal(100, result.RecentTrades.Count);
    }

    [Fact]
    public void FloatingChargesAndOpenCommissionReconcile()
    {
        var position = new OpenPositionDto(77, 88, 123, "XAUUSD.", "LONG", 1, 100, 111, 0, 0, 11, -1, Now.ToUnixTimeSeconds(), "");
        var result = Build(Book() with { Balance = 9998, Equity = 10008, Deals = [Deal(1, "BALANCE", "", 10000), Deal(2, "BUY", "IN", 0, -2)], Positions = [position] }, Ea());
        Assert.Equal(8d, result.TotalPnl); Assert.Equal(10d, result.FloatingPnl); Assert.Equal(.08, result.ReturnPct);
    }

    [Fact]
    public void StaleExecutionKeepsReconciledBrokerExposureAndSeparatesOpenAndRealizedSwap()
    {
        var ea = Ea(); ea.UpdatedUtc = Now.AddMinutes(-5).ToString("O");
        var exposure = new OpenPositionDto(78, 88, 123, "XAUUSD.", "LONG", 1, 100, 160, 0, 0, 60, -3, Now.ToUnixTimeSeconds(), "");
        var book = Book() with
        {
            Balance = 10038,
            Equity = 10095,
            Deals = [Deal(1,"BALANCE","",10000),Deal(2,"BUY","IN",0),
            Deal(3,"SELL","OUT",40,swap:-2),Deal(4,"BUY","IN",0) with {PositionId=78}],
            Positions = [exposure]
        };
        var row = Build(book, ea);
        Assert.False(row.Online); Assert.True(row.BrokerVerified); Assert.Equal("STALE_HEARTBEAT", row.State);
        Assert.Equal(95d, row.TotalPnl); Assert.Equal(-5d, row.Swap); Assert.Equal(-2d, row.RealizedSwap); Assert.Equal(-3d, row.OpenSwap);
        ea.Login = 77; row = Build(book, ea);
        Assert.False(row.BrokerVerified); Assert.Null(row.TotalPnl); Assert.Equal(10095d, row.AccountEquity); Assert.Single(row.AccountPositions);
    }

    [Fact]
    public void StaleOrForeignOrBrokenInputsNeverProduceZeroFinancialMetrics()
    {
        var ea = Ea(); ea.Login++; Assert.Equal("IDENTITY_MISMATCH", Build(Book(), ea).State);
        ea = Ea(); ea.UpdatedUtc = Now.AddHours(-1).ToString("O"); Assert.Equal("STALE_HEARTBEAT", Build(Book(), ea).State);
        ea = Ea(); ea.RunMode = "SHADOW"; Assert.Null(Build(Book(), ea).Balance);
        foreach (var book in new[]{Book() with {AsOfUtc=Now.AddHours(-1)},Book() with {Complete=false},Book() with {Equity=11000},
            Book() with {Currency="GBP"},Book() with {Deals=[]},Book() with {Deals=[Deal(1,"BALANCE","",10000),Deal(2,"BUY","IN",0) with {MagicNumber=777}]}})
        {
            var result = Build(book, Ea()); Assert.NotEqual("VERIFIED", result.State); Assert.Null(result.RealizedPnl);
        }
    }

    [Fact]
    public void NonVerifiedBindingInvalidatesPortfolioTotals()
    {
        var a = Build(Book(), Ea()); var b = Build(null, null);
        using var obj = JsonDocument.Parse(JsonSerializer.Serialize(OwnerPortfolio.Aggregate([a, b], "USD", Now)));
        Assert.Equal(JsonValueKind.Null, obj.RootElement.GetProperty("equity").ValueKind);
        Assert.Equal(1, obj.RootElement.GetProperty("verifiedCount").GetInt32());
    }

    [Fact]
    public async Task NotesSurviveRestartAndConcurrentEditorsCannotOverwrite()
    {
        var path = Path.Combine(Path.GetTempPath(), $"owner-notes-{Guid.NewGuid():N}.db");
        var options = Options.Create(new MonitorOptions { SnapshotDbPath = path });
        try
        {
            var repo = new SnapshotRepository(options, NullLogger<SnapshotRepository>.Instance);
            var note = await repo.SaveOwnerReviewAsync("alice", "broker/88/123", "first", null, 0, Now, default);
            Assert.Equal(1, note!.Version);
            var attempts = await Task.WhenAll(new[] { "A", "B" }.Select(t => repo.SaveOwnerReviewAsync("alice", "broker/88/123", t, null, 1, Now, default)));
            Assert.Single(attempts, x => x != null); Assert.Null(await repo.SaveOwnerReviewAsync("alice", "broker/88/123", "stale", null, 0, Now, default));
            var reopened = new SnapshotRepository(options, NullLogger<SnapshotRepository>.Instance);
            Assert.Equal(2, (await reopened.ReadOwnerReviewsAsync("alice", default)).Single().Value.Version);
            Assert.Empty(await reopened.ReadOwnerReviewsAsync("bob", default));
        }
        finally { Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools(); foreach (var ext in new[] { "", "-wal", "-shm" }) File.Delete(path + ext); }
    }

    [Fact]
    public void OnlyExplicitOperatorIdentityHasProductionAccess()
    {
        var options = new MonitorOptions { OwnerDesk = Desk, AdminUserIds = ["named-owner"] };
        var externalAdmin = new QuantMonitor.Api.Security.SupabasePrincipal("unrelated", null, "authenticated", 0, "admin");
        Assert.False(QuantMonitor.Api.Security.TradingXAuthHandler.IsAdministrator(options, externalAdmin));
        Assert.True(QuantMonitor.Api.Security.TradingXAuthHandler.IsAdministrator(options, externalAdmin with { UserId = "named-owner", AppRole = null }));
    }

    [Fact]
    public async Task OperatorEndpointsEnforceAdminAndArchiveRemainsPublic()
    {
        var cfg = new Dictionary<string, string?>
        {
            ["Monitor:Mode"] = "Live",
            ["Monitor:OwnerDesk:Enabled"] = "true",
            ["Monitor:OwnerDesk:Server"] = "Broker",
            ["Monitor:OwnerDesk:Group"] = "Test",
            ["Monitor:OwnerDesk:HistoryFromUtc"] = "2026-12-01",
            ["Monitor:OwnerDesk:Strategies:0:Magic"] = "123",
            ["Monitor:OwnerDesk:Strategies:0:StrategyId"] = "alpha",
            ["Monitor:OwnerDesk:Strategies:0:Name"] = "Alpha",
            ["Monitor:OwnerDesk:Strategies:0:Login"] = "88",
            ["Monitor:OwnerDesk:Strategies:0:Symbol"] = "XAUUSD.",
            ["Monitor:OwnerDesk:Strategies:0:Timeframe"] = "H1",
            ["Monitor:OwnerDesk:Strategies:0:FundingDealTicket"] = "1",
            ["Monitor:OwnerDesk:Strategies:0:EffectiveFromUtc"] = "2026-12-12",
            ["Monitor:Auth:RequireApiKey"] = "true",
            ["Monitor:Auth:ApiKey"] = TestApp.ApiKey,
            ["Monitor:Auth:AllowPublicArenaRead"] = "true"
        };
        using var app = TestApp.Create(cfg, "Production");
        using var client = app.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/operator/portfolio")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/library/backtests")).StatusCode);
        // Fallback authentication can challenge unknown routes; verify their absence with an authenticated caller.
        client.DefaultRequestHeaders.Authorization = new("Bearer", TestApp.ApiKey);
        var response = await client.GetAsync("/api/operator/portfolio");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode); Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/library/strategies")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/arena/markets")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync("/api/arena/callouts", new { })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsJsonAsync("/api/operator/strategies/555/review", new { note = "x", version = 0 })).StatusCode);
    }
}
