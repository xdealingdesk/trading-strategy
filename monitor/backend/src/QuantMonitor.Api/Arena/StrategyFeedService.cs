using System.Globalization;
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
        public readonly Dictionary<string, double> OpenLots = new(StringComparer.Ordinal);
        public readonly Dictionary<string, int> Missing = new(StringComparer.Ordinal);
        public long LastSnapshotSequence;
        public ulong LastTicket;
        public bool Initialized;
    }

    private readonly IMt5MonitorDataSource _dataSource;
    private readonly StrategyVisibility _visibility;
    private readonly SymbolCatalog _catalog;
    private readonly CurrencyConverter _fx;
    private readonly IBrokerContractSource _contracts;
    private readonly FillFeed _fills;
    private readonly Mt5ManagerOptions _managerOptions;
    private readonly bool _demoMode;
    private readonly TimeProvider _time;
    private readonly ILogger<StrategyFeedService> _logger;
    private readonly AccountClassifier _classifier;
    private readonly ILibraryInstanceDirectory? _library;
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
        ILogger<StrategyFeedService> logger,
        AccountClassifier? classifier = null,
        ILibraryInstanceDirectory? library = null)
    {
        _dataSource = dataSource;
        _visibility = visibility;
        _catalog = catalog;
        _fx = fx;
        _contracts = contracts;
        _fills = fills;
        _managerOptions = monitorOptions.Value.Mt5Manager;
        _demoMode = monitorOptions.Value.IsDemoMode;
        _time = time;
        _logger = logger;
        _classifier = classifier
            ?? new AccountClassifier(monitorOptions.Value.AccountClassification, legacyTestKeywords: options.Value.ShadowGroupKeywords);
        _library = library;
    }

    /// <summary>Published strategies as of the last refresh.</summary>
    public IReadOnlyList<StrategyView> Views => _views;

    public DateTimeOffset LastRefreshUtc { get; private set; } = DateTimeOffset.MinValue;

    public event Action<LeaderOpenEvent>? LeaderOpened;
    public event Action<LeaderReduceEvent>? LeaderReduced;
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
            var all = await _dataSource.GetStrategiesAsync(ct);
            // The broker groups of every monitored login label library instances too (TxCore telemetry has no group).
            if (!_demoMode)
            {
                foreach (var s in all) _classifier.RecordGroup((long)s.AccountLogin, s.AccountGroup);
            }

            var universe = _visibility.FilterArenaUniverse(all);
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

                // Item 8: a TxCore EA (S1 / S2 and the strategy library) that also writes its telemetry is one arena
                // trader, lib-<magic>, not two. The account's monitor identity then stays off the arena; it is only
                // tracked for the exits of copies that followers opened under it before.
                var publishedByLibrary = PublishedByLibrary(summary);
                // The deposit currency is never assumed: an unknown one ("") converts to nothing.
                var currency = (s.AccountCurrency ?? string.Empty).Trim().ToUpperInvariant();
                var fxToUsd = currency.Length == 0 ? null : _fx.ToUsd(currency);
                // M4: Convert deposit-currency equity/PnL to USD via live FX rate; 0 when rate is unavailable so
                // PROPORTIONAL copy sizing explicitly refuses instead of dividing USD by JPY/EUR raw numbers.
                var equityUsd = fxToUsd is { } rate ? Math.Round(s.Equity * rate, 2) : 0.0;
                // M1: RealizedPnlUsd must reflect closed-trade realized profit only (never include floating PnL).
                var realizedNative = s.RealizedProfit ?? Math.Round(s.NetProfit - s.FloatingPnl, 2);
                var realizedUsd = fxToUsd is { } r1 ? Math.Round(realizedNative * r1, 2) : 0.0;
                var floatingUsd = fxToUsd is { } r2 ? Math.Round(s.FloatingPnl * r2, 2) : 0.0;
                positions = ConvertPositions(positions, fxToUsd);

                if (!publishedByLibrary)
                {
                    views.Add(new StrategyView(
                        TraderId: traderId,
                        Name: s.Name,
                        Tag: s.Tag,
                        AccountKind: KindOf(s),
                        PrimarySymbol: _catalog.ResolveArenaSymbol(s.PrimarySymbol) ?? s.PrimarySymbol,
                        LinkedStrategyId: s.StrategyId,
                        Online: string.Equals(s.Status, "ONLINE", StringComparison.OrdinalIgnoreCase),
                        EquityUsd: equityUsd,
                        Return30dPct: Return30d(detail.EquityCurve),
                        RealizedPnlUsd: realizedUsd,
                        UnrealizedPnlUsd: floatingUsd,
                        WinRatePct: s.WinRatePct,
                        ProfitFactor: s.ProfitFactor,
                        MaxDrawdownPct: s.MaxDrawdownPct,
                        TotalTrades: s.TotalTrades,
                        AvgLongLots: AverageLots(detail.RecentTrades, "LONG"),
                        AvgShortLots: AverageLots(detail.RecentTrades, "SHORT"),
                        ZeroOvernightCompliant: s.ZeroOvernightCompliant && s.TotalTrades > 0,
                        Positions: positions,
                        AccountCurrency: currency));
                }

                if (!_trackers.TryGetValue(summary.StrategyId, out var tracker))
                {
                    _trackers[summary.StrategyId] = tracker = new Tracker();
                }

                // Item 11: only a complete snapshot (account, positions and deal history all read this round) may
                // initialise the tracker or move it. An incomplete first snapshot would otherwise record too few
                // positions and replay the rest as fresh opens next round; an incomplete later one would count
                // positions as missing towards a follower close, or advance the deal cursor past unseen deals.
                if (!s.SnapshotComplete || !s.PositionsComplete) continue;

                if (!publishedByLibrary)
                {
                    var deals = await _dataSource.GetDealsAsync(summary.StrategyId, DealsPerPoll, ct);
                    ProcessDeals(traderId, tracker, deals, utc, now);
                }

                ProcessPositions(traderId, tracker, positions, equityUsd, currency, s.PositionsComplete, s.SnapshotSequence,
                    raiseOpens: !publishedByLibrary);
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

    /// <summary>
    /// The account rule shared with the strategy library (<see cref="AccountClassifier"/>): test money for DEMO /
    /// CONTEST, designated test logins and test groups; real money only for a verified REAL login; otherwise
    /// UNVERIFIED (shown as simulated). The Demo simulator is always SHADOW.
    /// </summary>
    internal string KindOf(StrategySummaryDto summary) =>
        _demoMode
            ? AccountKinds.ShadowStrategy
            : AccountClassifier.KindOf(_classifier.Classify((long)summary.AccountLogin, summary.AccountTradeMode, summary.AccountGroup));

    /// <summary>
    /// True when the strategy library publishes this account's strategy (see <see cref="ILibraryInstanceDirectory"/>).
    /// Monitor:Mt5Manager:StrategyLabels:{login}:LibraryMagic names the instance of a dedicated login whose Manager-API
    /// magic differs. Only an instance that exists counts: without its telemetry the account stays on the arena.
    /// </summary>
    private bool PublishedByLibrary(StrategySummaryDto summary)
    {
        if (_demoMode || _library is null) return false;
        if (_library.Publishes(summary.AccountLogin, summary.MagicNumber)) return true;
        return _managerOptions.StrategyLabels.TryGetValue(summary.AccountLogin.ToString(CultureInfo.InvariantCulture), out var label)
               && label.LibraryMagic is { } libraryMagic && libraryMagic > 0
               && (summary.MagicNumber == 0 || summary.MagicNumber == libraryMagic)
               && _library.Publishes(summary.AccountLogin, libraryMagic);
    }

    /// <summary>Position P&L arrives in the deposit currency; the view's FloatingUsd is USD (0 when not convertible).</summary>
    private static IReadOnlyList<StrategyPositionView> ConvertPositions(IReadOnlyList<StrategyPositionView> positions, double? toUsd) =>
        toUsd == 1.0
            ? positions
            : positions.Select(p => p with { FloatingUsd = toUsd is { } rate ? Math.Round(p.FloatingUsd * rate, 2) : 0.0 }).ToList();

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

    /// <param name="raiseOpens">
    /// False for an account whose strategy the library publishes: its positions are only tracked so the copies that
    /// followers opened under this trader id earlier still get their reductions and closes.
    /// </param>
    private void ProcessPositions(
        string traderId,
        Tracker tracker,
        IReadOnlyList<StrategyPositionView> positions,
        double leaderEquityUsd,
        string leaderCurrency,
        bool positionsComplete,
        long snapshotSequence,
        bool raiseOpens = true)
    {
        // M3: Never advance missing-position counters or close followers on an incomplete broker snapshot.
        if (!positionsComplete)
        {
            return;
        }

        // M3: Re-reading the exact same snapshot sequence must never double-count missing polls.
        if (tracker.Initialized && snapshotSequence > 0 && snapshotSequence == tracker.LastSnapshotSequence)
        {
            return;
        }
        if (snapshotSequence > 0)
        {
            tracker.LastSnapshotSequence = snapshotSequence;
        }

        var current = positions.ToDictionary(p => p.Key, StringComparer.Ordinal);

        if (!tracker.Initialized)
        {
            // Positions that were already open are recorded, never replayed as fresh opens.
            foreach (var (key, p) in current)
            {
                tracker.OpenKeys.Add(key);
                tracker.OpenLots[key] = p.Lots;
            }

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
            if (!tracker.OpenKeys.Add(key))
            {
                // M3: Position still open — detect partial closes and mirror them proportionally.
                if (tracker.OpenLots.TryGetValue(key, out var prevLots) && prevLots > 0 && p.Lots < prevLots - 1e-6)
                {
                    var closeFraction = Math.Clamp((prevLots - p.Lots) / prevLots, 0.0, 1.0);
                    tracker.OpenLots[key] = p.Lots;
                    Raise(() => LeaderReduced?.Invoke(new LeaderReduceEvent(traderId, key, closeFraction, p.Lots)));
                }
                else
                {
                    tracker.OpenLots[key] = p.Lots;
                }
                continue;
            }
            tracker.OpenLots[key] = p.Lots;
            if (!raiseOpens) continue;
            var valuePerUnit = _brokerSymbolOfKey.TryGetValue(key, out var brokerSymbol) ? BrokerValuePerUnit(brokerSymbol) : null;
            Raise(() => LeaderOpened?.Invoke(new LeaderOpenEvent(
                traderId, key, p.Symbol, p.IsLong, p.Lots, p.PriceOpen, p.StopLoss, p.TakeProfit, leaderEquityUsd, valuePerUnit, leaderCurrency)));
        }

        foreach (var key in tracker.OpenKeys.Where(k => !current.ContainsKey(k)).ToList())
        {
            // A close is only reported after the position was missing in two consecutive complete snapshots,
            // so a single transient broker glitch never closes followers' positions.
            var misses = tracker.Missing.GetValueOrDefault(key) + 1;
            if (misses < MissesBeforeClose)
            {
                tracker.Missing[key] = misses;
                continue;
            }

            tracker.Missing.Remove(key);
            tracker.OpenKeys.Remove(key);
            tracker.OpenLots.Remove(key);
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

    /// <summary>
    /// M1: Return over the last 30 days from the cash-flow-adjusted time-weighted return index (NormalizedEquity),
    /// so external deposits/withdrawals NEVER inflate or deflate 30-day performance or trader rankings.
    /// </summary>
    /// <summary>The <see cref="ArenaReturns"/> caliber read off the equity curve (normalized: deposit-neutral).</summary>
    internal static double Return30d(IReadOnlyList<EquityPointDto> curve)
    {
        if (curve.Count < 2) return 0;
        var last = curve[^1];
        var from = last.TimeUnix - ArenaReturns.WindowDays * 86_400L;
        var reference = curve[0];
        foreach (var point in curve)
        {
            if (point.TimeUnix > from) break;
            reference = point;
        }

        if (reference.NormalizedEquity > 0 && last.NormalizedEquity > 0)
        {
            return Math.Round((last.NormalizedEquity - reference.NormalizedEquity) / reference.NormalizedEquity * 100.0, 2);
        }

        return reference.Equity > 0 ? Math.Round((last.Equity - reference.Equity) / reference.Equity * 100.0, 2) : 0;
    }

    private static double AverageLots(IReadOnlyList<MqTradeRoundTripDto> trades, string side)
    {
        var lots = trades.Where(t => string.Equals(t.Side, side, StringComparison.OrdinalIgnoreCase)).Select(t => t.Lots).ToList();
        return lots.Count > 0 ? Math.Round(lots.Average(), 2) : 0;
    }
}
