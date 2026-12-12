using Xunit;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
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
    private sealed class TempOperatorDb : IDisposable
    {
        public readonly string FileName = Path.Combine(Path.GetTempPath(), $"owner-api-{Guid.NewGuid():N}.db");
        public void Dispose()
        {
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            foreach (var ext in new[] { "", "-wal", "-shm" }) File.Delete(FileName + ext);
        }
    }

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
        Assert.Equal(0, result.NetFundingAfterBinding);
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
        Assert.Equal(1000, result.NetFundingAfterBinding);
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
        using var unsynced = JsonDocument.Parse(JsonSerializer.Serialize(OwnerPortfolio.Aggregate(
            [a, a with { Login = 99, BrokerAsOfUtc = Now.AddSeconds(-2) }], "USD", Now)));
        Assert.False(unsynced.RootElement.GetProperty("complete").GetBoolean());
        Assert.Equal(JsonValueKind.Null, unsynced.RootElement.GetProperty("equity").ValueKind);
        using var duplicate = JsonDocument.Parse(JsonSerializer.Serialize(OwnerPortfolio.Aggregate([a, a], "USD", Now)));
        Assert.False(duplicate.RootElement.GetProperty("accountsComplete").GetBoolean());
        using var fresh = JsonDocument.Parse(JsonSerializer.Serialize(OwnerPortfolio.Aggregate([a], "USD", Now.AddSeconds(20))));
        Assert.Equal(Now, fresh.RootElement.GetProperty("brokerAsOfUtc").GetDateTimeOffset());
    }

    [Fact]
    public void FutureDealsAndDuplicatePositionsAreNotAttributable()
    {
        var open = new OpenPositionDto(77, 88, 123, "XAUUSD.", "LONG", .5, 100, 100, 0, 0, 0, 0, Now.ToUnixTimeSeconds(), "");
        var book = Book() with { Deals = [Deal(1, "BALANCE", "", 10000), Deal(2, "BUY", "IN", 0)], Positions = [open, open] };
        Assert.Equal("UNRECONCILED", Build(book, Ea()).State);
        Assert.False(Build(book, Ea()).AccountVerified);
        Assert.Empty(Build(book, Ea()).AccountPositions);
        var future = Deal(3, "SELL", "OUT", -1000) with { TimeUnix = Now.AddSeconds(60).ToUnixTimeSeconds() };
        var stale = book with { Balance = 9000, Equity = 9000, Positions = [], Deals = [..book.Deals, future] };
        Assert.Equal("UNRECONCILED", Build(stale, Ea()).State);
    }

    [Fact]
    public void EaRiskIsSeparateFromBrokerAndNeedsFreshCompleteTelemetry()
    {
        var ea = Ea();
        ea.PeakEquity = 12500;
        Assert.Null(Build(Book(), ea).EaDrawdown);
        ea.DrawdownPct = 20;
        ea.MaxDrawdownPct = 23;
        var verified = Build(Book(), ea);
        Assert.Equal(new EaDrawdown(12500, 20, 23), verified.EaDrawdown);
        Assert.Null(verified.Drawdown);
        ea.UpdatedUtc = Now.AddMinutes(-3).ToString("O");
        Assert.Null(Build(Book(), ea).EaDrawdown);
        ea.UpdatedUtc = Now.ToString("O");
        ea.Login++;
        Assert.Null(Build(Book(), ea).EaDrawdown);
    }

    [Fact]
    public async Task DrawdownsAreCashFlowNeutralSynchronousPersistentAndScopedToTheBinding()
    {
        var path = Path.Combine(Path.GetTempPath(), $"owner-risk-{Guid.NewGuid():N}.db");
        var options = Options.Create(new MonitorOptions { SnapshotDbPath = path });
        var other = Binding with { Magic = 234, Login = 89, StrategyId = "beta", Symbol = "EURUSD." };
        var pair = new OwnerDeskOptions { Server = Desk.Server, Group = Desk.Group, Strategies = [Binding, other] };
        SnapshotRepository Open() => new(options, NullLogger<SnapshotRepository>.Instance);
        var repo = Open();
        var a = Build(Book(), Ea());
        var b = a with { Magic = 234, Login = 89, StrategyId = "beta", Symbol = "EURUSD." };
        try
        {
            var first = await repo.ObserveOwnerAsync(pair, [a, b], default);
            Assert.Equal(1, first.Drawdown!.Samples);
            Assert.Null(first.Drawdown.MaxPct);
            Assert.Null(first.Rows[0].Drawdown!.CurrentPct);
            var repeat = await repo.ObserveOwnerAsync(pair, [b, a], default);
            Assert.Equal(first.Drawdown, repeat.Drawdown);

            // A withdraws 3k, loses 1k, B earns 1k. Portfolio DD must remain zero.
            var loss = Build(Book() with { Balance = 6000, Equity = 6000,
                Deals = [Deal(1, "BALANCE", "", 10000), Deal(2, "BUY", "IN", 0),
                    Deal(3, "SELL", "OUT", -1000), Deal(4, "BALANCE", "", -3000)] }, Ea())
                with { BrokerAsOfUtc = Now.AddSeconds(15) };
            var gain = b with { BrokerAsOfUtc = loss.BrokerAsOfUtc, TotalPnl = 1000 };
            var early = await repo.ObserveOwnerAsync(pair, [loss, b with { BrokerVerified = false }], default);
            Assert.Null(early.Drawdown);
            var conflict = await repo.ObserveOwnerAsync(pair, [loss with { TotalPnl = -5000 }, gain], default);
            Assert.Null(conflict.Drawdown);
            Assert.Null(conflict.Rows[0].Drawdown);
            var offset = await repo.ObserveOwnerAsync(pair, [loss, gain], default);
            Assert.Equal(0, offset.Drawdown!.MaxPct);
            Assert.Equal(20000, offset.Drawdown.PeakEquity);
            Assert.Equal(10, offset.Rows[0].Drawdown!.CurrentPct);
            Assert.Null(offset.Rows[0].ReturnPct);

            var partial = await repo.ObserveOwnerAsync(pair, [loss, b with { BrokerVerified = false }], default);
            Assert.Null(partial.Drawdown);
            Assert.Null(partial.Rows[1].Drawdown);
            var stale = await repo.ObserveOwnerAsync(pair, [a, gain], default);
            Assert.Null(stale.Drawdown);
            Assert.Null(stale.Rows[0].Drawdown);
            repo = Open();
            var next = Now.AddSeconds(135);
            var recovered = await repo.ObserveOwnerAsync(pair, [a with { BrokerAsOfUtc = next },
                b with { BrokerAsOfUtc = next, TotalPnl = -500 }], default);
            Assert.Equal(3, recovered.Drawdown!.Samples);
            Assert.Equal(2.5, recovered.Drawdown.MaxPct);
            Assert.Equal(120, recovered.Drawdown.LongestGapSeconds);
            Assert.Equal(0, recovered.Rows[0].Drawdown!.CurrentPct);
            Assert.Equal(10, recovered.Rows[0].Drawdown!.MaxPct);
            Assert.Equal(Now, recovered.Rows[0].Drawdown!.SinceUtc);
            var solo = await repo.ObserveOwnerAsync(Desk, [a with { BrokerAsOfUtc = next.AddMinutes(1) }], default);
            Assert.Null(solo.Drawdown!.CurrentPct);
            Assert.Equal(10, solo.Rows[0].Drawdown!.MaxPct);
            var replacement = new OwnerDeskOptions { Server = Desk.Server, Group = Desk.Group,
                Strategies = [Binding with { EffectiveFromUtc = Now }] };
            var reset = await repo.ObserveOwnerAsync(replacement, [a with { BrokerAsOfUtc = next.AddMinutes(2) }], default);
            Assert.Null(reset.Rows[0].Drawdown!.MaxPct);
            Assert.Null(reset.Drawdown!.MaxPct);
        }
        finally { Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools(); foreach (var ext in new[] { "", "-wal", "-shm" }) File.Delete(path + ext); }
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
    public void DeploymentPreservesLegacyNotesAndPublishesAnExactStudyPerBinding()
    {
        var config = new ConfigurationBuilder().SetBasePath(AppContext.BaseDirectory)
            .AddJsonFile("Fixtures/appsettings.Operator.json").Build();
        var desk = config.GetRequiredSection("Monitor:OwnerDesk").Get<OwnerDeskOptions>()!;
        var opts = new MonitorOptions { Mode = "Live", OwnerDesk = desk };
        opts.Auth.RequireApiKey = true;
        opts.Auth.ApiKey = TestApp.ApiKey;
        Assert.Empty(MonitorStartupValidator.Validate(opts, new QuantMonitor.Api.Arena.ArenaOptions(), false));
        Assert.NotEmpty(desk.Strategies);
        Assert.Equal(desk.Strategies.Count, desk.Strategies.DistinctBy(b => b.Login).Count());
        Assert.Equal(desk.Strategies.Count, desk.Strategies.DistinctBy(b => b.Magic).Count());
        Assert.Equal(desk.Strategies.Count, desk.Strategies.DistinctBy(b => b.StrategyId).Count());
        foreach (var binding in desk.Strategies)
        {
            var study = Assert.Single(desk.Studies, s => s.Magic == binding.Magic);
            Assert.Equal(binding.Symbol.TrimEnd('.'), study.Symbol.TrimEnd('.'));
            Assert.Equal(binding.Timeframe, study.Timeframe);
            Assert.Equal(binding.StrategyId, study.Id);
            Assert.False(study.Benchmark);
            Assert.True(binding.EffectiveFromUtc > desk.HistoryFromUtc);
            Assert.True(binding.FundingDealTicket > 0);
        }
        var original = Assert.Single(desk.Strategies, b => b.LegacyReviewFingerprint is not null);
        Assert.Equal(original.LegacyReviewFingerprint, original.Fingerprint(desk));
        Assert.StartsWith(desk.Server + "/", original.ReviewKey(desk));
        var changed = original with { Symbol = "EURUSD.", FundingDealTicket = 99 };
        Assert.NotEqual(original.ReviewKey(desk), changed.ReviewKey(desk));
        desk.Strategies.Add(original with { Magic = 777, StrategyId = "other" });
        Assert.Contains(MonitorStartupValidator.Validate(opts, new QuantMonitor.Api.Arena.ArenaOptions(), false),
            error => error.Contains("unique funded strategy accounts"));
    }

    [Fact]
    public async Task OperatorEndpointsEnforceAdminAndArchiveRemainsPublic()
    {
        using var db = new TempOperatorDb();
        var cfg = new Dictionary<string, string?>
        {
            ["Monitor:Mode"] = "Live",
            ["Monitor:SnapshotDbPath"] = db.FileName,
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
            ["Monitor:OwnerDesk:Studies:0:Magic"] = "456",
            ["Monitor:OwnerDesk:Studies:0:Id"] = "fx",
            ["Monitor:OwnerDesk:Studies:0:Title"] = "FX study",
            ["Monitor:OwnerDesk:Studies:0:Symbol"] = "EURUSD",
            ["Monitor:OwnerDesk:Studies:0:Timeframe"] = "H4",
            ["Monitor:OwnerDesk:Studies:0:Deposit"] = "10000",
            ["Monitor:OwnerDesk:Studies:0:Leverage"] = "500",
            ["Monitor:OwnerDesk:Studies:0:Benchmark"] = "false",
            ["Monitor:OwnerDesk:Studies:0:Expert"] = new string('A', 64),
            ["Monitor:OwnerDesk:Studies:0:Inputs"] = new string('B', 64),
            ["Monitor:Auth:RequireApiKey"] = "true",
            ["Monitor:Auth:ApiKey"] = TestApp.ApiKey,
            ["Monitor:Auth:AllowPublicArenaRead"] = "true"
        };
        using var app = TestApp.Create(cfg, "Production");
        using var client = app.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/operator/portfolio")).StatusCode);
        var archive = await client.GetStringAsync("/api/library/backtests");
        Assert.Contains("FX study", archive);
        Assert.DoesNotContain("fundingDealTicket", archive);
        Assert.DoesNotContain("login", archive);
        Assert.DoesNotContain("alpha", archive);
        // Fallback authentication can challenge unknown routes; verify their absence with an authenticated caller.
        client.DefaultRequestHeaders.Authorization = new("Bearer", TestApp.ApiKey);
        var response = await client.GetAsync("/api/operator/portfolio");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode); Assert.True(response.Headers.CacheControl!.NoStore);
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var bindingId = payload.RootElement.GetProperty("strategies")[0].GetProperty("review").GetProperty("bindingId").GetString();
        Assert.NotNull(bindingId);
        const string edit = "/api/operator/strategies/123/review";
        Assert.Equal(HttpStatusCode.Conflict, (await client.PutAsJsonAsync(edit, new { note = "old", version = 0, bindingId = "changed" })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.PutAsJsonAsync(edit, new { note = "current", version = 0, bindingId })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/library/strategies")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/arena/markets")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync("/api/arena/callouts", new { })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsJsonAsync("/api/operator/strategies/555/review", new { note = "x", version = 0 })).StatusCode);
    }
}
