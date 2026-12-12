using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Hubs;
using QuantMonitor.Api.Security;
using QuantMonitor.Api.Storage;

namespace QuantMonitor.Api.Services;

/// <summary>
/// Periodically refreshes the monitor data source, broadcasts live strategy PnL &amp; equity updates via SignalR
/// (administrators: everything, other users: published strategies only) and persists snapshots into SQLite WAL
/// every 5 minutes. The paper-trading arena has its own engine service; nothing here advances it.
/// </summary>
public sealed class LiveBroadcastService(
    IMt5MonitorDataSource dataSource,
    IHubContext<StrategyMonitorHub> hubContext,
    SnapshotRepository snapshotRepository,
    StrategyVisibility visibility,
    DrawdownWatermarks drawdowns,
    IOptions<MonitorOptions> options,
    ILogger<LiveBroadcastService> logger) : BackgroundService
{
    private DateTimeOffset _lastSnapshotWriteUtc = DateTimeOffset.MinValue;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await snapshotRepository.InitializeAsync(stoppingToken);
        drawdowns.Seed(await snapshotRepository.LoadDrawdownMarksDetailedAsync(stoppingToken));
        var intervalMs = Math.Clamp(options.Value.TickIntervalMs, 1000, 30_000);
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(intervalMs));

        logger.LogInformation(
            "QuantMonitor LiveBroadcastService started (Mode={Mode}, Interval={IntervalMs}ms).",
            dataSource.Mode,
            intervalMs);

        while (!stoppingToken.IsCancellationRequested && await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                var snapshot = await dataSource.RefreshAndBuildLiveSnapshotAsync(stoppingToken);
                await hubContext.Clients
                    .Group(StrategyMonitorHub.AdminGroup)
                    .SendAsync("PortfolioSnapshot", snapshot, stoppingToken);
                await hubContext.Clients
                    .Group(StrategyMonitorHub.UserGroup)
                    .SendAsync("PortfolioSnapshot", visibility.Filter(false, snapshot, dataSource.GetEquityCurve), stoppingToken);

                if (DateTimeOffset.UtcNow - _lastSnapshotWriteUtc >= TimeSpan.FromMinutes(5))
                {
                    await snapshotRepository.SaveSnapshotsAsync(snapshot.Strategies, stoppingToken);
                    await snapshotRepository.SaveDrawdownMarksAsync(drawdowns.SnapshotDetailed(), stoppingToken);
                    _lastSnapshotWriteUtc = DateTimeOffset.UtcNow;
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Live broadcast tick error; will retry on next tick.");
            }
        }
    }
}
