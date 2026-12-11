using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Hubs;
using QuantMonitor.Api.Security;
using QuantMonitor.Api.Services;
using QuantMonitor.Api.Storage;

// Dedicated isolated Windows Service mode for running live S1/S2 strategies completely decoupled from API
if (args.Contains("--strategy-runner-service", StringComparer.OrdinalIgnoreCase))
{
    var runnerBuilder = Host.CreateApplicationBuilder(args);
    runnerBuilder.Services.AddWindowsService(opts => opts.ServiceName = "TradingXStrategyRunner");
    runnerBuilder.Services.AddHostedService<StrategyRunnerServiceHost>();
    await runnerBuilder.Build().RunAsync();
    return;
}

var builder = WebApplication.CreateBuilder(args);

// Support running natively as a Windows Service on AWS London Windows Server 2025
builder.Host.UseWindowsService(opts => opts.ServiceName = "QuantMonitorApi");

// Load optional gitignored local override file for production Manager credentials
builder.Configuration.AddJsonFile("appsettings.Local.json", optional: true, reloadOnChange: true);

builder.Services.Configure<MonitorOptions>(builder.Configuration.GetSection(MonitorOptions.SectionName));
var monitorOptions = builder.Configuration.GetSection(MonitorOptions.SectionName).Get<MonitorOptions>() ?? new MonitorOptions();

builder.Services.ConfigureHttpJsonOptions(o =>
{
    o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
});

builder.Services.AddSignalR().AddJsonProtocol(o =>
{
    o.PayloadSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
});

builder.Services.AddSingleton<SnapshotRepository>();
builder.Services.AddSingleton<PaperTradingArenaService>();
builder.Services.AddSingleton<Mt5AccountPoolStore>();
builder.Services.AddSingleton<SupabaseJwtVerifier>();

// Bind strictly read-only DataSource lazily from resolved Monitor:Mode ("RealMt5" | "Live" | "Demo")
builder.Services.AddSingleton<RealMt5BridgeDataSource>();
builder.Services.AddSingleton<LiveMt5ManagerDataSource>();
builder.Services.AddSingleton<DemoSimulationDataSource>();
builder.Services.AddSingleton<IMt5MonitorDataSource>(sp =>
{
    var mode = sp.GetRequiredService<IOptions<MonitorOptions>>().Value.Mode;
    if (string.Equals(mode, "RealMt5", StringComparison.OrdinalIgnoreCase))
        return sp.GetRequiredService<RealMt5BridgeDataSource>();
    if (string.Equals(mode, "Live", StringComparison.OrdinalIgnoreCase))
        return sp.GetRequiredService<LiveMt5ManagerDataSource>();
    return sp.GetRequiredService<DemoSimulationDataSource>();
});

builder.Services.AddHostedService<LiveBroadcastService>();
builder.Services.AddHostedService<LiveQuoteBridgeService>();
builder.Services.AddHostedService<RealMt5PollerHostedService>();

builder.Services.AddCors(options =>
{
    options.AddPolicy("QuantMonitorCors", policy =>
    {
        var allowed = monitorOptions.Cors.AllowedOrigins ?? [];
        var allowNetlify = monitorOptions.Cors.AllowNetlifyPreviewSubdomains;

        policy.SetIsOriginAllowed(origin =>
        {
            if (string.IsNullOrWhiteSpace(origin)) return false;
            if (allowed.Any(o => string.Equals(o.TrimEnd('/'), origin.TrimEnd('/'), StringComparison.OrdinalIgnoreCase)))
                return true;

            if (allowNetlify && Uri.TryCreate(origin, UriKind.Absolute, out var uri))
            {
                return uri.Scheme == Uri.UriSchemeHttps && uri.Host.EndsWith(".netlify.app", StringComparison.OrdinalIgnoreCase);
            }

            return false;
        })
        .AllowAnyHeader()
        .AllowAnyMethod()
        .AllowCredentials();
    });
});

var app = builder.Build();

app.UseCors("QuantMonitorCors");

