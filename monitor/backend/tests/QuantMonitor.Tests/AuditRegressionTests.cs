using System.Net;
using System.Net.Http.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Security;
using QuantMonitor.Api.Services;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>
/// Regression tests verifying M1-M4, R2 swap audit, callout filtering/likes/delete, GER40 Demo availability,
/// copy-trade feature-gate toggle, and Windows DPAPI pool password protection.
/// </summary>
public sealed class AuditRegressionTests
{
    // ======================== M1 & R2: Metrics, Overnight Today P&L, HWM Drawdown, 30d TWR ========================

    [Fact]
    public void M1_OvernightPosition_UsesDayStartEquityBaseline_AndMarksUnavailableWhenMissing()
    {
        var dayStart = new DateTimeOffset(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);
        var yesterday = dayStart.AddHours(-6).ToUnixTimeSeconds();
        var now = dayStart.AddHours(3);

        // Overnight position had +1000 floating at midnight (equity 11,000), now +500 floating (equity 10,500)
        var openPos = new OpenPositionDto(1, 1001, 1, "XAUUSD", "LONG", 0.1, 2600, 2650, 0, 0, 500.0, 0.0, yesterday, "");

        var withBaseline = QuantMetricsEngine.AnalyzeStrategy(
            "s1", "S1", 1001, "g", 1, "XAUUSD", "H1", "t", "ONLINE",
            initialCapital: 10_000,
            roundTrips: [],
            openPositions: [openPos],
            nowUtc: now,
            authoritativeBalance: 10_000,
            authoritativeEquity: 10_500,
            dayStartEquity: 11_000);

        Assert.True(withBaseline.Summary.TodayPnlAvailable);
        Assert.Equal(-500.0, withBaseline.Summary.TodayPnl);
        Assert.Equal(0.0, withBaseline.Summary.RealizedProfit);
        Assert.Equal(500.0, withBaseline.Summary.FloatingPnl);
        Assert.Equal(500.0, withBaseline.Summary.NetProfit);

        // Without dayStartEquity baseline, overnight position must NOT report +500 as TodayPnl
        var withoutBaseline = QuantMetricsEngine.AnalyzeStrategy(
            "s1", "S1", 1001, "g", 1, "XAUUSD", "H1", "t", "ONLINE",
            initialCapital: 10_000,
            roundTrips: [],
            openPositions: [openPos],
            nowUtc: now,
            authoritativeBalance: 10_000,
            authoritativeEquity: 10_500);

        Assert.False(withoutBaseline.Summary.TodayPnlAvailable);
        Assert.Equal(0.0, withoutBaseline.Summary.TodayPnl);
    }

    [Fact]
    public void M1_DrawdownWatermarks_TracksFloatingHighWaterMark_11000_To_10500_Is_4_55_Pct()
    {
        var marks = new DrawdownWatermarks();
        var t = new DateTimeOffset(2026, 12, 12, 10, 0, 0, TimeSpan.Zero);

        var peakSnap = QuantMetricsEngine.AnalyzeStrategy(
            "s1", "S1", 1, "g", 1, "XAUUSD", "H1", "t", "ONLINE", 10_000, [],
            [new OpenPositionDto(1, 1, 1, "XAUUSD", "LONG", 0.1, 2600, 2700, 0, 0, 1000.0, 0, t.ToUnixTimeSeconds() - 60, "")],
            t).Summary;

        var pullbackSnap = QuantMetricsEngine.AnalyzeStrategy(
            "s1", "S1", 1, "g", 1, "XAUUSD", "H1", "t", "ONLINE", 10_000, [],
            [new OpenPositionDto(1, 1, 1, "XAUUSD", "LONG", 0.1, 2600, 2650, 0, 0, 500.0, 0, t.ToUnixTimeSeconds() - 60, "")],
            t.AddMinutes(5)).Summary;

        var afterPeak = marks.Apply(peakSnap);
        Assert.Equal(0.0, afterPeak.MaxDrawdownPct);

        var afterPullback = marks.Apply(pullbackSnap);
        Assert.Equal(4.55, afterPullback.MaxDrawdownPct);
        Assert.Equal(500.0, afterPullback.MaxDrawdownUsd);
    }

