using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Library;
using QuantMonitor.Api.Services;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>
/// A private copy of Fixtures\library (files written from the telemetry formats; real files from the server can be
/// added there later – assertions only touch the magics below and tolerate extra files).
/// </summary>
internal sealed class LibraryFixture : IDisposable
{
    public static readonly DateTimeOffset Now = new(2026, 12, 11, 14, 15, 0, TimeSpan.Zero);

    public LibraryFixture()
    {
        Dir = Path.Combine(Path.GetTempPath(), "tx-library-tests", Guid.NewGuid().ToString("N"));
        Copy(Path.Combine(AppContext.BaseDirectory, "Fixtures", "library"), Dir);
        Time = new ManualTime(Now);
        Catalog = new SymbolCatalog(new ArenaOptions());
        Reader = new StrategyLibraryReader(
            Microsoft.Extensions.Options.Options.Create(new StrategyLibraryOptions { TelemetryDir = Dir, Enabled = true, StaleSeconds = 90 }),
            Catalog, Time, NullLogger<StrategyLibraryReader>.Instance);
    }

    public string Dir { get; }
    public ManualTime Time { get; }
    public SymbolCatalog Catalog { get; }
    public StrategyLibraryReader Reader { get; }

    public void Append(string file, string text) => File.AppendAllText(Path.Combine(Dir, file), text);

