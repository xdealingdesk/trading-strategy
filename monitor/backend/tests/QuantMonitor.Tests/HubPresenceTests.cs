using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using QuantMonitor.Api.Arena;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>
/// The hub's presence contract, driven over the SignalR JSON protocol exactly as the web client sends it
/// (useLiveHub.ts: invoke('WatchSymbol', symbol) / invoke('UnwatchSymbol', symbol)).
/// </summary>
public sealed class HubPresenceTests
{
    private const char RecordSeparator = '\u001e';

    private sealed class HubSocket(WebSocket socket) : IAsyncDisposable
    {
        private readonly StringBuilder _pending = new();
        private int _nextId;

        public static async Task<HubSocket> ConnectAsync(Microsoft.AspNetCore.TestHost.TestServer server)
        {
            var socket = await server.CreateWebSocketClient().ConnectAsync(new Uri("ws://localhost/hub/strategies"), CancellationToken.None);
            var hub = new HubSocket(socket);
            await hub.SendAsync("{\"protocol\":\"json\",\"version\":1}");
            using var handshake = await hub.ReceiveAsync();
            Assert.False(handshake.RootElement.TryGetProperty("error", out _), handshake.RootElement.ToString());
            return hub;
        }

        /// <summary>Invokes a hub method and returns the server's error text (null = the call was accepted).</summary>
        public async Task<string?> InvokeAsync(string target, params object?[] args)
        {
            var id = (++_nextId).ToString();
            await SendAsync(JsonSerializer.Serialize(new { type = 1, invocationId = id, target, arguments = args }));
            while (true)
            {
                using var message = await ReceiveAsync();
                var root = message.RootElement;
                if (root.TryGetProperty("type", out var type) && type.GetInt32() == 3
                    && root.TryGetProperty("invocationId", out var inv) && inv.GetString() == id)
                {
                    return root.TryGetProperty("error", out var error) ? error.GetString() : null;
                }
                // Anything else (PortfolioSnapshot / ArenaTick pushes, pings) is not ours.
            }
        }

        private Task SendAsync(string json) =>
            socket.SendAsync(Encoding.UTF8.GetBytes(json + RecordSeparator), WebSocketMessageType.Text, true, CancellationToken.None);

        private async Task<JsonDocument> ReceiveAsync()
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var buffer = new byte[16 * 1024];
            while (true)
            {
                var text = _pending.ToString();
                var end = text.IndexOf(RecordSeparator);
                if (end >= 0)
                {
                    _pending.Remove(0, end + 1);
                    return JsonDocument.Parse(text[..end]);
                }

                var result = await socket.ReceiveAsync(buffer, timeout.Token);
                if (result.MessageType == WebSocketMessageType.Close) throw new InvalidOperationException("hub closed the connection");
                _pending.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));
            }
        }

        public async ValueTask DisposeAsync()
        {
            if (socket.State == WebSocketState.Open)
            {
                await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, CancellationToken.None);
            }

            socket.Dispose();
        }
    }

    private static async Task Eventually(Func<bool> condition)
    {
        for (var i = 0; i < 100 && !condition(); i++) await Task.Delay(50);
        Assert.True(condition());
    }

    [Fact]
    public async Task UnwatchSymbol_releases_that_symbol_only_and_a_closed_connection_releases_all()
    {
        using var factory = TestApp.Create(); // Development without auth: the in-memory caller is "dev-local"
        _ = factory.CreateClient();
        var presence = factory.Services.GetRequiredService<PresenceTracker>();

        var hub = await HubSocket.ConnectAsync(factory.Server);
        await using (hub)
        {
            Assert.Null(await hub.InvokeAsync("WatchSymbol", "XAUUSD"));
            Assert.Null(await hub.InvokeAsync("WatchSymbol", "EURUSD"));        // a second terminal pane
            Assert.Equal(1, presence.Viewers("XAUUSD"));
            Assert.Equal(1, presence.Viewers("EURUSD"));

            // Before the fix the hub method took no argument: this call was rejected and the count never dropped.
            Assert.Null(await hub.InvokeAsync("UnwatchSymbol", "xauusd"));
            Assert.Equal(0, presence.Viewers("XAUUSD"));
            Assert.Equal(1, presence.Viewers("EURUSD"));

            Assert.Null(await hub.InvokeAsync("UnwatchSymbol", "NOT-LISTED"));  // harmless
            Assert.Equal(1, presence.Viewers("EURUSD"));
        }

        await Eventually(() => presence.Viewers("EURUSD") == 0);                // closing releases everything
    }

    [Fact]
    public async Task UnwatchSymbol_without_a_symbol_clears_the_connection()
    {
        using var factory = TestApp.Create();
        _ = factory.CreateClient();
        var presence = factory.Services.GetRequiredService<PresenceTracker>();

        await using var hub = await HubSocket.ConnectAsync(factory.Server);
        Assert.Null(await hub.InvokeAsync("WatchSymbol", "XAUUSD"));
        Assert.Null(await hub.InvokeAsync("WatchSymbol", "GBPUSD"));
        Assert.Null(await hub.InvokeAsync("UnwatchSymbol", [null]));
        Assert.Equal(0, presence.Viewers("XAUUSD"));
        Assert.Equal(0, presence.Viewers("GBPUSD"));
    }

    [Fact]
    public void Two_connections_of_one_user_count_once_and_each_unwatch_is_per_connection()
    {
        var presence = new PresenceTracker(TimeProvider.System);
        presence.Watch("c1", "XAUUSD", "u:alice");
        presence.Watch("c2", "XAUUSD", "u:alice");
        presence.Watch("c3", "XAUUSD", "u:bob");
        Assert.Equal(2, presence.Viewers("XAUUSD"));

        presence.Unwatch("c1", "XAUUSD");
        Assert.Equal(2, presence.Viewers("XAUUSD"));                          // alice still watches on c2
        presence.UnwatchAll("c2");
        Assert.Equal(1, presence.Viewers("XAUUSD"));
    }
}