    [Fact]
    public void M1_Return30d_UsesNormalizedEquity_SoDepositDoesNotInflateReturn()
    {
        var t0 = 1_760_000_000L;
        var curve = new List<EquityPointDto>
        {
            new(t0, "2026-11-15", 10_000, 10_000, 100.0, 0, 0, 0),
            new(t0 + 86_400, "2026-11-16", 15_000, 15_000, 100.0, 0, 0, 0) // +5,000 deposit, 0% trading return
        };

        Assert.Equal(0.0, StrategyFeedService.Return30d(curve));
    }

    [Fact]
    public void R2_ZeroOvernightCompliance_DoesNotAllowCancellingSwapsToPass()
    {
        var t = 1_760_000_000L;
        var trades = new List<MqTradeRoundTripDto>
        {
            new(1, 1, 2, 1, 1, "XAUUSD", "LONG", 0.1, t, t + 3600, 2600, 2610, 0, 0, 100, 0, 10.0, 0, 110, 1.1, 60, "EXPERT", ""),
            new(2, 3, 4, 1, 1, "XAUUSD", "SHORT", 0.1, t + 7200, t + 10800, 2610, 2600, 0, 0, 100, 0, -10.0, 0, 90, 0.9, 60, "EXPERT", "")
        };

        var res = QuantMetricsEngine.AnalyzeStrategy(
            "s1", "S1", 1, "g", 1, "XAUUSD", "H1", "t", "ONLINE", 10_000, trades, [],
            DateTimeOffset.FromUnixTimeSeconds(t + 20_000));

        Assert.Equal(0.0, res.Summary.TotalSwap);
        Assert.False(res.Summary.ZeroOvernightCompliant);
    }

    // ======================== M2: Netting INOUT Flip Reconstruction ========================

    [Fact]
    public void M2_TradeReconstructor_SplitsNettingInOutFlip_WithExactCommissionConservation()
    {
        var t0 = 1_760_000_000L;
        var deals = new List<MqDealDto>
        {
            // BUY 1 @ 100 (IN, comm -1)
            new(101, 1, 500, 1, 1, "XAUUSD", "BUY", "IN", 1.0, 100.0, 0, 0, 0.0, -1.0, 0.0, 0.0, -1.0, t0, "EXPERT", ""),
            // SELL 2 @ 110 (INOUT, closes 1 LONG & opens 1 SHORT, profit +100, comm -2)
            new(102, 2, 500, 1, 1, "XAUUSD", "SELL", "INOUT", 2.0, 110.0, 0, 0, 100.0, -2.0, 0.0, 0.0, 98.0, t0 + 3600, "EXPERT", ""),
            // BUY 1 @ 105 (OUT, closes 1 SHORT, profit +50, comm -1)
            new(103, 3, 500, 1, 1, "XAUUSD", "BUY", "OUT", 1.0, 105.0, 0, 0, 50.0, -1.0, 0.0, 0.0, 49.0, t0 + 7200, "EXPERT", "")
        };

        var trades = TradeReconstructor.BuildRoundTrips(deals, 10_000);
        Assert.Equal(2, trades.Count);

        Assert.Equal(("LONG", 1.0, 100.0, 110.0, -2.0, true),
            (trades[0].Side, trades[0].Lots, trades[0].EntryPrice, trades[0].ExitPrice, trades[0].Commission, trades[0].CostBasisComplete));
        Assert.Equal(("SHORT", 1.0, 110.0, 105.0, -2.0, true),
            (trades[1].Side, trades[1].Lots, trades[1].EntryPrice, trades[1].ExitPrice, trades[1].Commission, trades[1].CostBasisComplete));
        Assert.Equal(-4.0, trades.Sum(t => t.Commission));
    }

    // ======================== M3: Incomplete Snapshot, Dedup, Partial Close Mirroring ========================

    private sealed class StaticOptionsMonitor<T>(T value) : IOptionsMonitor<T>
    {
        public T CurrentValue => value;
        public T Get(string? name) => value;
        public IDisposable? OnChange(Action<T, string?> listener) => null;
    }

    private sealed class ScriptedMonitorSource : IMt5MonitorDataSource
    {
        public string Mode => "RealMt5";
        public StrategySummaryDto Summary { get; set; } = null!;
        public IReadOnlyList<OpenPositionDto> Positions { get; set; } = [];
        public IReadOnlyList<EquityPointDto> Curve { get; set; } = [];

