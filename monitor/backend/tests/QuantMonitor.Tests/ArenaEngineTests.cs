using Microsoft.Extensions.Logging.Abstractions;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Models;
using Xunit;

namespace QuantMonitor.Tests;

internal sealed class ManualTime(DateTimeOffset start) : TimeProvider
{
    public DateTimeOffset Now { get; set; } = start;
    public override DateTimeOffset GetUtcNow() => Now;
    public void Advance(TimeSpan by) => Now += by;
}

/// <summary>The arena engine without a host: real catalog, calendar, quote book, converter and in-memory SQLite.</summary>
internal sealed class EngineHarness
{
    // Tuesday 2026-12-08 10:00 New York (EST, UTC-5): every market is open.
    public static readonly DateTimeOffset TuesdayMorning = new(2026, 12, 8, 15, 0, 0, TimeSpan.Zero);

    public EngineHarness(DateTimeOffset? start = null, Action<ArenaOptions>? configure = null)
    {
        Time = new ManualTime(start ?? TuesdayMorning);
        Opts = new ArenaOptions();
        configure?.Invoke(Opts);
        Catalog = new SymbolCatalog(Opts);
        Calendar = new TradingCalendar(Opts);
        Market = new MarketDataService(Catalog, Calendar, Opts, demoMode: false, proxyQuotesAllowed: false, Time);
        Fx = new CurrencyConverter(Market);
        Db = new ArenaDatabase(":memory:");
        Store = new AccountStore(Db, Opts, Time);
        Engine = new TradingEngine(Store, Market, Fx, Catalog, Calendar, Db,
            Microsoft.Extensions.Options.Options.Create(Opts), Time, NullLogger<TradingEngine>.Instance);
    }

    public ManualTime Time { get; }
    public ArenaOptions Opts { get; }
    public SymbolCatalog Catalog { get; }
    public TradingCalendar Calendar { get; }
    public MarketDataService Market { get; }
    public CurrencyConverter Fx { get; }
    public ArenaDatabase Db { get; }
    public AccountStore Store { get; }
    public TradingEngine Engine { get; }

    public void Quote(string symbol, double bid, double ask) =>
        Market.ApplyQuotes(new Dictionary<string, (double Bid, double Ask)> { [symbol] = (bid, ask) }, QuoteSources.LondonMt5);

    public OrderResult Order(string user, string symbol, string side, double lots, double? sl = null, double? tp = null, bool zeroOvernight = true) =>
        Engine.PlaceOrder(user, new PlacePaperOrderRequest(symbol, side, lots, sl, tp, zeroOvernight));
}

public sealed class CurrencyConversionTests
{
    [Fact]
    public void Xauusd_is_quoted_in_usd()
    {
        var h = new EngineHarness();
        h.Catalog.TryGet("XAUUSD", out var gold);
        Assert.Equal(100.0, h.Fx.PnlUsd(gold, true, 2000.0, 2001.0, 1.0)!.Value, 6);
        Assert.Equal(-50.0, h.Fx.PnlUsd(gold, false, 2000.0, 2000.5, 1.0)!.Value, 6);
        Assert.Equal(200_000.0, h.Fx.NotionalUsd(gold, 2000.0, 1.0)!.Value, 6);
        Assert.Equal(2_000.0, h.Fx.MarginUsd(gold, 2000.0, 1.0, 100)!.Value, 6);
        Assert.Equal(1.0, h.Fx.PipValuePerLotUsd(gold)!.Value, 6);
    }

    [Fact]
    public void Eurusd_margin_uses_the_base_currency()
    {
        var h = new EngineHarness();
        h.Quote("EURUSD", 1.09995, 1.10005);
        h.Catalog.TryGet("EURUSD", out var eur);
        Assert.Equal(10.0, h.Fx.PipValuePerLotUsd(eur)!.Value, 6);
        Assert.Equal(110_000.0, h.Fx.NotionalUsd(eur, 1.1, 1.0)!.Value, 3);
        Assert.Equal(1_100.0, h.Fx.MarginUsd(eur, 1.1, 1.0, 100)!.Value, 3);
        Assert.Equal(100.0, h.Fx.PnlUsd(eur, true, 1.1000, 1.1010, 1.0)!.Value, 6);
    }