    public void Dispose()
    {
        try { Directory.Delete(Dir, recursive: true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    private static void Copy(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (var file in Directory.EnumerateFiles(from)) File.Copy(file, Path.Combine(to, Path.GetFileName(file)));
        foreach (var dir in Directory.EnumerateDirectories(from)) Copy(dir, Path.Combine(to, Path.GetFileName(dir)));
    }
}

public sealed class StrategyLibraryTests
{
    private const string SignalsHeader = "utc,seq,strategy_id,magic,symbol,mode,action,price,lots,sl,tp,reason,ticket";

    [Fact]
    public void Reader_MapsTelemetryToTheContract_AndNeverExposesLoginServerOrFolder()
    {
        using var f = new LibraryFixture();
        f.Reader.PollOnce();

        var all = f.Reader.GetStrategies();
        var status = f.Reader.GetStatus();
        Assert.True(status.Configured);
        Assert.Equal(all.Count, status.Strategies);
        Assert.Equal(all.Select(s => s.Magic).Order(), all.Select(s => s.Magic));
        Assert.DoesNotContain(all, s => s.Magic == 20269999);              // archive\ and *.tmp are ignored
        Assert.Equal("2026-12-11T14:14:40Z", status.LastUpdateUtc);

        var grid = all.Single(s => s.Magic == 20263210);
        Assert.Equal(("tx-grid", "Hedged Grid", "GRID", "EXTREME"), (grid.StrategyId, grid.Name, grid.Family, grid.RiskClass));
        Assert.Equal(("SHADOW", true, "AUDCAD", "M15"), (grid.RunMode, grid.IsSimulated, grid.Symbol, grid.Timeframe));
        Assert.True(grid.Online);
        Assert.Equal("2026-12-11T14:14:36Z", grid.UpdatedUtc);
        Assert.Equal(("IN_POSITION", 12.5, "NEUTRAL"), (grid.Stage, grid.Score, grid.Bias));
        Assert.Equal(0.93671, grid.TriggerPrice);
        Assert.Equal("long 1/8 short 1/8; net +0.00 lots; floating -0.38", grid.Note);
        Assert.Null(grid.HaltReason);
        Assert.Equal(("HEDGED", 2, 0.02, (double?)0.93734, -0.38),
            (grid.Position.Side, grid.Position.Layers, grid.Position.Lots, grid.Position.AvgPrice, grid.Position.FloatingPnl));
        Assert.Null(grid.LastSignal);                                       // 1.3.0 wrote an empty action after a restart
        Assert.Equal("lib-20263210", grid.TraderId);
        Assert.Empty(grid.Backtests);
        Assert.Equal((10000.0, 9999.62, -0.38), (grid.AllocatedCapital, grid.Equity, grid.TodayPnl));

        Assert.Null(all.Single(s => s.Magic == 20263211).LastSignal);       // 1.3.1 writes null

        var ema = all.Single(s => s.Magic == 20263010);
        Assert.Null(ema.TriggerPrice);                                      // the EA reports 0
        Assert.Equal("FLAT", ema.Position.Side);
        Assert.Null(ema.Position.AvgPrice);
        Assert.Equal(("CLOSE_SHORT", "2026-12-11T12:00:00Z", 2665.0), (ema.LastSignal!.Action, ema.LastSignal.Utc, ema.LastSignal.Price));
        Assert.Equal(2, ema.Backtests.Count);
        var bt = ema.Backtests[0];
        Assert.Equal(("2025 全年", "2025-01-01T00:00:00Z", "2026-01-01T00:00:00Z", "TESTER", "1-minute OHLC"),
            (bt.Label, bt.FromUtc, bt.ToUtc, bt.Engine, bt.Model));
        Assert.Equal((116, Math.Round(39 * 100.0 / 116, 2), 551.23, 5.51, 1.233, 7.06, false),
            (bt.Trades, bt.WinRatePct, bt.NetPnl, bt.ReturnPct, bt.ProfitFactor, bt.MaxDrawdownPct, bt.Halted));
        Assert.Equal("2026 年 1–11 月", ema.Backtests[1].Label);
        Assert.True(ema.Backtests[1].Halted);

        var json = JsonSerializer.Serialize(new object[]
        {
            all, status, f.Reader.GetSignals(200), f.Reader.GetStrategy(20263210)!, f.Reader.GetStrategy(20263010)!
        });
        Assert.DoesNotContain("1000001", json);
        Assert.DoesNotContain("Broker-Server", json);
        Assert.DoesNotContain("tx-library-tests", json);
    }

    [Fact]
    public void Detail_HasPositionsSignalsTradesNewestFirst_AndTheClosedTradeEquityCurve()
    {
        using var f = new LibraryFixture();
        f.Reader.PollOnce();
        Assert.Null(f.Reader.GetStrategy(42));

        var grid = f.Reader.GetStrategy(20263210)!;
        var p = grid.Positions[0];
        Assert.Equal((1L, "LONG", 0.01, 0.93734, (double?)0.93164, (double?)null, "2026-12-11T14:12:27Z", 0.10),
            (p.Ticket, p.Side, p.Lots, p.Price, p.Sl, p.Tp, p.OpenedUtc, p.Pnl));
        Assert.Equal([2L, 1L], grid.Signals.Select(s => s.Seq));
        Assert.Equal(("AUDCAD", "Hedged Grid", (long?)2, true, (double?)null), (grid.Signals[0].Symbol, grid.Signals[0].Name, grid.Signals[0].Ticket, grid.Signals[0].IsSimulated, grid.Signals[0].Tp));
        Assert.Empty(grid.Trades);
        Assert.Empty(grid.EquityCurve);

        var ema = f.Reader.GetStrategy(20263010)!;
        Assert.Equal([3L, 1L], ema.Trades.Select(t => t.Ticket));
        var last = ema.Trades[0];
        Assert.Equal(("SHORT", "XAUUSD", "2026-12-11T10:00:00Z", -100.0, -1.40, -101.40, "Exit; opposite signal"),
            (last.Side, last.Symbol, last.EntryUtc, last.Gross, last.Commission, last.Net, last.Reason));
        Assert.Equal(
            [("2026-12-10T09:00:05Z", 10000.0), ("2026-12-10T15:30:00Z", 10398.6), ("2026-12-11T12:00:00Z", 10297.2)],
            ema.EquityCurve.Select(e => (e.T, e.Equity)));

        // A file started by an older core (no ticket column) that kept growing after the upgrade.
        Assert.Equal([4L, 3L, 2L, 1L], ema.Signals.Select(s => s.Seq));
        Assert.Equal([3L, 3L, null, null], ema.Signals.Select(s => s.Ticket));

        var newest = f.Reader.GetSignals(2);
        Assert.Equal([(20263210L, 2L), (20263210L, 1L)], newest.Select(s => (s.Magic, s.Seq)));
    }

    [Fact]
    public void Reader_ReadsAppendedRows_WaitsForCompleteLines_AndStartsAgainWhenAFileIsReplaced()
    {
        using var f = new LibraryFixture();
        Assert.All(f.Reader.PollOnce().Signals, s => Assert.True(s.History));

        const string file = "tx_signals_20263211.csv";
        f.Append(file, "2026-12-11T14:16:00Z,2,tx-grid,20263211,XAUUSD.,SHADOW,OPEN_LONG,2650.00,0.01,2630.00,0.00,Grid L 2,8");
        Assert.Empty(f.Reader.PollOnce().Signals);                          // partial last line: not yet
        f.Append(file, "\n");
        var appended = Assert.Single(f.Reader.PollOnce().Signals);
        Assert.False(appended.History);
        Assert.Equal(8, appended.Row.Ticket);

        // Ledger reset: the file is replaced by a new, shorter one.
        File.WriteAllText(Path.Combine(f.Dir, file),
            SignalsHeader + "\n2026-12-11T14:20:00Z,1,tx-grid,20263211,XAUUSD.,SHADOW,OPEN_SHORT,2660.00,0.01,2680.00,0.00,Grid S 1,1\n");
        var replaced = Assert.Single(f.Reader.PollOnce().Signals);
        Assert.False(replaced.History);
        Assert.Equal("OPEN_SHORT", replaced.Row.Action);
        Assert.Single(f.Reader.GetStrategy(20263211)!.Signals);
    }

    [Fact]
    public void Reader_KeepsTheLastGoodSnapshot_AndReportsStaleStrategiesOffline()
    {
        using var f = new LibraryFixture();
        f.Reader.PollOnce();

        File.WriteAllText(Path.Combine(f.Dir, "tx_strategy_20263211.json"), "{ \"schema\": 1, \"magic\": 2026");   // torn write
        f.Reader.PollOnce();
        var grid = f.Reader.GetStrategies().Single(s => s.Magic == 20263211);
        Assert.Equal("ARMED", grid.Stage);
        Assert.True(grid.Online);

        f.Time.Advance(TimeSpan.FromMinutes(2));
        f.Reader.PollOnce();
        Assert.All(f.Reader.GetStrategies(), s => Assert.False(s.Online));
        Assert.Equal(0, f.Reader.GetStatus().Online);
        Assert.Empty(new LibraryTrenchSignalSource(f.Reader).GetSignals());  // offline is never "a signal"
    }

    [Fact]
    public void RealMoney_OnlyForLiveOnARealAccount_LiveOnADemoAccountIsStillSimulated()
    {
        using var f = new LibraryFixture();
        var template = File.ReadAllText(Path.Combine(f.Dir, "tx_strategy_20263010.json"));
        void AddInstance(long magic, string accountMode)
        {
            File.WriteAllText(Path.Combine(f.Dir, $"tx_strategy_{magic}.json"), template
                .Replace("20263010", magic.ToString())
                .Replace("\"account_mode\": \"REAL\"", $"\"account_mode\": \"{accountMode}\"")
                .Replace("\"run_mode\": \"SHADOW\"", "\"run_mode\": \"LIVE\""));
            File.WriteAllText(Path.Combine(f.Dir, $"tx_signals_{magic}.csv"), SignalsHeader + "\n"
                + $"2026-12-11T14:00:00Z,1,tx-ema,{magic},XAUUSD.,LIVE,OPEN_LONG,2650.00,0.10,2630.00,0.00,EMA cross up,77\n");
        }
        AddInstance(20268001, "DEMO");
        AddInstance(20268002, "REAL");
        var h = new EngineHarness(LibraryFixture.Now);
        var fills = new FillFeed(h.Db, h.Engine, h.Store, Microsoft.Extensions.Options.Options.Create(h.Opts), h.Time);
        var source = new LibraryTraderSource(f.Reader, f.Catalog, h.Fx, fills, f.Time, NullLogger<LibraryTraderSource>.Instance);
        f.Reader.PollOnce();

        var all = f.Reader.GetStrategies();
        Assert.Equal(("SHADOW", true), (all.Single(s => s.Magic == 20263010).RunMode, all.Single(s => s.Magic == 20263010).IsSimulated));
        Assert.Equal(("LIVE", true), (all.Single(s => s.Magic == 20268001).RunMode, all.Single(s => s.Magic == 20268001).IsSimulated));
        Assert.Equal(("LIVE", false), (all.Single(s => s.Magic == 20268002).RunMode, all.Single(s => s.Magic == 20268002).IsSimulated));
        Assert.True(Assert.Single(f.Reader.GetStrategy(20268001)!.Signals).IsSimulated);      // a LIVE fill on demo = play money
        Assert.False(Assert.Single(f.Reader.GetStrategy(20268002)!.Signals).IsSimulated);

        var views = source.Views;
        Assert.Equal(AccountKinds.ShadowStrategy, views.Single(v => v.TraderId == "lib-20268001").AccountKind);
        Assert.Equal(AccountKinds.LiveStrategy, views.Single(v => v.TraderId == "lib-20268002").AccountKind);
    }

    [Fact]
    public void LibraryInstances_AreArenaTraders_FeedTheTapeAndTrenches_AndLeadCopyTrading()
    {
        using var f = new LibraryFixture();
        var h = new EngineHarness(LibraryFixture.Now);
        var fills = new FillFeed(h.Db, h.Engine, h.Store, Microsoft.Extensions.Options.Options.Create(h.Opts), h.Time);
        var source = new LibraryTraderSource(f.Reader, f.Catalog, h.Fx, fills, f.Time, NullLogger<LibraryTraderSource>.Instance);
        var opens = new List<LeaderOpenEvent>();
        var closes = new List<LeaderCloseEvent>();
        source.LeaderOpened += opens.Add;
        source.LeaderClosed += closes.Add;

        f.Reader.PollOnce();
        Assert.Empty(opens);                                                // existing rows are history
        Assert.Empty(closes);

        // Tape back-fill: XAUUSD rows of the last 24 hours (AUDCAD is not an arena market, one row is 29 h old).
        var tape = fills.Recent(null, 50, null);
        Assert.Equal(4, tape.Count);
        Assert.All(tape, t => Assert.Equal("XAUUSD", t.Symbol));
        var closed = tape.Single(t => t.IsClose && t.RealizedPnlUsd is not null);
        Assert.Equal(-101.40, closed.RealizedPnlUsd);
        Assert.Equal(0.2 * 2665.0 * 100.0, closed.NotionalUsd, 2);           // lots × price × value_per_unit

        var views = source.Views;
        var audcad = views.Single(v => v.TraderId == "lib-20263210");
        Assert.Equal("AUDCAD is not traded in the arena.", audcad.CopyBlockedReason);
        Assert.Empty(audcad.Positions);
        var gold = views.Single(v => v.TraderId == "lib-20263211");
        Assert.Equal((AccountKinds.ShadowStrategy, "Hedged Grid · XAUUSD M15", "XAUUSD"), (gold.AccountKind, gold.Name, gold.PrimarySymbol));
        Assert.Equal("lib-20263211-7", Assert.Single(gold.Positions).Key);
        var ema = views.Single(v => v.TraderId == "lib-20263010");
        Assert.Equal((0.2, 0.2, 2.97), (ema.AvgLongLots, ema.AvgShortLots, ema.Return30dPct));

        var trenches = new LibraryTrenchSignalSource(f.Reader).GetSignals();
        var breakout = Assert.Single(trenches, t => t.Column == "BREAKOUT");
        Assert.Equal(("XAUUSD", 72.5, "next layer armed at 2662.00", "GRID", "LONG"),
            (breakout.Symbol, breakout.ProgressPct, breakout.Title, breakout.CatalystTag, breakout.DirectionBias));
        var setup = Assert.Single(trenches, t => t.Column == "SETUP");
        Assert.Equal(("TREND", 40.0), (setup.CatalystTag, setup.ProgressPct));

        // New rows are leader events, paired by ticket.
        const string file = "tx_signals_20263211.csv";
        f.Append(file, "2026-12-11T14:15:00Z,2,tx-grid,20263211,XAUUSD.,SHADOW,OPEN_LONG,2650.00,0.01,2630.00,0.00,Grid L 2,8\n");
        f.Reader.PollOnce();
        var open = Assert.Single(opens);
        Assert.Equal(("lib-20263211-8", "XAUUSD", true, 0.01, 2650.0, 2630.0), (open.LeaderPositionKey, open.Symbol, open.IsLong, open.Lots, open.Price, open.StopLoss));
        Assert.Equal((100.0, 10006.30), (open.LeaderValuePerUnitUsd, open.LeaderEquityUsd));

        f.Append(file, "2026-12-11T14:15:00Z,3,tx-grid,20263211,XAUUSD.,SHADOW,CLOSE_LONG,2652.00,0.01,2630.00,0.00,Grid exit,8\n");
        f.Reader.PollOnce();
        Assert.Equal("lib-20263211-8", Assert.Single(closes).LeaderPositionKey);

        // A copied position that is not in the strategy's fresh snapshot any more was closed unseen: close it.
        source.FollowedKeys = id => id == "lib-20263211" ? ["lib-20263211-5", "lib-20263211-7"] : [];
        f.Reader.PollOnce();
        Assert.Equal(["lib-20263211-8", "lib-20263211-5"], closes.Select(c => c.LeaderPositionKey));   // ticket 7 is still open
    }

    [Fact]
    public void QuoteBridge_UsesTheTickTimeAndTheBrokerSessionFlag()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "Fixtures", "library", "tradingx_live_quotes.json");
        var (quotes, writtenAt) = LiveQuoteBridgeService.TryParse(path)!.Value;
        Assert.Equal(DateTimeOffset.FromUnixTimeSeconds(1796998476), writtenAt);
        Assert.Equal(DateTimeOffset.FromUnixTimeSeconds(1796998462), quotes.Single(q => q.Symbol == "A50").TimeUtc);
        Assert.False(quotes.Single(q => q.Symbol == "USOil").SessionOpen);

        var h = new EngineHarness(DateTimeOffset.FromUnixTimeSeconds(1796998480));
        h.Market.ApplyQuotes(quotes, QuoteSources.LondonMt5, writtenAt);
        h.Catalog.TryGet("WTI", out var wti);
        h.Catalog.TryGet("NAS100", out var nas);
        Assert.Equal(MarketStatus.Closed, h.Market.GetState(wti).Status);   // USOil → WTI, closed by the broker's flag
        Assert.Equal(MarketStatus.Open, h.Market.GetState(nas).Status);
        Assert.Equal(26039.0, h.Market.GetQuote("NAS100")!.Bid);            // used exactly as received
        Assert.Equal(QuoteSources.LondonMt5, h.Market.GetQuote("NAS100")!.Source);
    }

    [Fact]
    public async Task LibraryRoutes_FollowTheContract()
    {
        using var f = new LibraryFixture();
        using var factory = TestApp.Create(new Dictionary<string, string?>
        {
            ["StrategyLibrary:Enabled"] = "true",
            ["StrategyLibrary:TelemetryDir"] = f.Dir
        });
        using var client = factory.CreateClient();

        var status = await client.GetFromJsonAsync<JsonElement>("/api/library/status");
        Assert.True(status.GetProperty("configured").GetBoolean());
        Assert.True(status.GetProperty("strategies").GetInt32() >= 3);

        var listText = await client.GetStringAsync("/api/library/strategies");
        Assert.DoesNotContain("Broker-Server", listText);
        Assert.DoesNotContain("1000001", listText);
        var grid = JsonDocument.Parse(listText).RootElement.EnumerateArray().Single(e => e.GetProperty("magic").GetInt64() == 20263210);
        Assert.True(grid.GetProperty("isSimulated").GetBoolean());
        Assert.Equal(JsonValueKind.Null, grid.GetProperty("lastSignal").ValueKind);
        Assert.Equal(0.93734, grid.GetProperty("position").GetProperty("avgPrice").GetDouble());
        Assert.Equal("lib-20263210", grid.GetProperty("traderId").GetString());

        var detail = await client.GetFromJsonAsync<JsonElement>("/api/library/strategies/20263010");
        Assert.Equal(3, detail.GetProperty("equityCurve").GetArrayLength());
        Assert.Equal("2026-12-11T12:00:00Z", detail.GetProperty("trades")[0].GetProperty("exitUtc").GetString());
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/library/strategies/1")).StatusCode);

        Assert.Equal(1, (await client.GetFromJsonAsync<JsonElement>("/api/library/signals?limit=1")).GetArrayLength());
        Assert.Equal(1, (await client.GetFromJsonAsync<JsonElement>("/api/library/signals?limit=0")).GetArrayLength());

        // Every instance is an arena trader that can be copied (when the arena lists its symbol).
        var traders = await client.GetFromJsonAsync<JsonElement>("/api/arena/traders");
        Assert.Contains(traders.EnumerateArray(), t =>
            t.GetProperty("traderId").GetString() == "lib-20263211" && t.GetProperty("accountKind").GetString() == "SHADOW_STRATEGY");
    }
}
