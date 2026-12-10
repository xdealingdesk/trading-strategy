using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Analytics;

public sealed record QuantAnalysisResult(
    StrategySummaryDto Summary,
    IReadOnlyList<EquityPointDto> EquityCurve,
    IReadOnlyList<MonthlyReturnCellDto> MonthlyReturns,
    double AvgWinUsd,
    double AvgLossUsd,
    double BestTradeUsd,
    double WorstTradeUsd,
    double AvgHoldMinutes,
    int MaxConsecutiveWins,
    int MaxConsecutiveLosses,
    double GrossProfitUsd,
    double GrossLossUsd);

public static class QuantMetricsEngine
{
    public static QuantAnalysisResult AnalyzeStrategy(
        string strategyId,
        string name,
        ulong accountLogin,
        string accountGroup,
        ulong magicNumber,
        string primarySymbol,
        string timeframe,
        string tag,
        string status,
        double initialCapital,
        IReadOnlyList<MqTradeRoundTripDto> roundTrips,
        IReadOnlyList<OpenPositionDto> openPositions,
        DateTimeOffset nowUtc,
        double? authoritativeBalance = null,
        double? authoritativeEquity = null)
    {
        var safeInitial = Math.Max(initialCapital, 1.0);
        var orderedTrades = roundTrips
            .OrderBy(t => t.ExitTimeUnix)
            .ThenBy(t => t.ExitDealTicket)
            .ToList();

        var floatingPnl = Math.Round(openPositions.Sum(p => p.FloatingProfit + p.Swap), 2);
        var realizedNetProfit = Math.Round(orderedTrades.Sum(t => t.NetProfit), 2);
        var totalCommission = Math.Round(orderedTrades.Sum(t => t.Commission), 2);
        var totalSwap = Math.Round(orderedTrades.Sum(t => t.Swap) + openPositions.Sum(p => p.Swap), 2);

        var balance = authoritativeBalance.HasValue
            ? Math.Round(authoritativeBalance.Value, 2)
            : Math.Round(safeInitial + realizedNetProfit, 2);
        var equity = authoritativeEquity.HasValue
            ? Math.Round(authoritativeEquity.Value, 2)
            : Math.Round(balance + floatingPnl, 2);

        var totalNetProfit = Math.Round(equity - safeInitial, 2);
        var returnPct = Math.Round((totalNetProfit / safeInitial) * 100.0, 2);

        // Today PnL (UTC day)
        var todayStartUnix = new DateTimeOffset(nowUtc.Year, nowUtc.Month, nowUtc.Day, 0, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
        var todayRealized = orderedTrades.Where(t => t.ExitTimeUnix >= todayStartUnix).Sum(t => t.NetProfit);
        var todayPnl = Math.Round(todayRealized + floatingPnl, 2);
        var equityAtDayStart = Math.Max(1.0, equity - todayPnl);
        var todayReturnPct = Math.Round((todayPnl / equityAtDayStart) * 100.0, 2);

        // Build Equity & Drawdown Curve
        var equityCurve = new List<EquityPointDto>(orderedTrades.Count + 2);
        var startUnix = orderedTrades.Count > 0
            ? orderedTrades[0].EntryTimeUnix - 3600
            : nowUtc.AddDays(-1).ToUnixTimeSeconds();

        var runningBalance = safeInitial;
        var peakEquity = safeInitial;
        var maxDdUsd = 0.0;
        var maxDdPct = 0.0;

        equityCurve.Add(new EquityPointDto(
            TimeUnix: startUnix,
            DateLabel: DateTimeOffset.FromUnixTimeSeconds(startUnix).ToString("yyyy-MM-dd"),
            Balance: Math.Round(safeInitial, 2),
            Equity: Math.Round(safeInitial, 2),
            NormalizedEquity: 100.0,
            CumulativePnl: 0.0,
            DrawdownPct: 0.0,
            DrawdownUsd: 0.0));

        foreach (var trade in orderedTrades)
        {
            runningBalance += trade.NetProfit;
            if (runningBalance > peakEquity)
            {
                peakEquity = runningBalance;
            }

            var ddUsd = Math.Max(0.0, peakEquity - runningBalance);
            var ddPct = peakEquity > 0 ? (ddUsd / peakEquity) * 100.0 : 0.0;
            if (ddUsd > maxDdUsd) maxDdUsd = ddUsd;
            if (ddPct > maxDdPct) maxDdPct = ddPct;

            equityCurve.Add(new EquityPointDto(
                TimeUnix: trade.ExitTimeUnix,
                DateLabel: DateTimeOffset.FromUnixTimeSeconds(trade.ExitTimeUnix).ToString("yyyy-MM-dd"),
                Balance: Math.Round(runningBalance, 2),
                Equity: Math.Round(runningBalance, 2),
                NormalizedEquity: Math.Round((runningBalance / safeInitial) * 100.0, 3),
                CumulativePnl: Math.Round(runningBalance - safeInitial, 2),
                DrawdownPct: Math.Round(-ddPct, 3),
                DrawdownUsd: Math.Round(-ddUsd, 2)));
        }

        // Append live mark-to-market point
        var nowUnix = nowUtc.ToUnixTimeSeconds();
        if (equity > peakEquity) peakEquity = equity;
        var currentDdUsd = Math.Max(0.0, peakEquity - equity);
        var currentDdPct = peakEquity > 0 ? (currentDdUsd / peakEquity) * 100.0 : 0.0;
        if (currentDdUsd > maxDdUsd) maxDdUsd = currentDdUsd;
        if (currentDdPct > maxDdPct) maxDdPct = currentDdPct;

        equityCurve.Add(new EquityPointDto(
            TimeUnix: Math.Max(nowUnix, equityCurve[^1].TimeUnix + 1),
            DateLabel: nowUtc.ToString("yyyy-MM-dd"),
            Balance: balance,
            Equity: equity,
            NormalizedEquity: Math.Round((equity / safeInitial) * 100.0, 3),
            CumulativePnl: totalNetProfit,
            DrawdownPct: Math.Round(-currentDdPct, 3),
            DrawdownUsd: Math.Round(-currentDdUsd, 2)));

        // Win / Loss statistics
        var wins = orderedTrades.Where(t => t.NetProfit > 0).ToList();
        var losses = orderedTrades.Where(t => t.NetProfit < 0).ToList();
        var totalTrades = orderedTrades.Count;
        var winRatePct = totalTrades > 0 ? Math.Round((wins.Count * 100.0) / totalTrades, 2) : 0.0;
        var grossProfit = Math.Round(wins.Sum(t => t.NetProfit), 2);
        var grossLossAbs = Math.Round(Math.Abs(losses.Sum(t => t.NetProfit)), 2);
        var profitFactor = grossLossAbs > 0
            ? Math.Round(grossProfit / grossLossAbs, 2)
            : (grossProfit > 0 ? 99.99 : 0.0);
        var expectancy = totalTrades > 0 ? Math.Round(realizedNetProfit / totalTrades, 2) : 0.0;
        var avgWin = wins.Count > 0 ? Math.Round(grossProfit / wins.Count, 2) : 0.0;
        var avgLoss = losses.Count > 0 ? Math.Round(-grossLossAbs / losses.Count, 2) : 0.0;
        var bestTrade = totalTrades > 0 ? Math.Round(orderedTrades.Max(t => t.NetProfit), 2) : 0.0;
        var worstTrade = totalTrades > 0 ? Math.Round(orderedTrades.Min(t => t.NetProfit), 2) : 0.0;
        var avgHoldMinutes = totalTrades > 0 ? Math.Round(orderedTrades.Average(t => t.HoldMinutes), 1) : 0.0;

        var (maxConsWins, maxConsLosses) = ComputeConsecutiveStreaks(orderedTrades);

        // Daily Returns for Sharpe / Sortino / Calmar
        var (sharpe, sortino, calmar) = ComputeRiskRatios(orderedTrades, safeInitial, maxDdPct, totalNetProfit);

        // Monthly Return Matrix
        var monthlyReturns = ComputeMonthlyReturns(orderedTrades, safeInitial);

        // Compact 36-point sparkline for high-density leaderboard rendering (100+ rows)
        var sparkline = DownsampleSparkline(equityCurve, 36);

        // Zero-overnight compliance audit (swap near zero across closed & open)
        var zeroOvernightCompliant = Math.Abs(totalSwap) < 0.01;

        var summary = new StrategySummaryDto(
            StrategyId: strategyId,
            Name: name,
            AccountLogin: accountLogin,
            AccountGroup: accountGroup,
            MagicNumber: magicNumber,
            PrimarySymbol: primarySymbol,
            Timeframe: timeframe,
            Tag: tag,
            Status: status,
            InitialCapital: Math.Round(safeInitial, 2),
            Balance: balance,
            Equity: equity,
            FloatingPnl: floatingPnl,
            TodayPnl: todayPnl,
            TodayReturnPct: todayReturnPct,
            NetProfit: totalNetProfit,
            ReturnPct: returnPct,
            MaxDrawdownUsd: Math.Round(maxDdUsd, 2),
            MaxDrawdownPct: Math.Round(maxDdPct, 2),
            WinRatePct: winRatePct,
            ProfitFactor: profitFactor,
            ExpectancyUsd: expectancy,
            SharpeRatio: sharpe,
            SortinoRatio: sortino,
            CalmarRatio: calmar,
            TotalTrades: totalTrades,
            OpenPositionsCount: openPositions.Count,
            TotalCommission: totalCommission,
            TotalSwap: totalSwap,
            ZeroOvernightCompliant: zeroOvernightCompliant,
            Sparkline: sparkline,
            LastUpdatedUtc: nowUtc);

        return new QuantAnalysisResult(
            Summary: summary,
            EquityCurve: equityCurve,
            MonthlyReturns: monthlyReturns,
            AvgWinUsd: avgWin,
            AvgLossUsd: avgLoss,
            BestTradeUsd: bestTrade,
            WorstTradeUsd: worstTrade,
            AvgHoldMinutes: avgHoldMinutes,
            MaxConsecutiveWins: maxConsWins,
            MaxConsecutiveLosses: maxConsLosses,
            GrossProfitUsd: grossProfit,
            GrossLossUsd: -grossLossAbs);
    }

    public static PortfolioOverviewDto BuildPortfolioOverview(
        IReadOnlyList<StrategySummaryDto> strategies,
        DateTimeOffset nowUtc)
    {
        if (strategies.Count == 0)
        {
            return new PortfolioOverviewDto(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, nowUtc);
        }

        var totalInitial = Math.Round(strategies.Sum(s => s.InitialCapital), 2);
        var totalBalance = Math.Round(strategies.Sum(s => s.Balance), 2);
        var totalEquity = Math.Round(strategies.Sum(s => s.Equity), 2);
        var totalFloating = Math.Round(strategies.Sum(s => s.FloatingPnl), 2);
        var todayTotal = Math.Round(strategies.Sum(s => s.TodayPnl), 2);
        var todayRealized = Math.Round(todayTotal - totalFloating, 2);
        var startOfDayEquity = Math.Max(1.0, totalEquity - todayTotal);
        var todayReturnPct = Math.Round((todayTotal / startOfDayEquity) * 100.0, 2);
        var cumProfit = Math.Round(totalEquity - totalInitial, 2);
        var cumReturnPct = totalInitial > 0 ? Math.Round((cumProfit / totalInitial) * 100.0, 2) : 0.0;
        var avgWinRate = Math.Round(strategies.Average(s => s.WinRatePct), 2);
        var finitePf = strategies.Where(s => s.ProfitFactor < 99.0).Select(s => s.ProfitFactor).ToList();
        var avgPf = finitePf.Count > 0 ? Math.Round(finitePf.Average(), 2) : 0.0;
        var portfolioDdEstimate = Math.Round(strategies.Max(s => s.MaxDrawdownPct) * 0.65, 2);
        var totalSwap = Math.Round(strategies.Sum(s => s.TotalSwap), 2);
        var zeroSwapViolations = strategies.Count(s => !s.ZeroOvernightCompliant);

        return new PortfolioOverviewDto(
            TotalInitialCapital: totalInitial,
            TotalBalance: totalBalance,
            TotalEquity: totalEquity,
            TotalFloatingPnl: totalFloating,
            TodayRealizedPnl: todayRealized,
            TodayTotalPnl: todayTotal,
            TodayReturnPct: todayReturnPct,
            CumulativeNetProfit: cumProfit,
            CumulativeReturnPct: cumReturnPct,
            PortfolioMaxDrawdownPct: portfolioDdEstimate,
            AverageWinRatePct: avgWinRate,
            AverageProfitFactor: avgPf,
            TotalStrategies: strategies.Count,
            OnlineStrategies: strategies.Count(s => string.Equals(s.Status, "ONLINE", StringComparison.OrdinalIgnoreCase)),
            OpenPositionsCount: strategies.Sum(s => s.OpenPositionsCount),
            TotalClosedTrades: strategies.Sum(s => s.TotalTrades),
            TotalSwapPaid: totalSwap,
            ZeroSwapViolations: zeroSwapViolations,
            UpdatedAtUtc: nowUtc);
    }

    public static CorrelationMatrixDto ComputeCorrelationMatrix(
        IReadOnlyList<(string Id, string Name, IReadOnlyList<EquityPointDto> Curve)> series)
    {
        var n = series.Count;
        var ids = series.Select(s => s.Id).ToList();
        var names = series.Select(s => s.Name).ToList();
        var matrix = new double[n][];

        // Extract daily percentage returns keyed by YYYY-MM-DD
        var dailyReturnMaps = new List<Dictionary<string, double>>(n);
        foreach (var (_, _, curve) in series)
        {
            var dailyLast = curve
                .GroupBy(p => p.DateLabel)
                .OrderBy(g => g.Key, StringComparer.Ordinal)
                .Select(g => (Date: g.Key, Eq: g.Last().Equity))
                .ToList();

            var map = new Dictionary<string, double>(StringComparer.Ordinal);
            for (var i = 1; i < dailyLast.Count; i++)
            {
                var prev = dailyLast[i - 1].Eq;
                if (prev > 0)
                {
                    map[dailyLast[i].Date] = (dailyLast[i].Eq - prev) / prev;
                }
            }

            dailyReturnMaps.Add(map);
        }

        for (var i = 0; i < n; i++)
        {
            matrix[i] = new double[n];
            for (var j = 0; j < n; j++)
            {
                if (i == j)
                {
                    matrix[i][j] = 1.0;
                    continue;
                }

                if (j < i)
                {
                    matrix[i][j] = matrix[j][i];
                    continue;
                }

                matrix[i][j] = Math.Round(PearsonOnCommonDates(dailyReturnMaps[i], dailyReturnMaps[j]), 3);
            }
        }

        return new CorrelationMatrixDto(ids, names, matrix);
    }

    private static (int MaxWins, int MaxLosses) ComputeConsecutiveStreaks(IReadOnlyList<MqTradeRoundTripDto> trades)
    {
        int maxW = 0, maxL = 0, curW = 0, curL = 0;
        foreach (var t in trades)
        {
            if (t.NetProfit > 0)
            {
                curW++;
                curL = 0;
                if (curW > maxW) maxW = curW;
            }
            else if (t.NetProfit < 0)
            {
                curL++;
                curW = 0;
                if (curL > maxL) maxL = curL;
            }
        }
        return (maxW, maxL);
    }

    private static (double Sharpe, double Sortino, double Calmar) ComputeRiskRatios(
        IReadOnlyList<MqTradeRoundTripDto> orderedTrades,
        double initialCapital,
        double maxDrawdownPct,
        double totalNetProfit)
    {
        if (orderedTrades.Count < 2)
        {
            return (0.0, 0.0, 0.0);
        }

        var dailyGroups = orderedTrades
            .GroupBy(t => DateTimeOffset.FromUnixTimeSeconds(t.ExitTimeUnix).UtcDateTime.Date)
            .OrderBy(g => g.Key)
            .ToList();

        if (dailyGroups.Count < 2)
        {
            return (0.0, 0.0, 0.0);
        }

        var dailyReturns = new List<double>(dailyGroups.Count);
        var equity = initialCapital;
        foreach (var day in dailyGroups)
        {
            var dayPnl = day.Sum(t => t.NetProfit);
            dailyReturns.Add(dayPnl / Math.Max(equity, 1.0));
            equity = Math.Max(1.0, equity + dayPnl);
        }

        var mean = dailyReturns.Average();
        var variance = dailyReturns.Sum(r => (r - mean) * (r - mean)) / Math.Max(dailyReturns.Count - 1, 1);
        var stdDev = Math.Sqrt(variance);
        var sharpe = stdDev > 1e-9 ? Math.Round((mean / stdDev) * Math.Sqrt(252.0), 2) : 0.0;

        var downsideSquares = dailyReturns.Where(r => r < 0).Select(r => r * r).ToList();
        var downsideDev = downsideSquares.Count > 0
            ? Math.Sqrt(downsideSquares.Sum() / dailyReturns.Count)
            : 0.0;
        var sortino = downsideDev > 1e-9 ? Math.Round((mean / downsideDev) * Math.Sqrt(252.0), 2) : (mean > 0 ? 5.0 : 0.0);

        var spanDays = Math.Max(1.0, (dailyGroups[^1].Key - dailyGroups[0].Key).TotalDays);
        var annualizedReturnPct = ((totalNetProfit / initialCapital) * 100.0) * (365.0 / Math.Max(spanDays, 30.0));
        var calmar = maxDrawdownPct > 0.05 ? Math.Round(annualizedReturnPct / maxDrawdownPct, 2) : 0.0;

        return (sharpe, sortino, calmar);
    }

    private static IReadOnlyList<MonthlyReturnCellDto> ComputeMonthlyReturns(
        IReadOnlyList<MqTradeRoundTripDto> orderedTrades,
        double initialCapital)
    {
        if (orderedTrades.Count == 0)
        {
            return Array.Empty<MonthlyReturnCellDto>();
        }

        var result = new List<MonthlyReturnCellDto>();
        var runningEquity = initialCapital;

        foreach (var monthGroup in orderedTrades
                     .GroupBy(t =>
                     {
                         var dt = DateTimeOffset.FromUnixTimeSeconds(t.ExitTimeUnix).UtcDateTime;
                         return (dt.Year, dt.Month);
                     })
                     .OrderBy(g => g.Key.Year)
                     .ThenBy(g => g.Key.Month))
        {
            var monthStartEquity = Math.Max(1.0, runningEquity);
            var netProfit = Math.Round(monthGroup.Sum(t => t.NetProfit), 2);
            var retPct = Math.Round((netProfit / monthStartEquity) * 100.0, 2);
            runningEquity = Math.Max(1.0, runningEquity + netProfit);

            result.Add(new MonthlyReturnCellDto(
                Year: monthGroup.Key.Year,
                Month: monthGroup.Key.Month,
                ReturnPct: retPct,
                NetProfitUsd: netProfit,
                TradeCount: monthGroup.Count()));
        }

        return result;
    }

    private static double[] DownsampleSparkline(IReadOnlyList<EquityPointDto> curve, int targetCount)
    {
        if (curve.Count == 0) return Array.Empty<double>();
        if (curve.Count <= targetCount)
        {
            return curve.Select(p => Math.Round(p.NormalizedEquity, 2)).ToArray();
        }

        var sampled = new double[targetCount];
        var step = (double)(curve.Count - 1) / (targetCount - 1);
        for (var i = 0; i < targetCount; i++)
        {
            var idx = (int)Math.Round(i * step);
            sampled[i] = Math.Round(curve[idx].NormalizedEquity, 2);
        }
        return sampled;
    }

    private static double PearsonOnCommonDates(
        Dictionary<string, double> a,
        Dictionary<string, double> b)
    {
        var common = a.Keys.Where(b.ContainsKey).ToList();
        if (common.Count < 3) return 0.0;

        var meanA = common.Average(k => a[k]);
        var meanB = common.Average(k => b[k]);

        double num = 0, denA = 0, denB = 0;
        foreach (var k in common)
        {
            var da = a[k] - meanA;
            var db = b[k] - meanB;
            num += da * db;
            denA += da * da;
            denB += db * db;
        }

        var den = Math.Sqrt(denA * denB);
        return den > 1e-12 ? Math.Clamp(num / den, -1.0, 1.0) : 0.0;
    }
}
