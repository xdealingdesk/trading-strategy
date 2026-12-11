using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Security;

/// <summary>
/// Which strategy accounts a caller may see.
/// - Administrators see every account of the data source.
/// - Everyone else sees only Monitor:PublishedStrategyIds. Fail closed: with an empty list a non-admin sees
///   nothing in Live / RealMt5 (the data source holds every account of the Manager group, test and unrelated
///   accounts included); only Demo mode, whose strategies are simulated, shows all of them.
/// - The public arena (traders, tape, trenches, copy targets) follows the same rule.
/// </summary>
public sealed class StrategyVisibility(IOptionsMonitor<MonitorOptions> options)
{
    private HashSet<string> Published() =>
        new(options.CurrentValue.PublishedStrategyIds
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => id.Trim()),
            StringComparer.OrdinalIgnoreCase);

    public bool HasPublishedList => options.CurrentValue.PublishedStrategyIds.Any(id => !string.IsNullOrWhiteSpace(id));

    /// <summary>An empty published list shows everything only for the simulated Demo data.</summary>
    private bool EmptyListShowsAll => options.CurrentValue.IsDemoMode;

    /// <summary>True when this caller gets a filtered view.</summary>
    public bool IsRestricted(bool isAdmin) => !isAdmin && (HasPublishedList || !EmptyListShowsAll);

    public bool CanSee(bool isAdmin, string strategyId)
    {
        if (isAdmin) return true;
        var published = Published();
        return published.Count == 0 ? EmptyListShowsAll : published.Contains(strategyId);
    }

    public IReadOnlyList<StrategySummaryDto> Filter(bool isAdmin, IReadOnlyList<StrategySummaryDto> all)
    {
        if (isAdmin) return all;
        var published = Published();
        if (published.Count == 0) return EmptyListShowsAll ? all : [];
        return all.Where(s => published.Contains(s.StrategyId)).ToList();
    }

    public LiveSnapshotBroadcastDto Filter(
        bool isAdmin, LiveSnapshotBroadcastDto snapshot, Func<string, IReadOnlyList<EquityPointDto>?>? curveOf = null)
    {
        if (!IsRestricted(isAdmin)) return snapshot;
        var visible = Filter(false, snapshot.Strategies);
        return new LiveSnapshotBroadcastDto(
            QuantMetricsEngine.BuildPortfolioOverview(visible, snapshot.EmittedAtUtc, curveOf),
            visible,
            snapshot.EmittedAtUtc);
    }

    public bool IsInArenaUniverse(string strategyId)
    {
        var published = Published();
        if (published.Count > 0) return published.Contains(strategyId);
        return options.CurrentValue.IsDemoMode;
    }

    public IReadOnlyList<StrategySummaryDto> FilterArenaUniverse(IReadOnlyList<StrategySummaryDto> all)
    {
        var published = Published();
        if (published.Count > 0) return all.Where(s => published.Contains(s.StrategyId)).ToList();
        return options.CurrentValue.IsDemoMode ? all : [];
    }
}
