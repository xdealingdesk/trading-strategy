using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Services;

namespace QuantMonitor.Api.Hubs;

public sealed class StrategyMonitorHub(
    IMt5MonitorDataSource dataSource,
    PaperTradingArenaService arenaService,
    IOptions<MonitorOptions> options) : Hub
{
    public const string AuthenticatedGroup = "authenticated-monitor";

    public override async Task OnConnectedAsync()
    {
        var opts = options.Value;
        var requireAuth = (opts.Auth.RequireApiKey && !string.IsNullOrWhiteSpace(opts.Auth.ApiKey))
                          || (opts.Auth.RequireSupabaseAuth && !string.IsNullOrWhiteSpace(opts.Auth.SupabaseProjectUrl));

        var httpCtx = Context.GetHttpContext();
        var isAuthorized = !requireAuth
                           || (httpCtx?.Items.TryGetValue("IsAuthorizedMonitor", out var flag) == true && flag is true);

        if (isAuthorized)
        {
            await Groups.AddToGroupAsync(Context.ConnectionId, AuthenticatedGroup);
            var snapshot = await dataSource.RefreshAndBuildLiveSnapshotAsync();
            await Clients.Caller.SendAsync("PortfolioSnapshot", snapshot);
        }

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
