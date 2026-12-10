using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Models;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class BarAggregatorTests
{
    [Fact]
    public void Aggregate_CombinesM1BarsIntoExactM30Candle()
    {
        var bucketStart = 1_730_001_600L; // Divisible by 1800 (M30)
        Assert.Equal(0, bucketStart % 1800);

        var m1Bars = new List<OhlcBarDto>
        {
            new(bucketStart, 2800.0, 2804.0, 2799.0, 2802.0, 100),
            new(bucketStart + 60, 2802.0, 2809.5, 2801.0, 2807.0, 150),
            new(bucketStart + 1740, 2807.0, 2808.0, 2795.5, 2805.0, 250),
            new(bucketStart + 1800, 2805.0, 2811.0, 2804.0, 2810.0, 300)
        };

        var m30 = BarAggregator.Aggregate(m1Bars, "M30");
        Assert.Equal(2, m30.Count);

        Assert.Equal(bucketStart, m30[0].Time);
        Assert.Equal(2800.0, m30[0].Open);
        Assert.Equal(2809.5, m30[0].High);
        Assert.Equal(2795.5, m30[0].Low);
        Assert.Equal(2805.0, m30[0].Close);
        Assert.Equal(500.0, m30[0].Volume);

        Assert.Equal(bucketStart + 1800, m30[1].Time);
        Assert.Equal(2810.0, m30[1].Close);
    }
}
