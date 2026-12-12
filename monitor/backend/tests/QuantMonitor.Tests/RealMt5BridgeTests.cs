using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using QuantMonitor.Api.Models;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>
/// RealMt5 mode reads only what the MQL5 exporter (TradingX_RealMt5Bridge.mqh) writes into Common\Files:
/// tradingx_account_&lt;login&gt;.json, updatedUtc = TimeGMT (unix seconds), deal / position / bar times in broker time.
/// </summary>
public sealed class RealMt5BridgeTests : IDisposable
{
    private static readonly JsonSerializerOptions CaseInsensitive = new() { PropertyNameCaseInsensitive = true };

    private readonly string _exportDir;
    private readonly string _accountsPath;

    public RealMt5BridgeTests()
    {
        _exportDir = Path.Combine(Path.GetTempPath(), $"tx_real_mt5_test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(_exportDir);
        _accountsPath = Path.Combine(_exportDir, "real_mt5_accounts.json");
    }

    private static object Deal(
        ulong ticket, ulong position, ulong magic, string side, string entry, double profit, long time,
        double lots = 0.1, double price = 2650.0, double commission = 0.0, string symbol = "XAUUSD.") => new
    {
        ticket, order = ticket, positionId = position, magic, symbol = position == 0 ? "" : symbol, side, entry,
        lots = position == 0 ? 0.0 : lots, price = position == 0 ? 0.0 : price, sl = 0.0, tp = 0.0, profit, commission,
        swap = 0.0, fee = 0.0, time, reason = position == 0 ? "CLIENT" : "EXPERT", comment = ""
    };

    private void WriteAccount(ulong login, object file, int writeSequence = 0)
    {
        var path = Path.Combine(_exportDir, $"tradingx_account_{login}.json");
        File.WriteAllText(path, JsonSerializer.Serialize(file), new UTF8Encoding(false));
        // The reader re-reads a file only when its write time changes: make every rewrite visible.
        File.SetLastWriteTimeUtc(path, new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddSeconds(writeSequence));
    }

    private Dictionary<string, string?> Config(params (string Key, string? Value)[] extra)
    {
        var config = new Dictionary<string, string?>
        {
            ["Monitor:Mode"] = "RealMt5",
            ["Monitor:RealMt5:ExportDir"] = _exportDir,
            ["Monitor:RealMt5:AccountsPath"] = _accountsPath
        };
        foreach (var (key, value) in extra) config[key] = value;
        return config;
    }

    [Fact]
    public async Task RealMt5Mode_ExposesStrictlyRealAccountsDealsCandlesAndPoolWithoutLeakingPasswords()
    {
        var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var tEntry = nowUnix - 7200;
        var tExit = nowUnix - 3600;

        // Configured pool (must NEVER be returned with passwords)
        var poolSeed = new[]
        {
            new { login = 500090UL, name = "GR Test 1 (S1 SuperTrend)", group = @"GR\Test\STP_TEST", server = "GoldenRiverHolding-Trade", password = "DUMMY_TEST_INVESTOR_1", timeframe = "M30", tag = "GR-Test-STP" },
            new { login = 500091UL, name = "GR Test 2 (S2 XHS AI)", group = @"GR\Test\STP_TEST", server = "GoldenRiverHolding-Trade", password = "DUMMY_TEST_INVESTOR_2", timeframe = "H1", tag = "GR-Test-STP" }
        };
        File.WriteAllText(_accountsPath, JsonSerializer.Serialize(poolSeed), new UTF8Encoding(false));

        // 500090: brand-new $10,000 account with only the deposit. 500091: one closed trade and one open position.
        var bars = Enumerable.Range(0, 80).Select(i => new
        {
            t = nowUnix - (80 - i) * 900,
            o = 3648.0 + i * 0.05,
            h = 3650.5 + i * 0.05,
            l = 3646.5 + i * 0.05,
            c = 3649.2 + i * 0.05,
            v = 420 + i
        }).ToArray();

        WriteAccount(500090, new
        {
            updatedUtc = nowUnix,
            login = 500090UL,
            accountName = "GR Test 1",
            company = "Broker",
            server = "GoldenRiverHolding-Trade",
            currency = "USD",
            tradeMode = "REAL",
            leverage = 500,
            strategyName = "GR Test 1 (S1 SuperTrend)",
            strategyTag = "GR-Test-STP",
            timeframe = "M30",
            magic = 20262101UL,
            primarySymbol = "XAUUSD.",
            balance = 10000.0,
            equity = 10000.0,
            floatingPnl = 0.0,
            positions = Array.Empty<object>(),
            deals = new[] { Deal(6393912, 0, 0, "BALANCE", "IN", 10000.0, nowUnix - 86400) },
            barsM15 = Array.Empty<object>()
        });

        WriteAccount(500091, new
        {
            updatedUtc = nowUnix,
            login = 500091UL,
            accountName = "GR Test 2",
            company = "Broker",
            server = "GoldenRiverHolding-Trade",
            currency = "USD",
            tradeMode = "REAL",
            leverage = 500,
            strategyName = "GR Test 2 (S2 XHS AI)",
            strategyTag = "GR-Test-STP",
            timeframe = "H1",
            magic = 20262102UL,
            primarySymbol = "XAUUSD.",
            balance = 10183.5,
            equity = 10228.5,
            floatingPnl = 45.0,
            positions = new object[]
            {
                new { positionId = 9000102UL, magic = 202602UL, symbol = "XAUUSD.", side = "LONG", lots = 0.10, priceOpen = 3645.0, priceCurrent = 3649.5, stopLoss = 3635.0, takeProfit = 3665.0, profit = 45.0, swap = 0.0, openTime = nowUnix - 1200, comment = "S2 Live" }
            },
            deals = new[]
            {
                Deal(6393993, 0, 0, "BALANCE", "IN", 10000.0, nowUnix - 86400),
                Deal(7000101, 9000101, 202602, "BUY", "IN", 0.0, tEntry, lots: 0.10, price: 3630.0, commission: -0.7),
                Deal(7000102, 9000101, 202602, "SELL", "OUT", 185.0, tExit, lots: 0.10, price: 3648.5, commission: -0.8)
            },
            barsM15 = bars
        });

        // Development without auth: the local caller is the administrator (pool routes are admin-only).
        using var factory = TestApp.Create(Config());
        using var client = factory.CreateClient();

        // 1. Public health reports only status flags; the details are on the admin diagnostics route
        var publicHealth = await client.GetFromJsonAsync<MonitorHealthDto>("/api/health");
        Assert.NotNull(publicHealth);
        Assert.Equal("OK", publicHealth.Status);
        Assert.Equal("RealMt5", publicHealth.Mode);
        Assert.True(publicHealth.Mt5Connected);
        Assert.Null(publicHealth.Mt5Server);
        Assert.Equal(0, publicHealth.StrategyCount);

        var diagnostics = await client.GetFromJsonAsync<JsonElement>("/api/admin/diagnostics");
        var health = diagnostics.GetProperty("health").Deserialize<MonitorHealthDto>(CaseInsensitive);
        Assert.NotNull(health);
        Assert.Equal("GoldenRiverHolding-Trade", health.Mt5Server);
        Assert.Equal(2, health.StrategyCount);
        Assert.Equal(1, health.ActivePositionsCount);

        // 2. Strictly ONLY the 2 exported accounts exist: ZERO simulated strategies
        var strategies = await client.GetFromJsonAsync<List<StrategySummaryDto>>("/api/strategies");
        Assert.NotNull(strategies);
        Assert.Equal(2, strategies.Count);
        Assert.DoesNotContain(strategies, s => s.StrategyId.StartsWith("gr-s1-"));

        var acc1 = Assert.Single(strategies, s => s.AccountLogin == 500090);
        Assert.Equal("mt5-500090-20262101", acc1.StrategyId);       // the exporter's magic when nothing has traded yet
        Assert.Equal(10000.0, acc1.InitialCapital);
        Assert.Equal(10000.0, acc1.Balance);
        Assert.Equal(10000.0, acc1.Equity);
        Assert.Equal(0, acc1.TotalTrades);
        Assert.Equal("XAUUSD.", acc1.PrimarySymbol);
        Assert.Equal(string.Empty, acc1.AccountGroup);             // the exporter does not write the group: never guessed

        var acc2 = Assert.Single(strategies, s => s.AccountLogin == 500091);
        Assert.Equal(10000.0, acc2.InitialCapital);
        Assert.Equal(10183.5, acc2.Balance);
        Assert.Equal(10228.5, acc2.Equity);
        Assert.Equal(1, acc2.TotalTrades);
        Assert.Equal(1, acc2.OpenPositionsCount);
        Assert.Equal(2.28, acc2.ReturnPct, 2);

        // 3. Candles come from the exporter's barsM15
        var candles = await client.GetFromJsonAsync<StrategyCandlesResponseDto>($"/api/strategies/{acc2.StrategyId}/candles?tf=M15&bars=100");
        Assert.NotNull(candles);
        Assert.Equal(80, candles.Bars.Count);
        Assert.Single(candles.TradesInRange);
        Assert.Single(candles.OpenPositions);

        // 4. Pool GET never leaks passwords; POST adds account #3 cleanly; DELETE removes it
        var rawPoolText = await client.GetStringAsync("/api/mt5/pool");
        Assert.DoesNotContain("DUMMY_TEST_INVESTOR", rawPoolText);
        var pool = JsonSerializer.Deserialize<List<Mt5PoolAccountDto>>(rawPoolText, CaseInsensitive);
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
        var pending = Assert.Single(poolAfterAdd, a => a.Login == 500092);
        Assert.False(pending.Connected);                          // configured, but its terminal exports nothing yet

        var delResp = await client.DeleteAsync("/api/mt5/pool/500092");
        Assert.Equal(HttpStatusCode.OK, delResp.StatusCode);
    }

    [Fact]
    public async Task RealMt5Mode_ConvertsBrokerTime_SplitsSharedAccountsByMagic_AndReportsAStaleSnapshotOffline()
    {
        // MT5 writes broker server time (here UTC+2). One account, two magics, one balance deposit.
        var brokerNow = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 7200;
        File.WriteAllText(_accountsPath, "[]", new UTF8Encoding(false));
        WriteAccount(500095, new
        {
            updatedUtc = DateTimeOffset.UtcNow.AddMinutes(-30).ToUnixTimeSeconds(),   // the exporter stopped 30 minutes ago
            login = 500095UL,
            accountName = "Shared",
            server = "Broker-Server",
            currency = "USD",
            tradeMode = "REAL",
            balance = 10_150.0,
            equity = 10_150.0,
            positions = Array.Empty<object>(),
            deals = new[]
            {
                Deal(1, 0, 0, "BALANCE", "IN", 10_000, brokerNow - 86_400 * 3),
                Deal(2, 11, 101, "BUY", "IN", 0, brokerNow - 7200),
                Deal(3, 11, 101, "SELL", "OUT", 100, brokerNow - 3600),
                Deal(4, 12, 202, "BUY", "IN", 0, brokerNow - 7200),
                Deal(5, 12, 202, "SELL", "OUT", 50, brokerNow - 3600)
            }
        });

        using var factory = TestApp.Create(Config(("Monitor:RealMt5:ServerUtcOffsetSeconds", "7200")));
        using var client = factory.CreateClient();

        var strategies = await client.GetFromJsonAsync<List<StrategySummaryDto>>("/api/strategies");
        Assert.NotNull(strategies);
        Assert.Equal(2, strategies.Count);
        Assert.All(strategies, s => Assert.Equal("OFFLINE", s.Status));
        Assert.All(strategies, s => Assert.False(s.SnapshotComplete));                 // stale: never moves peaks / day start
        Assert.All(strategies, s => Assert.Equal(5_000.0, s.InitialCapital));         // equal share, not the whole deposit each
        Assert.Equal(150.0, strategies.Sum(s => s.NetProfit));

        var s101 = strategies.Single(s => s.MagicNumber == 101);
        var deals = await client.GetFromJsonAsync<List<MqDealDto>>($"/api/strategies/{s101.StrategyId}/deals");
        Assert.NotNull(deals);
        Assert.DoesNotContain(deals, d => d.Side == "BALANCE");
        Assert.Equal(brokerNow - 3600 - 7200, deals.Max(d => d.TimeUnix));               // UTC
    }

    [Fact]
    public async Task RealMt5Mode_TheExportersServerOffsetWinsOverTheConfiguredFallback()
    {
        // The terminal knows its broker clock (UTC+3 in summer); the configured value (UTC+2) is only a fallback.
        var brokerNow = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 10_800;
        File.WriteAllText(_accountsPath, "[]", new UTF8Encoding(false));
        WriteAccount(500096, new
        {
            updatedUtc = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            serverGmtOffsetSec = 10_800,
            login = 500096UL,
            server = "Broker-Server",
            currency = "USD",
            tradeMode = "DEMO",
            balance = 10_100.0,
            equity = 10_100.0,
            positions = Array.Empty<object>(),
            deals = new[]
            {
                Deal(1, 0, 0, "BALANCE", "IN", 10_000, brokerNow - 86_400 * 3),
                Deal(2, 21, 7, "BUY", "IN", 0, brokerNow - 7200),
                Deal(3, 21, 7, "SELL", "OUT", 100, brokerNow - 3600)
            }
        });

        using var factory = TestApp.Create(Config(("Monitor:RealMt5:ServerUtcOffsetSeconds", "7200")));
        using var client = factory.CreateClient();

        var strategy = Assert.Single((await client.GetFromJsonAsync<List<StrategySummaryDto>>("/api/strategies"))!);
        var deals = await client.GetFromJsonAsync<List<MqDealDto>>($"/api/strategies/{strategy.StrategyId}/deals");
        Assert.NotNull(deals);
        Assert.Equal(brokerNow - 3600 - 10_800, deals.Max(d => d.TimeUnix));
    }

    [Fact]
    public async Task RealMt5Mode_IsCompleteOnlyAfterAConsistentRereadAndNeverFromATornWrite()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        File.WriteAllText(_accountsPath, "[]", new UTF8Encoding(false));
        object File1(double balance, params object[] deals) => new
        {
            updatedUtc = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            login = 500097UL,
            server = "Broker-Server",
            currency = "USD",
            tradeMode = "DEMO",
            magic = 9UL,
            balance,
            equity = balance,
            positions = Array.Empty<object>(),
            deals
        };
        var deposit = Deal(1, 0, 0, "BALANCE", "IN", 10_000, now - 86_400);
        var open = Deal(2, 31, 9, "BUY", "IN", 0, now - 7200);
        var close = Deal(3, 31, 9, "SELL", "OUT", 100, now - 3600);

        WriteAccount(500097, File1(10_100, deposit, open, close), writeSequence: 1);
        using var factory = TestApp.Create(Config());
        using var client = factory.CreateClient();

        async Task<StrategySummaryDto> Read() =>
            Assert.Single((await client.GetFromJsonAsync<List<StrategySummaryDto>>("/api/strategies"))!);

        // First read: the balance has not been confirmed against the deals by a second read yet.
        Assert.False((await Read()).SnapshotComplete);

        // The exporter rewrites the file (every 2 s): balance and deals agree with the previous read.
        WriteAccount(500097, File1(10_100, deposit, open, close), writeSequence: 2);
        var confirmed = await Read();
        Assert.True(confirmed.SnapshotComplete);
        Assert.True(confirmed.PositionsComplete);

        // A torn write (the exporter rewrites the file in place): the last good data stays, but it is not complete.
        var path = Path.Combine(_exportDir, "tradingx_account_500097.json");
        File.WriteAllText(path, "{\"updatedUtc\":" + now + ",\"login\":500097,\"balance\":10100.0,\"deals\":[{\"ticket\":1,", new UTF8Encoding(false));
        File.SetLastWriteTimeUtc(path, new DateTime(2026, 1, 1, 0, 0, 3, DateTimeKind.Utc));
        var torn = await Read();
        Assert.False(torn.SnapshotComplete);
        Assert.Equal(10_100, torn.Balance);

        // A balance that moved without the deal that moved it (the history part is behind): not complete.
        WriteAccount(500097, File1(10_250, deposit, open, close), writeSequence: 4);
        Assert.False((await Read()).SnapshotComplete);
    }

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(_exportDir))
            {
                Directory.Delete(_exportDir, recursive: true);
            }
        }
        catch
        {
            // Ignore temp cleanup races
        }
    }
}
