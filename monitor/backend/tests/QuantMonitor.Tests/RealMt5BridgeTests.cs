using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using QuantMonitor.Api.Models;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class RealMt5BridgeTests : IClassFixture<WebApplicationFactory<Program>>, IDisposable
{
    private readonly WebApplicationFactory<Program> _baseFactory;
    private readonly string _tempDir;
    private readonly string _snapshotPath;
    private readonly string _accountsPath;

    public RealMt5BridgeTests(WebApplicationFactory<Program> baseFactory)
    {
        _baseFactory = baseFactory;
        _tempDir = Path.Combine(Path.GetTempPath(), $"tx_real_mt5_test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDir);
        _snapshotPath = Path.Combine(_tempDir, "real_mt5_snapshot.json");
        _accountsPath = Path.Combine(_tempDir, "real_mt5_accounts.json");
    }

    [Fact]
    public async Task RealMt5Mode_ExposesStrictlyRealAccountsDealsCandlesAndPoolWithoutLeakingPasswords()
    {
        var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var tEntry = nowUnix - 7200;
        var tExit = nowUnix - 3600;

        // Seed realistic Golden River accounts config (must NEVER be returned with passwords)
        var poolSeed = new[]
        {
            new { login = 500090UL, name = "GR Test 1 (S1 SuperTrend)", group = @"GR\Test\STP_TEST", server = "GoldenRiverHolding-Trade", password = "DUMMY_TEST_INVESTOR_1", timeframe = "M30", tag = "GR-Test-STP" },
            new { login = 500091UL, name = "GR Test 2 (S2 XHS AI)", group = @"GR\Test\STP_TEST", server = "GoldenRiverHolding-Trade", password = "DUMMY_TEST_INVESTOR_2", timeframe = "H1", tag = "GR-Test-STP" }
        };
        File.WriteAllText(_accountsPath, JsonSerializer.Serialize(poolSeed), new UTF8Encoding(false));

        // Seed realistic Golden River snapshot:
        // - 500090: brand-new $10,000 account with only deposit deal (0 trade deals yet)
        // - 500091: $10,000 account with 1 closed real trade + 1 live open position
        var bars = Enumerable.Range(0, 80).Select(i => new
        {
            time = nowUnix - (80 - i) * 900,
            open = 3648.0 + i * 0.05,
            high = 3650.5 + i * 0.05,
            low = 3646.5 + i * 0.05,
            close = 3649.2 + i * 0.05,
            volume = 420.0 + i
        }).ToArray();

        var snapshotSeed = new
        {
            updatedAtUtc = DateTimeOffset.UtcNow.ToString("O"),
            server = "GoldenRiverHolding-Trade",
            accounts = new object[]
            {
                new
                {
                    login = 500090UL,
                    name = "GR Test 1 (S1 SuperTrend)",
                    accountHolder = "GR Test 1",
                    server = "GoldenRiverHolding-Trade",
                    group = @"GR\Test\STP_TEST",
                    currency = "USD",
                    tradeMode = "REAL",
                    leverage = 500,
                    timeframe = "M30",
                    tag = "GR-Test-STP",
                    primarySymbol = "XAUUSD.",
                    connected = true,
                    balance = 10000.0,
                    equity = 10000.0,
                    floatingPnl = 0.0,
                    deals = new object[]
                    {
                        new { ticket = 6393912UL, orderTicket = 0UL, positionId = 0UL, login = 500090UL, magicNumber = 0UL, symbol = "", side = "BALANCE", entryType = "IN", lots = 0.0, price = 0.0, stopLoss = 0.0, takeProfit = 0.0, profit = 10000.0, commission = 0.0, swap = 0.0, fee = 0.0, netProfit = 10000.0, timeUnix = nowUnix - 86400, reason = "BROKER", comment = "Initial test deposit" }
                    },
                    positions = Array.Empty<object>()
                },
                new
                {
                    login = 500091UL,
                    name = "GR Test 2 (S2 XHS AI)",
                    accountHolder = "GR Test 2",
                    server = "GoldenRiverHolding-Trade",
                    group = @"GR\Test\STP_TEST",
                    currency = "USD",
                    tradeMode = "REAL",
                    leverage = 500,
                    timeframe = "H1",
                    tag = "GR-Test-STP",
                    primarySymbol = "XAUUSD.",
                    connected = true,
                    balance = 10183.5,
                    equity = 10228.5,
                    floatingPnl = 45.0,
                    deals = new object[]
                    {
                        new { ticket = 6393993UL, orderTicket = 0UL, positionId = 0UL, login = 500091UL, magicNumber = 0UL, symbol = "", side = "BALANCE", entryType = "IN", lots = 0.0, price = 0.0, stopLoss = 0.0, takeProfit = 0.0, profit = 10000.0, commission = 0.0, swap = 0.0, fee = 0.0, netProfit = 10000.0, timeUnix = nowUnix - 86400, reason = "BROKER", comment = "Initial test deposit" },
                        new { ticket = 7000101UL, orderTicket = 8000101UL, positionId = 9000101UL, login = 500091UL, magicNumber = 202602UL, symbol = "XAUUSD.", side = "BUY", entryType = "IN", lots = 0.10, price = 3630.0, stopLoss = 3620.0, takeProfit = 3655.0, profit = 0.0, commission = -0.7, swap = 0.0, fee = 0.0, netProfit = -0.7, timeUnix = tEntry, reason = "EXPERT", comment = "S2 XHS Entry" },
                        new { ticket = 7000102UL, orderTicket = 8000102UL, positionId = 9000101UL, login = 500091UL, magicNumber = 202602UL, symbol = "XAUUSD.", side = "SELL", entryType = "OUT", lots = 0.10, price = 3648.5, stopLoss = 3620.0, takeProfit = 3655.0, profit = 185.0, commission = -0.8, swap = 0.0, fee = 0.0, netProfit = 184.2, timeUnix = tExit, reason = "EXPERT", comment = "S2 XHS Exit" }
                    },
                    positions = new object[]
                    {
                        new { positionId = 9000102UL, login = 500091UL, magicNumber = 202602UL, symbol = "XAUUSD.", side = "LONG", lots = 0.10, priceOpen = 3645.0, priceCurrent = 3649.5, stopLoss = 3635.0, takeProfit = 3665.0, floatingProfit = 45.0, swap = 0.0, openTimeUnix = nowUnix - 1200, comment = "S2 Live" }
                    }
                }
            },
            barsM15BySymbol = new Dictionary<string, object> { ["XAUUSD."] = bars }
        };
        File.WriteAllText(_snapshotPath, JsonSerializer.Serialize(snapshotSeed), new UTF8Encoding(false));

        using var factory = _baseFactory.WithWebHostBuilder(builder =>
        {
            builder.ConfigureAppConfiguration((_, cfg) =>
            {
                cfg.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Monitor:Mode"] = "RealMt5",
                    ["Monitor:RealMt5:SnapshotPath"] = _snapshotPath,
                    ["Monitor:RealMt5:AccountsPath"] = _accountsPath,
                    ["Monitor:RealMt5:AutoManagePoller"] = "false"
                });
            });
        });

        using var client = factory.CreateClient();

        // 1. Health reports RealMt5 + connected Golden River server
        var health = await client.GetFromJsonAsync<MonitorHealthDto>("/api/health");
        Assert.NotNull(health);
        Assert.Equal("OK", health.Status);
        Assert.Equal("RealMt5", health.Mode);
        Assert.True(health.Mt5Connected);
        Assert.Equal("GoldenRiverHolding-Trade", health.Mt5Server);
        Assert.Equal(2, health.StrategyCount);
        Assert.Equal(1, health.ActivePositionsCount);

        // 2. Strictly ONLY the 2 real accounts exist — ZERO simulated strategies
        var strategies = await client.GetFromJsonAsync<List<StrategySummaryDto>>("/api/strategies");
        Assert.NotNull(strategies);
        Assert.Equal(2, strategies.Count);
        Assert.DoesNotContain(strategies, s => s.StrategyId.StartsWith("gr-s1-"));

        var acc1 = Assert.Single(strategies, s => s.AccountLogin == 500090);
        Assert.Equal(10000.0, acc1.InitialCapital);
        Assert.Equal(10000.0, acc1.Balance);
        Assert.Equal(10000.0, acc1.Equity);
        Assert.Equal(0, acc1.TotalTrades);
        Assert.Equal("XAUUSD.", acc1.PrimarySymbol);

        var acc2 = Assert.Single(strategies, s => s.AccountLogin == 500091);
        Assert.Equal(10000.0, acc2.InitialCapital);
        Assert.Equal(10183.5, acc2.Balance);
        Assert.Equal(10228.5, acc2.Equity);
        Assert.Equal(1, acc2.TotalTrades);
        Assert.Equal(1, acc2.OpenPositionsCount);
        Assert.Equal(2.28, acc2.ReturnPct, 2);

        // 3. Candles resolve real broker XAUUSD. bars cleanly
        var candles = await client.GetFromJsonAsync<StrategyCandlesResponseDto>($"/api/strategies/{acc2.StrategyId}/candles?tf=M15&bars=100");
        Assert.NotNull(candles);
        Assert.Equal(80, candles.Bars.Count);
        Assert.Single(candles.TradesInRange);
        Assert.Single(candles.OpenPositions);

        // 4. Pool GET never leaks passwords; POST adds account #3 cleanly; DELETE removes it
        var rawPoolText = await client.GetStringAsync("/api/mt5/pool");
        Assert.DoesNotContain("DUMMY_TEST_INVESTOR", rawPoolText);
        var pool = JsonSerializer.Deserialize<List<Mt5PoolAccountDto>>(rawPoolText, new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
        Assert.NotNull(pool);
        Assert.Equal(2, pool.Count);

        var addResp = await client.PostAsJsonAsync("/api/mt5/pool", new AddMt5PoolAccountRequest(
            Login: 500092,
            Password: "DUMMY_TEST_INVESTOR_3",
            Server: "GoldenRiverHolding-Trade",
            Name: "GR Test 3 (Scalper)",
            Group: @"GR\Test\STP_TEST",
            Timeframe: "M15",
            Tag: "GR-Test-STP"));
        Assert.Equal(HttpStatusCode.OK, addResp.StatusCode);

        var poolAfterAdd = await client.GetFromJsonAsync<List<Mt5PoolAccountDto>>("/api/mt5/pool");
        Assert.NotNull(poolAfterAdd);
        Assert.Equal(3, poolAfterAdd.Count);
        Assert.Contains(poolAfterAdd, a => a.Login == 500092);

        var delResp = await client.DeleteAsync("/api/mt5/pool/500092");
        Assert.Equal(HttpStatusCode.OK, delResp.StatusCode);
    }

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(_tempDir))
            {
                Directory.Delete(_tempDir, recursive: true);
            }
        }
        catch
        {
            // Ignore temp cleanup races
        }
    }
}
