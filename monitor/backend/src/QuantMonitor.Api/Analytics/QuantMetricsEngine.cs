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

/// <summary>A balance operation after the initial capital: deposit (+) or withdrawal (−). Capital, never P&amp;L.</summary>
public sealed record CapitalFlow(long TimeUnix, double Amount);

public static class QuantMetricsEngine
{
    /// <summary>Daily returns needed before Sharpe / Sortino are reported (about one trading month).</summary>
    public const int MinRiskRatioDays = 20;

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
        double? authoritativeEquity = null,
        IReadOnlyList<CapitalFlow>? capitalFlows = null,
        double? dayStartEquity = null,
        string accountTradeMode = "UNKNOWN",
        string accountCurrency = "USD",
        bool positionsComplete = true,
        long snapshotSequence = 0,
        bool snapshotComplete = true)
    {
        var complete = snapshotComplete && positionsComplete;
        var safeInitial = Math.Max(initialCapital, 1.0);
        var orderedTrades = roundTrips
            .OrderBy(t => t.ExitTimeUnix)
            .ThenBy(t => t.ExitDealTicket)
            .ToList();
        var flows = (capitalFlows ?? Array.Empty<CapitalFlow>())
            .Where(f => f.Amount != 0)
            .OrderBy(f => f.TimeUnix)
            .ToList();

        var floatingPnl = Math.Round(openPositions.Sum(p => p.FloatingProfit + p.Swap), 2);
        var realizedNetProfit = Math.Round(orderedTrades.Sum(t => t.NetProfit), 2);
        var totalCommission = Math.Round(orderedTrades.Sum(t => t.Commission), 2);
        var totalSwap = Math.Round(orderedTrades.Sum(t => t.Swap) + openPositions.Sum(p => p.Swap), 2);

        var balance = authoritativeBalance.HasValue
            ? Math.Round(authoritativeBalance.Value, 2)
            : Math.Round(safeInitial + flows.Sum(f => f.Amount) + realizedNetProfit, 2);
        var equity = authoritativeEquity.HasValue
            ? Math.Round(authoritativeEquity.Value, 2)
            : Math.Round(balance + floatingPnl, 2);

        // B1: the result is trading only (closed round trips + open positions). Deposits and withdrawals move the
        // balance, never the profit, the (time-weighted) return or the drawdown.
        var totalNetProfit = Math.Round(realizedNetProfit + floatingPnl, 2);

        // Today PnL (UTC day): use persisted/observed day-start equity minus today's external capital flows when
        // available. If overnight positions are open and no day-start baseline exists, mark TodayPnl unavailable
        // instead of counting yesterday's carried floating profit as today's P&L (M1).
        var todayStartUnix = new DateTimeOffset(nowUtc.Year, nowUtc.Month, nowUtc.Day, 0, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
        var todayRealized = orderedTrades.Where(t => t.ExitTimeUnix >= todayStartUnix).Sum(t => t.NetProfit);
        var todayFlows = flows.Where(f => f.TimeUnix >= todayStartUnix).Sum(f => f.Amount);
        var hasOvernightOpen = openPositions.Any(p => p.OpenTimeUnix > 0 && p.OpenTimeUnix < todayStartUnix);

        bool todayPnlAvailable;
        double todayPnl;
        double equityAtDayStart;
        if (!complete)
        {
            // An incomplete snapshot (account, positions or deal history not read this round) cannot say what
            // today made: a failed login or position query would otherwise show as a loss or gain.
            todayPnlAvailable = false;
            todayPnl = 0.0;
            equityAtDayStart = Math.Max(1.0, equity);
        }
        else if (dayStartEquity.HasValue && dayStartEquity.Value > 0)
        {
            todayPnlAvailable = true;
            todayPnl = Math.Round((equity - dayStartEquity.Value) - todayFlows, 2);
            equityAtDayStart = Math.Max(1.0, dayStartEquity.Value + Math.Max(0.0, todayFlows));
        }
        else if (hasOvernightOpen)
        {
            todayPnlAvailable = false;
            todayPnl = 0.0;
            equityAtDayStart = Math.Max(1.0, equity);
        }
        else
        {
            todayPnlAvailable = true;
            todayPnl = Math.Round(todayRealized + floatingPnl, 2);
            equityAtDayStart = Math.Max(1.0, equity - todayPnl - todayFlows);
        }

        var todayReturnPct = todayPnlAvailable ? Math.Round((todayPnl / equityAtDayStart) * 100.0, 2) : 0.0;

        // Build Equity & Drawdown Curve
        var equityCurve = new List<EquityPointDto>(orderedTrades.Count + 2);
        var startUnix = orderedTrades.Count > 0
            ? orderedTrades[0].EntryTimeUnix - 3600
            : nowUtc.AddDays(-1).ToUnixTimeSeconds();

        // Walk closed trades and capital flows in time order. Balance follows the money; the return index
        // (time-weighted, NormalizedEquity) and the drawdowns follow trading results only.
        var capital = safeInitial;
        var pnl = 0.0;
        var index = 1.0;
        var peakIndex = 1.0;
        var peakPnl = 0.0;
        var maxDdUsd = 0.0;
        var maxDdPct = 0.0;
        var equityBefore = new double[orderedTrades.Count];
        var nextFlow = 0;

        equityCurve.Add(new EquityPointDto(
            TimeUnix: startUnix,
            DateLabel: DateTimeOffset.FromUnixTimeSeconds(startUnix).ToString("yyyy-MM-dd"),
            Balance: Math.Round(safeInitial, 2),
            Equity: Math.Round(safeInitial, 2),
            NormalizedEquity: 100.0,
            CumulativePnl: 0.0,
            DrawdownPct: 0.0,
            DrawdownUsd: 0.0));

        for (var i = 0; i < orderedTrades.Count; i++)
        {
            var trade = orderedTrades[i];
            while (nextFlow < flows.Count && flows[nextFlow].TimeUnix <= trade.ExitTimeUnix)
            {
                capital += flows[nextFlow++].Amount;
            }

            var before = Math.Max(capital + pnl, 1.0);
            equityBefore[i] = before;
            pnl += trade.NetProfit;
            index = Math.Max(1e-9, index * (1.0 + trade.NetProfit / before));
            peakIndex = Math.Max(peakIndex, index);
            peakPnl = Math.Max(peakPnl, pnl);

            var ddPct = (peakIndex - index) / peakIndex * 100.0;
            var ddUsd = peakPnl - pnl;
            maxDdPct = Math.Max(maxDdPct, ddPct);
            maxDdUsd = Math.Max(maxDdUsd, ddUsd);

            equityCurve.Add(new EquityPointDto(
                TimeUnix: trade.ExitTimeUnix,
                DateLabel: DateTimeOffset.FromUnixTimeSeconds(trade.ExitTimeUnix).ToString("yyyy-MM-dd"),
                Balance: Math.Round(capital + pnl, 2),
                Equity: Math.Round(capital + pnl, 2),
                NormalizedEquity: Math.Round(index * 100.0, 3),
                CumulativePnl: Math.Round(pnl, 2),
                DrawdownPct: Math.Round(-ddPct, 3),
                DrawdownUsd: Math.Round(-ddUsd, 2)));
        }

        // Live mark-to-market point: the open positions' floating P&L counts for the return and the drawdown.
        var nowUnix = nowUtc.ToUnixTimeSeconds();
        while (nextFlow < flows.Count && flows[nextFlow].TimeUnix <= nowUnix)
        {
            capital += flows[nextFlow++].Amount;
        }

        var liveIndex = Math.Max(1e-9, index * (1.0 + floatingPnl / Math.Max(capital + pnl, 1.0)));
        var livePnl = pnl + floatingPnl;
        peakIndex = Math.Max(peakIndex, liveIndex);
        peakPnl = Math.Max(peakPnl, livePnl);
        var currentDdPct = (peakIndex - liveIndex) / peakIndex * 100.0;
        var currentDdUsd = peakPnl - livePnl;
        maxDdPct = Math.Max(maxDdPct, currentDdPct);
        maxDdUsd = Math.Max(maxDdUsd, currentDdUsd);
        // Without flows the time-weighted return equals P&L / capital; computed directly to keep it exact.
        var returnPct = flows.Count == 0
            ? Math.Round(totalNetProfit / safeInitial * 100.0, 2)
            : Math.Round((liveIndex - 1.0) * 100.0, 2);

        equityCurve.Add(new EquityPointDto(
            TimeUnix: Math.Max(nowUnix, equityCurve[^1].TimeUnix + 1),
            DateLabel: nowUtc.ToString("yyyy-MM-dd"),
            Balance: balance,
            Equity: equity,
            NormalizedEquity: Math.Round(liveIndex * 100.0, 3),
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
        var (sharpe, sortino, calmar) = ComputeRiskRatios(orderedTrades, equityBefore, returnPct, maxDdPct, nowUtc);

        // Monthly Return Matrix
        var monthlyReturns = ComputeMonthlyReturns(orderedTrades, equityBefore);

        // Compact 36-point sparkline for high-density leaderboard rendering (100+ rows)
        var sparkline = DownsampleSparkline(equityCurve, 36);

        // Zero-overnight compliance audit: sum absolute swap per trade and open position so opposite-signed swaps
        // (+10 and -10) never cancel out to zero (R2).
        var grossAbsSwap = orderedTrades.Sum(t => Math.Abs(t.Swap)) + openPositions.Sum(p => Math.Abs(p.Swap));
        var zeroOvernightCompliant = grossAbsSwap < 0.01;
        var normTradeMode = string.IsNullOrWhiteSpace(accountTradeMode) ? "UNKNOWN" : accountTradeMode.Trim().ToUpperInvariant();
        // Unknown stays unknown (""): the arena converts nothing it cannot convert, instead of assuming USD.
        var normCurrency = string.IsNullOrWhiteSpace(accountCurrency) ? string.Empty : accountCurrency.Trim().ToUpperInvariant();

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
            LastUpdatedUtc: nowUtc,
            RealizedProfit: realizedNetProfit,
            AccountTradeMode: normTradeMode,
            AccountCurrency: normCurrency,
            NormalizedEquity: Math.Round(liveIndex * 100.0, 3),
            PositionsComplete: positionsComplete,
            SnapshotSequence: snapshotSequence,
            TodayPnlAvailable: todayPnlAvailable,
            SnapshotComplete: complete,
            TodayRealizedPnl: complete ? Math.Round(todayRealized, 2) : 0.0,
            TodayBaseEquity: todayPnlAvailable ? Math.Round(equityAtDayStart, 2) : 0.0);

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

    /// <summary>
    /// Portfolio figures over the given strategies. <paramref name="curveOf"/> supplies each strategy's equity curve:
    /// the portfolio drawdown is measured on their summed trading P&amp;L (F3: no invented factor); without curves it is 0.
    /// </summary>
    public static PortfolioOverviewDto BuildPortfolioOverview(
        IReadOnlyList<StrategySummaryDto> strategies,
        DateTimeOffset nowUtc,
        Func<string, IReadOnlyList<EquityPointDto>?>? curveOf = null)
    {
        if (strategies.Count == 0)
        {
            return new PortfolioOverviewDto(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, nowUtc);
        }

        var totalInitial = Math.Round(strategies.Sum(s => s.InitialCapital), 2);
        var totalBalance = Math.Round(strategies.Sum(s => s.Balance), 2);
        var totalEquity = Math.Round(strategies.Sum(s => s.Equity), 2);
        var totalFloating = Math.Round(strategies.Sum(s => s.FloatingPnl), 2);

        // Today: the same caliber as each strategy (AnalyzeStrategy). Only strategies whose today figure is available
        // count; the realized part is the round trips closed today (not "total − all floating", which counted
        // yesterday's carried floating P&L as a realized loss), and the return is measured against their summed
        // start-of-day equity.
        var todayCounted = strategies.Where(s => s.TodayPnlAvailable).ToList();
        var todayTotal = Math.Round(todayCounted.Sum(s => s.TodayPnl), 2);
        var todayRealized = Math.Round(todayCounted.Sum(s => s.TodayRealizedPnl), 2);
        var startOfDayEquity = Math.Max(1.0, todayCounted.Sum(s => s.TodayBaseEquity > 0 ? s.TodayBaseEquity : s.Equity - s.TodayPnl));
        var todayReturnPct = todayCounted.Count > 0 ? Math.Round((todayTotal / startOfDayEquity) * 100.0, 2) : 0.0;
        var cumProfit = Math.Round(strategies.Sum(s => s.NetProfit), 2);   // B1: trading results, not equity − capital
        var cumReturnPct = totalInitial > 0 ? Math.Round((cumProfit / totalInitial) * 100.0, 2) : 0.0;
        var avgWinRate = Math.Round(strategies.Average(s => s.WinRatePct), 2);
        var finitePf = strategies.Where(s => s.ProfitFactor < 99.0).Select(s => s.ProfitFactor).ToList();
        var avgPf = finitePf.Count > 0 ? Math.Round(finitePf.Average(), 2) : 0.0;
        var portfolioDdEstimate = curveOf is null
            ? 0.0
            : CombinedMaxDrawdownPct(strategies
                .Select(s => (s.InitialCapital, curveOf(s.StrategyId)))
                .Where(p => p.Item2 is { Count: > 0 })
                .Select(p => (p.InitialCapital, p.Item2!))
                .ToList());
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
            UpdatedAtUtc: nowUtc,
            TodayPnlUnavailableCount: strategies.Count - todayCounted.Count);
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

    /// <summary>
    /// B7: one return per day from the first entry to the last exit – every weekday (0 when nothing closed) plus any
    /// weekend day with a close – so quiet days count. Day return = closed P&amp;L / equity before that day's first close.
    /// </summary>
    internal static List<double> DailyReturns(IReadOnlyList<MqTradeRoundTripDto> orderedTrades, IReadOnlyList<double> equityBefore)
    {
        var result = new List<double>();
        if (orderedTrades.Count == 0) return result;

        var pnlByDay = new Dictionary<DateOnly, (double Base, double Pnl)>();
        for (var i = 0; i < orderedTrades.Count; i++)
        {
            var day = DayOf(orderedTrades[i].ExitTimeUnix);
            pnlByDay[day] = pnlByDay.TryGetValue(day, out var d)
                ? (d.Base, d.Pnl + orderedTrades[i].NetProfit)
                : (equityBefore[i], orderedTrades[i].NetProfit);
        }

        var first = DayOf(Math.Min(orderedTrades.Min(t => t.EntryTimeUnix), orderedTrades[0].ExitTimeUnix));
        var last = DayOf(orderedTrades[^1].ExitTimeUnix);
        for (var day = first; day <= last; day = day.AddDays(1))
        {
            if (pnlByDay.TryGetValue(day, out var d)) result.Add(d.Pnl / Math.Max(d.Base, 1.0));
            else if (day.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday)) result.Add(0.0);
        }

        return result;
    }

    private static DateOnly DayOf(long unix) => DateOnly.FromDateTime(DateTimeOffset.FromUnixTimeSeconds(unix).UtcDateTime);

    private static (double Sharpe, double Sortino, double Calmar) ComputeRiskRatios(
        IReadOnlyList<MqTradeRoundTripDto> orderedTrades,
        IReadOnlyList<double> equityBefore,
        double returnPct,
        double maxDrawdownPct,
        DateTimeOffset nowUtc)
    {
        if (orderedTrades.Count < 2)
        {
            return (0.0, 0.0, 0.0);
        }

        // Annualised with √252 trading days; fewer than MinRiskRatioDays samples are not reported (0).
        double sharpe = 0.0, sortino = 0.0;
        var daily = DailyReturns(orderedTrades, equityBefore);
        if (daily.Count >= MinRiskRatioDays)
        {
            var mean = daily.Average();
            var stdDev = Math.Sqrt(daily.Sum(r => (r - mean) * (r - mean)) / (daily.Count - 1));
            sharpe = stdDev > 1e-12 ? Math.Round(mean / stdDev * Math.Sqrt(252.0), 2) : 0.0;
            var downsideDev = Math.Sqrt(daily.Sum(r => r < 0 ? r * r : 0.0) / daily.Count);
            sortino = downsideDev > 1e-12 ? Math.Round(mean / downsideDev * Math.Sqrt(252.0), 2) : 0.0;
        }

        var firstUnix = orderedTrades.Min(t => t.EntryTimeUnix);
        var spanDays = Math.Max(1.0, (nowUtc - DateTimeOffset.FromUnixTimeSeconds(firstUnix)).TotalDays);
        var annualizedReturnPct = returnPct * (365.0 / Math.Max(spanDays, 30.0));
        var calmar = maxDrawdownPct > 0.05 ? Math.Round(annualizedReturnPct / maxDrawdownPct, 2) : 0.0;

        return (sharpe, sortino, calmar);
    }

    private static IReadOnlyList<MonthlyReturnCellDto> ComputeMonthlyReturns(
        IReadOnlyList<MqTradeRoundTripDto> orderedTrades,
        IReadOnlyList<double> equityBefore)
    {
        var result = new List<MonthlyReturnCellDto>();
        var i = 0;
        while (i < orderedTrades.Count)
        {
            var month = DateTimeOffset.FromUnixTimeSeconds(orderedTrades[i].ExitTimeUnix).UtcDateTime;
            var monthStartEquity = Math.Max(1.0, equityBefore[i]);   // includes earlier deposits / withdrawals
            var netProfit = 0.0;
            var count = 0;
            while (i < orderedTrades.Count
                   && DateTimeOffset.FromUnixTimeSeconds(orderedTrades[i].ExitTimeUnix).UtcDateTime is var dt
                   && dt.Year == month.Year && dt.Month == month.Month)
            {
                netProfit += orderedTrades[i].NetProfit;
                count++;
                i++;
            }

            netProfit = Math.Round(netProfit, 2);
            result.Add(new MonthlyReturnCellDto(
                Year: month.Year,
                Month: month.Month,
                ReturnPct: Math.Round(netProfit / monthStartEquity * 100.0, 2),
                NetProfitUsd: netProfit,
                TradeCount: count));
        }

        return result;
    }

    /// <summary>
    /// F3: drawdown of the portfolio's summed capital + cumulative trading P&amp;L, stepping through every point of the
    /// strategies' curves (each strategy holds its last value between its points).
    /// </summary>
    internal static double CombinedMaxDrawdownPct(IReadOnlyList<(double Capital, IReadOnlyList<EquityPointDto> Curve)> parts)
    {
        var capital = parts.Sum(p => Math.Max(p.Capital, 0.0));
        if (parts.Count == 0 || capital <= 0) return 0.0;

        var events = parts
            .SelectMany((p, i) => p.Curve.Select(c => (c.TimeUnix, Part: i, c.CumulativePnl)))
            .OrderBy(e => e.TimeUnix)
            .ToList();
        var last = new double[parts.Count];
        var total = 0.0;
        var peak = capital;
        var maxDd = 0.0;
        for (var k = 0; k < events.Count; k++)
        {
            var e = events[k];
            total += e.CumulativePnl - last[e.Part];
            last[e.Part] = e.CumulativePnl;
            if (k + 1 < events.Count && events[k + 1].TimeUnix == e.TimeUnix) continue;   // settle equal timestamps first

            var equity = capital + total;
            peak = Math.Max(peak, equity);
            if (peak > 0) maxDd = Math.Max(maxDd, (peak - equity) / peak * 100.0);
        }

        return Math.Round(maxDd, 2);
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
