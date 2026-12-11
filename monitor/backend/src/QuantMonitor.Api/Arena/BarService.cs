using System.Collections.Concurrent;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// Real bars for charts, bar replay and market statistics.
/// 1. The candle source of the monitor data source (MT5 Manager history, bridge snapshot, Demo simulator) when it
///    can serve the symbol and timeframe.
/// 2. Otherwise – and for the newest minutes on top of (1) – the M1 bars the arena aggregated from the quotes it
///    received (<see cref="BarStore"/>).
/// Bars are never interpolated or invented: with little history, fewer bars are returned.
/// </summary>
public sealed class BarService
{
    private sealed record CacheEntry(IReadOnlyList<OhlcBarDto>? Bars, int RequestedCount, DateTimeOffset FetchedAt);

    private readonly BarStore _store;
    private readonly MarketDataService _market;
    private readonly IMarketCandleSource? _external;
    private readonly TimeProvider _time;
    private readonly ILogger<BarService> _logger;
    private readonly ConcurrentDictionary<string, CacheEntry> _cache = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _fetchLocks = new(StringComparer.OrdinalIgnoreCase);

    public BarService(BarStore store, MarketDataService market, IMt5MonitorDataSource dataSource, TimeProvider time, ILogger<BarService> logger)
        : this(store, market, dataSource as IMarketCandleSource, time, logger)
    {
    }

    public BarService(BarStore store, MarketDataService market, IMarketCandleSource? external, TimeProvider time, ILogger<BarService> logger)
    {
        _store = store;
        _market = market;
        _external = external;
        _time = time;
        _logger = logger;
    }

    public bool HasExternalSource => _external is not null;

    public async Task<IReadOnlyList<OhlcBarDto>> GetBarsAsync(string symbol, string timeframe, int count, CancellationToken ct)
    {
        var tf = BarAggregator.NormalizeTimeframe(timeframe);
        count = Math.Clamp(count, 1, 1500);

        var own = _store.GetBars(symbol, tf, count);
        var external = await GetExternalAsync(symbol, tf, count, ct);
        if (external is null || external.Count == 0) return own;

        var merged = Merge(symbol, external, own, BarAggregator.ParseTimeframeSeconds(tf));
        return merged.Count > count ? merged.Skip(merged.Count - count).ToList() : merged;
    }

    private async Task<IReadOnlyList<OhlcBarDto>?> GetExternalAsync(string symbol, string tf, int count, CancellationToken ct)
    {
        if (_external is null) return null;

        var key = symbol + "|" + tf;
        var ttl = tf is "M1" or "M5" ? TimeSpan.FromSeconds(30) : TimeSpan.FromSeconds(120);
        if (TryGetCached(key, count, ttl, out var cached)) return cached;

        // One fetch at a time per series; concurrent callers wait and reuse the result.
        var gate = _fetchLocks.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            if (TryGetCached(key, count, ttl, out cached)) return cached;

            IReadOnlyList<OhlcBarDto>? bars = null;
            try
            {
                bars = await _external.GetSymbolCandlesAsync(symbol, tf, count, ct);
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Candle source failed for {Symbol} {Timeframe}; using the arena's own bars.", symbol, tf);
            }

            _cache[key] = new CacheEntry(bars, count, _time.GetUtcNow());
            return bars;
        }
        finally
        {
            gate.Release();
        }
    }

    private bool TryGetCached(string key, int count, TimeSpan ttl, out IReadOnlyList<OhlcBarDto>? bars)
    {
        bars = null;
        if (!_cache.TryGetValue(key, out var entry)) return false;
        if ((_time.GetUtcNow() - entry.FetchedAt).Duration() > ttl) return false;
        if (entry.RequestedCount < count) return false;
        bars = entry.Bars;
        return true;
    }

    /// <summary>
    /// Appends the arena's own newer bars to the external series. When both series are not aligned to the same
    /// bar boundaries (broker time zone vs UTC for H4 / D1), only the forming bar is updated with the live quote.
    /// </summary>
    private IReadOnlyList<OhlcBarDto> Merge(string symbol, IReadOnlyList<OhlcBarDto> external, IReadOnlyList<OhlcBarDto> own, int tfSeconds)
    {
        var result = new List<OhlcBarDto>(external.Count + 8);
        result.AddRange(external);
        var last = result[^1];

        if (last.Time % tfSeconds == 0)
        {
            foreach (var bar in own)
            {
                if (bar.Time < last.Time) continue;
                if (bar.Time == last.Time)
                {
                    result[^1] = last with
                    {
                        High = Math.Max(last.High, bar.High),
                        Low = Math.Min(last.Low, bar.Low),
                        Close = bar.Close
                    };
                }
                else
                {
                    result.Add(bar);
                }
            }

            return result;
        }

        var quote = _market.GetQuote(symbol);
        if (quote is not null)
        {
            var at = quote.ReceivedAtUtc.ToUnixTimeSeconds();
            if (at >= last.Time && at < last.Time + tfSeconds)
            {
                result[^1] = last with
                {
                    High = Math.Max(last.High, quote.Bid),
                    Low = Math.Min(last.Low, quote.Bid),
                    Close = quote.Bid
                };
            }
        }

        return result;
    }
}
