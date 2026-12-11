using System.Text.Json;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Library;

namespace QuantMonitor.Api.Services;

/// <summary>
/// Broker quote bridge.
/// 1. tradingx_live_quotes.json written by the MT5 terminal (TX_MarketFeed_EA: bid / ask / t / age / open per symbol)
///    or by the bridge poller (bid / ask only). Used exactly as written, labelled LONDON_MT5, timed with the tick time
///    <c>t</c> and the broker's session flag <c>open</c> when present.
/// 2. Only when Arena:AllowProxyQuotes resolves to true (never in Demo mode): delayed Yahoo quotes for symbols without
///    a fresh broker quote, labelled DELAYED_PROXY and timed with the provider's market time.
/// </summary>
public sealed class LiveQuoteBridgeService(
    IArenaQuoteSink sink,
    MarketDataService market,
    SymbolCatalog catalog,
    IOptions<ArenaOptions> arenaOptions,
    IOptions<StrategyLibraryOptions> libraryOptions,
    IOptions<MonitorOptions> monitorOptions,
    ILogger<LiveQuoteBridgeService> logger) : BackgroundService
{
    private const string QuoteFileName = "tradingx_live_quotes.json";
    private static readonly TimeSpan FileMaxAge = TimeSpan.FromMinutes(2);

    private static readonly Dictionary<string, (string YahooTicker, double HalfSpread)> ProxyMap = new(StringComparer.OrdinalIgnoreCase)
    {
        ["XAUUSD"] = ("GC=F", 0.08),
        ["XAGUSD"] = ("SI=F", 0.009),
        ["NAS100"] = ("NQ=F", 0.75),
        ["US30"] = ("YM=F", 1.0),
        ["GER40"] = ("^GDAXI", 1.25),
        ["EURUSD"] = ("EURUSD=X", 0.00004),
        ["GBPUSD"] = ("GBPUSD=X", 0.00005),
        ["USDJPY"] = ("JPY=X", 0.0045),
        ["WTI"] = ("CL=F", 0.015),
    };

    public IReadOnlyList<string> CandidateFiles()
    {
        var configured = arenaOptions.Value.QuoteFiles.Where(p => !string.IsNullOrWhiteSpace(p)).ToList();
        if (configured.Count > 0) return configured;

        var list = new List<string> { Path.Combine(libraryOptions.Value.ResolveTelemetryDir(), QuoteFileName) };
        // Legacy location: the London host runs the terminal as Administrator and this API as LocalSystem.
        list.Add(@"C:\Users\Administrator\AppData\Roaming\MetaQuotes\Terminal\Common\Files\" + QuoteFileName);
        var pollerDir = Path.GetDirectoryName(monitorOptions.Value.RealMt5.SnapshotPath);
        if (!string.IsNullOrWhiteSpace(pollerDir)) list.Add(Path.Combine(pollerDir, QuoteFileName));
        return list.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(6) };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("TradingX-QuoteBridge/2.0");

        var cycle = 0;
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        do
        {
            try
            {
                ReadBrokerFile();
                if (market.ProxyQuotesAllowed && cycle % 15 == 0) await FetchProxyAsync(http, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Quote bridge cycle failed.");
            }

            cycle++;
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    /// <summary>Reads the first fresh quote file. Returns the number of quotes handed to the arena.</summary>
    public int ReadBrokerFile()
    {
        foreach (var path in CandidateFiles())
        {
            var parsed = TryParse(path);
            if (parsed is null) continue;
            var (quotes, writtenAt) = parsed.Value;
            if (DateTimeOffset.UtcNow - writtenAt > FileMaxAge || quotes.Count == 0) continue;

            sink.ApplyQuotes(quotes, QuoteSources.LondonMt5, writtenAt);
            return quotes.Count;
        }

        return 0;
    }

    /// <summary>Parses a quote file (terminal EA or bridge poller format). Retries once when the file is being replaced.</summary>
    public static (List<IncomingQuote> Quotes, DateTimeOffset WrittenAtUtc)? TryParse(string path)
    {
        for (var attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                if (!File.Exists(path)) return null;
                var info = new FileInfo(path);
                using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var doc = JsonDocument.Parse(stream);
                var root = doc.RootElement;
                var writtenAt = ReadTime(root, "updatedUtc") ?? new DateTimeOffset(info.LastWriteTimeUtc, TimeSpan.Zero);
                if (!root.TryGetProperty("quotes", out var quotesEl) || quotesEl.ValueKind != JsonValueKind.Object) return null;

                var result = new List<IncomingQuote>();
                foreach (var prop in quotesEl.EnumerateObject())
                {
                    var q = prop.Value;
                    if (q.ValueKind != JsonValueKind.Object
                        || !q.TryGetProperty("bid", out var bidEl) || !bidEl.TryGetDouble(out var bid)
                        || !q.TryGetProperty("ask", out var askEl) || !askEl.TryGetDouble(out var ask)
                        || bid <= 0 || ask <= 0)
                    {
                        continue;
                    }

                    // EA format: t = last tick (Unix seconds UTC), open = session open now. Poller format: neither.
                    var tickTime = ReadTime(q, "t");
                    bool? open = q.TryGetProperty("open", out var openEl) && openEl.ValueKind is JsonValueKind.True or JsonValueKind.False
                        ? openEl.GetBoolean()
                        : null;
                    result.Add(new IncomingQuote(prop.Name, bid, ask, tickTime ?? writtenAt, open));
                }

                return (result, writtenAt);
            }
            catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException)
            {
                // The writer replaces the file atomically; a read can still collide with the rename: retry once.
                if (attempt == 0) Thread.Sleep(50);
            }
        }

        return null;
    }

    private static DateTimeOffset? ReadTime(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var el)) return null;
        if (el.ValueKind == JsonValueKind.Number && el.TryGetInt64(out var unix) && unix > 0)
        {
            return DateTimeOffset.FromUnixTimeSeconds(unix);
        }

        return el.ValueKind == JsonValueKind.String && DateTimeOffset.TryParse(el.GetString(), out var parsed)
            ? parsed.ToUniversalTime()
            : null;
    }

    private async Task FetchProxyAsync(HttpClient http, CancellationToken ct)
    {
        var quotes = new List<IncomingQuote>();
        foreach (var spec in catalog.Listed)
        {
            if (!ProxyMap.TryGetValue(spec.Symbol, out var map)) continue;
            var current = market.GetQuote(spec.Symbol);
            if (current?.Source == QuoteSources.LondonMt5 && market.GetState(spec).Tradable) continue;

            try
            {
                var url = $"https://query1.finance.yahoo.com/v8/finance/chart/{Uri.EscapeDataString(map.YahooTicker)}?interval=1m&range=1d";
                using var resp = await http.GetAsync(url, ct);
                if (!resp.IsSuccessStatusCode) continue;

                await using var stream = await resp.Content.ReadAsStreamAsync(ct);
                using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
                if (!doc.RootElement.TryGetProperty("chart", out var chart)
                    || !chart.TryGetProperty("result", out var results)
                    || results.ValueKind != JsonValueKind.Array
                    || results.GetArrayLength() == 0
                    || !results[0].TryGetProperty("meta", out var meta)
                    || !meta.TryGetProperty("regularMarketPrice", out var priceEl)
                    || !priceEl.TryGetDouble(out var mid)
                    || mid <= 0)
                {
                    continue;
                }

                // The provider's own market time: a delayed quote shows its real age (and goes STALE).
                var at = ReadTime(meta, "regularMarketTime");
                quotes.Add(new IncomingQuote(spec.Symbol, mid - map.HalfSpread, mid + map.HalfSpread, at));
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                logger.LogDebug(ex, "Proxy quote for {Symbol} failed.", spec.Symbol);
            }
        }

        if (quotes.Count > 0) sink.ApplyQuotes(quotes, QuoteSources.DelayedProxy);
    }
}
