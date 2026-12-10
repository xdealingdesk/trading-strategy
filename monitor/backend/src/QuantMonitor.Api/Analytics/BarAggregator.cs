using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Analytics;

/// <summary>
/// Aggregates M1 OHLCV bars (as returned natively by MT5 Manager API ChartRequest)
/// into any standard trading timeframe: M1, M5, M15, M30, H1, H4, D1.
/// </summary>
public static class BarAggregator
{
    public static int ParseTimeframeSeconds(string timeframe) =>
        (timeframe ?? "M30").Trim().ToUpperInvariant() switch
        {
            "M1" or "1M" => 60,
            "M5" or "5M" => 300,
            "M15" or "15M" => 900,
            "M30" or "30M" => 1800,
            "H1" or "1H" or "60" => 3600,
            "H4" or "4H" or "240" => 14400,
            "D1" or "1D" or "D" => 86400,
            _ => 1800
        };

    public static string NormalizeTimeframe(string timeframe) =>
        (timeframe ?? "M30").Trim().ToUpperInvariant() switch
        {
            "M1" or "1M" => "M1",
            "M5" or "5M" => "M5",
            "M15" or "15M" => "M15",
            "M30" or "30M" => "M30",
            "H1" or "1H" or "60" => "H1",
            "H4" or "4H" or "240" => "H4",
            "D1" or "1D" or "D" => "D1",
            _ => "M30"
        };

    public static IReadOnlyList<OhlcBarDto> Aggregate(IReadOnlyList<OhlcBarDto> sourceBars, string targetTimeframe)
    {
        if (sourceBars.Count == 0)
        {
            return Array.Empty<OhlcBarDto>();
        }

        var bucketSeconds = ParseTimeframeSeconds(targetTimeframe);
        var ordered = sourceBars.OrderBy(b => b.Time).ToList();
        var result = new List<OhlcBarDto>();

        long currentBucket = -1;
        double open = 0, high = 0, low = 0, close = 0, volume = 0;

        foreach (var bar in ordered)
        {
            var bucket = bar.Time - (bar.Time % bucketSeconds);
            if (bucket != currentBucket)
            {
                if (currentBucket >= 0)
                {
                    result.Add(new OhlcBarDto(currentBucket, open, high, low, close, volume));
                }

                currentBucket = bucket;
                open = bar.Open;
                high = bar.High;
                low = bar.Low;
                close = bar.Close;
                volume = bar.Volume;
            }
            else
            {
                if (bar.High > high) high = bar.High;
                if (bar.Low < low) low = bar.Low;
                close = bar.Close;
                volume += bar.Volume;
            }
        }

        if (currentBucket >= 0)
        {
            result.Add(new OhlcBarDto(currentBucket, open, high, low, close, volume));
        }

        return result;
    }
}
