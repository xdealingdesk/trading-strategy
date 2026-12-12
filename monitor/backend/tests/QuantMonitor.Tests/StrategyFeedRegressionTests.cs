using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Security;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>
/// The arena's monitor feed: copy-trade state only from complete snapshots (review item 11), one account rule for
/// real / test money (partial fix "实盘标签"), and one arena trader per TxCore strategy (S1 / S2 dedupe).
/// </summary>
public sealed class StrategyFeedRegressionTests
{
    private sealed class ScriptedSource : IMt5MonitorDataSource
    {
        public Dictionary<string, (StrategySummaryDto Summary, IReadOnlyList<OpenPositionDto> Positions)> Accounts { get; } = [];

        public string Mode => "Live";
        public Task<MonitorHealthDto> GetHealthAsync(CancellationToken ct = default) => throw new NotSupportedException();
        public Task<PortfolioOverviewDto> GetPortfolioOverviewAsync(CancellationToken ct = default) => throw new NotSupportedException();
        public Task<IReadOnlyList<StrategySummaryDto>> GetStrategiesAsync(CancellationToken ct = default) =>
            Task.FromResult<IReadOnlyList<StrategySummaryDto>>(Accounts.Values.Select(a => a.Summary).ToList());
        public Task<StrategyDetailDto?> GetStrategyDetailAsync(string strategyId, CancellationToken ct = default) =>
            Task.FromResult(Accounts.TryGetValue(strategyId, out var a)
                ? new StrategyDetailDto(a.Summary, [], [], a.Positions, [], 0, 0, 0, 0, 0, 0, 0, 0, 0)
                : null);
        public Task<IReadOnlyList<MqDealDto>> GetDealsAsync(string strategyId, int limit = 500, CancellationToken ct = default) =>
            Task.FromResult<IReadOnlyList<MqDealDto>>([]);
        public Task<IReadOnlyList<MqTradeRoundTripDto>> GetTradesAsync(string strategyId, int limit = 500, CancellationToken ct = default) =>
            Task.FromResult<IReadOnlyList<MqTradeRoundTripDto>>([]);
        public Task<StrategyCandlesResponseDto?> GetCandlesAsync(string strategyId, string? symbol, string timeframe, int bars = 300, CancellationToken ct = default) =>
            Task.FromResult<StrategyCandlesResponseDto?>(null);
        public Task<StrategyComparisonResponseDto> CompareStrategiesAsync(IReadOnlyList<string> strategyIds, CancellationToken ct = default) =>
            throw new NotSupportedException();
        public Task<LiveSnapshotBroadcastDto> RefreshAndBuildLiveSnapshotAsync(CancellationToken ct = default) => throw new NotSupportedException();
        public IReadOnlyList<EquityPointDto>? GetEquityCurve(string strategyId) => [];
    }

    private sealed class FakeLibrary : ILibraryInstanceDirectory
    {
        public List<(ulong Login, ulong Magic)> Instances { get; } = [];

        public bool Publishes(ulong login, ulong magic) =>
            Instances.Any(i => magic > 0 ? i.Magic == magic && (i.Login == 0 || i.Login == login) : i.Login == login);
    }

    private sealed class Rig
    {
        public Rig(string[] published, AccountClassificationOptions? classification = null, ILibraryInstanceDirectory? library = null,
            Dictionary<string, StrategyLabelOverride>? labels = null)
        {
            H = new EngineHarness(EngineHarness.TuesdayMorning);
            H.Quote("XAUUSD", 2650.0, 2650.2);
            var monitor = new MonitorOptions
            {
                Mode = "Live",
                PublishedStrategyIds = [.. published],
                AccountClassification = classification ?? new AccountClassificationOptions()
            };
            foreach (var (key, label) in labels ?? []) monitor.Mt5Manager.StrategyLabels[key] = label;
            var arena = Options.Create(H.Opts);
            Classifier = new AccountClassifier(monitor.AccountClassification);
            Feed = new StrategyFeedService(
                Source, new StrategyVisibility(new StaticOptionsMonitor<MonitorOptions>(monitor)), H.Catalog, H.Fx,
                new NullBrokerContractSource(), new FillFeed(H.Db, H.Engine, H.Store, arena, H.Time), arena, Options.Create(monitor),
                H.Time, NullLogger<StrategyFeedService>.Instance, Classifier, library);
            Feed.LeaderOpened += Opens.Add;
            Feed.LeaderClosed += Closes.Add;
        }

