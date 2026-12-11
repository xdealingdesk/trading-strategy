using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Models;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class QuantMetricsEngineTests
{
    [Fact]
    public void AnalyzeStrategy_ComputesWinRateProfitFactorDrawdownAndZeroSwapAudit()
    {
        var baseTime = new DateTimeOffset(2026, 11, 1, 10, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
        var trades = new List<MqTradeRoundTripDto>
        {
            MakeTrade(1, baseTime, baseTime + 3600, 1000.0, 0.0),
            MakeTrade(2, baseTime + 86400, baseTime + 90000, -500.0, 0.0),
            MakeTrade(3, baseTime + 172800, baseTime + 176400, 1500.0, 0.0),
            MakeTrade(4, baseTime + 259200, baseTime + 262800, -250.0, 0.0)
        };

        var res = QuantMetricsEngine.AnalyzeStrategy(
            strategyId: "test-s1",
            name: "Test S1",
            accountLogin: 881001,
            accountGroup: @"demo\GR",
            magicNumber: 20262101,
            primarySymbol: "XAUUSD",
            timeframe: "M30",
            tag: "Intraday-CFD",
            status: "ONLINE",
            initialCapital: 100_000,
            roundTrips: trades,
            openPositions: Array.Empty<OpenPositionDto>(),
            nowUtc: new DateTimeOffset(2026, 11, 10, 12, 0, 0, TimeSpan.Zero));

        Assert.Equal(101_750.0, res.Summary.Balance);
        Assert.Equal(101_750.0, res.Summary.Equity);
        Assert.Equal(1.75, res.Summary.ReturnPct);
        Assert.Equal(50.0, res.Summary.WinRatePct);
        Assert.Equal(3.33, res.Summary.ProfitFactor); // 2500 / 750
        Assert.Equal(500.0, res.Summary.MaxDrawdownUsd);
        Assert.True(res.Summary.ZeroOvernightCompliant);
        Assert.Equal(0, res.Summary.SharpeRatio);    // 4 days of returns: too few to annualise (B7)
        Assert.Equal(0, res.Summary.SortinoRatio);
        Assert.NotEmpty(res.EquityCurve);
        Assert.NotEmpty(res.MonthlyReturns);
    }

    [Fact]
    public void Deposits_and_withdrawals_are_capital_not_profit_or_drawdown()
    {
        var t0 = new DateTimeOffset(2026, 11, 2, 10, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
        MqDealDto Balance(ulong ticket, double amount, long time) => new(ticket, 0, 0, 1, 0, "", "BALANCE", "IN", 0, 0, 0, 0,
            amount, 0, 0, 0, amount, time, "BROKER", "");
        var deals = new[] { Balance(1, 10_000, t0 - 3600), Balance(2, 10_000, t0 + 86_400), Balance(3, -5_000, t0 + 3 * 86_400) };

        var (initial, flows) = TradeReconstructor.ExtractCapital(deals, 1.0);
        Assert.Equal(10_000, initial);
        Assert.Equal([10_000.0, -5_000.0], flows.Select(f => f.Amount));

        var res = Analyze(10_000, [MakeTrade(1, t0, t0 + 3600, 1000, 0), MakeTrade(2, t0 + 2 * 86_400, t0 + 2 * 86_400 + 3600, -500, 0)],
            new DateTimeOffset(2026, 11, 9, 12, 0, 0, TimeSpan.Zero), flows, balance: 15_500, equity: 15_500);
        Assert.Equal(500, res.Summary.NetProfit);                                    // not 15 500 − 10 000
        Assert.Equal(7.38, res.Summary.ReturnPct);                                   // (1 + 1000/10000)·(1 − 500/21000) − 1
        Assert.Equal(500, res.Summary.MaxDrawdownUsd);                               // the withdrawal is no drawdown
        Assert.Equal(2.38, res.Summary.MaxDrawdownPct);
        Assert.Equal(20_500, res.EquityCurve[2].Balance);                            // the deposit shows in the balance
        Assert.Equal(15_500, res.EquityCurve[^1].Balance);
        Assert.Equal(1.0, TradeReconstructor.FallbackCapital(10_500, 500) / 10_000);  // realized profit is not capital
    }

    [Fact]
    public void Sharpe_counts_quiet_weekdays_as_zero_returns()
    {
        var mon = new DateTimeOffset(2026, 11, 2, 10, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
        var trades = new List<MqTradeRoundTripDto>
        {
            MakeTrade(1, mon, mon + 3600, 300, 0),
            MakeTrade(2, mon + 7 * 86_400, mon + 7 * 86_400 + 3600, -100, 0),
            MakeTrade(3, mon + 25 * 86_400, mon + 25 * 86_400 + 3600, 200, 0)     // Friday 27 Nov
        };

        var daily = QuantMetricsEngine.DailyReturns(trades, [10_000, 10_300, 10_200]);
        Assert.Equal(20, daily.Count);                                               // 4 weeks of weekdays
        Assert.Equal(17, daily.Count(r => r == 0));

        var res = Analyze(10_000, trades, new DateTimeOffset(2026, 11, 30, 12, 0, 0, TimeSpan.Zero));
        var mean = daily.Average();
        var sd = Math.Sqrt(daily.Sum(r => (r - mean) * (r - mean)) / (daily.Count - 1));
        Assert.Equal(Math.Round(mean / sd * Math.Sqrt(252), 2), res.Summary.SharpeRatio);
    }

    [Fact]
    public void Portfolio_drawdown_comes_from_the_summed_curves_not_an_invented_factor()
    {
        EquityPointDto P(long t, double pnl) => new(t, "", 0, 0, 0, pnl, 0, 0);
        var offsetting = QuantMetricsEngine.CombinedMaxDrawdownPct([
            (10_000, [P(1, 0), P(2, 1000), P(3, 0)]),
            (10_000, [P(1, 0), P(2, -1000), P(3, 0)])
        ]);
        Assert.Equal(0, offsetting);

        var together = QuantMetricsEngine.CombinedMaxDrawdownPct([
            (10_000, [P(1, 0), P(2, -1000)]),
            (10_000, [P(1, 0), P(2, -1000)])
        ]);
        Assert.Equal(10, together);

        var s = Analyze(10_000, [MakeTrade(1, 1_700_000_000, 1_700_003_600, -1000, 0)], DateTimeOffset.FromUnixTimeSeconds(1_700_100_000));
        Assert.Equal(0, QuantMetricsEngine.BuildPortfolioOverview([s.Summary], DateTimeOffset.UtcNow).PortfolioMaxDrawdownPct);
        Assert.Equal(10, QuantMetricsEngine.BuildPortfolioOverview([s.Summary], DateTimeOffset.UtcNow, _ => s.EquityCurve).PortfolioMaxDrawdownPct);
    }

    [Fact]
    public void Drawdown_watermark_keeps_the_worst_floating_drawdown_seen()
    {
        var marks = new DrawdownWatermarks();
        var t = 1_700_000_000L;
        var deep = Analyze(10_000, [], DateTimeOffset.FromUnixTimeSeconds(t), open: -800).Summary;
        var recovered = Analyze(10_000, [], DateTimeOffset.FromUnixTimeSeconds(t + 60), open: 100).Summary;
        Assert.Equal(8, deep.MaxDrawdownPct);
        Assert.Equal(0, recovered.MaxDrawdownPct);

        marks.Apply(deep);
        Assert.Equal((8.0, 800.0), (marks.Apply(recovered).MaxDrawdownPct, marks.Apply(recovered).MaxDrawdownUsd));
    }

    private static QuantAnalysisResult Analyze(
        double capital, List<MqTradeRoundTripDto> trades, DateTimeOffset now, IReadOnlyList<CapitalFlow>? flows = null,
        double? balance = null, double? equity = null, double open = 0) =>
        QuantMetricsEngine.AnalyzeStrategy("s", "S", 1, "g", 1, "XAUUSD", "H1", "t", "ONLINE", capital, trades,
            open == 0 ? [] : [new OpenPositionDto(1, 1, 1, "XAUUSD", "LONG", 0.1, 2650, 2650, 0, 0, open, 0, now.ToUnixTimeSeconds() - 60, "")],
            now, balance, equity, flows);

    [Fact]
    public void ComputeCorrelationMatrix_ReturnsSymmetricUnitDiagonalMatrix()
    {
        var t0 = 1_730_000_000L;
        var curveA = new List<EquityPointDto>
        {
            new(t0, "2026-11-01", 100_000, 100_000, 100, 0, 0, 0),
            new(t0 + 86400, "2026-11-02", 101_000, 101_000, 101, 1000, 0, 0),
            new(t0 + 172800, "2026-11-03", 100_500, 100_500, 100.5, 500, -0.5, -500),
            new(t0 + 259200, "2026-11-04", 102_000, 102_000, 102, 2000, 0, 0),
            new(t0 + 345600, "2026-11-05", 103_000, 103_000, 103, 3000, 0, 0)
        };
        var curveB = new List<EquityPointDto>
        {
            new(t0, "2026-11-01", 100_000, 100_000, 100, 0, 0, 0),
            new(t0 + 86400, "2026-11-02", 99_000, 99_000, 99, -1000, -1, -1000),
            new(t0 + 172800, "2026-11-03", 99_500, 99_500, 99.5, -500, -0.5, -500),
            new(t0 + 259200, "2026-11-04", 98_000, 98_000, 98, -2000, -2, -2000),
            new(t0 + 345600, "2026-11-05", 97_000, 97_000, 97, -3000, -3, -3000)
        };

        var corr = QuantMetricsEngine.ComputeCorrelationMatrix([
            ("A", "Strat A", curveA),
            ("B", "Strat B", curveB)
        ]);

        Assert.Equal(1.0, corr.Matrix[0][0]);
        Assert.Equal(1.0, corr.Matrix[1][1]);
        Assert.True(corr.Matrix[0][1] < -0.95); // Anti-correlated curves
        Assert.Equal(corr.Matrix[0][1], corr.Matrix[1][0]);
    }

    private static MqTradeRoundTripDto MakeTrade(ulong id, long entry, long exit, double netProfit, double swap) =>
        new(
            PositionId: id,
            EntryDealTicket: id * 10,
            ExitDealTicket: id * 10 + 1,
            Login: 881001,
            MagicNumber: 20262101,
            Symbol: "XAUUSD",
            Side: "LONG",
            Lots: 0.5,
            EntryTimeUnix: entry,
            ExitTimeUnix: exit,
            EntryPrice: 2800,
            ExitPrice: 2800 + netProfit / 50.0,
            StopLoss: 2785,
            TakeProfit: 2830,
            GrossProfit: netProfit - swap,
            Commission: 0,
            Swap: swap,
            Fee: 0,
            NetProfit: netProfit,
            ReturnOnEquityPct: netProfit / 1000.0,
            HoldMinutes: (exit - entry) / 60.0,
            ExitReason: "EXPERT",
            Comment: "UnitTest");
}
