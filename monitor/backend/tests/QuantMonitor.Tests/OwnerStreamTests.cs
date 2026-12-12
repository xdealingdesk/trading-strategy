using System.Net.WebSockets;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Operator;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class OwnerStreamTests
{
    private const string Route = "wss://localhost/api/operator/stream";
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
