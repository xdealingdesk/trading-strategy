using System.Collections.Concurrent;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// Market tickers, the CFD audit and the trenches board. Every figure comes from live state: quotes, real bars
/// (monitor candle source + the arena's own M1 bars), real fills, real open positions and hub presence.
/// A figure that cannot be computed is 0 – never estimated.
/// </summary>
public sealed class MarketViewService
{
    private const int ReferenceBarsM15 = 120;
    private const int ReferenceBarsD1 = 15;
    private const double ToastThresholdPct = 0.5;

    private sealed record ReferenceBars(IReadOnlyList<OhlcBarDto> M15, IReadOnlyList<OhlcBarDto> D1, DateTimeOffset FetchedAt);

    private sealed record OpenInterest(double LongLots, double ShortLots, double StrategyLong, double StrategyShort,
        List<(string Name, bool IsLong, double Lots, long OpenTimeUnix)> Strategies, HashSet<string> Holders);

    private readonly SymbolCatalog _catalog;
    private readonly MarketDataService _market;
    private readonly CurrencyConverter _fx;
    private readonly TradingCalendar _calendar;
    private readonly BarStore _bars;
    private readonly BarService _barService;
    private readonly FillFeed _fills;
    private readonly PresenceTracker _presence;
    private readonly AccountStore _store;
    private readonly StrategyUniverse _strategies;
    private readonly ITrenchSignalSource _signals;
    private readonly TimeProvider _time;
    private readonly ILogger<MarketViewService> _logger;
    private readonly ConcurrentDictionary<string, ReferenceBars> _reference = new(StringComparer.OrdinalIgnoreCase);

    public MarketViewService(
        SymbolCatalog catalog,
        MarketDataService market,
        CurrencyConverter fx,
        TradingCalendar calendar,
        BarStore bars,
        BarService barService,
        FillFeed fills,
        PresenceTracker presence,
        AccountStore store,
        StrategyUniverse strategies,
        ITrenchSignalSource signals,
        TimeProvider time,
        ILogger<MarketViewService> logger)
    {
        _catalog = catalog;
        _market = market;
        _fx = fx;
        _calendar = calendar;
        _bars = bars;
        _barService = barService;
        _fills = fills;
        _presence = presence;
        _store = store;
        _strategies = strategies;
        _signals = signals;
        _time = time;
        _logger = logger;
    }

    /// <summary>Refreshes the reference bars (M15 / D1) of every listed symbol. Called by the engine loop.</summary>
    public async Task RefreshReferenceBarsAsync(CancellationToken ct)
    {
        foreach (var spec in _catalog.Listed)
        {
            try
            {
                var m15 = await _barService.GetBarsAsync(spec.Symbol, "M15", ReferenceBarsM15, ct);
                var d1 = await _barService.GetBarsAsync(spec.Symbol, "D1", ReferenceBarsD1, ct);
                _reference[spec.Symbol] = new ReferenceBars(m15, d1, _time.GetUtcNow());
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Reference bars for {Symbol} could not be loaded.", spec.Symbol);
            }
        }
    }

    public IReadOnlyList<CfdMarketTickerDto> GetMarkets(string? category = null)
    {
        var now = _time.GetUtcNow();
        var flows = _fills.GetFlows(now);
        var interest = CollectOpenInterest();
        return _catalog.Listed
            .Where(s => MatchesCategory(s, category))
            .Select(s => BuildTicker(s, now, flows, interest))
            .ToList();
    }

    public CfdMarketTickerDto? GetTicker(string symbol)
    {
        if (!_catalog.TryGetListed(symbol, out var spec)) return null;
        var now = _time.GetUtcNow();
        return BuildTicker(spec, now, _fills.GetFlows(now), CollectOpenInterest());
    }

    /// <summary>A real move of at least 0.5 % within five minutes on a tradable symbol, or null.</summary>
    public static string? MoveToast(IReadOnlyList<CfdMarketTickerDto> markets)
    {
        var mover = markets
            .Where(m => m.Tradable && Math.Abs(m.Change5mPct) >= ToastThresholdPct)
            .OrderByDescending(m => Math.Abs(m.Change5mPct))
            .FirstOrDefault();
        return mover is null ? null : $"{mover.Symbol} moved {mover.Change5mPct:+0.00;-0.00}% in 5 minutes";
    }

