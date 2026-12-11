using System.Collections.Concurrent;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Analytics;

/// <summary>
/// B6: a curve of closed trades cannot show how deep open positions went. Every summary carries the drawdown of its
/// live point (floating P&amp;L included); this keeps the worst one seen per strategy so MaxDrawdownPct / Usd never
/// forget a floating trough. Persisted with the snapshots (LiveBroadcastService), so it survives restarts.
/// </summary>
public sealed class DrawdownWatermarks
{
    private readonly ConcurrentDictionary<string, (double Pct, double Usd)> _worst = new(StringComparer.OrdinalIgnoreCase);

    public StrategySummaryDto Apply(StrategySummaryDto summary)
    {
        var worst = _worst.AddOrUpdate(
            summary.StrategyId,
            (summary.MaxDrawdownPct, summary.MaxDrawdownUsd),
            (_, old) => (Math.Max(old.Pct, summary.MaxDrawdownPct), Math.Max(old.Usd, summary.MaxDrawdownUsd)));
        return worst.Pct > summary.MaxDrawdownPct || worst.Usd > summary.MaxDrawdownUsd
            ? summary with { MaxDrawdownPct = worst.Pct, MaxDrawdownUsd = worst.Usd }
            : summary;
    }

    public void Seed(IEnumerable<(string StrategyId, double Pct, double Usd)> rows)
    {
        foreach (var (id, pct, usd) in rows)
        {
            _worst.AddOrUpdate(id, (pct, usd), (_, old) => (Math.Max(old.Pct, pct), Math.Max(old.Usd, usd)));
        }
    }

    public IReadOnlyList<(string StrategyId, double Pct, double Usd)> Snapshot() =>
        _worst.Select(kv => (kv.Key, kv.Value.Pct, kv.Value.Usd)).ToList();
}
