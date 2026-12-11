using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.DataSources;

/// <summary>
/// Strictly READ-ONLY data source contract for monitoring 10-100+ MT5 strategies.
/// Implemented by LiveMt5ManagerDataSource (native MetaQuotes Manager API) and DemoSimulationDataSource.
/// </summary>
public interface IMt5MonitorDataSource
{
    string Mode { get; }
    Task<MonitorHealthDto> GetHealthAsync(CancellationToken ct = default);
    Task<PortfolioOverviewDto> GetPortfolioOverviewAsync(CancellationToken ct = default);
    Task<IReadOnlyList<StrategySummaryDto>> GetStrategiesAsync(CancellationToken ct = default);
    Task<StrategyDetailDto?> GetStrategyDetailAsync(string strategyId, CancellationToken ct = default);
    Task<IReadOnlyList<MqDealDto>> GetDealsAsync(string strategyId, int limit = 500, CancellationToken ct = default);
    Task<IReadOnlyList<MqTradeRoundTripDto>> GetTradesAsync(string strategyId, int limit = 500, CancellationToken ct = default);
    Task<StrategyCandlesResponseDto?> GetCandlesAsync(
        string strategyId,
        string? symbol,
        string timeframe,
        int bars = 300,
        CancellationToken ct = default);
    Task<StrategyComparisonResponseDto> CompareStrategiesAsync(
        IReadOnlyList<string> strategyIds,
        CancellationToken ct = default);

    /// <summary>Advances live mark-to-market state (used by SignalR broadcast loop).</summary>
    Task<LiveSnapshotBroadcastDto> RefreshAndBuildLiveSnapshotAsync(CancellationToken ct = default);

    /// <summary>The strategy's current equity curve (cached; null when unknown). Feeds the portfolio drawdown.</summary>
    IReadOnlyList<EquityPointDto>? GetEquityCurve(string strategyId) => null;
}
