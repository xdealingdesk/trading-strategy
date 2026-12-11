using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// Real M1 bars built from the quotes the arena actually received (bid based, like MT5 charts), persisted in
/// SQLite and aggregated to higher timeframes on demand. Nothing is interpolated: when there is little
/// history, fewer bars are returned.
/// </summary>
public sealed class BarStore : IDisposable
{
    private sealed class Series
    {
        public readonly List<M1Bar> Bars = [];
        public readonly HashSet<long> Dirty = [];
    }

    private record struct M1Bar(long Time, double Open, double High, double Low, double Close, double Volume, string Source);

    private readonly object _sync = new();
    private readonly Dictionary<string, Series> _series = new(StringComparer.OrdinalIgnoreCase);
    private readonly ArenaDatabase _db;
    private readonly MarketDataService _market;
    private readonly SymbolCatalog _catalog;
    private readonly int _retentionDays;
    private readonly int _maxBarsInMemory;

    public BarStore(ArenaDatabase db, MarketDataService market, SymbolCatalog catalog, IOptions<ArenaOptions> options)
        : this(db, market, catalog, options.Value)
    {
    }

    public BarStore(ArenaDatabase db, MarketDataService market, SymbolCatalog catalog, ArenaOptions options)
    {
        _db = db;
        _market = market;
        _catalog = catalog;
        _retentionDays = Math.Clamp(options.BarRetentionDays, 1, 365);
        _maxBarsInMemory = Math.Min(_retentionDays * 1440, 90_000);

        foreach (var spec in catalog.All) _series[spec.Symbol] = new Series();
        Load();
        _market.QuoteApplied += OnQuote;
    }

    private void OnQuote(QuoteSnapshot quote)
    {
        if (!_catalog.TryGet(quote.Symbol, out var spec)) return;

        // Only quotes of an open, live market form bars (no flat bars from a frozen weekend feed).
        if (!_market.GetState(spec, quote.ReceivedAtUtc).Tradable) return;

        var minute = quote.ReceivedAtUtc.ToUnixTimeSeconds() / 60 * 60;
        var price = quote.Bid;

        lock (_sync)
        {
            var series = _series[spec.Symbol];
            var bars = series.Bars;
            if (bars.Count > 0 && bars[^1].Time == minute)
            {
                var last = bars[^1];
                bars[^1] = last with
                {
                    High = Math.Max(last.High, price),
                    Low = Math.Min(last.Low, price),
                    Close = price,
                    Volume = price != last.Close ? last.Volume + 1 : last.Volume,
                    Source = quote.Source == QuoteSources.LondonMt5 ? QuoteSources.LondonMt5 : last.Source
                };
            }
            else if (bars.Count == 0 || minute > bars[^1].Time)
            {
                bars.Add(new M1Bar(minute, price, price, price, price, 1, quote.Source));
                if (bars.Count > _maxBarsInMemory) bars.RemoveRange(0, bars.Count - _maxBarsInMemory);
            }
            else
            {
                return; // out-of-order quote for an already closed minute
            }

            series.Dirty.Add(minute);
        }
    }

    /// <summary>Real bars of the requested timeframe, oldest first, at most <paramref name="count"/>.</summary>
    public IReadOnlyList<OhlcBarDto> GetBars(string symbol, string timeframe, int count)
    {
        var tf = BarAggregator.NormalizeTimeframe(timeframe);
        var tfSeconds = BarAggregator.ParseTimeframeSeconds(tf);
        count = Math.Clamp(count, 1, 5000);

        List<OhlcBarDto> m1;
        lock (_sync)
        {
            if (!_series.TryGetValue(symbol, out var series) || series.Bars.Count == 0) return [];
            var bars = series.Bars;

            // Take every M1 bar inside the time window the request can cover (gaps included).
            var windowStart = bars[^1].Time - (long)tfSeconds * (count + 1);
            var start = bars.Count - 1;
            while (start > 0 && bars[start - 1].Time >= windowStart) start--;

            m1 = new List<OhlcBarDto>(bars.Count - start);
            for (var i = start; i < bars.Count; i++)
            {
                var b = bars[i];
                m1.Add(new OhlcBarDto(b.Time, b.Open, b.High, b.Low, b.Close, b.Volume));
            }
        }

        IReadOnlyList<OhlcBarDto> result = tf == "M1" ? m1 : BarAggregator.Aggregate(m1, tf);
        return result.Count > count ? result.Skip(result.Count - count).ToList() : result;
    }

