using System.Collections.Concurrent;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;

namespace QuantMonitor.Api.Arena;

/// <param name="ReceivedAtUtc">Time of the quote: the broker's last-tick time when the feed reports it, else arrival time.</param>
/// <param name="SessionOpen">Trading session state reported by the broker feed (null = not reported: calendar decides).</param>
/// <param name="SessionAsOfUtc">When the feed last confirmed <paramref name="SessionOpen"/>.</param>
public sealed record QuoteSnapshot(
    string Symbol,
    double Bid,
    double Ask,
    string Source,
    DateTimeOffset ReceivedAtUtc,
    bool? SessionOpen = null,
    DateTimeOffset? SessionAsOfUtc = null)
{
    public double Mid => (Bid + Ask) / 2.0;
}

public enum MarketStatus
{
    Open,
    Closed,
    Stale
}

public readonly record struct MarketState(MarketStatus Status, long QuoteAgeMs)
{
    public bool Tradable => Status == MarketStatus.Open;

    public string Label => Status switch
    {
        MarketStatus.Open => "OPEN",
        MarketStatus.Closed => "CLOSED",
        _ => "STALE"
    };
}

/// <summary>
/// Quote book of the arena. A quote is stored exactly as received – no random walk, no recomputed spread.
///   LONDON_MT5     accepted in Live / RealMt5 mode
///   DELAYED_PROXY  accepted in Live / RealMt5 mode only when proxies are allowed, never over a fresh broker quote
///   SIMULATED      accepted in Demo mode only (and nothing else is accepted in Demo mode)
/// </summary>
public sealed class MarketDataService : IArenaQuoteSink, IMidPriceSource
{
    private static readonly TimeSpan SessionFlagMaxAge = TimeSpan.FromMinutes(2);

    private readonly ConcurrentDictionary<string, QuoteSnapshot> _quotes = new(StringComparer.OrdinalIgnoreCase);
    private readonly SymbolCatalog _catalog;
    private readonly TradingCalendar _calendar;
    private readonly TimeProvider _time;
    private readonly TimeSpan _staleAfter;

    public MarketDataService(
        SymbolCatalog catalog,
        TradingCalendar calendar,
        IOptions<ArenaOptions> arenaOptions,
        IOptions<MonitorOptions> monitorOptions,
        IHostEnvironment environment,
        TimeProvider time)
        : this(catalog, calendar, arenaOptions.Value, monitorOptions.Value.IsDemoMode,
            arenaOptions.Value.AllowProxyQuotes ?? environment.IsDevelopment(), time)
    {
    }

    public MarketDataService(
        SymbolCatalog catalog,
        TradingCalendar calendar,
        ArenaOptions arenaOptions,
        bool demoMode,
        bool proxyQuotesAllowed,
        TimeProvider time)
    {
        _catalog = catalog;
        _calendar = calendar;
        _time = time;
        _staleAfter = TimeSpan.FromSeconds(Math.Max(1, arenaOptions.QuoteStaleSeconds));
        IsDemoMode = demoMode;
        ProxyQuotesAllowed = proxyQuotesAllowed && !demoMode;
    }

    public bool IsDemoMode { get; }
    public bool ProxyQuotesAllowed { get; }
    public TimeSpan StaleAfter => _staleAfter;

    /// <summary>Raised for every accepted quote (bar aggregation).</summary>
    public event Action<QuoteSnapshot>? QuoteApplied;

    public bool IsSourceAccepted(string source) => source switch
    {
        QuoteSources.Simulated => IsDemoMode,
        QuoteSources.LondonMt5 => !IsDemoMode,
        QuoteSources.DelayedProxy => ProxyQuotesAllowed,
        _ => false
    };

    public void ApplyQuotes(
        IReadOnlyDictionary<string, (double Bid, double Ask)> quotes,
        string source,
        DateTimeOffset? receivedAtUtc = null) =>
        ApplyQuotes(quotes.Select(q => new IncomingQuote(q.Key, q.Value.Bid, q.Value.Ask, receivedAtUtc)).ToList(), source);