    [Fact]
    public void Usdjpy_pnl_converts_yen_to_usd_at_the_live_rate()
    {
        var h = new EngineHarness();
        h.Quote("USDJPY", 149.995, 150.005);
        h.Catalog.TryGet("USDJPY", out var jpy);
        Assert.Equal(1000.0 / 150.0 * 100.0 / 100.0 * 1.0, h.Fx.PnlUsd(jpy, true, 150.0, 151.0, 1.0)!.Value / 100.0, 6);
        Assert.Equal(100_000.0 / 150.0, h.Fx.PnlUsd(jpy, true, 150.0, 151.0, 1.0)!.Value, 6);
        Assert.Equal(1_000.0 / 150.0, h.Fx.PipValuePerLotUsd(jpy)!.Value, 6);
        Assert.Equal(100_000.0, h.Fx.NotionalUsd(jpy, 150.0, 1.0)!.Value, 6);   // base currency is USD
    }

    [Fact]
    public void Euro_index_needs_the_eurusd_rate()
    {
        var h = new EngineHarness();
        h.Catalog.TryGet("GER40", out var dax);
        Assert.Null(h.Fx.PnlUsd(dax, true, 18_000, 18_010, 1.0));          // no EURUSD quote: no guess

        h.Quote("EURUSD", 1.09995, 1.10005);
        Assert.Equal(10 * 25 * 1.1, h.Fx.PnlUsd(dax, true, 18_000, 18_010, 1.0)!.Value, 6);
        Assert.Equal(18_000 * 25 * 1.1, h.Fx.NotionalUsd(dax, 18_000, 1.0)!.Value, 3);
        Assert.Equal(25 * 1.1, h.Fx.PipValuePerLotUsd(dax)!.Value, 6);
    }
}

public sealed class OrderValidationTests
{
    [Fact]
    public void Long_fills_at_ask_short_at_bid()
    {
        var h = new EngineHarness();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        var longOrder = h.Order("u1", "XAUUSD", "LONG", 1.0);
        var shortOrder = h.Order("u1", "XAUUSD", "SHORT", 1.0);
        Assert.True(longOrder.Ok, longOrder.Error);
        Assert.True(shortOrder.Ok, shortOrder.Error);
        Assert.Equal(2000.20, longOrder.Position!.EntryPrice, 6);
        Assert.Equal(2000.00, shortOrder.Position!.EntryPrice, 6);
        Assert.Equal(3.5, h.Opts.CommissionPerLotPerSideUsd);
        Assert.Equal(-3.5, longOrder.Position.Commission, 6);                    // open side, signed PnL component
        Assert.Equal(100_000 - 7.0, h.Engine.GetAccount("u1").Balance, 6);
    }

    [Fact]
    public void Rejects_unknown_symbol_stale_quote_and_closed_market()
    {
        var h = new EngineHarness();
        Assert.False(h.Order("u1", "DOGEUSD", "LONG", 1.0).Ok);

        Assert.Contains("No quote", h.Order("u1", "XAUUSD", "LONG", 1.0).Error);

        h.Quote("XAUUSD", 2000.00, 2000.20);
        h.Time.Advance(TimeSpan.FromSeconds(20));
        Assert.Contains("stale", h.Order("u1", "XAUUSD", "LONG", 1.0).Error);

        h.Time.Now = new DateTimeOffset(2026, 12, 12, 12, 0, 0, TimeSpan.Zero); // Saturday
        h.Quote("XAUUSD", 2000.00, 2000.20);
        Assert.Contains("closed", h.Order("u1", "XAUUSD", "LONG", 1.0).Error);
    }

    [Theory]
    [InlineData(0.001)]   // below the minimum
    [InlineData(0.015)]   // not a multiple of the step
    [InlineData(51.0)]    // above the maximum
    [InlineData(-1.0)]
    public void Rejects_invalid_volume(double lots)
    {
        var h = new EngineHarness();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        var result = h.Order("u1", "XAUUSD", "LONG", lots);
        Assert.False(result.Ok);
        Assert.NotNull(result.Error);
    }

