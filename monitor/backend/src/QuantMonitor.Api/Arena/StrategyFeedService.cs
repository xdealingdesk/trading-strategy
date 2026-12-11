using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Security;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// The arena's view of the published monitor accounts (MT5 Manager / bridge / Demo simulator). It reads the monitor
/// data source (read-only), keeps the strategies' statistics and open positions, turns their new deals into tape
/// fills and raises leader open / close events for copy trading. Nothing here is generated: no deal, no event.
/// </summary>
public sealed class StrategyFeedService : IStrategyTraderSource
{
    private const int DealsPerPoll = 200;
    private const int MissesBeforeClose = 2;
    private const int MissesBeforeCloseAfterRestart = 6;

    private sealed class Tracker
    {
        public readonly HashSet<string> OpenKeys = new(StringComparer.Ordinal);
        public readonly Dictionary<string, int> Missing = new(StringComparer.Ordinal);
        public ulong LastTicket;
        public bool Initialized;
    }

    private readonly IMt5MonitorDataSource _dataSource;
    private readonly StrategyVisibility _visibility;
    private readonly SymbolCatalog _catalog;
    private readonly CurrencyConverter _fx;
    private readonly IBrokerContractSource _contracts;
    private readonly FillFeed _fills;
    private readonly ArenaOptions _options;
    private readonly bool _demoMode;
    private readonly TimeProvider _time;
    private readonly ILogger<StrategyFeedService> _logger;
    private readonly Dictionary<string, Tracker> _trackers = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, string> _brokerSymbolOfKey = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim _refreshLock = new(1, 1);
    private volatile IReadOnlyList<StrategyView> _views = [];

    public StrategyFeedService(
        IMt5MonitorDataSource dataSource,
        StrategyVisibility visibility,
        SymbolCatalog catalog,
        CurrencyConverter fx,
        IBrokerContractSource contracts,
        FillFeed fills,
        IOptions<ArenaOptions> options,
        IOptions<MonitorOptions> monitorOptions,
        TimeProvider time,
        ILogger<StrategyFeedService> logger)
    {
        _dataSource = dataSource;
        _visibility = visibility;
        _catalog = catalog;
        _fx = fx;
        _contracts = contracts;
        _fills = fills;
        _options = options.Value;
        _demoMode = monitorOptions.Value.IsDemoMode;
        _time = time;
        _logger = logger;
    }

    /// <summary>Published strategies as of the last refresh.</summary>
    public IReadOnlyList<StrategyView> Views => _views;

    public DateTimeOffset LastRefreshUtc { get; private set; } = DateTimeOffset.MinValue;

    public event Action<LeaderOpenEvent>? LeaderOpened;
    public event Action<LeaderCloseEvent>? LeaderClosed;

    public Func<string, IReadOnlyCollection<string>>? FollowedKeys { get; set; }

    /// <summary>Opaque public id of a monitor strategy (never exposes the MT5 login).</summary>
    public static string TraderIdOf(string strategyId) =>
        "st-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("tx-strategy:" + strategyId)))[..12];

    /// <summary>
    /// True when the data source's timestamps are UTC: the Demo simulator always, the MT5 sources once they know the
    /// broker clock offset (they convert deal / position / bar times to UTC themselves).
    /// </summary>
    public bool TimestampsAreUtc => _demoMode || (_dataSource as IBrokerClock)?.ServerUtcOffsetSeconds is not null;

