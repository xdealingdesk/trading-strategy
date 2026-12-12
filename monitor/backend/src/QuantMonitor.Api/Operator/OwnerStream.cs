using System.Net.WebSockets;
using System.Text.Json;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Security;
using QuantMonitor.Api.Storage;

namespace QuantMonitor.Api.Operator;

internal interface IOwnerStreamSource
{
    Task Changed { get; }
    object Revision { get; }
    IReadOnlyList<OwnerQuote> Quotes(DateTimeOffset now);
    Task<object> ReadAsync(string userId, DateTimeOffset now, CancellationToken cancellation);
}

internal sealed class OwnerStreamSource(OwnerDeskReader reader, LiveMt5ManagerDataSource manager,
    SnapshotRepository db, IOptions<MonitorOptions> settings) : IOwnerStreamSource
{
    public Task Changed => manager.OwnerStreamChanged;
    public object Revision => manager.OwnerBooks;
    public IReadOnlyList<OwnerQuote> Quotes(DateTimeOffset now) => manager.ReadOwnerQuotes(now);

    public async Task<object> ReadAsync(string userId, DateTimeOffset now, CancellationToken cancellation)
    {
        var reviews = await db.ReadOwnerReviewsAsync(userId, cancellation);
        var reading = await reader.ReadAsync(now, cancellation, reviews);
        return OwnerPortfolio.Aggregate(reading.Rows, settings.Value.OwnerDesk.Currency, now, reading.Drawdown);
    }
}

