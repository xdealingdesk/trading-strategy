using System.Collections.Concurrent;
using System.Globalization;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Analytics;

public readonly record struct DrawdownMarkRecord(
    string StrategyId,
    double MaxDrawdownPct,
    double MaxDrawdownUsd,
    double PeakNormalizedEquity = 100.0,
    double PeakNetProfit = 0.0,
    string? DayKey = null,
    double? DayStartEquity = null,
    string? Basis = null);

/// <summary>
/// B6 / M1: tracks both the worst drawdown AND the cash-flow-adjusted floating equity high-water mark
/// (PeakNormalizedEquity / PeakNetProfit) per strategy, plus each UTC day's opening equity baseline.
/// Observing equity 10,000 -> 11,000 -> 10,500 records peak 110.0 and peak-to-trough drawdown 4.55% ($500)
/// even when no trade was closed at the peak.
/// <para>
/// Only complete snapshots (<see cref="StrategySummaryDto.SnapshotComplete"/> and PositionsComplete) move anything:
/// a failed login, account or position query, or a deal history that is not loaded yet, would otherwise record a
/// fake peak or trough, and the stored values only ratchet. Peaks are only comparable on the same deal-history
/// basis (<see cref="BasisOf"/>); when it changes the peaks restart from the current values while the worst
/// drawdown already confirmed is kept.
/// </para>
/// </summary>
public sealed class DrawdownWatermarks
{
    private readonly ConcurrentDictionary<string, DrawdownMarkRecord> _marks = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// The deal history a strategy's normalised equity and net profit are measured on: its initial capital (whole
    /// units) and its earliest deal. Both change when the history window moves past old deals or the capital is
    /// re-estimated, and then figures from before are not comparable.
    /// </summary>
    public static string BasisOf(double initialCapital, IEnumerable<MqDealDto> deals)
    {
        var first = 0UL;
        foreach (var d in deals)
        {
            if (first == 0 || d.Ticket < first) first = d.Ticket;
        }

        return string.Create(CultureInfo.InvariantCulture, $"{Math.Round(initialCapital, 0)}|{first}");
    }

    public StrategySummaryDto Apply(StrategySummaryDto summary, string? basis = null)
    {
        if (!summary.SnapshotComplete || !summary.PositionsComplete)
        {
            // Incomplete snapshot: it moves no peak, drawdown or day start, and shows the worst drawdown confirmed
            // by complete snapshots instead of whatever the partial data implies.
            return _marks.TryGetValue(summary.StrategyId, out var known)
                ? summary with { MaxDrawdownPct = known.MaxDrawdownPct, MaxDrawdownUsd = known.MaxDrawdownUsd }
                : summary;
        }

        var liveNorm = summary.NormalizedEquity > 0 ? summary.NormalizedEquity : 100.0;
        var livePnl = summary.NetProfit;
        var dayKey = summary.LastUpdatedUtc.UtcDateTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        // The first complete snapshot of a UTC day sets its baseline. When that snapshot could compute today's P&L
        // without one (no overnight position), the baseline is the start-of-day equity it implies, so the next rounds
        // stay on the same caliber; otherwise it is the equity observed now.
        var observedDayStart = summary.TodayPnlAvailable && summary.TodayBaseEquity > 0
            ? summary.TodayBaseEquity
            : summary.Equity;
        double? dayStart = observedDayStart > 0 ? observedDayStart : null;

        var updated = _marks.AddOrUpdate(
            summary.StrategyId,
            _ => new DrawdownMarkRecord(
                StrategyId: summary.StrategyId,
                MaxDrawdownPct: Math.Max(0.0, summary.MaxDrawdownPct),
                MaxDrawdownUsd: Math.Max(0.0, summary.MaxDrawdownUsd),
                PeakNormalizedEquity: Math.Max(100.0, liveNorm),
                PeakNetProfit: Math.Max(0.0, livePnl),
                DayKey: dayKey,
                DayStartEquity: dayStart,
                Basis: basis),
            (_, old) =>
            {
                var sameBasis = basis is null || string.Equals(old.Basis, basis, StringComparison.Ordinal);
                var peakNorm = sameBasis
                    ? Math.Max(Math.Max(100.0, old.PeakNormalizedEquity), liveNorm)
                    : Math.Max(100.0, liveNorm);
                var peakPnl = sameBasis
                    ? Math.Max(old.PeakNetProfit, livePnl)
                    : Math.Max(0.0, livePnl);
                var hwmDdPct = peakNorm > 0 ? Math.Round(Math.Max(0.0, (peakNorm - liveNorm) / peakNorm * 100.0), 2) : 0.0;
                var hwmDdUsd = Math.Round(Math.Max(0.0, peakPnl - livePnl), 2);
                var worstPct = Math.Max(Math.Max(old.MaxDrawdownPct, summary.MaxDrawdownPct), hwmDdPct);
                var worstUsd = Math.Max(Math.Max(old.MaxDrawdownUsd, summary.MaxDrawdownUsd), hwmDdUsd);

                var newDay = !string.Equals(old.DayKey, dayKey, StringComparison.Ordinal) || old.DayStartEquity is not > 0;

                return new DrawdownMarkRecord(
                    StrategyId: summary.StrategyId,
                    MaxDrawdownPct: worstPct,
                    MaxDrawdownUsd: worstUsd,
                    PeakNormalizedEquity: peakNorm,
                    PeakNetProfit: peakPnl,
                    DayKey: newDay ? dayKey : old.DayKey,
                    DayStartEquity: newDay ? dayStart : old.DayStartEquity,
                    Basis: basis ?? old.Basis);
            });

        return updated.MaxDrawdownPct > summary.MaxDrawdownPct || updated.MaxDrawdownUsd > summary.MaxDrawdownUsd
            ? summary with { MaxDrawdownPct = updated.MaxDrawdownPct, MaxDrawdownUsd = updated.MaxDrawdownUsd }
            : summary;
    }