    public async Task RefreshAsync(CancellationToken ct)
    {
        if (!await _refreshLock.WaitAsync(0, ct)) return;
        try
        {
            var now = _time.GetUtcNow();
            var universe = _visibility.FilterArenaUniverse(await _dataSource.GetStrategiesAsync(ct));
            var utc = TimestampsAreUtc;
            var views = new List<StrategyView>(universe.Count);
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var summary in universe)
            {
                var detail = await _dataSource.GetStrategyDetailAsync(summary.StrategyId, ct);
                if (detail is null) continue;

                seen.Add(summary.StrategyId);
                var traderId = TraderIdOf(summary.StrategyId);
                var positions = MapPositions(summary.StrategyId, detail.OpenPositions);
                var s = detail.Summary;
                views.Add(new StrategyView(
                    TraderId: traderId,
                    Name: s.Name,
                    Tag: s.Tag,
                    AccountKind: KindOf(s),
                    PrimarySymbol: _catalog.ResolveArenaSymbol(s.PrimarySymbol) ?? s.PrimarySymbol,
                    LinkedStrategyId: s.StrategyId,
                    Online: string.Equals(s.Status, "ONLINE", StringComparison.OrdinalIgnoreCase),
                    EquityUsd: s.Equity,
                    Return30dPct: Return30d(detail.EquityCurve),
                    RealizedPnlUsd: s.NetProfit,
                    UnrealizedPnlUsd: s.FloatingPnl,
                    WinRatePct: s.WinRatePct,
                    ProfitFactor: s.ProfitFactor,
                    MaxDrawdownPct: s.MaxDrawdownPct,
                    TotalTrades: s.TotalTrades,
                    AvgLongLots: AverageLots(detail.RecentTrades, "LONG"),
                    AvgShortLots: AverageLots(detail.RecentTrades, "SHORT"),
                    ZeroOvernightCompliant: s.ZeroOvernightCompliant,
                    Positions: positions));

                if (!_trackers.TryGetValue(summary.StrategyId, out var tracker))
                {
                    _trackers[summary.StrategyId] = tracker = new Tracker();
                }

                var deals = await _dataSource.GetDealsAsync(summary.StrategyId, DealsPerPoll, ct);
                ProcessDeals(traderId, tracker, deals, utc, now);
                ProcessPositions(traderId, tracker, positions, s.Equity);
                tracker.Initialized = true;
            }

            // A strategy that left the list is in an unknown state: forget it (no close events are invented).
            foreach (var gone in _trackers.Keys.Where(id => !seen.Contains(id)).ToList()) _trackers.Remove(gone);

            _views = views;
            LastRefreshUtc = now;
        }
        finally
        {
            _refreshLock.Release();
        }
    }

    /// <summary>Real money only when the account is not in a test / demo / contest group (and never in Demo mode).</summary>
    private string KindOf(StrategySummaryDto summary)
    {
        if (_demoMode) return AccountKinds.ShadowStrategy;
        var group = summary.AccountGroup ?? string.Empty;
        return _options.ResolveShadowGroupKeywords().Any(k => group.Contains(k, StringComparison.OrdinalIgnoreCase))
            ? AccountKinds.ShadowStrategy
            : AccountKinds.LiveStrategy;
    }

    private IReadOnlyList<StrategyPositionView> MapPositions(string strategyId, IReadOnlyList<OpenPositionDto> positions)
    {
        var result = new List<StrategyPositionView>(positions.Count);
        foreach (var p in positions)
        {
            var symbol = _catalog.ResolveArenaSymbol(p.Symbol);
            if (symbol is null || p.Lots <= 0) continue;
            _brokerSymbolOfKey[$"{strategyId}:{p.PositionId}"] = p.Symbol;
            result.Add(new StrategyPositionView(
                Key: $"{strategyId}:{p.PositionId}",
                Symbol: symbol,
                IsLong: string.Equals(p.Side, "LONG", StringComparison.OrdinalIgnoreCase),
                Lots: p.Lots,
                PriceOpen: p.PriceOpen,
                StopLoss: p.StopLoss,
                TakeProfit: p.TakeProfit,
                OpenTimeUnix: p.OpenTimeUnix,
                FloatingUsd: p.FloatingProfit));
        }

        return result;
    }

    private void ProcessPositions(string traderId, Tracker tracker, IReadOnlyList<StrategyPositionView> positions, double leaderEquity)
    {
        var current = positions.ToDictionary(p => p.Key, StringComparer.Ordinal);

        if (!tracker.Initialized)
        {
            // Positions that were already open are recorded, never replayed as fresh opens.
            foreach (var key in current.Keys) tracker.OpenKeys.Add(key);

            // Positions followers still mirror but that are not open any more were closed while nobody was
            // watching. They are confirmed over more polls than usual: right after a reconnect the broker's
            // position list may still be incomplete.
            foreach (var key in FollowedKeys?.Invoke(traderId) ?? [])
            {
                if (!tracker.OpenKeys.Add(key)) continue;
                tracker.Missing[key] = MissesBeforeClose - MissesBeforeCloseAfterRestart;
            }

            return;
        }

        foreach (var (key, p) in current)
        {
            tracker.Missing.Remove(key);
            if (!tracker.OpenKeys.Add(key)) continue;
            var valuePerUnit = _brokerSymbolOfKey.TryGetValue(key, out var brokerSymbol) ? BrokerValuePerUnit(brokerSymbol) : null;
            Raise(() => LeaderOpened?.Invoke(new LeaderOpenEvent(
                traderId, key, p.Symbol, p.IsLong, p.Lots, p.PriceOpen, p.StopLoss, p.TakeProfit, leaderEquity, valuePerUnit)));
        }

        foreach (var key in tracker.OpenKeys.Where(k => !current.ContainsKey(k)).ToList())
        {
            // A close is only reported after the position was missing in two consecutive polls, so a single
            // incomplete read of the broker never closes followers' positions.
            var misses = tracker.Missing.GetValueOrDefault(key) + 1;
            if (misses < MissesBeforeClose)
            {
                tracker.Missing[key] = misses;
                continue;
            }

            tracker.Missing.Remove(key);
            tracker.OpenKeys.Remove(key);
            _brokerSymbolOfKey.Remove(key);
            Raise(() => LeaderClosed?.Invoke(new LeaderCloseEvent(traderId, key)));
        }
    }

    private void ProcessDeals(string traderId, Tracker tracker, IReadOnlyList<MqDealDto> deals, bool utc, DateTimeOffset now)
    {
        var nowUnix = now.ToUnixTimeSeconds();
        var backfillFrom = nowUnix - 86_400;
        var maxTicket = tracker.LastTicket;

        foreach (var deal in deals.OrderBy(d => d.Ticket))
        {
            if (deal.Ticket > maxTicket) maxTicket = deal.Ticket;
            if (deal.Side is not ("BUY" or "SELL")) continue;

            var isNew = tracker.Initialized && deal.Ticket > tracker.LastTicket;
            long timeUnix;
            if (isNew)
            {
                // Seen live: the deal timestamp is used when it is known to be UTC, otherwise "now".
                timeUnix = utc ? Math.Min(nowUnix, deal.TimeUnix) : nowUnix;
            }
            else if (!tracker.Initialized && utc)
            {
                // First observation: back-fill the last 24 hours (needs UTC timestamps).
                timeUnix = deal.TimeUnix;
                if (timeUnix < backfillFrom || timeUnix > nowUnix) continue;
            }
            else
            {
                continue;
            }

            var symbol = _catalog.ResolveArenaSymbol(deal.Symbol);
            if (symbol is null || !_catalog.TryGet(symbol, out var spec) || deal.Lots <= 0 || deal.Price <= 0) continue;

            var isClose = deal.EntryType is "OUT" or "OUT_BY";
            var buy = deal.Side == "BUY";
            _fills.Add(new FillRecord
            {
                FillId = $"S-{traderId}-{deal.Ticket}",
                TimeUnix = timeUnix,
                Symbol = symbol,
                IsLong = isClose ? !buy : buy,      // a SELL deal that closes belongs to a LONG position
                IsClose = isClose,
                Lots = deal.Lots,
                Price = deal.Price,
                // The broker's own contract (value_per_unit) when known: its lots are not the arena's lots.
                NotionalUsd = Math.Round(
                    BrokerValuePerUnit(deal.Symbol) is { } valuePerUnit
                        ? deal.Lots * deal.Price * valuePerUnit
                        : _fx.NotionalUsd(spec, deal.Price, deal.Lots) ?? 0, 2),
                SpreadCostUsd = 0,                  // the broker does not report the spread of a deal
                RealizedPnlUsd = isClose ? deal.NetProfit : null,
                Reason = isClose ? deal.Reason : "OPEN",
                TraderId = traderId,
                UserKey = null,
                Public = true
            });
        }

        tracker.LastTicket = maxTicket;
    }

    /// <summary>The broker's value_per_unit for a deal symbol; never in Demo mode (the simulator is not the broker).</summary>
    private double? BrokerValuePerUnit(string brokerSymbol) => _demoMode ? null : _contracts.ValuePerUnitUsd(brokerSymbol);

    private void Raise(Action action)
    {
        try
        {
            action();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Strategy feed subscriber failed.");
        }
    }

    /// <summary>Return over the last 30 days from the real equity curve (since inception when it is younger).</summary>
    private static double Return30d(IReadOnlyList<EquityPointDto> curve)
    {
        if (curve.Count < 2) return 0;
        var last = curve[^1];
        var from = last.TimeUnix - 30L * 86_400;
        var reference = curve[0];
        foreach (var point in curve)
        {
            if (point.TimeUnix > from) break;
            reference = point;
        }

        return reference.Equity > 0 ? Math.Round((last.Equity - reference.Equity) / reference.Equity * 100.0, 2) : 0;
    }

    private static double AverageLots(IReadOnlyList<MqTradeRoundTripDto> trades, string side)
    {
        var lots = trades.Where(t => string.Equals(t.Side, side, StringComparison.OrdinalIgnoreCase)).Select(t => t.Lots).ToList();
        return lots.Count > 0 ? Math.Round(lots.Average(), 2) : 0;
    }
}
