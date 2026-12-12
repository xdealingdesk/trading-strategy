using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Operator;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class OwnerMarketStreamTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-12-11T20:00:00.789Z");
    private static readonly long Stamp = Now.AddHours(2).ToUnixTimeMilliseconds();
    private static readonly OwnerBinding Gold = new(1, "gold", "Gold", 101, "XAUUSD.", "H1", 12, Now.AddDays(-1));
    private static readonly OwnerBinding Index = new(2, "index", "Index", 102, "NAS100.", "H1", 13, Now.AddDays(-1));

    private static OwnerMarketStream Start(bool enabled = true)
    {
        var stream = new OwnerMarketStream(new OwnerDeskOptions { Enabled = enabled, Strategies = [Gold, Index] });
        stream.Connect();
        return stream;
    }

    private static void Tick(OwnerMarketStream stream, string symbol = "XAUUSD.", long? ms = null,
        double bid = 3000.11, double ask = 3000.42, bool polled = false, int? offset = 7200)
    {
        var time = ms ?? Stamp;
        stream.Accept(stream.Current, symbol, bid, ask, time / 1000, time, offset, Now, polled);
    }

    private static Dictionary<ulong, BrokerBook> Books(bool open)
    {
        OpenPositionDto position = new(111, Gold.Login, 1, Gold.Symbol, "LONG", .1, 3000, 3001, 2900,
            0, 10, 0, Now.ToUnixTimeSeconds(), "");
        return new()
        {
            [Gold.Login] = new(Gold.Login, "Test", "Group", "USD", Now, true,
                10000, open ? 10010 : 10000, [], open ? [position] : [])
        };
    }

    [Fact]
    public void ExactBindingsOnlyAndNoUntrustedQuoteTime()
    {
        var stream = Start();
        var waiter = stream.Changed;
        Assert.True(stream.Owns(Gold.Login));
        Assert.False(stream.Owns(777));
        foreach (var symbol in new[] { "XAUUSD", "XAUUSD.stp", "xauusd.", "GOLD", "EURUSD." }) Tick(stream, symbol);
        Tick(stream, bid: 0);
        Tick(stream, bid: double.NaN);
        Tick(stream, ask: double.PositiveInfinity);
        Tick(stream, ask: 3000);
        Tick(stream, offset: null);
        Tick(stream, offset: 70000);
        Tick(stream, ms: 0);
        Tick(stream, ms: long.MaxValue);
        Tick(stream, ms: Stamp + 2500);
        stream.Accept(stream.Current, Gold.Symbol, 1, 2, 123, Stamp, 7200, Now, polled: true);
        Assert.Empty(stream.Read(Now));
        Assert.False(waiter.IsCompleted);

        var disabled = Start(false);
        Tick(disabled);
        Assert.False(disabled.Owns(Gold.Login));
        Assert.Empty(disabled.Read(Now));
    }

    [Fact]
    public async Task BroadcastFansOutAndPricesUseBrokerPrecisionAndSourceTime()
    {
        var stream = Start();
        stream.SetDigits(Gold.Symbol, 2);
        stream.SetDigits(Index.Symbol, 1);
        var one = stream.Changed;
        var two = stream.Changed;
        Tick(stream);
        await Task.WhenAll(one, two).WaitAsync(TimeSpan.FromSeconds(1));
        Assert.False(stream.Changed.IsCompleted);
        var time = Now.AddHours(3).ToUnixTimeSeconds();
        stream.Accept(stream.Current, Index.Symbol, 1000.1, 1002.5, time, 0, 10800, Now, polled: false);
        var quotes = stream.Read(Now);
        Assert.Equal(new OwnerQuote(1, Gold.Symbol, 3000.11, 3000.42, Now, true, 2), quotes[0]);
        Assert.Equal(new OwnerQuote(2, Index.Symbol, 1000.1, 1002.5,
            DateTimeOffset.FromUnixTimeSeconds(time - 10800), true, 1), quotes[1]);
        Assert.False(stream.Read(Now.AddMilliseconds(-1))[0].Fresh);
        Assert.True(stream.Read(Now.AddSeconds(5))[0].Fresh);
        Assert.False(stream.Read(Now.AddMilliseconds(5001))[0].Fresh);
    }

    [Fact]
    public void WeekendPollAndLateCallbacksCannotFreshenOrRollBackTheBook()
    {
        var stream = Start();
        Tick(stream, ms: Stamp - 86_400_000, polled: true);
        Assert.False(Assert.Single(stream.Read(Now)).Fresh);
        var waiting = stream.Changed;
        Tick(stream); // new tick with the same price
        Assert.True(waiting.IsCompletedSuccessfully);
        var next = stream.Changed;
        Tick(stream, ms: Stamp - 200, bid: 2997);
        Tick(stream, ms: Stamp - 100, bid: 2998, polled: true);
        Tick(stream, bid: 2999, polled: true);
        Tick(stream);
        Assert.False(next.IsCompleted);
        Assert.Equal(3000.11, Assert.Single(stream.Read(Now)).Bid);
        Assert.Equal(Now, Assert.Single(stream.Read(Now)).TimeUtc);
    }

    [Fact]
    public async Task LatestBookReplacesOpenPositionsAndRefreshWorkIsBounded()
    {
        var stream = Start();
        var waiter = stream.Changed;
        stream.SetBooks(stream.Current, Books(true));
        Assert.True(waiter.IsCompletedSuccessfully);
        Assert.Single(stream.Books[Gold.Login].Positions);
        for (var i = 0; i < 1000; ++i) stream.TickChanged(Gold.Symbol);
        await stream.WaitForRefreshAsync(default).AsTask().WaitAsync(TimeSpan.FromSeconds(1));
        Assert.Empty(stream.Read(Now)); // no unadjusted callback prices cross to the owner
        var closed = stream.Changed;
        stream.SetBooks(stream.Current, Books(false));
        Assert.True(closed.IsCompletedSuccessfully);
        Assert.Empty(stream.Books[Gold.Login].Positions);
        Tick(stream);
        stream.TickChanged("XAUUSD.other");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
        var pending = stream.WaitForRefreshAsync(timeout.Token);
        Assert.False(pending.IsCompleted);
        stream.RequestRefresh();
        await pending;
    }

    [Fact]
    public void FirstQuoteLogIsPerSymbolPerConnectionAndRequiresARealTick()
    {
        var stream = Start();
        var session = stream.Current!;
        Assert.Null(stream.FirstQuoteForLog(session, Gold.Symbol, Now));
        Tick(stream, ms: Stamp - 60000);
        Tick(stream, Index.Symbol);
        Assert.False(stream.FirstQuoteForLog(session, Gold.Symbol, Now)!.Fresh);
        Assert.True(stream.FirstQuoteForLog(session, Index.Symbol, Now)!.Fresh);
        Tick(stream);
        Assert.Null(stream.FirstQuoteForLog(session, Gold.Symbol, Now));
        stream.Disconnect();
        stream.Connect();
        Tick(stream);
        Assert.True(stream.FirstQuoteForLog(stream.Current!, Gold.Symbol, Now)!.Fresh);
    }

    [Fact]
    public void DisconnectedSessionsCannotPublishOldPricesOrPositions()
    {
        var stream = Start();
        var prior = stream.Current;
        Tick(stream);
        stream.SetBooks(prior, Books(true));
        var disconnect = stream.Changed;
        stream.Disconnect();
        Assert.True(disconnect.IsCompletedSuccessfully);
        Assert.Empty(stream.Read(Now));
        Assert.Empty(stream.Books);
        stream.Connect();
        stream.SetBooks(prior, Books(true));
        stream.Accept(prior, Gold.Symbol, 1, 2, Stamp / 1000, Stamp, 7200, Now, polled: true);
        Assert.Empty(stream.Books);
        Assert.Empty(stream.Read(Now));
        Tick(stream);
        Assert.True(Assert.Single(stream.Read(Now)).Fresh);
    }
}