        public Task<MonitorHealthDto> GetHealthAsync(CancellationToken ct = default) => throw new NotImplementedException();
        public Task<PortfolioOverviewDto> GetPortfolioOverviewAsync(CancellationToken ct = default) => throw new NotImplementedException();
        public Task<IReadOnlyList<StrategySummaryDto>> GetStrategiesAsync(CancellationToken ct = default) => Task.FromResult<IReadOnlyList<StrategySummaryDto>>([Summary]);
        public Task<StrategyDetailDto?> GetStrategyDetailAsync(string strategyId, CancellationToken ct = default) =>
            Task.FromResult<StrategyDetailDto?>(new StrategyDetailDto(Summary, Curve, [], Positions, [], 0, 0, 0, 0, 0, 0, 0, 0, 0));
        public Task<IReadOnlyList<MqDealDto>> GetDealsAsync(string strategyId, int limit = 500, CancellationToken ct = default) => Task.FromResult<IReadOnlyList<MqDealDto>>([]);
        public Task<IReadOnlyList<MqTradeRoundTripDto>> GetTradesAsync(string strategyId, int limit = 500, CancellationToken ct = default) => Task.FromResult<IReadOnlyList<MqTradeRoundTripDto>>([]);
        public Task<StrategyCandlesResponseDto?> GetCandlesAsync(string strategyId, string? symbol, string timeframe, int bars = 300, CancellationToken ct = default) => Task.FromResult<StrategyCandlesResponseDto?>(null);
        public Task<CorrelationMatrixDto> GetCorrelationMatrixAsync(IReadOnlyList<string> strategyIds, CancellationToken ct = default) => throw new NotImplementedException();
        public Task<StrategyComparisonResponseDto> CompareStrategiesAsync(IReadOnlyList<string> strategyIds, CancellationToken ct = default) => throw new NotImplementedException();
        public Task<LiveSnapshotBroadcastDto> RefreshAndBuildLiveSnapshotAsync(CancellationToken ct = default) => throw new NotImplementedException();
        public IReadOnlyList<EquityPointDto>? GetEquityCurve(string strategyId) => Curve;
    }