    [Fact]
    public void Rejects_stops_on_the_wrong_side_or_too_close()
    {
        var h = new EngineHarness();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        Assert.False(h.Order("u1", "XAUUSD", "LONG", 1.0, sl: 2001.00).Ok);        // LONG stop above the market
        Assert.False(h.Order("u1", "XAUUSD", "LONG", 1.0, tp: 1999.00).Ok);        // LONG target below the market
        Assert.False(h.Order("u1", "XAUUSD", "SHORT", 1.0, sl: 1999.00).Ok);       // SHORT stop below the market
        Assert.False(h.Order("u1", "XAUUSD", "SHORT", 1.0, tp: 2001.00).Ok);       // SHORT target above the market
        Assert.False(h.Order("u1", "XAUUSD", "LONG", 1.0, sl: 1999.90).Ok);        // inside the minimum distance (0.30)
        Assert.True(h.Order("u1", "XAUUSD", "LONG", 1.0, sl: 1995.00, tp: 2010.00).Ok);
        Assert.DoesNotContain(h.Engine.GetOpenPositions("u1"), p => p.StopLoss is 2001.00 or 1999.00 or 1999.90);
    }

    [Fact]
    public void Rejects_insufficient_margin_and_too_many_positions()
    {
        var h = new EngineHarness(configure: o => o.MaxOpenPositions = 2);
        h.Quote("XAUUSD", 2000.00, 2000.20);
        Assert.True(h.Order("u1", "XAUUSD", "LONG", 45.0).Ok);                    // margin 90,009 of 100,000
        Assert.Contains("margin", h.Order("u1", "XAUUSD", "LONG", 10.0).Error, StringComparison.OrdinalIgnoreCase);
        Assert.True(h.Order("u1", "XAUUSD", "SHORT", 0.01).Ok);
        Assert.False(h.Order("u1", "XAUUSD", "SHORT", 0.01).Ok);                   // third position
    }
}

public sealed class EngineLifecycleTests
{
    [Fact]
    public void Stop_out_liquidates_below_the_margin_level()
    {
        var h = new EngineHarness();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        Assert.True(h.Order("u1", "XAUUSD", "LONG", 45.0).Ok);
        h.Engine.Step();
        Assert.Single(h.Engine.GetOpenPositions("u1"));

        h.Time.Advance(TimeSpan.FromSeconds(5));
        h.Quote("XAUUSD", 1985.00, 1985.20);                                       // equity 31,442 < 50 % of 90,009
        h.Engine.Step();

        Assert.Empty(h.Engine.GetOpenPositions("u1"));
        var trade = Assert.Single(h.Engine.GetClosedTrades("u1", 10));
        Assert.Equal(ExitReasons.StopOut, trade.ExitReason);
        Assert.Equal(1985.00, trade.ExitPrice, 6);                                 // a LONG closes at the bid
    }

    [Fact]
    public void Zero_overnight_positions_close_at_the_new_york_cutoff()
    {
        var h = new EngineHarness();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        Assert.True(h.Order("u1", "XAUUSD", "LONG", 1.0, zeroOvernight: true).Ok);
        Assert.True(h.Order("u1", "XAUUSD", "SHORT", 1.0, zeroOvernight: false).Ok);
        h.Engine.Step();

        h.Time.Now = new DateTimeOffset(2026, 12, 8, 21, 54, 0, TimeSpan.Zero);   // 16:54 New York
        h.Quote("XAUUSD", 2001.00, 2001.20);
        h.Engine.Step();
        Assert.Equal(2, h.Engine.GetOpenPositions("u1").Count);

        h.Time.Now = new DateTimeOffset(2026, 12, 8, 21, 56, 0, TimeSpan.Zero);   // 16:56 New York
        h.Quote("XAUUSD", 2001.00, 2001.20);
        h.Engine.Step();

        var open = Assert.Single(h.Engine.GetOpenPositions("u1"));
        Assert.Equal("SHORT", open.Side);
        var closed = Assert.Single(h.Engine.GetClosedTrades("u1", 10));
        Assert.Equal(ExitReasons.ZeroOvernight, closed.ExitReason);
    }

    [Fact]
    public void Summer_cutoff_follows_new_york_daylight_saving_time()
    {
        // Tuesday 2026-07-07: New York is on EDT (UTC-4), so 16:55 local is 20:55 UTC.
        var h = new EngineHarness(new DateTimeOffset(2026, 7, 7, 14, 0, 0, TimeSpan.Zero));
        h.Quote("XAUUSD", 2000.00, 2000.20);
        Assert.True(h.Order("u1", "XAUUSD", "LONG", 1.0).Ok);
        h.Engine.Step();

        h.Time.Now = new DateTimeOffset(2026, 7, 7, 20, 56, 0, TimeSpan.Zero);
        h.Quote("XAUUSD", 2000.00, 2000.20);
        h.Engine.Step();
        Assert.Equal(ExitReasons.ZeroOvernight, Assert.Single(h.Engine.GetClosedTrades("u1", 10)).ExitReason);
    }