    /// <summary>Returns the persisted UTC day-start equity for <paramref name="strategyId"/> if recorded for today.</summary>
    public double? GetDayStartEquity(string strategyId, DateTimeOffset nowUtc)
    {
        var dayKey = nowUtc.UtcDateTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        return _marks.TryGetValue(strategyId, out var mark)
               && string.Equals(mark.DayKey, dayKey, StringComparison.Ordinal)
               && mark.DayStartEquity is > 0
            ? mark.DayStartEquity
            : null;
    }

    /// <summary>Explicitly records today's opening equity baseline (e.g. at UTC midnight rollover).</summary>
    public void RecordDayStartEquity(string strategyId, DateTimeOffset nowUtc, double dayStartEquity)
    {
        if (dayStartEquity <= 0) return;
        var dayKey = nowUtc.UtcDateTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        _marks.AddOrUpdate(
            strategyId,
            _ => new DrawdownMarkRecord(strategyId, 0, 0, 100.0, 0.0, dayKey, dayStartEquity),
            (_, old) => old with { DayKey = dayKey, DayStartEquity = dayStartEquity });
    }

    public void Seed(IEnumerable<(string StrategyId, double Pct, double Usd)> rows)
    {
        foreach (var (id, pct, usd) in rows)
        {
            Seed([new DrawdownMarkRecord(id, pct, usd)]);
        }
    }

    /// <summary>Loads stored marks. Callers pass only marks confirmed by complete snapshots (see SnapshotRepository).</summary>
    public void Seed(IEnumerable<DrawdownMarkRecord> rows)
    {
        foreach (var row in rows)
        {
            _marks.AddOrUpdate(
                row.StrategyId,
                row,
                (_, old) => new DrawdownMarkRecord(
                    StrategyId: row.StrategyId,
                    MaxDrawdownPct: Math.Max(old.MaxDrawdownPct, row.MaxDrawdownPct),
                    MaxDrawdownUsd: Math.Max(old.MaxDrawdownUsd, row.MaxDrawdownUsd),
                    PeakNormalizedEquity: Math.Max(old.PeakNormalizedEquity, row.PeakNormalizedEquity),
                    PeakNetProfit: Math.Max(old.PeakNetProfit, row.PeakNetProfit),
                    DayKey: row.DayKey ?? old.DayKey,
                    DayStartEquity: row.DayStartEquity ?? old.DayStartEquity,
                    Basis: row.Basis ?? old.Basis));
        }
    }

    public IReadOnlyList<(string StrategyId, double Pct, double Usd)> Snapshot() =>
        _marks.Values.Select(m => (m.StrategyId, m.MaxDrawdownPct, m.MaxDrawdownUsd)).ToList();

    public IReadOnlyList<DrawdownMarkRecord> SnapshotDetailed() => _marks.Values.ToList();
}