// Optional constant-time API-Key or Supabase ES256 JWKS JWT guard for production deployments
app.Use(async (context, next) =>
{
    var opts = context.RequestServices.GetRequiredService<IOptions<MonitorOptions>>().Value;
    var path = context.Request.Path;
    var method = context.Request.Method;

    if (HttpMethods.IsOptions(method)
        || path.StartsWithSegments("/api/health", StringComparison.OrdinalIgnoreCase)
        || path.StartsWithSegments("/api/auth/config", StringComparison.OrdinalIgnoreCase))
    {
        await next();
        return;
    }

    var requireApiKey = opts.Auth.RequireApiKey && !string.IsNullOrWhiteSpace(opts.Auth.ApiKey);
    var requireSupabase = opts.Auth.RequireSupabaseAuth && !string.IsNullOrWhiteSpace(opts.Auth.SupabaseProjectUrl);

    if (!requireApiKey && !requireSupabase)
    {
        context.Items["IsAuthorizedMonitor"] = true;
        await next();
        return;
    }

    var provided = string.Empty;
    if (context.Request.Headers.TryGetValue("Authorization", out var authHeader))
    {
        var raw = authHeader.ToString();
        if (raw.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            provided = raw["Bearer ".Length..].Trim();
        }
    }

    if (string.IsNullOrEmpty(provided) && context.Request.Headers.TryGetValue("X-API-Key", out var apiKeyHeader))
    {
        provided = apiKeyHeader.ToString().Trim();
    }

    // SignalR WebSockets pass token via ?access_token=...
    if (string.IsNullOrEmpty(provided) && context.Request.Query.TryGetValue("access_token", out var qToken))
    {
        provided = qToken.ToString().Trim();
    }

    // 1. Check static API Key (if configured)
    var authorized = false;
    if (requireApiKey)
    {
        var expectedBytes = Encoding.UTF8.GetBytes(opts.Auth.ApiKey);
        var providedBytes = Encoding.UTF8.GetBytes(provided);
        authorized = expectedBytes.Length == providedBytes.Length
                     && CryptographicOperations.FixedTimeEquals(expectedBytes, providedBytes);
    }

    // 2. Check Supabase ES256/RS256 JWKS JWT (if configured)
    if (!authorized && requireSupabase && !string.IsNullOrWhiteSpace(provided))
    {
        var verifier = context.RequestServices.GetRequiredService<SupabaseJwtVerifier>();
        var (valid, principal, _) = await verifier.ValidateAsync(provided, context.RequestAborted);
        if (valid && principal is not null)
        {
            authorized = true;
            context.Items["SupabasePrincipal"] = principal;
        }
    }

    if (authorized)
    {
        context.Items["IsAuthorizedMonitor"] = true;
        await next();
        return;
    }

    // Allow public read-only market quotes on homepage (OKX-style public market discovery)
    // while keeping ALL private MT5 strategies, accounts, paper orders & mutations strictly 401.
    var isPublicHomepageMarketEndpoint =
        path.StartsWithSegments("/hub/strategies", StringComparison.OrdinalIgnoreCase)
        || (HttpMethods.IsGet(method) && (
            path.StartsWithSegments("/api/arena/markets", StringComparison.OrdinalIgnoreCase)
            || path.StartsWithSegments("/api/arena/trenches", StringComparison.OrdinalIgnoreCase)
            || path.StartsWithSegments("/api/arena/terminal", StringComparison.OrdinalIgnoreCase)
            || path.StartsWithSegments("/api/arena/traders", StringComparison.OrdinalIgnoreCase)
            || path.StartsWithSegments("/api/arena/callouts", StringComparison.OrdinalIgnoreCase)
            || path.StartsWithSegments("/api/arena/flash", StringComparison.OrdinalIgnoreCase)
            || path.StartsWithSegments("/api/arena/replay", StringComparison.OrdinalIgnoreCase)));

    if (isPublicHomepageMarketEndpoint)
    {
        context.Items["IsAuthorizedMonitor"] = false;
        await next();
        return;
    }

    context.Response.StatusCode = StatusCodes.Status401Unauthorized;
    await context.Response.WriteAsJsonAsync(new { error = "Unauthorized. Please sign in." });
});

// ================= REST API ENDPOINTS =================