        public EngineHarness H { get; }
        public ScriptedSource Source { get; } = new();
        public AccountClassifier Classifier { get; }
        public StrategyFeedService Feed { get; }
        public List<LeaderOpenEvent> Opens { get; } = [];
        public List<LeaderCloseEvent> Closes { get; } = [];

        public void Set(string id, ulong login, ulong magic, long seq, IReadOnlyList<OpenPositionDto> positions,
            bool complete = true, bool positionsComplete = true, string group = @"GR\Test\STP_TEST", string mode = "REAL",
            int trades = 0, string currency = "USD", double equity = 10_000, double floating = 0)
        {
            var summary = new StrategySummaryDto(
                id, id, login, group, magic, "XAUUSD", "M30", "T", "ONLINE",
                10_000, equity - floating, equity, floating, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, trades, positions.Count, 0, 0, true, [],
                H.Time.GetUtcNow(),
                RealizedProfit: 0, AccountTradeMode: mode, AccountCurrency: currency, NormalizedEquity: 100.0,
                PositionsComplete: positionsComplete, SnapshotSequence: seq, SnapshotComplete: complete);
            Source.Accounts[id] = (summary, positions);
        }

        public Task Refresh() => Feed.RefreshAsync(CancellationToken.None);

        public OpenPositionDto Position(ulong id, ulong login, ulong magic) =>
            new(id, login, magic, "XAUUSD", "LONG", 0.5, 2640, 2650, 0, 0, 50, 0, H.Time.GetUtcNow().ToUnixTimeSeconds() - 3_600, "");
    }

    [Fact]
    public async Task An_incomplete_first_snapshot_never_initialises_the_feed_so_old_positions_are_not_replayed_as_opens()
    {
        var rig = new Rig(["mt5-500090-20262101"]);
        var p1 = rig.Position(11, 500090, 20262101);
        var p2 = rig.Position(12, 500090, 20262101);

        // Round 1: the account read failed (incomplete). Only one of the two open positions came back.
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 1, [p1], complete: false);
        await rig.Refresh();

