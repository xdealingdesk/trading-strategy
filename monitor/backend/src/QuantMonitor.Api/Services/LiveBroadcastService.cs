using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Hubs;
using QuantMonitor.Api.Storage;

namespace QuantMonitor.Api.Services;

/// <summary>
/// Periodically broadcasts live strategy PnL & equity updates via SignalR
/// and persists snapshots into SQLite WAL every 5 minutes.
/// </summary>
public sealed class LiveBroadcastService(
    IMt5MonitorDataSource dataSource,
    PaperTradingArenaService arenaService,
    IHubContext<StrategyMonitorHub> hubContext,
    SnapshotRepository snapshotRepository,
    IOptions<MonitorOptions> options,
    ILogger<LiveBroadcastService> logger) : BackgroundService
{
    private DateTimeOffset _lastSnapshotWriteUtc = DateTimeOffset.MinValue;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await snapshotRepository.InitializeAsync(stoppingToken);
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
                    .Group(StrategyMonitorHub.AuthenticatedGroup)
                    .SendAsync("PortfolioSnapshot", snapshot, stoppingToken);

                var arenaTick = arenaService.StepLiveTick();
                await hubContext.Clients.All.SendAsync("ArenaTick", arenaTick, stoppingToken);

                if (DateTimeOffset.UtcNow - _lastSnapshotWriteUtc >= TimeSpan.FromMinutes(5))
                {
                    await snapshotRepository.SaveSnapshotsAsync(snapshot.Strategies, stoppingToken);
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
