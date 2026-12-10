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
        Assert.True(res.Summary.SharpeRatio > 0);
        Assert.NotEmpty(res.EquityCurve);
        Assert.NotEmpty(res.MonthlyReturns);
    }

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