app.MapGet("/api/auth/config", (IOptions<MonitorOptions> opts) => Results.Ok(new
{
    requireAuth = opts.Value.Auth.RequireSupabaseAuth
}));

app.MapGet("/api/health", async (IMt5MonitorDataSource ds, CancellationToken ct) =>
    Results.Ok(await ds.GetHealthAsync(ct)));

app.MapGet("/api/portfolio/overview", async (IMt5MonitorDataSource ds, CancellationToken ct) =>
    Results.Ok(await ds.GetPortfolioOverviewAsync(ct)));

app.MapGet("/api/strategies", async (
    IMt5MonitorDataSource ds,
    string? search,
    string? tag,
    string? symbol,
    string? sortBy,
    bool desc = true,
    CancellationToken ct = default) =>
{
    var list = await ds.GetStrategiesAsync(ct);
    IEnumerable<QuantMonitor.Api.Models.StrategySummaryDto> q = list;

    if (!string.IsNullOrWhiteSpace(search))
    {
        q = q.Where(s =>
            s.Name.Contains(search, StringComparison.OrdinalIgnoreCase)
            || s.StrategyId.Contains(search, StringComparison.OrdinalIgnoreCase)
            || s.PrimarySymbol.Contains(search, StringComparison.OrdinalIgnoreCase)
            || s.MagicNumber.ToString().Contains(search, StringComparison.OrdinalIgnoreCase)
            || s.AccountLogin.ToString().Contains(search, StringComparison.OrdinalIgnoreCase));
    }

    if (!string.IsNullOrWhiteSpace(tag) && !string.Equals(tag, "ALL", StringComparison.OrdinalIgnoreCase))
    {
        q = q.Where(s => string.Equals(s.Tag, tag, StringComparison.OrdinalIgnoreCase));
    }

    if (!string.IsNullOrWhiteSpace(symbol) && !string.Equals(symbol, "ALL", StringComparison.OrdinalIgnoreCase))
    {
        q = q.Where(s => string.Equals(s.PrimarySymbol, symbol, StringComparison.OrdinalIgnoreCase));
    }

    q = (sortBy ?? "returnPct").ToLowerInvariant() switch
    {
        "todaypnl" => desc ? q.OrderByDescending(s => s.TodayPnl) : q.OrderBy(s => s.TodayPnl),
        "netprofit" => desc ? q.OrderByDescending(s => s.NetProfit) : q.OrderBy(s => s.NetProfit),
        "winrate" => desc ? q.OrderByDescending(s => s.WinRatePct) : q.OrderBy(s => s.WinRatePct),
        "profitfactor" => desc ? q.OrderByDescending(s => s.ProfitFactor) : q.OrderBy(s => s.ProfitFactor),
        "sharpe" => desc ? q.OrderByDescending(s => s.SharpeRatio) : q.OrderBy(s => s.SharpeRatio),
        "maxdd" => desc ? q.OrderByDescending(s => s.MaxDrawdownPct) : q.OrderBy(s => s.MaxDrawdownPct),
        "trades" => desc ? q.OrderByDescending(s => s.TotalTrades) : q.OrderBy(s => s.TotalTrades),
        "equity" => desc ? q.OrderByDescending(s => s.Equity) : q.OrderBy(s => s.Equity),
        _ => desc ? q.OrderByDescending(s => s.ReturnPct) : q.OrderBy(s => s.ReturnPct)
    };

    return Results.Ok(q.ToList());
});

app.MapGet("/api/strategies/{id}", async (string id, IMt5MonitorDataSource ds, CancellationToken ct) =>
{
    var detail = await ds.GetStrategyDetailAsync(id, ct);
    return detail is null ? Results.NotFound(new { error = $"Strategy '{id}' not found." }) : Results.Ok(detail);
});

app.MapGet("/api/strategies/{id}/deals", async (string id, int? limit, IMt5MonitorDataSource ds, CancellationToken ct) =>
    Results.Ok(await ds.GetDealsAsync(id, limit ?? 500, ct)));

app.MapGet("/api/strategies/{id}/trades", async (string id, int? limit, IMt5MonitorDataSource ds, CancellationToken ct) =>
    Results.Ok(await ds.GetTradesAsync(id, limit ?? 500, ct)));

