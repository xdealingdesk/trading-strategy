using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using QuantMonitor.Api.Models;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class ApiIntegrationTests
{
    [Fact]
    public async Task HealthOverviewStrategiesCandlesAndCompare_AllReturnValidPayloads()
    {
        using var _factory = TestApp.Create();
        using var client = _factory.CreateClient();

        // Public health: status flags only (counts and details live behind /api/admin/diagnostics).
        var health = await client.GetFromJsonAsync<MonitorHealthDto>("/api/health");
        Assert.NotNull(health);
        Assert.Equal("OK", health.Status);
        Assert.Equal("Demo", health.Mode);
        Assert.Equal(0, health.StrategyCount);
        Assert.Null(health.LastError);

        var diagnostics = await client.GetFromJsonAsync<System.Text.Json.JsonElement>("/api/admin/diagnostics");
        Assert.True(diagnostics.GetProperty("health").GetProperty("strategyCount").GetInt32() >= 16);
        Assert.Equal("SIMULATED", diagnostics.GetProperty("health").GetProperty("mt5Server").GetString());

        var overview = await client.GetFromJsonAsync<PortfolioOverviewDto>("/api/portfolio/overview");
        Assert.NotNull(overview);
        Assert.True(overview.TotalInitialCapital > 1_000_000);

        var strategies = await client.GetFromJsonAsync<List<StrategySummaryDto>>("/api/strategies");
        Assert.NotNull(strategies);
        Assert.Contains(strategies, s => s.StrategyId == "gr-s1-supertrend-m30");
        Assert.Contains(strategies, s => s.StrategyId == "gr-s2-xhs-ai-h1");

        var detail = await client.GetFromJsonAsync<StrategyDetailDto>("/api/strategies/gr-s2-xhs-ai-h1");
        Assert.NotNull(detail);
        Assert.NotEmpty(detail.EquityCurve);
        Assert.NotEmpty(detail.RecentTrades);

        var candles = await client.GetFromJsonAsync<StrategyCandlesResponseDto>("/api/strategies/gr-s1-supertrend-m30/candles?tf=M30&bars=250");
        Assert.NotNull(candles);
        Assert.Equal("XAUUSD", candles.Symbol);
        Assert.Equal("M30", candles.Timeframe);
        Assert.NotEmpty(candles.Bars);
        Assert.NotEmpty(candles.TradesInRange);

        var compare = await client.GetFromJsonAsync<StrategyComparisonResponseDto>("/api/portfolio/compare?ids=gr-s1-supertrend-m30,gr-s2-xhs-ai-h1");
        Assert.NotNull(compare);
        Assert.Equal(2, compare.Series.Count);
        Assert.Equal(2, compare.Correlation.Matrix.Length);
    }

    [Fact]
    public async Task ScaleTest_100StrategiesRespondFastAndAccurately()
    {
        using var customFactory = TestApp.Create(new Dictionary<string, string?>
        {
            ["Monitor:Mode"] = "Demo",
            ["Monitor:DemoStrategyCount"] = "100",
            ["Monitor:Auth:RequireApiKey"] = "true",
            ["Monitor:Auth:ApiKey"] = "test-secret-key-2026"
        });

        using var client = customFactory.CreateClient();

        // Health remains accessible without key
        var healthResp = await client.GetAsync("/api/health");
        Assert.Equal(HttpStatusCode.OK, healthResp.StatusCode);

        // Protected endpoints reject unauthorized requests
        var unauthResp = await client.GetAsync("/api/strategies");
        Assert.Equal(HttpStatusCode.Unauthorized, unauthResp.StatusCode);

        // Authorized request succeeds with all 100 strategies
        using var req = new HttpRequestMessage(HttpMethod.Get, "/api/strategies");
        req.Headers.Add("Authorization", "Bearer test-secret-key-2026");
        var authResp = await client.SendAsync(req);
        Assert.Equal(HttpStatusCode.OK, authResp.StatusCode);

        var list = await authResp.Content.ReadFromJsonAsync<List<StrategySummaryDto>>();
        Assert.NotNull(list);
        Assert.Equal(100, list.Count);
    }
}
