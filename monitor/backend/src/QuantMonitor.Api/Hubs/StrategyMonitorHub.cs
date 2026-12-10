using Microsoft.AspNetCore.SignalR;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Services;

namespace QuantMonitor.Api.Hubs;

public sealed class StrategyMonitorHub(
    IMt5MonitorDataSource dataSource,
    PaperTradingArenaService arenaService) : Hub
{
    public override async Task OnConnectedAsync()
    {
        var snapshot = await dataSource.RefreshAndBuildLiveSnapshotAsync();
        await Clients.Caller.SendAsync("PortfolioSnapshot", snapshot);
        await Clients.Caller.SendAsync("ArenaTick", arenaService.StepLiveTick());
        await base.OnConnectedAsync();
    }

    public async Task SubscribeStrategy(string strategyId)
    {
        if (!string.IsNullOrWhiteSpace(strategyId))
        {
            await Groups.AddToGroupAsync(Context.ConnectionId, $"strategy:{strategyId}");
        }
    }

    public async Task UnsubscribeStrategy(string strategyId)
    {
        if (!string.IsNullOrWhiteSpace(strategyId))
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, $"strategy:{strategyId}");
        }
    }
}