    /// <summary>
    /// Applies quotes keyed by arena or broker symbol ("XAUUSD", "USOil.", "GOLD"). An exact arena symbol wins over
    /// an alias of the same instrument in one batch.
    /// </summary>
    public void ApplyQuotes(IReadOnlyList<IncomingQuote> quotes, string source, DateTimeOffset? sessionAsOfUtc = null)
    {
        if (!IsSourceAccepted(source)) return;

        var now = _time.GetUtcNow();
        var resolved = new Dictionary<string, (IncomingQuote Quote, bool Exact)>(StringComparer.OrdinalIgnoreCase);
        foreach (var q in quotes)
        {
            var symbol = _catalog.ResolveArenaSymbol(q.Symbol);
            if (symbol is null) continue;
            var exact = string.Equals(symbol, q.Symbol?.Trim(), StringComparison.OrdinalIgnoreCase);
            if (resolved.TryGetValue(symbol, out var existing) && existing.Exact && !exact) continue;
            resolved[symbol] = (q, exact);
        }

        foreach (var (symbol, (q, _)) in resolved)
        {
            if (!_catalog.TryGet(symbol, out var spec)) continue;
            if (!double.IsFinite(q.Bid) || !double.IsFinite(q.Ask) || q.Bid <= 0 || q.Ask < q.Bid) continue;
            var at = q.TimeUtc is { } r && r <= now ? r : now;

            if (_quotes.TryGetValue(spec.Symbol, out var previous))
            {
                // A delayed proxy never replaces a fresh broker quote.
                if (source == QuoteSources.DelayedProxy
                    && previous.Source == QuoteSources.LondonMt5
                    && now - previous.ReceivedAtUtc <= _staleAfter)
                {
                    continue;
                }

                // Never move the clock of a feed backwards (re-read of an unchanged quote file).
                if (previous.Source == source && at < previous.ReceivedAtUtc) continue;

                // Same tick again: only the session state may have changed.
                if (previous.Source == source && at == previous.ReceivedAtUtc && previous.Bid == q.Bid && previous.Ask == q.Ask)
                {
                    _quotes[spec.Symbol] = previous with { SessionOpen = q.SessionOpen, SessionAsOfUtc = q.SessionOpen is null ? null : sessionAsOfUtc ?? now };
                    continue;
                }
            }

            var snapshot = new QuoteSnapshot(spec.Symbol, q.Bid, q.Ask, source, at, q.SessionOpen,
                q.SessionOpen is null ? null : sessionAsOfUtc ?? now);
            _quotes[spec.Symbol] = snapshot;
            QuoteApplied?.Invoke(snapshot);
        }
    }

    public QuoteSnapshot? GetQuote(string symbol) =>
        _quotes.TryGetValue(symbol, out var q) ? q : null;

    public double? GetMid(string symbol) => GetQuote(symbol)?.Mid;

    public MarketState GetState(ArenaSymbolSpec spec) => GetState(spec, _time.GetUtcNow());

    public MarketState GetState(ArenaSymbolSpec spec, DateTimeOffset now)
    {
        var quote = GetQuote(spec.Symbol);
        var simulated = quote?.Source == QuoteSources.Simulated || (quote is null && IsDemoMode);

        // Simulated quotes run 24/7. Real markets: the broker's session flag when the feed reported it recently,
        // otherwise the trading calendar.
        var brokerSaysOpen = quote is { SessionOpen: { } open, SessionAsOfUtc: { } asOf } && now - asOf <= SessionFlagMaxAge
            ? open
            : (bool?)null;
        if (!simulated && !(brokerSaysOpen ?? _calendar.IsMarketOpen(spec.Category, now)))
        {
            return new MarketState(MarketStatus.Closed, quote is null ? -1 : AgeMs(quote, now));
        }

        if (quote is null) return new MarketState(MarketStatus.Stale, -1);

        var age = AgeMs(quote, now);
        return new MarketState(age > _staleAfter.TotalMilliseconds ? MarketStatus.Stale : MarketStatus.Open, age);
    }

    /// <summary>Human-readable reason why the symbol cannot be traded right now, or null when it can.</summary>
    public string? WhyNotTradable(ArenaSymbolSpec spec, DateTimeOffset now)
    {
        var state = GetState(spec, now);
        return state.Status switch
        {
            MarketStatus.Open => null,
            MarketStatus.Closed => $"The {spec.Symbol} market is closed.",
            _ => state.QuoteAgeMs < 0
                ? $"No quote has been received for {spec.Symbol} yet."
                : $"The {spec.Symbol} quote is stale ({state.QuoteAgeMs / 1000.0:0.#}s old, limit {_staleAfter.TotalSeconds:0}s)."
        };
    }

    private static long AgeMs(QuoteSnapshot quote, DateTimeOffset now) =>
        Math.Max(0, (long)(now - quote.ReceivedAtUtc).TotalMilliseconds);
}