    public TrenchesBoardDto GetTrenches(string? category = null)
    {
        var now = _time.GetUtcNow();
        var flows = _fills.GetFlows(now);
        var interest = CollectOpenInterest();
        var tickers = new Dictionary<string, CfdMarketTickerDto>(StringComparer.OrdinalIgnoreCase);

        CfdMarketTickerDto TickerOf(ArenaSymbolSpec spec)
        {
            if (!tickers.TryGetValue(spec.Symbol, out var t)) tickers[spec.Symbol] = t = BuildTicker(spec, now, flows, interest);
            return t;
        }

        var setup = new List<TrenchCardDto>();
        var breakout = new List<TrenchCardDto>();
        foreach (var signal in _signals.GetSignals())
        {
            var symbol = _catalog.ResolveArenaSymbol(signal.Symbol);
            if (symbol is null || !_catalog.TryGetListed(symbol, out var spec) || !MatchesCategory(spec, category)) continue;

            var ticker = TickerOf(spec);
            var flow = flows.GetValueOrDefault(spec.Symbol);
            var card = new TrenchCardDto(
                CardId: signal.SignalId,
                Column: signal.Column,
                Symbol: spec.Symbol,
                DisplayName: spec.DisplayName,
                Category: spec.Category,
                DirectionBias: signal.DirectionBias,
                SetupTitle: signal.Title,
                CatalystTag: signal.CatalystTag,
                AgeSeconds: (int)Math.Max(0, (now - signal.CreatedAtUtc).TotalSeconds),
                ProgressPct: Math.Round(Math.Clamp(signal.ProgressPct, 0, 100), 1),
                Price: ticker.Mid,
                ChangePct: ticker.Change1hPct,
                VolUsd: Math.Round(flow.VolumeUsd, 2),
                TxCount: flow.Transactions,
                Viewers: ticker.OnlineViewers,
                SmartMoneyCount: interest.TryGetValue(spec.Symbol, out var oi) ? oi.Strategies.Count : 0,
                PrimaryEaName: signal.StrategyName,
                Audit: ticker.Audit);
            if (signal.Column == "BREAKOUT") breakout.Add(card);
            else setup.Add(card);
        }

        var live = new List<TrenchCardDto>();
        foreach (var (symbol, oi) in interest)
        {
            if (oi.Strategies.Count == 0 || !_catalog.TryGetListed(symbol, out var spec) || !MatchesCategory(spec, category)) continue;

            var ticker = TickerOf(spec);
            var flow = flows.GetValueOrDefault(spec.Symbol);
            var net = oi.StrategyLong - oi.StrategyShort;
            var oldest = oi.Strategies.Min(s => s.OpenTimeUnix);
            var lead = oi.Strategies.OrderByDescending(s => s.Lots).First();
            live.Add(new TrenchCardDto(
                CardId: "live-" + spec.Symbol,
                Column: "LIVE",
                Symbol: spec.Symbol,
                DisplayName: spec.DisplayName,
                Category: spec.Category,
                DirectionBias: net > 1e-9 ? "LONG" : net < -1e-9 ? "SHORT" : "NEUTRAL",
                SetupTitle: oi.Strategies.Count == 1 ? "1 strategy in position" : $"{oi.Strategies.Count} strategy positions open",
                CatalystTag: "EA_POSITION",
                AgeSeconds: oldest > 0 ? (int)Math.Max(0, now.ToUnixTimeSeconds() - oldest) : 0,
                ProgressPct: 0,
                Price: ticker.Mid,
                ChangePct: ticker.Change1hPct,
                VolUsd: Math.Round(flow.VolumeUsd, 2),
                TxCount: flow.Transactions,
                Viewers: ticker.OnlineViewers,
                SmartMoneyCount: oi.Strategies.Count,
                PrimaryEaName: lead.Name,
                Audit: ticker.Audit));
        }

        return new TrenchesBoardDto(
            setup.OrderBy(c => c.AgeSeconds).ToList(),
            breakout.OrderBy(c => c.AgeSeconds).ToList(),
            live.OrderByDescending(c => c.SmartMoneyCount).ThenBy(c => c.Symbol).ToList(),
            now);
    }

    // ======================= ticker =======================

