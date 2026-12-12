using QuantMonitor.Api.Arena;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>
/// A leader's partial closes are owed to the copies: they wait for a tradable quote, and reductions smaller than
/// the minimum lot add up instead of being dropped ("只修了一部分": TradingEngine.Lifecycle.cs:103,111-115).
/// </summary>
public sealed class CopyReduceTests
{
    private static PositionState Open(EngineHarness h, double lots)
    {
        h.Quote("XAUUSD", 2650.0, 2650.2);
        var result = h.Order("u1", "XAUUSD", "LONG", lots);
        Assert.True(result.Ok, result.Error);
        return h.Store.OpenPositions.Single(p => p.PositionId == result.Position!.PositionId);
    }

    [Fact]
    public void Reductions_below_the_minimum_lot_add_up_instead_of_being_dropped()
    {
        var h = new EngineHarness();
        var copy = Open(h, 0.05);

        // Three 10% leader reductions: 0.005, then 0.0095, then 0.01355 lots owed in total (minimum lot 0.01).
        h.Engine.RequestSystemReduce(copy, 0.1, ExitReasons.CopyExit);
        h.Engine.RequestSystemReduce(copy, 0.1, ExitReasons.CopyExit);
        Assert.Equal(0.05, copy.Lots, 6);
        h.Engine.RequestSystemReduce(copy, 0.1, ExitReasons.CopyExit);

        Assert.Equal(0.04, copy.Lots, 6);                                  // before: 0.05 forever
        Assert.Equal(0.036450, copy.PendingReduceToLots!.Value, 6);        // the sub-step rest stays owed
    }

    [Fact]
    public void A_reduction_without_a_tradable_quote_is_executed_at_the_next_one()
    {
        var h = new EngineHarness();
        var copy = Open(h, 0.10);

        h.Time.Advance(TimeSpan.FromMinutes(5));                          // no quote since: stale, not tradable
        h.Engine.RequestSystemReduce(copy, 0.5, ExitReasons.CopyExit);
        Assert.Equal(0.10, copy.Lots, 6);                                  // owed, not executed
        var stored = new AccountStore(h.Db, h.Opts, h.Time).OpenPositions.Single(p => p.PositionId == copy.PositionId);
        Assert.Equal(0.05, stored.PendingReduceToLots!.Value, 6);          // survives a restart

        h.Quote("XAUUSD", 2651.0, 2651.2);
        h.Engine.Step();
        Assert.Equal(0.05, copy.Lots, 6);                                  // before: the reduction was lost
    }
}
