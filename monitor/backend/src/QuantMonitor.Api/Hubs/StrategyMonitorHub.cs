using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Security;

namespace QuantMonitor.Api.Hubs;

/// <summary>
/// Real-time hub. Requires the same authentication as the REST API. A connection never advances any engine:
/// it joins its monitor group, registers for its own <c>ArenaTick</c> (markets + its own account and positions)
/// and may say which arena symbol it is watching (presence counts).
/// </summary>
[Authorize]
public sealed class StrategyMonitorHub(
    IMt5MonitorDataSource dataSource,
    StrategyVisibility visibility,
    HubConnectionRegistry connections,
    PresenceTracker presence,
    SymbolCatalog catalog,
    MarketViewService markets,
    TerminalService terminal) : Hub
{
    /// <summary>Administrators: unfiltered portfolio snapshots.</summary>
    public const string AdminGroup = "monitor-admins";

    /// <summary>Everyone else: snapshots limited to Monitor:PublishedStrategyIds.</summary>
    public const string UserGroup = "monitor-users";

    public override async Task OnConnectedAsync()
    {
        var caller = CallerIdentity.From(Context.User);
        if (!caller.HasAccount)
        {
            Context.Abort();
            return;
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, caller.IsAdmin ? AdminGroup : UserGroup);
        connections.Add(Context.ConnectionId, caller.UserKey!);

        // Read-only snapshot: a connecting client must not trigger a refresh / simulation step.
        var ct = Context.ConnectionAborted;
        var snapshot = new LiveSnapshotBroadcastDto(
            await dataSource.GetPortfolioOverviewAsync(ct),
            await dataSource.GetStrategiesAsync(ct),
            DateTimeOffset.UtcNow);
        await Clients.Caller.SendAsync("PortfolioSnapshot", visibility.Filter(caller.IsAdmin, snapshot, dataSource.GetEquityCurve), ct);
        await Clients.Caller.SendAsync("ArenaTick", terminal.BuildLiveTick(caller.UserKey!, markets.GetMarkets(), null, null), ct);
        await base.OnConnectedAsync();
    }

    public override Task OnDisconnectedAsync(Exception? exception)
    {
        connections.Remove(Context.ConnectionId);
        presence.UnwatchAll(Context.ConnectionId);
        return base.OnDisconnectedAsync(exception);
    }

    public async Task SubscribeStrategy(string strategyId)
    {
        if (!string.IsNullOrWhiteSpace(strategyId)
            && strategyId.Length <= 128
            && visibility.CanSee(CallerIdentity.From(Context.User).IsAdmin, strategyId))
        {
            await Groups.AddToGroupAsync(Context.ConnectionId, $"strategy:{strategyId}");
        }
    }

    public async Task UnsubscribeStrategy(string strategyId)
    {
        if (!string.IsNullOrWhiteSpace(strategyId) && strategyId.Length <= 128)
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, $"strategy:{strategyId}");
        }
    }

    /// <summary>
    /// The client shows this arena symbol (counts towards <c>onlineViewers</c>). A client may watch several
    /// symbols at once; each stays counted until <see cref="UnwatchSymbol"/> or the connection closes.
    /// </summary>
    public Task WatchSymbol(string symbol)
    {
        var caller = CallerIdentity.From(Context.User);
        if (caller.HasAccount && catalog.TryGetListed(symbol, out var spec))
        {
            presence.Watch(Context.ConnectionId, spec.Symbol, "u:" + caller.UserKey);
        }

        return Task.CompletedTask;
    }

    /// <summary>
    /// The client no longer shows this symbol (the web client sends <c>invoke('UnwatchSymbol', symbol)</c>).
    /// Null or blank clears every symbol of this connection.
    /// </summary>
    public Task UnwatchSymbol(string? symbol)
    {
        if (string.IsNullOrWhiteSpace(symbol))
        {
            presence.UnwatchAll(Context.ConnectionId);
        }
        else if (symbol.Length <= 64)
        {
            presence.Unwatch(Context.ConnectionId, catalog.TryGetListed(symbol, out var spec) ? spec.Symbol : symbol.Trim());
        }

        return Task.CompletedTask;
    }
}