    private CfdMarketTickerDto BuildTicker(
        ArenaSymbolSpec spec,
        DateTimeOffset now,
        IReadOnlyDictionary<string, MarketFlow> flows,
        IReadOnlyDictionary<string, OpenInterest> interest)
    {
        var quote = _market.GetQuote(spec.Symbol);
        var state = _market.GetState(spec, now);
        var mid = quote?.Mid ?? 0;
        var nowUnix = now.ToUnixTimeSeconds();
        var reference = _reference.GetValueOrDefault(spec.Symbol);
        var m15 = reference?.M15 ?? [];

        double Change(long secondsAgo)
        {
            if (mid <= 0) return 0;
            // For 1h/6h/24h windows, allow bridging up to a 76-hour weekend/holiday close so Monday morning isn't stuck at 0.00%
            var maxGap = secondsAgo >= 3_600 ? 76L * 3_600 : 3L * 900;
            var then = PriceAt(spec.Symbol, m15, nowUnix - secondsAgo, maxGap);
            return then is > 0 ? Math.Round((mid - then.Value) / then.Value * 100.0, 3) : 0;
        }

        var dayStart = _calendar.TradingDayStartUtc(now).ToUnixTimeSeconds();
        double dayHigh = 0, dayLow = 0;
        if (_bars.RangeSince(spec.Symbol, dayStart) is { } own)
        {
            dayHigh = own.High;
            dayLow = own.Low;
        }

        foreach (var bar in m15.Where(b => b.Time >= dayStart))
        {
            dayHigh = dayHigh > 0 ? Math.Max(dayHigh, bar.High) : bar.High;
            dayLow = dayLow > 0 ? Math.Min(dayLow, bar.Low) : bar.Low;
        }

        if (mid > 0)
        {
            dayHigh = dayHigh > 0 ? Math.Max(dayHigh, mid) : mid;
            dayLow = dayLow > 0 ? Math.Min(dayLow, mid) : mid;
        }

        var flow = flows.GetValueOrDefault(spec.Symbol);
        var oi = interest.GetValueOrDefault(spec.Symbol);
        var holders = oi?.Holders ?? [];
        var activeTraders = flow.Traders is null ? holders.Count : flow.Traders.Union(holders).Count();
        var totalLots = (oi?.LongLots ?? 0) + (oi?.ShortLots ?? 0);
        var longRatio = totalLots > 0 ? Math.Round(oi!.LongLots / totalLots * 100.0, 1) : 50.0;
        var spreadPts = quote is null ? 0 : Math.Round((quote.Ask - quote.Bid) / spec.TickSize, 1);

        var audit = BuildAudit(spec, now, state, spreadPts, longRatio, oi, reference, dayHigh, dayLow);

        return new CfdMarketTickerDto(
            Symbol: spec.Symbol,
            DisplayName: spec.DisplayName,
            Category: spec.Category,
            Bid: quote?.Bid ?? 0,
            Ask: quote?.Ask ?? 0,
            Mid: Math.Round(mid, spec.Digits + 1),
            SpreadPts: spreadPts,
            Change5mPct: Change(300),
            Change1hPct: Change(3_600),
            Change6hPct: Change(21_600),
            Change24hPct: Change(86_400),
            DayHigh: dayHigh,
            DayLow: dayLow,
            Atr14: Math.Round(Atr(m15, 14), spec.Digits),
            Vol24hUsd: Math.Round(flow.VolumeUsd, 2),
            Tx24h: flow.Transactions,
            Buys24h: flow.Buys,
            Sells24h: flow.Sells,
            OnlineViewers: _presence.Viewers(spec.Symbol),
            ActiveTradersCount: activeTraders,
            LongRatioPct: longRatio,
            ContractSize: spec.ContractSize,
            ContractUnitLabel: spec.ContractUnitLabel,
            PipValuePerLotUsd: Math.Round(_fx.PipValuePerLotUsd(spec) ?? 0, 4),
            MarginPerLot100xUsd: mid > 0 ? Math.Round(_fx.MarginUsd(spec, mid, 1.0, 100) ?? 0, 2) : 0,
            MinLot: spec.MinLot,
            LotStep: spec.LotStep,
            MaxLot: spec.MaxLot,
            QuoteSource: quote?.Source ?? (_market.IsDemoMode ? QuoteSources.Simulated : QuoteSources.LondonMt5),
            TickSize: spec.TickSize,
            Digits: spec.Digits,
            Sparkline: m15.TakeLast(30).Select(b => b.Close).ToArray(),
            Audit: audit,
            UpdatedAtUtc: quote?.ReceivedAtUtc ?? now,
            QuoteAgeMs: state.QuoteAgeMs,
            Tradable: state.Tradable && spec.Enabled,
            MarketStatus: state.Label,
            PipSize: spec.PipSize,
            QuoteCurrency: spec.QuoteCurrency,
            QuoteToUsd: Math.Round(_fx.QuoteToUsd(spec) ?? 0, 8),
            MinStopDistancePoints: spec.MinStopDistancePoints);
    }