app.MapGet("/api/strategies/{id}/candles", async (
    string id,
    string? symbol,
    string? tf,
    int? bars,
    IMt5MonitorDataSource ds,
    CancellationToken ct) =>
{
    var res = await ds.GetCandlesAsync(id, symbol, tf ?? "M30", bars ?? 320, ct);
    return res is null ? Results.NotFound(new { error = $"Strategy '{id}' not found." }) : Results.Ok(res);
});

app.MapGet("/api/portfolio/compare", async (string? ids, IMt5MonitorDataSource ds, CancellationToken ct) =>
{
    var idList = string.IsNullOrWhiteSpace(ids)
        ? Array.Empty<string>()
        : ids.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    return Results.Ok(await ds.CompareStrategiesAsync(idList, ct));
});

// ================= REAL MT5 STRATEGY POOL MANAGEMENT (READ-ONLY INVESTOR LOGINS) =================
app.MapGet("/api/mt5/pool", async (IMt5MonitorDataSource ds, Mt5AccountPoolStore poolStore, CancellationToken ct) =>
{
    if (ds is LiveMt5ManagerDataSource liveDs)
    {
        return Results.Ok(await liveDs.GetPoolAccountsAsync(ct));
    }

    if (ds is RealMt5BridgeDataSource realDs)
    {
        return Results.Ok(await realDs.GetPoolAccountsAsync(ct));
    }

    var raw = await poolStore.LoadRawAsync(ct);
    var publicList = raw.Select(a => new QuantMonitor.Api.Models.Mt5PoolAccountDto(
        Login: a.Login,
        Name: a.Name,
        Group: a.Group,
        Server: a.Server,
        Timeframe: a.Timeframe,
        Tag: a.Tag,
        Connected: false,
        TradeMode: "INACTIVE",
        Leverage: 0,
        Balance: 0,
        Equity: 0,
        DealsCount: 0,
        OpenPositionsCount: 0,
        Error: null)).ToList();
    return Results.Ok(publicList);
});

app.MapPost("/api/mt5/pool", async (
    QuantMonitor.Api.Models.AddMt5PoolAccountRequest req,
    Mt5AccountPoolStore poolStore,
    CancellationToken ct) =>
{
    var (ok, err, acct) = await poolStore.UpsertAccountAsync(req, ct);
    return ok ? Results.Ok(acct) : Results.BadRequest(new { error = err });
});

app.MapDelete("/api/mt5/pool/{login:long}", async (
    long login,
    Mt5AccountPoolStore poolStore,
    CancellationToken ct) =>
{
    if (login <= 0) return Results.BadRequest(new { error = "Invalid MT5 login." });
    var removed = await poolStore.RemoveAccountAsync((ulong)login, ct);
    return removed ? Results.Ok(new { removed = login }) : Results.NotFound(new { error = $"MT5 login {login} not found in pool." });
});

// ================= GMGN-STYLE CFD PAPER TRADING & ARENA ENDPOINTS =================

app.MapGet("/api/arena/markets", (string? category, PaperTradingArenaService arena) =>
    Results.Ok(arena.GetMarkets(category)));

app.MapGet("/api/arena/trenches", (string? category, PaperTradingArenaService arena) =>
    Results.Ok(arena.GetTrenches(category)));

app.MapGet("/api/arena/terminal/{symbol}", (string symbol, string? tf, int? bars, PaperTradingArenaService arena) =>
{
    var term = arena.GetBattleTerminal(symbol, tf ?? "M15", bars ?? 260);
    return term is null ? Results.NotFound(new { error = $"Unknown symbol '{symbol}'." }) : Results.Ok(term);
});

app.MapGet("/api/arena/traders", (PaperTradingArenaService arena) =>
    Results.Ok(arena.GetSmartTraders()));

app.MapGet("/api/arena/callouts", (string? symbol, int? limit, PaperTradingArenaService arena) =>
    Results.Ok(arena.GetCallouts(symbol, limit ?? 50)));

app.MapPost("/api/arena/callouts", (QuantMonitor.Api.Models.CreateCalloutRequest req, PaperTradingArenaService arena) =>
    Results.Ok(arena.CreateCallout(req)));

