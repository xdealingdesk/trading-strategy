using System.Net.WebSockets;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Operator;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class OwnerStreamTests
{
    private const string Route = "wss://localhost/api/operator/stream";

    [Fact]
    public async Task AuthenticatedOrderRoundTripRequiresFreshBrokerEvidence()
    {
        // No real MT5 session or production paths. Use the exact service, WSS parser, reader,
        // request journal and observer. Only the Manager callbacks and EA are simulated.
        if (!OperatingSystem.IsWindows()) return; // the terminal binding check requires Windows paths
        var root = Directory.CreateTempSubdirectory("tx-order-flow-");
        try
        {
            var now = DateTimeOffset.UtcNow;
            var desk = new Microsoft.Extensions.Configuration.ConfigurationBuilder()
                .SetBasePath(AppContext.BaseDirectory).AddJsonFile("Fixtures/appsettings.Operator.json")
                .Build().GetRequiredSection("Monitor:OwnerDesk").Get<OwnerDeskOptions>()!;
            desk.HistoryFromUtc = now.AddDays(-2);
            desk.Studies.Clear();
            desk.Correlation = null;
            desk.CloseInboxes.Clear();
            desk.Strategies = desk.Strategies.Select(x => x with { EffectiveFromUtc = now.AddDays(-1),
                LegacyReviewFingerprint = null }).ToList();
            foreach (var item in desk.Strategies)
                desk.CloseInboxes[item.Fingerprint(desk)] = Path.Combine(root.FullName, item.Login.ToString(),
                    "MQL5", "Files", "TradingX.Close");
            var b = desk.Strategies[0];
            var bindingId = b.Fingerprint(desk);
            var dir = Directory.CreateDirectory(desk.CloseInboxes[bindingId]);
            string FileIn(string name) => Path.Combine(dir.FullName, name);
            File.WriteAllText(FileIn("ready"), bindingId);
            File.WriteAllText(FileIn("open.ready"), bindingId);
            File.WriteAllText(Path.Combine(root.FullName, $"tx_strategy_{b.Magic}.json"), JsonSerializer.Serialize(new
            {
                magic = b.Magic, login = b.Login, symbol = b.Symbol, timeframe = b.Timeframe, server = desk.Server,
                strategy_id = b.StrategyId, account_mode = "REAL", real_account_unlocked = true, run_mode = "LIVE",
                updated_utc = now.ToString("O"), quotes_fresh = true, entry_window_open = true, day_blocked = false,
                terminal_algo_allowed = true, ea_algo_allowed = true, halted = false
            }));
            using var issuer = new TestJwtIssuer();
            using var factory = TestApp.CreateWithSupabase(issuer, new Dictionary<string, string?>
            {
                ["Monitor:Mode"] = "Live", ["Monitor:AdminUserIds:0"] = "owner",
                ["StrategyLibrary:TelemetryDir"] = root.FullName,
                ["Monitor:DbPath"] = Path.Combine(root.FullName, "isolated.db")
            }).WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            {
                services.PostConfigure<QuantMonitor.Api.Configuration.MonitorOptions>(o => o.OwnerDesk = desk);
                // No background services, no real feeds.
                services.RemoveAll<Microsoft.Extensions.Hosting.IHostedService>();
            }));
            var services = factory.Services;
            var reader = services.GetRequiredService<QuantMonitor.Api.Library.StrategyLibraryReader>();
            Assert.Single(reader.PollOnce().Instances);
            var manager = services.GetRequiredService<LiveMt5ManagerDataSource>();
            var market = (OwnerMarketStream)typeof(LiveMt5ManagerDataSource)
                .GetField("_ownerStream", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!
                .GetValue(manager)!;
            market.Connect();
            market.SetDigits(b.Symbol, 2);
            var ms = now.ToUnixTimeMilliseconds();
            market.Accept(market.Current, b.Symbol, 3000, 3000.1, ms / 1000, ms, 0, now, false);
            var funding = new MqDealDto(b.FundingDealTicket, 1, 0, b.Login, 0, "", "BALANCE", "", 0, 0, 0, 0,
                10000, 0, 0, 0, 10000, now.AddHours(-25).ToUnixTimeSeconds(), "", "");
            var flat = new BrokerBook(b.Login, desk.Server, desk.Group, "USD", now, true, 10000, 10000, [funding], []);
            void Publish(BrokerBook book) => market.SetBooks(market.Current, new Dictionary<ulong, BrokerBook> { [b.Login] = book });
            Publish(flat);

            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(12));
            var ct = stop.Token;
            using var ws = await factory.Server.CreateWebSocketClient().ConnectAsync(new Uri(Route), ct);
            await SignIn(ws, issuer.CreateToken("owner"), ct);
            var snapshot = await Read(ws, ct);
            Assert.True(snapshot.GetProperty("openEnabled").GetBoolean());
            Assert.True(snapshot.GetProperty("closeEnabled").GetBoolean());
            var firstRow = snapshot.GetProperty("portfolio").GetProperty("strategies").EnumerateArray()
                .Single(r => r.GetProperty("magic").GetInt64() == b.Magic);
            Assert.Equal("VERIFIED", firstRow.GetProperty("state").GetString());

            async Task Receipt(string id, string expected)
            {
                JsonElement evt;
                do { evt = await Read(ws, ct); } while (evt.GetProperty("type").GetString() == "snapshot");
                Assert.Equal(id, evt.GetProperty("requestId").GetString());
                Assert.True(evt.GetProperty("status").GetString() == expected, evt.ToString());
            }
            async Task Claim(object message, string id, string action)
            {
                await ws.SendAsync(JsonSerializer.SerializeToUtf8Bytes(message).AsMemory(), WebSocketMessageType.Text, true, ct);
                await Receipt(id, "PENDING");
                Assert.StartsWith(action + "|" + id + "|" + bindingId + "|", File.ReadAllText(FileIn("pending")));
                File.Move(FileIn("pending"), FileIn(id + ".claimed"));
            }
            var openId = Guid.NewGuid().ToString("D");
            await Claim(new { type = "open", requestId = openId, magic = b.Magic, bindingId, lots = 0.02,
                side = "LONG", price = 3000.1, stopLoss = 2998, takeProfit = 3006, issuedUtc = DateTimeOffset.UtcNow },
                openId, "OPEN");
            var pos = new OpenPositionDto(ulong.MaxValue, b.Login, (ulong)b.Magic, b.Symbol, "LONG", 0.02,
                3000.1, 3000.1, 2998, 3006, 0, 0, now.ToUnixTimeSeconds(), "TXO-" + openId.Replace("-", "")[..20]);
            var fill = new MqDealDto(100, 90, pos.PositionId, b.Login, pos.MagicNumber, b.Symbol, "BUY", "IN", 0.02,
                3000.1, 2998, 3006, 0, 0, 0, 0, 0, now.ToUnixTimeSeconds(), "EXPERT", pos.Comment);
            Publish(flat with { Positions = [pos], Deals = [funding, fill], AsOfUtc = DateTimeOffset.UtcNow });
            await Receipt(openId, "OPENED");
            Assert.False(File.Exists(FileIn("open.reserved")));
            await Task.Delay(2100, ct); // real per-session throttle
            var closeId = Guid.NewGuid().ToString("D");
            var stamp = DateTimeOffset.UtcNow;
            ms = stamp.ToUnixTimeMilliseconds();
            market.Accept(market.Current, b.Symbol, 3000, 3000.1, ms / 1000, ms, 0, stamp, false);
            await Claim(new { type = "close", requestId = closeId, magic = b.Magic, bindingId, lots = 0.02,
                side = "LONG", positionTicket = pos.PositionTicket, issuedUtc = stamp }, closeId, "CLOSE");
            var exit = fill with { Ticket = 101, Side = "SELL", EntryType = "OUT" };
            Publish(flat with { Deals = [funding, fill, exit], AsOfUtc = DateTimeOffset.UtcNow });
            await Receipt(closeId, "CLOSED");
            await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);
        }
        finally
        {
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            root.Delete(true);
        }
    }
    private sealed class Feed : IOwnerStreamSource
    {
        private TaskCompletionSource _next = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task Changed => _next.Task;
        public object Revision { get; private set; } = new();
        public int Reads;
        public double Bid = 100;
        public bool Flat;
        public void Publish(bool book)
        {
            if (book) Revision = new();
            Interlocked.Exchange(ref _next, new(TaskCreationOptions.RunContinuationsAsynchronously)).TrySetResult();
        }
        public IReadOnlyList<OwnerQuote> Quotes(DateTimeOffset now) => [new(123, "XAUUSD.", Bid, Bid + 1, now, true, 2)];
        public Task<object> ReadAsync(string userId, DateTimeOffset now, CancellationToken ct)
        {
            Interlocked.Increment(ref Reads);
            OpenPositionDto[] positions = Flat ? [] : [new(ulong.MaxValue, 88, 123, "XAUUSD.", "LONG", 0.1, 100, 101, 99, 102, 10, 0, 1, "")];
            return Task.FromResult<object>(new { userId, strategies = new[] { new { magic = 123, positions } } });
        }
    }

    private static WebApplicationFactory<Program> Host(TestJwtIssuer issuer, Feed feed) =>
        TestApp.CreateWithSupabase(issuer, new Dictionary<string, string?>
        {
            ["Monitor:Mode"] = "Live",
            ["Monitor:AllowedOrigins:0"] = "https://owner.test",
            ["Monitor:AdminUserIds:0"] = "owner",
            ["Monitor:OwnerDesk:Enabled"] = "true",
            ["Monitor:OwnerDesk:Server"] = "Broker",
            ["Monitor:OwnerDesk:Group"] = "Test",
            ["Monitor:OwnerDesk:HistoryFromUtc"] = "2026-12-01",
            ["Monitor:OwnerDesk:Strategies:0:Magic"] = "123",
            ["Monitor:OwnerDesk:Strategies:0:StrategyId"] = "alpha",
            ["Monitor:OwnerDesk:Strategies:0:Name"] = "Alpha",
            ["Monitor:OwnerDesk:Strategies:0:Login"] = "88",
            ["Monitor:OwnerDesk:Strategies:0:Symbol"] = "XAUUSD.",
            ["Monitor:OwnerDesk:Strategies:0:Timeframe"] = "H1",
            ["Monitor:OwnerDesk:Strategies:0:FundingDealTicket"] = "1",
            ["Monitor:OwnerDesk:Strategies:0:EffectiveFromUtc"] = "2026-12-12"
        }).WithWebHostBuilder(builder => builder.ConfigureServices(s => s.AddSingleton<IOwnerStreamSource>(feed)));

    private static async Task SignIn(WebSocket ws, string token, CancellationToken ct)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new { type = "auth", token });
        await ws.SendAsync(bytes.AsMemory(0, 4), WebSocketMessageType.Text, false, ct);
        await ws.SendAsync(bytes.AsMemory(4), WebSocketMessageType.Text, true, ct);
    }

    private static async Task<JsonElement> Read(WebSocket ws, CancellationToken ct)
    {
        var bytes = new byte[16384];
        var r = await ws.ReceiveAsync(new ArraySegment<byte>(bytes), ct);
        Assert.Equal(WebSocketMessageType.Text, r.MessageType);
        Assert.True(r.EndOfMessage);
        return JsonSerializer.Deserialize<JsonElement>(bytes.AsSpan(0, r.Count));
    }

    [Fact]
    public async Task InitialFrameAndEventUpdatesAreCompleteAndCoalesced()
    {
        using var issuer = new TestJwtIssuer();
        var feed = new Feed();
        using var factory = Host(issuer, feed);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var ct = stop.Token;
        var client = factory.Server.CreateWebSocketClient();
        client.ConfigureRequest = r => r.Headers["Origin"] = "https://owner.test";
        using var ws = await client.ConnectAsync(new Uri(Route), ct);
        await SignIn(ws, issuer.CreateToken("owner"), ct);
        var first = await Read(ws, ct);
        Assert.Equal(1, first.GetProperty("seq").GetInt64());
        Assert.Equal("owner", first.GetProperty("portfolio").GetProperty("userId").GetString());
        Assert.Equal(ulong.MaxValue.ToString(), first.GetProperty("portfolio").GetProperty("strategies")[0]
            .GetProperty("positions")[0].GetProperty("positionTicket").GetString());
        for (int i = 1; i <= 50; i++) { feed.Bid = 100 + i; feed.Publish(false); }
        var next = await Read(ws, ct);
        Assert.Equal(2, next.GetProperty("seq").GetInt64());
        Assert.Equal(150, next.GetProperty("quotes")[0].GetProperty("bid").GetDouble());
        Assert.Equal(1, feed.Reads);
        feed.Flat = true;
        feed.Publish(true);
        var flat = await Read(ws, ct);
        Assert.Equal(0, flat.GetProperty("portfolio").GetProperty("strategies")[0].GetProperty("positions").GetArrayLength());
        Assert.Equal(2, feed.Reads);
        await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);
    }

    [Theory]
    [InlineData("invalid", 4401)]
    [InlineData("not-owner", 4403)]
    [InlineData("expired", 4401)]
    public async Task NoPrivateDataBeforeVerifiedOwner(string kind, int expected)
    {
        using var issuer = new TestJwtIssuer();
        var feed = new Feed();
        using var factory = Host(issuer, feed);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var ws = await factory.Server.CreateWebSocketClient().ConnectAsync(new Uri(Route), stop.Token);
        await SignIn(ws, kind switch
        {
            "not-owner" => issuer.CreateToken("other", appRole: "admin"),
            "expired" => issuer.CreateToken("owner", expOffsetSeconds: -1),
            _ => "invalid"
        }, stop.Token);
        var r = await ws.ReceiveAsync(new ArraySegment<byte>(new byte[128]), stop.Token);
        Assert.Equal(WebSocketMessageType.Close, r.MessageType);
        Assert.Equal(expected, (int)r.CloseStatus!);
        Assert.Equal(0, feed.Reads);
    }

    [Fact]
    public async Task SubscriptionAloneCannotIssueTradeInstructions()
    {
        using var issuer = new TestJwtIssuer();
        var feed = new Feed();
        using var factory = Host(issuer, feed);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var ct = stop.Token;
        using var ws = await factory.Server.CreateWebSocketClient().ConnectAsync(new Uri(Route), ct);
        await SignIn(ws, issuer.CreateToken("owner"), ct);
        Assert.False((await Read(ws, ct)).GetProperty("closeEnabled").GetBoolean());
        var id = Guid.NewGuid().ToString("D");
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new
        {
            type = "close", requestId = id, magic = 123, bindingId = new string('A', 64),
            positionTicket = "1", side = "LONG", lots = 0.1, issuedUtc = DateTimeOffset.UtcNow
        });
        await ws.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, ct);
        var result = await Read(ws, ct);
        Assert.Equal("execution", result.GetProperty("type").GetString());
        Assert.Equal(id, result.GetProperty("requestId").GetString());
        Assert.Equal("REJECTED", result.GetProperty("status").GetString());
    }

    [Fact]
    public async Task OriginQueryAndInsecureTransportAreRejectedBeforeUpgrade()
    {
        using var issuer = new TestJwtIssuer();
        var feed = new Feed();
        using var factory = Host(issuer, feed);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var client = factory.Server.CreateWebSocketClient();
        await Assert.ThrowsAsync<InvalidOperationException>(() => client.ConnectAsync(new Uri(Route + "?access_token=denied"), stop.Token));
        await Assert.ThrowsAsync<InvalidOperationException>(() => client.ConnectAsync(new Uri(Route.Replace("wss:", "ws:")), stop.Token));
        client.ConfigureRequest = r => r.Headers["Origin"] = "https://other.test";
        await Assert.ThrowsAsync<InvalidOperationException>(() => client.ConnectAsync(new Uri(Route), stop.Token));
        Assert.Equal(0, feed.Reads);
    }
}