    private CfdAuditDto BuildAudit(
        ArenaSymbolSpec spec,
        DateTimeOffset now,
        MarketState state,
        double spreadPts,
        double longRatio,
        OpenInterest? oi,
        ReferenceBars? reference,
        double dayHigh,
        double dayLow)
    {
        var strategies = oi?.Strategies ?? [];
        var longs = strategies.Count(s => s.IsLong);
        var shorts = strategies.Count - longs;
        var label = strategies.Count == 0
            ? "No strategy position"
            : longs > 0 && shorts > 0 ? $"{longs} EA long · {shorts} EA short" : $"{strategies.Count} EA {(longs > 0 ? "long" : "short")}";

        // Average daily range of completed days (the forming day excluded); needs at least 3 days.
        var adrUsed = 0.0;
        var dayStart = _calendar.TradingDayStartUtc(now).ToUnixTimeSeconds();
        var completed = (reference?.D1 ?? []).Where(b => b.Time + 86_400 <= dayStart && b.High > b.Low).TakeLast(10).ToList();
        if (completed.Count >= 3 && dayHigh > dayLow)
        {
            var adr = completed.Average(b => b.High - b.Low);
            if (adr > 0) adrUsed = Math.Round((dayHigh - dayLow) / adr * 100.0, 1);
        }

        return new CfdAuditDto(
            SpreadPts: spreadPts,
            SpreadHealthy: state.Tradable && spreadPts > 0 && spreadPts <= spec.TypicalSpreadPoints * 2.5,
            LongCrowdingPct: longRatio,
            EaResonanceLabel: label,
            EaResonancePositive: strategies.Count > 0 && (longs == 0 || shorts == 0),
            SmartMoneyNetLots: Math.Round((oi?.StrategyLong ?? 0) - (oi?.StrategyShort ?? 0), 2),
            AdrUsedPct: adrUsed,
            SessionQuality: _calendar.SessionLabel(spec.Category, now),
            OvernightSwapLong: spec.SwapLongUsdPerLot,
            OvernightSwapShort: spec.SwapShortUsdPerLot);
    }

    /// <summary>Open lots per symbol: paper users and published strategies.</summary>
    private Dictionary<string, OpenInterest> CollectOpenInterest()
    {
        var result = new Dictionary<string, OpenInterest>(StringComparer.OrdinalIgnoreCase);

        OpenInterest Of(string symbol)
        {
            if (!result.TryGetValue(symbol, out var oi))
            {
                result[symbol] = oi = new OpenInterest(0, 0, 0, 0, [], new HashSet<string>(StringComparer.Ordinal));
            }

            return oi;
        }

        lock (_store.Gate)
        {
            foreach (var p in _store.OpenPositions)
            {
                var oi = Of(p.Symbol);
                result[p.Symbol] = p.IsLong ? oi with { LongLots = oi.LongLots + p.Lots } : oi with { ShortLots = oi.ShortLots + p.Lots };
                result[p.Symbol].Holders.Add(AccountStore.TraderIdOf(p.UserKey));
            }
        }

        foreach (var view in _strategies.Views)
        {
            foreach (var p in view.Positions)
            {
                var oi = Of(p.Symbol);
                oi = p.IsLong
                    ? oi with { LongLots = oi.LongLots + p.Lots, StrategyLong = oi.StrategyLong + p.Lots }
                    : oi with { ShortLots = oi.ShortLots + p.Lots, StrategyShort = oi.StrategyShort + p.Lots };
                oi.Strategies.Add((view.Name, p.IsLong, p.Lots, p.OpenTimeUnix));
                oi.Holders.Add(view.TraderId);
                result[p.Symbol] = oi;
            }
        }

        return result;
    }

    /// <summary>Close of the last bar that ended at or before <paramref name="unix"/> (M1 store first, then M15).
    /// Allows spanning a weekend/holiday market closure (up to 76h) for 24h/6h/1h lookbacks so Monday open shows real change.</summary>
    private double? PriceAt(string symbol, IReadOnlyList<OhlcBarDto> m15, long unix, long maxGapSeconds = 3 * 900)
    {
        if (_bars.LastAtOrBefore(symbol, unix, (int)Math.Min(maxGapSeconds, int.MaxValue)) is { } own) return own.Close;

        for (var i = m15.Count - 1; i >= 0; i--)
        {
            var bar = m15[i];
            if (bar.Time + 900 > unix) continue;
            return unix - (bar.Time + 900) <= maxGapSeconds ? bar.Close : null;
        }

        return null;
    }

    private static double Atr(IReadOnlyList<OhlcBarDto> bars, int period)
    {
        if (bars.Count < period + 1) return 0;
        var sum = 0.0;
        for (var i = bars.Count - period; i < bars.Count; i++)
        {
            var b = bars[i];
            var prevClose = bars[i - 1].Close;
            sum += Math.Max(b.High - b.Low, Math.Max(Math.Abs(b.High - prevClose), Math.Abs(b.Low - prevClose)));
        }

        return sum / period;
    }

    private static bool MatchesCategory(ArenaSymbolSpec spec, string? category) =>
        string.IsNullOrWhiteSpace(category)
        || category.Equals("ALL", StringComparison.OrdinalIgnoreCase)
        || spec.Category.Equals(category.Trim(), StringComparison.OrdinalIgnoreCase);
}
