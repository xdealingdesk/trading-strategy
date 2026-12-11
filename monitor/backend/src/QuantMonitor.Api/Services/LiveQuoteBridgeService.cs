using System.Text.Json;

namespace QuantMonitor.Api.Services;

/// <summary>
/// Live Market Quote Bridge for Trading X:
/// 1. Priority #1: Reads live Golden River MT5 Terminal quotes exported to MetaQuotes Common\Files
///    (`tradingx_live_quotes.json`) when running on the London AWS EC2 alongside MT5 Terminal.
/// 2. Priority #2: Syncs real-time institutional Gold / Silver / Indices / FX / Crude prices from
///    public market data endpoints every 15 seconds so Trading X always reflects live real-world prices.
/// </summary>
public sealed class LiveQuoteBridgeService(
    PaperTradingArenaService arenaService,
    ILogger<LiveQuoteBridgeService> logger) : BackgroundService
{
    private static readonly Dictionary<string, (string YahooTicker, double HalfSpread)> SymbolMap = new(StringComparer.OrdinalIgnoreCase)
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

    private static readonly string[] CandidateMt5CommonQuotePaths =
    [
        @"C:\Users\Administrator\AppData\Roaming\MetaQuotes\Terminal\Common\Files\tradingx_live_quotes.json",
        Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "MetaQuotes", "Terminal", "Common", "Files", "tradingx_live_quotes.json"),
        @"C:\MT5-Quant\Monitor\data\tradingx_live_quotes.json"
    ];

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(6) };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 TradingX-LondonFeed/1.0");

        // Perform an immediate sync on boot, then poll local London MT5 bridge every 5 seconds
        // (and fill any non-broker reference symbols every 15 seconds)
        var cycle = 0;
        await SyncOnceAsync(http, allowFallbackFetch: true, stoppingToken);

        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5));
        while (!stoppingToken.IsCancellationRequested && await timer.WaitForNextTickAsync(stoppingToken))
        {
            cycle++;
            await SyncOnceAsync(http, allowFallbackFetch: cycle % 3 == 0, stoppingToken);
        }
    }

    private async Task SyncOnceAsync(HttpClient http, bool allowFallbackFetch, CancellationToken ct)
    {
        // 1. Priority #1: Local Golden River London MT5 quotes (`LONDON_MT5`)
        var merged = new Dictionary<string, (double Bid, double Ask, string Source)>(StringComparer.OrdinalIgnoreCase);
        if (TryReadLocalMt5TerminalQuotes(out var mt5Quotes) && mt5Quotes.Count > 0)
        {
            foreach (var kv in mt5Quotes)
            {
                merged[kv.Key] = kv.Value;
            }
        }

        // 2. Priority #2: Fill any remaining CFD symbols not listed by broker (e.g. GER40) every 15s
        if (allowFallbackFetch && merged.Count < SymbolMap.Count)
        {
            foreach (var (symbol, meta) in SymbolMap)
            {
                if (ct.IsCancellationRequested || merged.ContainsKey(symbol)) continue;
                try
                {
                    var url = $"https://query1.finance.yahoo.com/v8/finance/chart/{Uri.EscapeDataString(meta.YahooTicker)}?interval=1m&range=1d";
                    using var resp = await http.GetAsync(url, ct);
                    if (!resp.IsSuccessStatusCode) continue;

                    await using var stream = await resp.Content.ReadAsStreamAsync(ct);
                    using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
                    if (!doc.RootElement.TryGetProperty("chart", out var chartEl)
                        || !chartEl.TryGetProperty("result", out var resArr)
                        || resArr.ValueKind != JsonValueKind.Array
                        || resArr.GetArrayLength() == 0)
                    {
                        continue;
                    }

                    var first = resArr[0];
                    if (first.TryGetProperty("meta", out var metaEl)
                        && metaEl.TryGetProperty("regularMarketPrice", out var priceEl)
                        && priceEl.TryGetDouble(out var mid)
                        && mid > 0)
                    {
                        merged[symbol] = (mid - meta.HalfSpread, mid + meta.HalfSpread, "LIVE_FEED");
                    }
                }
                catch
                {
                    // Non-fatal: continue smoothly with other instruments
                }
            }
        }

        if (merged.Count > 0)
        {
            arenaService.ApplyExternalLiveQuotes(merged);
            logger.LogDebug("LiveQuoteBridge synced {Count} CFD quotes ({Mt5Count} from LONDON_MT5).",
                merged.Count, merged.Values.Count(v => v.Source == "LONDON_MT5"));
        }
    }

    private static bool TryReadLocalMt5TerminalQuotes(
        out Dictionary<string, (double Bid, double Ask, string Source)> quotes)
    {
        quotes = new Dictionary<string, (double, double, string)>(StringComparer.OrdinalIgnoreCase);

        foreach (var path in CandidateMt5CommonQuotePaths)
        {
            try
            {
                if (!File.Exists(path)) continue;
                var info = new FileInfo(path);
                // Ignore stale files older than 2 minutes
                if (DateTime.UtcNow - info.LastWriteTimeUtc > TimeSpan.FromMinutes(2)) continue;

                var raw = File.ReadAllText(path);
                using var doc = JsonDocument.Parse(raw);
                if (!doc.RootElement.TryGetProperty("quotes", out var quotesEl)
                    || quotesEl.ValueKind != JsonValueKind.Object)
                {
                    continue;
                }

                foreach (var prop in quotesEl.EnumerateObject())
                {
                    if (prop.Value.TryGetProperty("bid", out var bidEl)
                        && prop.Value.TryGetProperty("ask", out var askEl)
                        && bidEl.TryGetDouble(out var bid)
                        && askEl.TryGetDouble(out var ask)
                        && bid > 0 && ask > 0)
                    {
                        quotes[prop.Name.ToUpperInvariant()] = (bid, ask, "LONDON_MT5");
                    }
                }

                if (quotes.Count > 0) return true;
            }
            catch
            {
                // Try next path
            }
        }

        return false;
    }
}