        // Round 2: complete. Both positions were already open before the feed started: neither is a new open.
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 2, [p1, p2]);
        await rig.Refresh();
        Assert.Empty(rig.Opens);

        // Round 3: a position that really is new.
        var p3 = rig.Position(13, 500090, 20262101);
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 3, [p1, p2, p3]);
        await rig.Refresh();
        Assert.Equal("mt5-500090-20262101:13", Assert.Single(rig.Opens).LeaderPositionKey);
    }

    [Fact]
    public async Task Incomplete_snapshots_never_count_a_position_as_missing_towards_a_follower_close()
    {
        var rig = new Rig(["mt5-500090-20262101"]);
        var p1 = rig.Position(11, 500090, 20262101);
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 1, [p1]);
        await rig.Refresh();

        // Three incomplete rounds without the position (failed account read; the position list itself "succeeded").
        for (var seq = 2; seq <= 4; seq++)
        {
            rig.Set("mt5-500090-20262101", 500090, 20262101, seq, [], complete: false);
            await rig.Refresh();
        }

        Assert.Empty(rig.Closes);

        // Still open in the next complete round: nothing was counted against it.
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 5, [p1]);
        await rig.Refresh();
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 6, []);
        await rig.Refresh();
        Assert.Empty(rig.Closes);                                                       // one complete miss only
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 7, []);
        await rig.Refresh();
        Assert.Single(rig.Closes);
    }

    [Theory]
    [InlineData(@"GR\Test\STP_TEST", "REAL", 500090L, AccountKinds.TestStrategy)]     // S1 / S2 and the forward accounts
    [InlineData(@"real\GR\Live", "REAL", 700001L, AccountKinds.Unverified)]           // REAL, not verified: never real money
    [InlineData(@"real\GR\Live", "REAL", 700002L, AccountKinds.LiveStrategy)]         // REAL and verified
    [InlineData(@"real\GR\Live", "REAL", 700003L, AccountKinds.TestStrategy)]         // designated test login
    [InlineData(@"real\GR\Live", "DEMO", 700002L, AccountKinds.TestStrategy)]         // DEMO is play money even when listed as real
    [InlineData("", "UNKNOWN", 700002L, AccountKinds.Unverified)]                     // trade mode unknown
    public async Task Monitor_accounts_use_the_shared_account_rule(string group, string mode, long login, string expected)
    {
        var classification = new AccountClassificationOptions { RealMoneyAccountLogins = [700002], TestAccountLogins = [700003] };
        var rig = new Rig(["mt5-acct"], classification);
        rig.Set("mt5-acct", (ulong)login, 1, seq: 1, [], group: group, mode: mode);
        await rig.Refresh();

        var view = Assert.Single(rig.Feed.Views);
        Assert.Equal(expected, view.AccountKind);
        Assert.Equal(expected != AccountKinds.LiveStrategy, view.IsSimulated);
    }

    [Fact]
    public async Task Deposit_currency_is_converted_to_usd_and_never_assumed()
    {
        var rig = new Rig(["mt5-jpy", "mt5-unknown"]);
        rig.H.Quote("USDJPY", 150.0, 150.0);
        var jpyPosition = rig.Position(21, 700010, 1) with { FloatingProfit = 15_000 };
        rig.Set("mt5-jpy", 700010, 1, seq: 1, [jpyPosition], currency: "JPY", equity: 1_500_000, floating: 15_000);
        rig.Set("mt5-unknown", 700011, 1, seq: 1, [rig.Position(22, 700011, 1)], currency: "", equity: 10_000);
        await rig.Refresh();

        var jpy = rig.Feed.Views.Single(v => v.LinkedStrategyId == "mt5-jpy");
        Assert.Equal((10_000.0, 100.0), (jpy.EquityUsd, jpy.UnrealizedPnlUsd));
        Assert.Equal(100.0, Assert.Single(jpy.Positions).FloatingUsd);                // before: 15,000 "USD"

        // Before: an unknown currency was taken for USD. Now nothing is converted (and copy sizing refuses).
        var unknown = rig.Feed.Views.Single(v => v.LinkedStrategyId == "mt5-unknown");
        Assert.Equal((0.0, 0.0), (unknown.EquityUsd, Assert.Single(unknown.Positions).FloatingUsd));
    }

    [Fact]
    public void A_failed_group_lookup_keeps_the_last_known_currency_and_otherwise_stays_unknown()
    {
        var remembered = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        Assert.Equal("EUR", LiveSnapshotRules.ResolveCurrency(@"GR\Real\EUR", new Dictionary<string, string> { [@"GR\Real\EUR"] = "EUR" }, remembered));
        Assert.Equal("EUR", LiveSnapshotRules.ResolveCurrency(@"GR\Real\EUR", new Dictionary<string, string>(), remembered));
        Assert.Equal("", LiveSnapshotRules.ResolveCurrency(@"GR\Real\New", new Dictionary<string, string>(), remembered)); // before: "USD"
    }

    [Fact]
    public async Task No_trades_is_not_evidence_of_the_no_overnight_rule()
    {
        var rig = new Rig(["mt5-a", "mt5-b"]);
        rig.Set("mt5-a", 700001, 1, seq: 1, [], trades: 0);
        rig.Set("mt5-b", 700002, 1, seq: 1, [], trades: 3);
        await rig.Refresh();

        Assert.False(rig.Feed.Views.Single(v => v.LinkedStrategyId == "mt5-a").ZeroOvernightCompliant);
        Assert.True(rig.Feed.Views.Single(v => v.LinkedStrategyId == "mt5-b").ZeroOvernightCompliant);
    }

    [Fact]
    public async Task The_monitor_feed_teaches_the_library_the_broker_group_of_its_logins()
    {
        var rig = new Rig([]);   // nothing published: the group is still learned for the library's labels
        rig.Set("mt5-988812497", 988812497, 0, seq: 1, [], group: @"GR\Test\STP_TEST");
        await rig.Refresh();

        Assert.Empty(rig.Feed.Views);
        Assert.Equal(AccountMoney.Test, rig.Classifier.Classify(988812497, "REAL"));     // TxCore says REAL, the group says test
        Assert.Equal(AccountMoney.Unverified, rig.Classifier.Classify(988812400, "REAL"));
    }

    [Fact]
    public async Task A_TxCore_strategy_that_writes_library_telemetry_is_one_arena_trader()
    {
        var library = new FakeLibrary();
        var rig = new Rig(["mt5-500090-20262101", "mt5-500091"], library: library);
        var p1 = rig.Position(11, 500090, 20262101);
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 1, [p1]);
        rig.Set("mt5-500091", 500091, 0, seq: 1, []);                                  // S2 has not traded yet: magic 0
        await rig.Refresh();
        Assert.Equal(2, rig.Feed.Views.Count);                                          // no telemetry yet: monitor traders

        // The S1 / S2 EAs start writing tx_strategy_20262101.json / tx_strategy_20262102.json (logins 500090 / 500091).
        library.Instances.Add((500090, 20262101));
        library.Instances.Add((500091, 20262102));
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 2, [p1]);
        rig.Set("mt5-500091", 500091, 0, seq: 2, []);
        await rig.Refresh();
        Assert.Empty(rig.Feed.Views);                                                   // lib-20262101 / lib-20262102 lead

        // A new S1 position is led by the library trader only; a close of a position followers copied under the old
        // id is still delivered.
        var p2 = rig.Position(12, 500090, 20262101);
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 3, [p2]);
        await rig.Refresh();
        rig.Set("mt5-500090-20262101", 500090, 20262101, seq: 4, [p2]);
        await rig.Refresh();
        Assert.Empty(rig.Opens);
        Assert.Equal(StrategyFeedService.TraderIdOf("mt5-500090-20262101"), Assert.Single(rig.Closes).TraderId);

        // Same magic on another login is a different account: still its own trader.
        var rig2 = new Rig(["mt5-600001-20262101"], library: library);
        rig2.Set("mt5-600001-20262101", 600001, 20262101, seq: 1, []);
        await rig2.Refresh();
        Assert.Single(rig2.Feed.Views);
    }

    [Fact]
    public async Task A_configured_library_magic_never_hides_an_account_whose_telemetry_is_missing()
    {
        var library = new FakeLibrary();
        var labels = new Dictionary<string, StrategyLabelOverride> { ["500090"] = new() { Name = "S1", LibraryMagic = 20262101 } };
        var rig = new Rig(["mt5-500090"], library: library, labels: labels);
        rig.Set("mt5-500090", 500090, 0, seq: 1, []);
        await rig.Refresh();
        Assert.Single(rig.Feed.Views);                                                  // before: hidden with no lib- trader

        library.Instances.Add((0, 20262101));                                           // telemetry without a login
        rig.Set("mt5-500090", 500090, 0, seq: 2, []);
        await rig.Refresh();
        Assert.Empty(rig.Feed.Views);
    }
}