// One writer, one outstanding receive, no historical tick queue. A slow client
// gets the latest complete state or is disconnected. No state crosses identities.
internal sealed class OwnerStream(IOwnerStreamSource source, OwnerExecution execution, IOptionsMonitor<MonitorOptions> options,
    SupabaseJwtVerifier verifier, IHostEnvironment env, TimeProvider clock, ILogger<OwnerStream> log)
{
    private readonly SemaphoreSlim _handshakes = new(12, 12);
    private readonly SemaphoreSlim _sessions = new(16, 16);
    private const int MaxPayload = 8192;
    private static readonly TimeSpan Heartbeat = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan Batch = TimeSpan.FromMilliseconds(100);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static readonly JsonSerializerOptions OrderJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.Strict
    };
    private sealed record Auth(string Type, string Token);

    internal static bool AllowOrigin(HttpRequest request, MonitorOptions monitor, bool development)
    {
        if (!request.Headers.TryGetValue("Origin", out var origin)) return true; // native clients still require an owner JWT
        return origin.Count == 1 && MonitorStartupValidator.ResolveAllowedOrigins(monitor, development)
            .Contains(origin[0], StringComparer.OrdinalIgnoreCase);
    }

    public async Task ServeAsync(HttpContext http)
    {
        var opt = options.CurrentValue;
        http.Response.Headers.CacheControl = "private, no-store";
        if (!http.WebSockets.IsWebSocketRequest || http.Request.QueryString.HasValue)
        {
            http.Response.StatusCode = 400;
            return;
        }
        if ((!env.IsDevelopment() && !http.Request.IsHttps) || !AllowOrigin(http.Request, opt, env.IsDevelopment())
            || !opt.OwnerDesk.Enabled || !opt.Auth.RequireSupabaseAuth)
        {
            http.Response.StatusCode = 403;
            return;
        }
        if (!_handshakes.Wait(0)) { http.Response.StatusCode = 429; return; }
        bool authenticating = true;
        bool subscribed = false;
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted,
            http.RequestServices.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping);
        var ct = lifetime.Token;
        try
        {
            using var ws = await http.WebSockets.AcceptWebSocketAsync();
            var principal = await AuthenticateAsync(ws, ct);
            _handshakes.Release();
            authenticating = false;
            if (principal == null || Expired(principal))
            {
                await EndAsync(ws, 4401, "Sign in required");
                return;
            }
            if (!Authorized(principal))
            {
                await EndAsync(ws, 4403, "Owner required");
                return;
            }
            subscribed = _sessions.Wait(0);
            if (!subscribed) { await EndAsync(ws, 1013, "Busy"); return; }
            await PumpAsync(ws, principal, ct);
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException) { }
        catch (IOException) { }
        catch (Exception error)
        {
            log.LogWarning("Owner websocket stopped ({Failure}).", error.GetType().Name);
        }
        finally
        {
            lifetime.Cancel();
            if (authenticating) _handshakes.Release();
            if (subscribed) _sessions.Release();
        }
    }

    private bool Expired(SupabasePrincipal principal) =>
        principal.ExpiresAtUnix <= clock.GetUtcNow().ToUnixTimeSeconds();

    private bool Authorized(SupabasePrincipal principal)
    {
        var current = options.CurrentValue;
        return current.OwnerDesk.Enabled && current.Auth.RequireSupabaseAuth
            && TradingXAuthHandler.IsAdministrator(current, principal);
    }

    private async Task<SupabasePrincipal?> AuthenticateAsync(WebSocket ws, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(6));
        try
        {
            var buffer = new byte[MaxPayload];
            int offset = 0;
            while (offset < buffer.Length)
            {
                var frame = await ws.ReceiveAsync(buffer.AsMemory(offset), timeout.Token);
                if (frame.MessageType != WebSocketMessageType.Text) break;
                offset += frame.Count;
                if (!frame.EndOfMessage) continue;
                var auth = JsonSerializer.Deserialize<Auth>(buffer.AsSpan(0, offset), Json);
                if (auth?.Type != "auth" || string.IsNullOrWhiteSpace(auth.Token)) break;
                var (valid, principal, _) = await verifier.ValidateAsync(auth.Token, timeout.Token);
                return valid ? principal : null;
            }
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or FormatException or ArgumentException) { }
        return null;
    }

    private static async Task EndAsync(WebSocket socket, int status, string reason)
    {
        if (socket.State is not (WebSocketState.Open or WebSocketState.CloseReceived)) return;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
        await socket.CloseOutputAsync((WebSocketCloseStatus)status, reason, timeout.Token);
    }

    internal static OwnerOrder? ParseCommand(ReadOnlyMemory<byte> bytes)
    {
        try
        {
            using var document = JsonDocument.Parse(bytes);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("type", out var type)
                || type.ValueKind != JsonValueKind.String) return null;
            var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (!root.EnumerateObject().All(p => keys.Add(p.Name))) return null;
            OwnerOrder? request = type.GetString() switch
            {
                "close" => root.Deserialize<TicketClose>(OrderJson),
                "open" => root.Deserialize<MarketOpen>(OrderJson),
                _ => null
            };
            return request is not null && Guid.TryParseExact(request.RequestId, "D", out _) ? request : null;
        }
        catch (JsonException) { return null; }
    }

    private static async Task<OwnerOrder?> ReceiveCommandAsync(WebSocket socket, CancellationToken ct)
    {
        var bytes = new byte[MaxPayload];
        var count = 0;
        while (count < bytes.Length)
        {
            var part = await socket.ReceiveAsync(bytes.AsMemory(count), ct);
            if (part.MessageType != WebSocketMessageType.Text) return null;
            count += part.Count;
            if (!part.EndOfMessage) continue;
            return ParseCommand(bytes.AsMemory(0, count));
        }
        return null;
    }

    private static async Task SendAsync(WebSocket socket, object payload, CancellationToken ct)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload, Json);
        using var send = CancellationTokenSource.CreateLinkedTokenSource(ct);
        send.CancelAfter(TimeSpan.FromSeconds(4));
        await socket.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, send.Token);
    }

    internal async Task PumpAsync(WebSocket socket, SupabasePrincipal owner, CancellationToken ct)
    {
        long seq = 0;
        object? last = null, portfolio = null;
        var readAt = DateTimeOffset.MinValue;
        var receive = ReceiveCommandAsync(socket, ct);
        Task<ExecutionReply>? follow = null;
        var lastCommand = DateTimeOffset.MinValue;
        while (!ct.IsCancellationRequested && socket.State == WebSocketState.Open)
        {
            if (Expired(owner)) { await EndAsync(socket, 4401, "Renew session"); return; }
            if (!Authorized(owner)) { await EndAsync(socket, 4403, "Owner required"); return; }
            if (follow is { IsCompleted: true })
            {
                await SendAsync(socket, await follow, ct);
                follow = null;
            }
            if (receive.IsCompleted)
            {
                var msg = await receive;
                if (socket.State != WebSocketState.Open) break;
                if (seq == 0 || msg is null || follow is not null || clock.GetUtcNow() - lastCommand < Heartbeat)
                {
                    await EndAsync(socket, 1008, "Unsupported or excessive command");
                    return;
                }
                lastCommand = clock.GetUtcNow();
                var result = await execution.SubmitAsync(msg, owner.UserId, ct);
                await SendAsync(socket, result.Reply, ct);
                follow = result.Follow;
                receive = ReceiveCommandAsync(socket, ct);
            }
            var changed = source.Changed;
            var revision = source.Revision;
            var now = clock.GetUtcNow();
            if (portfolio == null || !ReferenceEquals(last, revision) || now - readAt >= Heartbeat)
            {
                portfolio = await source.ReadAsync(owner.UserId, now, ct);
                last = revision;
                readAt = now;
            }
            if (Expired(owner) || !Authorized(owner)) { await EndAsync(socket, 4401, "Renew session"); return; }
            now = clock.GetUtcNow();
            await SendAsync(socket, new
            {
                type = "snapshot", seq = ++seq, asOfUtc = now, portfolio, quotes = source.Quotes(now),
                closeEnabled = execution.Enabled, openEnabled = execution.OpenEnabled
            }, ct);
            // Only one wait per connection, even when the market is closed.
            var pulse = changed.WaitAsync(Heartbeat, ct);
            var trigger = follow is null ? await Task.WhenAny(pulse, receive) : await Task.WhenAny(pulse, receive, follow);
            if (trigger == pulse)
            {
                try { await pulse; }
                catch (TimeoutException) { }
            }
            if (!receive.IsCompleted && changed.IsCompleted)
                await Task.Delay(Batch, ct);
        }
        await EndAsync(socket, 1000, "Session ended");
    }
}
