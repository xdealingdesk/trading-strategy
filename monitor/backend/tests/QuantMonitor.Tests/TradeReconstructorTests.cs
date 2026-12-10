using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Models;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class TradeReconstructorTests
{
    [Fact]
    public void BuildRoundTrips_PairsEntryAndExitWithAuthoritativeCommissionAndSwap()
    {
        var deals = new List<MqDealDto>
        {
            new(1, 0, 0, 881001, 0, "", "BALANCE", "IN", 0, 0, 0, 0, 100_000, 0, 0, 0, 100_000, 1_700_000_000, "DEALER", "Deposit"),
            new(2, 101, 5001, 881001, 20262101, "XAUUSD", "BUY", "IN", 0.50, 2800.00, 2790.00, 2820.00, 0, -1.75, 0, 0, -1.75, 1_700_010_000, "EXPERT", "S1 Entry"),
            new(3, 102, 5001, 881001, 20262101, "XAUUSD", "SELL", "OUT", 0.50, 2812.00, 2790.00, 2820.00, 600.00, -1.75, 0, -0.50, 597.75, 1_700_013_600, "TP", "S1 Exit")
        };

        var capital = TradeReconstructor.ExtractInitialCapital(deals);
        Assert.Equal(100_000, capital);

        var trades = TradeReconstructor.BuildRoundTrips(deals, capital);
        Assert.Single(trades);

        var t = trades[0];
        Assert.Equal(5001UL, t.PositionId);
        Assert.Equal("LONG", t.Side);
        Assert.Equal(2800.00, t.EntryPrice);
        Assert.Equal(2812.00, t.ExitPrice);
        Assert.Equal(600.00, t.GrossProfit);
        Assert.Equal(-3.50, t.Commission); // Entry (-1.75) + Exit (-1.75)
        Assert.Equal(-0.50, t.Fee);
        Assert.Equal(0.0, t.Swap);
        Assert.Equal(596.00, t.NetProfit); // 600 - 3.50 - 0.50
        Assert.Equal(60.0, t.HoldMinutes);
        Assert.Equal("TP", t.ExitReason);
    }

    [Fact]
    public void BuildRoundTrips_HandlesPartialExitsProportionally()
    {
        var deals = new List<MqDealDto>
        {
            new(10, 201, 6001, 881002, 20262102, "XAUUSD", "SELL", "IN", 1.00, 2850.00, 2865.00, 2820.00, 0, -4.00, 0, 0, -4.00, 1_700_020_000, "EXPERT", "S2 Short"),
            new(11, 202, 6001, 881002, 20262102, "XAUUSD", "BUY", "OUT", 0.50, 2840.00, 2865.00, 2820.00, 500.00, -2.00, 0, 0, 498.00, 1_700_023_600, "EXPERT", "Partial 1"),
            new(12, 203, 6001, 881002, 20262102, "XAUUSD", "BUY", "OUT", 0.50, 2830.00, 2865.00, 2820.00, 1000.00, -2.00, -1.50, 0, 996.50, 1_700_027_200, "TP", "Partial 2")
        };

        var trades = TradeReconstructor.BuildRoundTrips(deals, 100_000);
        Assert.Equal(2, trades.Count);
        Assert.All(trades, t => Assert.Equal("SHORT", t.Side));
        Assert.Equal(-4.00, trades[0].Commission); // half entry (-2) + exit (-2)
        Assert.Equal(496.00, trades[0].NetProfit);
        Assert.Equal(-4.00, trades[1].Commission); // half entry (-2) + exit (-2)
        Assert.Equal(994.50, trades[1].NetProfit); // 1000 - 4 - 1.50
    }
}