    [Fact]
    public async Task M3_And_M4_StrategyFeed_IgnoresIncompleteAndDuplicateSnapshots_MirrorsPartialClose_AndConvertsJpy()
    {
        var now = EngineHarness.TuesdayMorning;
        var h = new EngineHarness(now);
        // Seed USDJPY = 150.0 so 1,500,000 JPY == $10,000 USD
        h.Quote("XAUUSD", 2650.0, 2650.2);
        h.Quote("USDJPY", 149.99, 150.01);

        var rawMonitor = new MonitorOptions { Mode = "RealMt5", PublishedStrategyIds = ["mt5-1"] };
        var monitorOpts = Options.Create(rawMonitor);
        var arenaOpts = Options.Create(h.Opts);
        var vis = new StrategyVisibility(new StaticOptionsMonitor<MonitorOptions>(rawMonitor));
        var fills = new FillFeed(h.Db, h.Engine, h.Store, arenaOpts, h.Time);
        var ds = new ScriptedMonitorSource();
        var feed = new StrategyFeedService(ds, vis, h.Catalog, h.Fx, new NullBrokerContractSource(), fills, arenaOpts, monitorOpts, h.Time, NullLogger<StrategyFeedService>.Instance);

        var opens = new List<LeaderOpenEvent>();
        var reduces = new List<LeaderReduceEvent>();
        var closes = new List<LeaderCloseEvent>();
        feed.LeaderOpened += opens.Add;
        feed.LeaderReduced += reduces.Add;
        feed.LeaderClosed += closes.Add;

        StrategySummaryDto MakeSummary(long seq, bool complete, string mode, string group, string ccy, double equity) =>
            new("mt5-1", "VIP JPY Bot", 1001, group, 1, "XAUUSD", "H1", "T", "ONLINE",
                equity, equity, equity, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, true, [], now,
                RealizedProfit: 0, AccountTradeMode: mode, AccountCurrency: ccy, NormalizedEquity: 100.0,
                PositionsComplete: complete, SnapshotSequence: seq);

        // Initial poll: flat, DEMO account in group "VIP" with 1,500,000 JPY equity
        ds.Summary = MakeSummary(seq: 1, complete: true, mode: "DEMO", group: "VIP", ccy: "JPY", equity: 1_500_000);
        ds.Positions = [];
        await feed.RefreshAsync(CancellationToken.None);

        var view = Assert.Single(feed.Views);
        // M4: DEMO account in group "VIP" MUST be TEST_STRATEGY (never LIVE_STRATEGY)
        Assert.Equal(AccountKinds.TestStrategy, view.AccountKind);
        // M4: 1,500,000 JPY @ USDJPY 150 == $10,000 USD
        Assert.Equal(10_000.0, view.EquityUsd);

        // Poll 2: leader opens 1.0 lot XAUUSD
        ds.Summary = MakeSummary(seq: 2, complete: true, mode: "DEMO", group: "VIP", ccy: "JPY", equity: 1_500_000);
        ds.Positions = [new OpenPositionDto(99, 1001, 1, "XAUUSD", "LONG", 1.0, 2650.2, 2650.2, 0, 0, 0, 0, now.ToUnixTimeSeconds(), "")];
        await feed.RefreshAsync(CancellationToken.None);
        Assert.Single(opens);
        Assert.Equal(10_000.0, opens[0].LeaderEquityUsd);

        // Poll 3/4/5 (M3): incomplete snapshot (positions_get returned None -> empty list with PositionsComplete=false) repeated 3x -> ZERO closes!
        ds.Summary = MakeSummary(seq: 3, complete: false, mode: "DEMO", group: "VIP", ccy: "JPY", equity: 1_500_000);
        ds.Positions = [];
        await feed.RefreshAsync(CancellationToken.None);
        await feed.RefreshAsync(CancellationToken.None);
        await feed.RefreshAsync(CancellationToken.None);
        Assert.Empty(closes);

        // Poll 6/7/8 (M3): single empty complete snapshot (seq=4) re-read 3 times -> still only 1 miss, ZERO closes!
        ds.Summary = MakeSummary(seq: 4, complete: true, mode: "DEMO", group: "VIP", ccy: "JPY", equity: 1_500_000);
        ds.Positions = [];
        await feed.RefreshAsync(CancellationToken.None);
        await feed.RefreshAsync(CancellationToken.None);
        await feed.RefreshAsync(CancellationToken.None);
        Assert.Empty(closes);

        // Poll 9 (M3): leader partially closes 80% (1.0 -> 0.2 lots) -> LeaderReduced emitted with CloseFraction=0.8!
        ds.Summary = MakeSummary(seq: 5, complete: true, mode: "DEMO", group: "VIP", ccy: "JPY", equity: 1_500_000);
        ds.Positions = [new OpenPositionDto(99, 1001, 1, "XAUUSD", "LONG", 0.2, 2650.2, 2655.0, 0, 0, 96.0, 0, now.ToUnixTimeSeconds(), "")];
        await feed.RefreshAsync(CancellationToken.None);
        var red = Assert.Single(reduces);
        Assert.Equal(0.8, red.CloseFraction, 3);
        Assert.Equal(0.2, red.RemainingLeaderLots, 3);
    }

    [Fact]
    public void M3_PaperLeaderPartialClose_MirrorsProportionallyToFollower()
    {
        var h = new EngineHarness();
        h.Quote("XAUUSD", 2650.0, 2650.2);
        var universe = new StrategyUniverse([]);
        var tasks = new CopyTaskStore(h.Db);
        var opts = Options.Create(h.Opts);
        var directory = new TraderDirectory(universe, h.Store, h.Engine, tasks, opts, h.Time);
        var copy = new CopyTradeService(tasks, directory, h.Engine, h.Store, universe, h.Catalog, h.Fx, h.Market, opts, h.Time, NullLogger<CopyTradeService>.Instance);
        var profiles = new ProfileService(h.Store, h.Engine, opts);

        // Leader u1 opts into public ranked profile
        Assert.True(profiles.Update("u1", new UpdateArenaProfileRequest(Handle: "LeadPro", PublicProfile: true)).Ok);
        var leaderId = AccountStore.TraderIdOf("u1");

        // Follower u2 creates FIXED_LOT 1.0 MIRROR_AUTO copy task on u1
        var (ok, err, _) = copy.Create("u2", new CreateCopyTaskRequest(leaderId, "FIXED_LOT", 1.0, 0, "MIRROR_AUTO", null, null, false));
        Assert.True(ok, err);

        // Leader opens 1.0 lot XAUUSD -> follower opens 1.0 lot XAUUSD
        var openRes = h.Engine.PlaceOrder("u1", new PlacePaperOrderRequest("XAUUSD", "LONG", 1.0));
        Assert.True(openRes.Ok);
        var followerPos = Assert.Single(h.Engine.GetOpenPositions("u2"));
        Assert.Equal(1.0, followerPos.Lots);

        // Leader closes 80% (0.8 lot closed, 0.2 lot remains) -> follower MUST reduce proportionally to 0.2 lot!
        var closeRes = h.Engine.ClosePosition("u1", openRes.Position!.PositionId, new ClosePaperPositionRequest(ClosePercent: 80));
        Assert.True(closeRes.Ok);

        var followerAfter = Assert.Single(h.Engine.GetOpenPositions("u2"));
        Assert.Equal(0.2, followerAfter.Lots);
    }