app.MapGet("/api/arena/copy-tasks", (PaperTradingArenaService arena) =>
    Results.Ok(arena.GetCopyTasks()));

app.MapPost("/api/arena/copy-tasks", (QuantMonitor.Api.Models.CreateCopyTaskRequest req, PaperTradingArenaService arena) =>
{
    var (ok, err, task) = arena.CreateCopyTask(req);
    return ok ? Results.Ok(task) : Results.BadRequest(new { error = err });
});

app.MapPost("/api/arena/copy-tasks/{taskId}/toggle", (string taskId, bool active, PaperTradingArenaService arena) =>
    arena.ToggleCopyTask(taskId, active) ? Results.Ok(new { taskId, active }) : Results.NotFound(new { error = "Copy task not found." }));

app.MapDelete("/api/arena/copy-tasks/{taskId}", (string taskId, PaperTradingArenaService arena) =>
    arena.DeleteCopyTask(taskId) ? Results.Ok(new { deleted = taskId }) : Results.NotFound(new { error = "Copy task not found." }));

app.MapGet("/api/paper/account", (PaperTradingArenaService arena) =>
    Results.Ok(arena.GetPaperAccount()));

app.MapPost("/api/paper/account/mode", (QuantMonitor.Api.Models.SwitchAccountModeRequest req, PaperTradingArenaService arena) =>
    Results.Ok(arena.SwitchAccountMode(req)));

app.MapGet("/api/paper/positions", (PaperTradingArenaService arena) =>
    Results.Ok(arena.GetOpenPositions()));

app.MapGet("/api/paper/trades", (int? limit, PaperTradingArenaService arena) =>
    Results.Ok(arena.GetClosedTrades(limit ?? 200)));

app.MapPost("/api/paper/orders", (QuantMonitor.Api.Models.PlacePaperOrderRequest req, PaperTradingArenaService arena) =>
{
    var (ok, err, pos, acct) = arena.PlacePaperOrder(req);
    return ok ? Results.Ok(new { position = pos, account = acct }) : Results.BadRequest(new { error = err, account = acct });
});

app.MapPost("/api/paper/positions/{positionId}/close", (string positionId, QuantMonitor.Api.Models.ClosePaperPositionRequest req, PaperTradingArenaService arena) =>
{
    var (ok, err, closed, acct) = arena.ClosePaperPosition(positionId, req);
    return ok ? Results.Ok(new { closedTrade = closed, account = acct }) : Results.BadRequest(new { error = err, account = acct });
});

app.MapPost("/api/paper/positions/{positionId}/modify", (string positionId, QuantMonitor.Api.Models.ModifyPaperPositionRequest req, PaperTradingArenaService arena) =>
{
    var (ok, err, pos) = arena.ModifyPaperPosition(positionId, req);
    return ok ? Results.Ok(pos) : Results.NotFound(new { error = err });
});

// ================= PHASE 3: 5M FLASH PREDICT & WEEKEND BAR REPLAY =================

app.MapGet("/api/arena/flash", (string? symbol, PaperTradingArenaService arena) =>
    Results.Ok(arena.GetFlashState(symbol ?? "XAUUSD")));

app.MapPost("/api/arena/flash/bet", (QuantMonitor.Api.Models.PlaceFlashBetRequest req, PaperTradingArenaService arena) =>
{
    var (ok, err, bet, state) = arena.PlaceFlashBet(req);
    return ok ? Results.Ok(new { bet, state }) : Results.BadRequest(new { error = err, state });
});

app.MapGet("/api/arena/replay/{symbol}", (string symbol, string? tf, int? bars, PaperTradingArenaService arena) =>
{
    var dataset = arena.GetBarReplayDataset(symbol, tf ?? "M15", bars ?? 420);
    return dataset is null ? Results.NotFound(new { error = $"Unknown symbol '{symbol}'." }) : Results.Ok(dataset);
});

// ================= SIGNALR REAL-TIME HUB =================
app.MapHub<StrategyMonitorHub>("/hub/strategies");

app.Run();

public partial class Program;
