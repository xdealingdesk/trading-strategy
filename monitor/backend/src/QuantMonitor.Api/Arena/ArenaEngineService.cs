using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Endpoints;
using QuantMonitor.Api.Hubs;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// The single background loop of the arena: advances the engine (SL/TP, stop-out, zero-overnight, swap), refreshes the
/// strategy feed, settles flash rounds, persists bars / callouts, prunes old data and pushes every connected user
/// their own <c>ArenaTick</c>.
/// </summary>
public sealed class ArenaEngineService : BackgroundService, IArenaDiagnostics
{
    private static readonly TimeSpan FeedInterval = TimeSpan.FromSeconds(3);
    private static readonly TimeSpan PushInterval = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan ReferenceInterval = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan FlushInterval = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan PruneInterval = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan ToastCooldown = TimeSpan.FromMinutes(5);

    private readonly TradingEngine _engine;
    private readonly StrategyFeedService _feed;
    private readonly MarketViewService _markets;
    private readonly TerminalService _terminal;
    private readonly FlashService _flash;
    private readonly FillFeed _fills;
    private readonly BarStore _bars;
    private readonly CalloutService _callouts;
    private readonly PresenceTracker _presence;
    private readonly HubConnectionRegistry _connections;
    private readonly MarketDataService _market;
    private readonly SymbolCatalog _catalog;
    private readonly StrategyUniverse _universe;
    private readonly AccountStore _store;
    private readonly IHubContext<StrategyMonitorHub> _hub;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;
    private readonly ILogger<ArenaEngineService> _logger;

    private DateTimeOffset _lastStepUtc = DateTimeOffset.MinValue;
    private DateTimeOffset _lastPushUtc = DateTimeOffset.MinValue;
    private long _pushedSequence;
    private readonly Dictionary<string, DateTimeOffset> _toasted = new(StringComparer.OrdinalIgnoreCase);
    private string? _lastError;

    public ArenaEngineService(
        TradingEngine engine,
        StrategyFeedService feed,
        MarketViewService markets,
        TerminalService terminal,
        FlashService flash,
        FillFeed fills,
        BarStore bars,
        CalloutService callouts,
        CopyTradeService copyTrading,   // constructed here so that it subscribes to leader events at startup
        PresenceTracker presence,
        HubConnectionRegistry connections,
        MarketDataService market,
        SymbolCatalog catalog,
        StrategyUniverse universe,
        AccountStore store,
        IHubContext<StrategyMonitorHub> hub,
        IOptions<ArenaOptions> options,
        TimeProvider time,
        ILogger<ArenaEngineService> logger)
    {
        _engine = engine;
        _feed = feed;
        _markets = markets;
        _terminal = terminal;
        _flash = flash;
        _fills = fills;
        _bars = bars;
        _callouts = callouts;
        _ = copyTrading;
        _presence = presence;
        _connections = connections;
        _market = market;
        _catalog = catalog;
        _universe = universe;
        _store = store;
        _hub = hub;
        _options = options.Value;
        _time = time;
        _logger = logger;
        _pushedSequence = fills.Sequence;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var interval = TimeSpan.FromMilliseconds(Math.Clamp(_options.EngineIntervalMs, 250, 10_000));
        var lastFeed = DateTimeOffset.MinValue;
        var lastReference = DateTimeOffset.MinValue;
        var lastFlush = _time.GetUtcNow();
        var lastPrune = DateTimeOffset.MinValue;

        using var timer = new PeriodicTimer(interval, _time);
        do
        {
            var now = _time.GetUtcNow();
            try
            {
                _engine.Step();
                _flash.Step();
                _lastStepUtc = now;

                if (now - lastFeed >= FeedInterval)
                {
                    lastFeed = now;
                    await _feed.RefreshAsync(stoppingToken);
                }

                if (now - lastReference >= ReferenceInterval)
                {
                    lastReference = now;
                    await _markets.RefreshReferenceBarsAsync(stoppingToken);
                }

                if (now - lastFlush >= FlushInterval)
                {
                    lastFlush = now;
                    _bars.Flush();
                    _callouts.Flush();
                }

                if (now - lastPrune >= PruneInterval)
                {
                    lastPrune = now;
                    _fills.Prune(now);
                    _bars.Prune(now);
                    _presence.Prune();
                }

                if (now - _lastPushUtc >= PushInterval)
                {
                    _lastPushUtc = now;
                    await PushTicksAsync(stoppingToken);
                }

                _lastError = null;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _lastError = ex.Message;
                _logger.LogError(ex, "Arena engine loop failed.");
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));

        _bars.Flush();
        _callouts.Flush();
        _engine.FlushDirty();
    }

    /// <summary>Every connected user gets the shared markets plus their own account and positions.</summary>
    private async Task PushTicksAsync(CancellationToken ct)
    {
        var users = _connections.ByUser();
        var sequence = _fills.Sequence;
        if (users.Count == 0)
        {
            _pushedSequence = sequence;
            return;
        }

        var markets = _markets.GetMarkets();
        var toast = NextToast(markets);
        foreach (var (userKey, connectionIds) in users)
        {
            try
            {
                var latest = _terminal.LatestActivity(_pushedSequence, userKey);
                var tick = _terminal.BuildLiveTick(userKey, markets, latest, toast);
                await _hub.Clients.Clients(connectionIds).SendAsync("ArenaTick", tick, ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "ArenaTick push failed for one user.");
            }
        }

        _pushedSequence = sequence;
    }

    private string? NextToast(IReadOnlyList<CfdMarketTickerDto> markets)
    {
        var message = MarketViewService.MoveToast(markets);
        if (message is null) return null;
        var symbol = message.Split(' ')[0];
        var now = _time.GetUtcNow();
        if (_toasted.TryGetValue(symbol, out var at) && now - at < ToastCooldown) return null;
        _toasted[symbol] = now;
        return message;
    }

    public object GetDiagnostics()
    {
        var now = _time.GetUtcNow();
        int accounts, positions;
        lock (_store.Gate)
        {
            accounts = _store.Accounts.Count;
            positions = _store.OpenPositions.Count;
        }

        return new
        {
            engineLastStepUtc = _lastStepUtc == DateTimeOffset.MinValue ? (DateTimeOffset?)null : _lastStepUtc,
            engineLastError = _lastError,
            strategyFeedLastRefreshUtc = _feed.LastRefreshUtc == DateTimeOffset.MinValue ? (DateTimeOffset?)null : _feed.LastRefreshUtc,
            strategyTraders = _universe.Views.Count,
            proxyQuotesAllowed = _market.ProxyQuotesAllowed,
            quotes = _catalog.All.Select(spec =>
            {
                var quote = _market.GetQuote(spec.Symbol);
                var state = _market.GetState(spec, now);
                return new
                {
                    symbol = spec.Symbol,
                    source = quote?.Source,
                    status = state.Label,
                    quoteAgeMs = state.QuoteAgeMs,
                    sessionOpen = quote?.SessionOpen,
                    m1Bars = _bars.Count(spec.Symbol)
                };
            }).ToList(),
            accounts,
            openPositions = positions,
            fillSequence = _fills.Sequence,
            hubConnections = _connections.Count,
            flashPredict = _flash.Enabled
        };
    }
}