    [Fact]
    public void Swap_is_charged_at_rollover_and_tripled_on_wednesday()
    {
        var h = new EngineHarness();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        Assert.True(h.Order("u1", "XAUUSD", "LONG", 1.0, zeroOvernight: false).Ok);
        Assert.True(h.Order("u1", "XAUUSD", "SHORT", 2.0, zeroOvernight: false).Ok);
        h.Engine.Step();

        h.Time.Now = new DateTimeOffset(2026, 12, 8, 22, 1, 0, TimeSpan.Zero);    // Tuesday 17:01 New York
        h.Engine.Step();
        var positions = h.Engine.GetOpenPositions("u1");
        Assert.Equal(-18.5, positions.Single(p => p.Side == "LONG").Swap, 6);
        Assert.Equal(2 * 4.2, positions.Single(p => p.Side == "SHORT").Swap, 6);

        h.Time.Now = new DateTimeOffset(2026, 12, 9, 22, 1, 0, TimeSpan.Zero);    // Wednesday 17:01 New York: x3
        h.Engine.Step();
        positions = h.Engine.GetOpenPositions("u1");
        Assert.Equal(-18.5 * 4, positions.Single(p => p.Side == "LONG").Swap, 6);
        Assert.Equal(2 * 4.2 * 4, positions.Single(p => p.Side == "SHORT").Swap, 6);

        h.Time.Now = new DateTimeOffset(2026, 12, 13, 12, 0, 0, TimeSpan.Zero);   // weekend after Friday's rollover: none
        h.Engine.Step();
        Assert.Equal(-18.5 * 6, h.Engine.GetOpenPositions("u1").Single(p => p.Side == "LONG").Swap, 6);
    }

    [Fact]
    public void Accounts_are_isolated_per_user()
    {
        var h = new EngineHarness();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        var order = h.Order("alice", "XAUUSD", "LONG", 1.0);
        Assert.True(order.Ok);

        Assert.Empty(h.Engine.GetOpenPositions("bob"));
        Assert.Equal(100_000, h.Engine.GetAccount("bob").Balance);
        Assert.False(h.Engine.ClosePosition("bob", order.Position!.PositionId, new ClosePaperPositionRequest()).Ok);
        Assert.Single(h.Engine.GetOpenPositions("alice"));
    }

    [Fact]
    public void Reset_is_only_allowed_for_sandbox()
    {
        var h = new EngineHarness();
        Assert.False(h.Engine.SwitchMode("u1", new SwitchAccountModeRequest("RANKED_100X", ResetBalance: true)).Ok);
        Assert.True(h.Engine.SwitchMode("u1", new SwitchAccountModeRequest("SANDBOX", ResetBalance: true)).Ok);
        Assert.Equal(500, h.Engine.SwitchMode("u1", new SwitchAccountModeRequest("PRO_500X")).Account.Leverage);
    }
}

public sealed class CopyTradingTests
{
    private sealed class FakeLeader : IStrategyTraderSource
    {
        public IReadOnlyList<StrategyView> Views { get; set; } = [];
        public event Action<LeaderOpenEvent>? LeaderOpened;
        public event Action<LeaderReduceEvent>? LeaderReduced;
        public event Action<LeaderCloseEvent>? LeaderClosed;
        public Func<string, IReadOnlyCollection<string>>? FollowedKeys { get; set; }
        public void Open(LeaderOpenEvent e) => LeaderOpened?.Invoke(e);
        public void Reduce(LeaderReduceEvent e) => LeaderReduced?.Invoke(e);
        public void Close(LeaderCloseEvent e) => LeaderClosed?.Invoke(e);
    }

    private static (EngineHarness H, FakeLeader Leader, CopyTradeService Copy) Build()
    {
        var h = new EngineHarness();
        var leader = new FakeLeader
        {
            Views =
            [
                new StrategyView("st-test", "Test EA", "TREND", AccountKinds.ShadowStrategy, "XAUUSD", null, true, 100_000, 1.5,
                    1_000, 0, 55, 1.4, 3, 20, 1, 1, true, [])
            ]
        };
        var universe = new StrategyUniverse([leader]);
        var tasks = new CopyTaskStore(h.Db);
        var options = Microsoft.Extensions.Options.Options.Create(h.Opts);
        var directory = new TraderDirectory(universe, h.Store, h.Engine, tasks, options, h.Time);
        var copy = new CopyTradeService(tasks, directory, h.Engine, h.Store, universe, h.Catalog, h.Fx, h.Market, options, h.Time,
            NullLogger<CopyTradeService>.Instance);
        return (h, leader, copy);
    }