    /// <summary>
    /// The last M1 bar that opened at or before <paramref name="unixTime"/>, provided it is not older than
    /// <paramref name="maxLookbackSeconds"/> before it. null = no real reference price.
    /// </summary>
    public (long Time, double Close)? LastAtOrBefore(string symbol, long unixTime, long maxLookbackSeconds)
    {
        lock (_sync)
        {
            if (!_series.TryGetValue(symbol, out var series)) return null;
            var bars = series.Bars;

            // Binary search for the last bar with Time <= unixTime.
            int lo = 0, hi = bars.Count - 1, found = -1;
            while (lo <= hi)
            {
                var mid = (lo + hi) / 2;
                if (bars[mid].Time <= unixTime)
                {
                    found = mid;
                    lo = mid + 1;
                }
                else
                {
                    hi = mid - 1;
                }
            }

            if (found < 0 || unixTime - bars[found].Time > maxLookbackSeconds) return null;
            return (bars[found].Time, bars[found].Close);
        }
    }

    /// <summary>High / low of the arena's own M1 bars since <paramref name="fromUnix"/>, or null when there are none.</summary>
    public (double High, double Low)? RangeSince(string symbol, long fromUnix)
    {
        lock (_sync)
        {
            if (!_series.TryGetValue(symbol, out var series)) return null;
            var bars = series.Bars;
            double high = double.MinValue, low = double.MaxValue;
            for (var i = bars.Count - 1; i >= 0 && bars[i].Time >= fromUnix; i--)
            {
                if (bars[i].High > high) high = bars[i].High;
                if (bars[i].Low < low) low = bars[i].Low;
            }

            return high == double.MinValue ? null : (high, low);
        }
    }

    public int Count(string symbol)
    {
        lock (_sync)
        {
            return _series.TryGetValue(symbol, out var series) ? series.Bars.Count : 0;
        }
    }

    /// <summary>Persists bars changed since the last flush.</summary>
    public void Flush()
    {
        List<(string Symbol, M1Bar Bar)> pending = [];
        lock (_sync)
        {
            foreach (var (symbol, series) in _series)
            {
                if (series.Dirty.Count == 0) continue;
                for (var i = series.Bars.Count - 1; i >= 0 && series.Dirty.Count > 0; i--)
                {
                    if (series.Dirty.Remove(series.Bars[i].Time)) pending.Add((symbol, series.Bars[i]));
                }

                series.Dirty.Clear();
            }
        }

        if (pending.Count == 0) return;

        _db.InTransaction(() =>
        {
            foreach (var (symbol, b) in pending)
            {
                _db.Execute(
                    """
                    INSERT INTO arena_bars_m1(symbol, time, open, high, low, close, volume, source)
                    VALUES ($s, $t, $o, $h, $l, $c, $v, $src)
                    ON CONFLICT(symbol, time) DO UPDATE SET
                        open = excluded.open, high = excluded.high, low = excluded.low,
                        close = excluded.close, volume = excluded.volume, source = excluded.source
                    """,
                    ("$s", symbol), ("$t", b.Time), ("$o", b.Open), ("$h", b.High), ("$l", b.Low),
                    ("$c", b.Close), ("$v", b.Volume), ("$src", b.Source));
            }
        });
    }

    public void Prune(DateTimeOffset now)
    {
        var cutoff = now.AddDays(-_retentionDays).ToUnixTimeSeconds();
        _db.Execute("DELETE FROM arena_bars_m1 WHERE time < $t", ("$t", cutoff));
    }

    private void Load()
    {
        var from = DateTimeOffset.UtcNow.AddDays(-_retentionDays).ToUnixTimeSeconds();
        var rows = _db.Query(
            "SELECT symbol, time, open, high, low, close, volume, source FROM arena_bars_m1 WHERE time >= $t ORDER BY symbol, time",
            r => (Symbol: r.GetString(0),
                Bar: new M1Bar(r.GetInt64(1), r.GetDouble(2), r.GetDouble(3), r.GetDouble(4), r.GetDouble(5), r.GetDouble(6), r.GetString(7))),
            ("$t", from));

        foreach (var (symbol, bar) in rows)
        {
            // Bars of a feed this deployment does not accept (e.g. simulated bars in a live database) are ignored.
            if (!_market.IsSourceAccepted(bar.Source)) continue;
            if (_series.TryGetValue(symbol, out var series)) series.Bars.Add(bar);
        }
    }

    public void Dispose()
    {
        _market.QuoteApplied -= OnQuote;
        try
        {
            Flush();
        }
        catch
        {
            // best effort on shutdown
        }
    }
}