    [Fact]
    public async Task ApiRegressions_CalloutsAll_LikeDelete_Ger40_Profile_And_DpapiStore()
    {
        using var factory = TestApp.Create(new Dictionary<string, string?>
        {
            ["Monitor:Mode"] = "Demo",
            ["Monitor:AllowAnonymous"] = "true"
        });
        using var client = factory.CreateClient();

        // 1. GER40 must be live and tradable in Demo mode
        var markets = await client.GetFromJsonAsync<List<CfdMarketTickerDto>>("/api/arena/markets");
        Assert.NotNull(markets);
        var ger40 = Assert.Single(markets, m => m.Symbol == "GER40");
        Assert.True(ger40.Tradable);
        Assert.True(ger40.MinStopDistancePoints > 0);

        // 2. GET /api/auth/me exposes hasAccount=true in anonymous dev mode
        var me = await client.GetFromJsonAsync<System.Text.Json.JsonElement>("/api/auth/me");
        Assert.True(me.GetProperty("hasAccount").GetBoolean());

        // 3. Create callout, verify ?symbol=ALL returns it, like toggles, delete removes it
        var postResp = await client.PostAsJsonAsync("/api/arena/callouts", new { symbol = "XAUUSD", side = "LONG", content = "Gold breakout test" });
        postResp.EnsureSuccessStatusCode();
        var created = await postResp.Content.ReadFromJsonAsync<CalloutPostDto>();
        Assert.NotNull(created);

        var allCallouts = await client.GetFromJsonAsync<List<CalloutPostDto>>("/api/arena/callouts?symbol=ALL&limit=50");
        Assert.NotNull(allCallouts);
        var listed = Assert.Single(allCallouts, c => c.CalloutId == created.CalloutId);
        Assert.True(listed.CanDelete);
        Assert.False(listed.LikedByMe);

        var likeResp = await client.PostAsync($"/api/arena/callouts/{created.CalloutId}/like", null);
        likeResp.EnsureSuccessStatusCode();
        var afterLike = await client.GetFromJsonAsync<List<CalloutPostDto>>("/api/arena/callouts?symbol=ALL");
        Assert.True(afterLike!.Single(c => c.CalloutId == created.CalloutId).LikedByMe);

        var delResp = await client.DeleteAsync($"/api/arena/callouts/{created.CalloutId}");
        delResp.EnsureSuccessStatusCode();
        var afterDel = await client.GetFromJsonAsync<List<CalloutPostDto>>("/api/arena/callouts?symbol=ALL");
        Assert.DoesNotContain(afterDel!, c => c.CalloutId == created.CalloutId);

        // 4. DPAPI protects pool password at rest on Windows
        if (OperatingSystem.IsWindows())
        {
            var tmpPool = Path.Combine(Path.GetTempPath(), $"tx-pool-{Guid.NewGuid():N}.json");
            try
            {
                var poolOpts = Options.Create(new MonitorOptions
                {
                    AllowedMt5Servers = ["GoldenRiverHolding-Trade"],
                    RealMt5 = new RealMt5BridgeOptions { AccountsPath = tmpPool }
                });
                var store = new Mt5AccountPoolStore(poolOpts);
                var (ok, err, _) = await store.UpsertAccountAsync(new AddMt5PoolAccountRequest(
                    Login: 500090,
                    Password: "SuperSecret123!",
                    Server: "GoldenRiverHolding-Trade",
                    Name: "Test1",
                    Group: @"GR\Test\STP_TEST",
                    Timeframe: "M30",
                    Tag: "GR"));
                Assert.True(ok, err);

                var diskText = await File.ReadAllTextAsync(tmpPool);
                Assert.DoesNotContain("SuperSecret123!", diskText);
                Assert.Contains("enc:dpapi:", diskText);

                var loaded = await store.LoadRawAsync();
                Assert.Equal("SuperSecret123!", Assert.Single(loaded).Password);
            }
            finally
            {
                if (File.Exists(tmpPool)) File.Delete(tmpPool);
            }
        }
    }
}