    [Fact]
    public void Mirrors_open_and_close_of_the_leader()
    {
        var (h, leader, copy) = Build();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        var created = copy.Create("follower", new CreateCopyTaskRequest("st-test", "FIXED_LOT", 0.5, MaxRiskUsd: 0, ExitMode: "MIRROR_AUTO"));
        Assert.True(created.Ok, created.Error);

        leader.Open(new LeaderOpenEvent("st-test", "k1", "XAUUSD", true, 2.0, 1999.0, 1990.0, 2020.0, 100_000));
        var mirrored = Assert.Single(h.Engine.GetOpenPositions("follower"));
        Assert.Equal("LONG", mirrored.Side);
        Assert.Equal(0.5, mirrored.Lots, 6);
        Assert.Equal(2000.20, mirrored.EntryPrice, 6);       // the follower trades at the current quote
        Assert.Equal(1990.0, mirrored.StopLoss, 6);
        Assert.Equal(2020.0, mirrored.TakeProfit, 6);
        Assert.Equal(1, copy.List("follower").Single().CopiedTradesCount);

        leader.Close(new LeaderCloseEvent("st-test", "k1"));
        Assert.Empty(h.Engine.GetOpenPositions("follower"));
        Assert.Equal(ExitReasons.CopyExit, Assert.Single(h.Engine.GetClosedTrades("follower", 10)).ExitReason);
        Assert.NotEqual(0, copy.List("follower").Single().CopiedNetPnlUsd);
    }

    [Fact]
    public void Proportional_sizing_keeps_the_usd_exposure_of_a_different_contract_and_mirrors_once()
    {
        var (h, leader, copy) = Build();
        h.Quote("NAS100", 21000.00, 21000.50);
        Assert.True(copy.Create("p", new CreateCopyTaskRequest("st-test", "PROPORTIONAL", 0, MaxRiskUsd: 0)).Ok);

        // Broker NAS100: about 1 USD per point and lot; arena NAS100: 20 USD. 2 broker lots on equal equity → 0.1 arena lots.
        var open = new LeaderOpenEvent("st-test", "k3", "NAS100", true, 2.0, 21000, 0, 0, 100_000, LeaderValuePerUnitUsd: 1.0);
        leader.Open(open);
        leader.Open(open);                                                   // reported twice: mirrored once
        Assert.Equal(0.1, Assert.Single(h.Engine.GetOpenPositions("p")).Lots, 6);
    }

    [Fact]
    public void Proportional_and_risk_sizing_and_margin_skip()
    {
        var (h, leader, copy) = Build();
        h.Quote("XAUUSD", 2000.00, 2000.20);
        Assert.True(copy.Create("p", new CreateCopyTaskRequest("st-test", "PROPORTIONAL", 0, MaxRiskUsd: 0)).Ok);
        Assert.True(copy.Create("r", new CreateCopyTaskRequest("st-test", "RISK_PCT", 0, MaxRiskUsd: 510)).Ok);
        Assert.True(copy.Create("big", new CreateCopyTaskRequest("st-test", "FIXED_LOT", 50, MaxRiskUsd: 0)).Ok);

        // Leader: 2 lots on 50,000 equity; followers have 100,000 → 4 lots. Risk: 510 / (10.2 * 100) = 0.5 lots.
        leader.Open(new LeaderOpenEvent("st-test", "k2", "XAUUSD", true, 2.0, 2000.2, 1990.0, 0, 50_000));
        Assert.Equal(4.0, h.Engine.GetOpenPositions("p").Single().Lots, 6);
        Assert.Equal(0.5, h.Engine.GetOpenPositions("r").Single().Lots, 6);

        Assert.Empty(h.Engine.GetOpenPositions("big"));                       // 50 lots need 100,010 margin
        var skipped = copy.List("big").Single();
        Assert.Equal(1, skipped.SkippedCount);
        Assert.Contains("margin", skipped.LastSkipReason, StringComparison.OrdinalIgnoreCase);
    }
}
