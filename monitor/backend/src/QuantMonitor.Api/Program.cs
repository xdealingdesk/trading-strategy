using System.Security.Claims;
using System.Text.Json;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Endpoints;
using QuantMonitor.Api.Hubs;
using QuantMonitor.Api.Library;
using QuantMonitor.Api.Security;
using QuantMonitor.Api.Operator;
using QuantMonitor.Api.Services;
using QuantMonitor.Api.Storage;

// Strategies execute as native MQL5 EAs (TxCore) in the MT5 terminals; this service only reads (Manager API, EA
// telemetry files) and runs the paper arena. It starts no Python process.
// The retired Python runner service (TradingXStrategyRunner, started with --strategy-runner-service) must not start
// a second API host against the same databases if it is still registered: refuse to start.
if (args.Contains("--strategy-runner-service", StringComparer.OrdinalIgnoreCase))
{
    Console.Error.WriteLine(
        "--strategy-runner-service was removed: strategies run as MQL5 EAs (TxCore). Delete the TradingXStrategyRunner service.");
    Environment.ExitCode = 2;
    return;
}

var builder = WebApplication.CreateBuilder(args);

// Support running natively as a Windows Service on AWS London Windows Server 2025
builder.Host.UseWindowsService(opts => opts.ServiceName = "QuantMonitorApi");

// Load optional gitignored local override file for production Manager credentials
builder.Configuration.AddJsonFile("appsettings.Local.json", optional: true, reloadOnChange: true);

builder.Configuration.AddJsonFile("appsettings.Operator.json", optional: true, reloadOnChange: false);

builder.Services.Configure<MonitorOptions>(builder.Configuration.GetSection(MonitorOptions.SectionName));
builder.Services.Configure<ArenaOptions>(builder.Configuration.GetSection(ArenaOptions.SectionName));
builder.Services.Configure<StrategyLibraryOptions>(builder.Configuration.GetSection(StrategyLibraryOptions.SectionName));

builder.Services.ConfigureHttpJsonOptions(o =>
{
    o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
});

builder.Services.AddSignalR().AddJsonProtocol(o =>
{
    o.PayloadSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
});

builder.Services.AddSingleton<SnapshotRepository>();
builder.Services.AddSingleton<DrawdownWatermarks>();
builder.Services.AddSingleton(sp => new AccountClassifier(
    sp.GetRequiredService<IOptions<MonitorOptions>>(),
    sp.GetRequiredService<IOptions<StrategyLibraryOptions>>(),
    sp.GetRequiredService<IOptions<ArenaOptions>>()));
builder.Services.AddSingleton<Mt5AccountPoolStore>();
builder.Services.AddSingleton<SupabaseJwtVerifier>();
builder.Services.AddSingleton<StrategyVisibility>();
builder.Services.AddStrategyLibrary();   // before AddArenaServices: provides the trench signals and broker contracts
builder.Services.AddArenaServices(runPaperEngine: false);

// Strictly read-only data source selected by Monitor:Mode. An unknown mode never falls back to the simulator.
builder.Services.AddSingleton<RealMt5BridgeDataSource>();
builder.Services.AddSingleton<LiveMt5ManagerDataSource>();
builder.Services.AddSingleton<DemoSimulationDataSource>();
builder.Services.AddSingleton<IMt5MonitorDataSource>(sp =>
{
    var options = sp.GetRequiredService<IOptions<MonitorOptions>>().Value;
    if (options.IsRealMt5Mode) return sp.GetRequiredService<RealMt5BridgeDataSource>();
    if (options.IsLiveMode) return sp.GetRequiredService<LiveMt5ManagerDataSource>();
    if (options.IsDemoMode) return sp.GetRequiredService<DemoSimulationDataSource>();
    throw new InvalidOperationException(
        $"Monitor:Mode '{options.Mode}' is not a known mode. Use one of: Demo, Live, RealMt5.");
});

builder.Services.AddSingleton<OwnerDeskReader>();
builder.Services.AddSingleton<OwnerStream>();
builder.Services.AddSingleton<OwnerExecution>();
builder.Services.AddSingleton<IOwnerStreamSource, OwnerStreamSource>();
builder.Services.AddHostedService<OwnerManagerWakeService>();
builder.Services.AddSingleton<OwnerDeskHealthService>();
builder.Services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<IOptions<MonitorOptions>>().Value.OwnerDesk.Enabled
    ? sp.GetRequiredService<OwnerDeskHealthService>() : sp.GetRequiredService<ArenaEngineService>());
builder.Services.AddHostedService<LiveBroadcastService>();
builder.Services.AddHostedService<LiveQuoteBridgeService>();

// CORS: exact origins only (Monitor:AllowedOrigins). No wildcard hosts, because credentials are allowed.
builder.Services.AddCors();
builder.Services.AddOptions<Microsoft.AspNetCore.Cors.Infrastructure.CorsOptions>()
    .Configure<IOptions<MonitorOptions>, IHostEnvironment>((cors, monitor, env) =>
    {
        var origins = new HashSet<string>(
            MonitorStartupValidator.ResolveAllowedOrigins(monitor.Value, env.IsDevelopment()),
            StringComparer.OrdinalIgnoreCase);
        cors.AddPolicy("QuantMonitorCors", policy => policy
            .SetIsOriginAllowed(origin => !string.IsNullOrWhiteSpace(origin) && origins.Contains(origin.TrimEnd('/')))
            .AllowAnyHeader()
            .AllowAnyMethod()
            .AllowCredentials());
    });

builder.Services
    .AddAuthentication(TxAuth.Scheme)
    .AddScheme<AuthenticationSchemeOptions, TradingXAuthHandler>(TxAuth.Scheme, _ => { });
builder.Services.AddSingleton<IAuthorizationHandler, PublicArenaReadHandler>();
builder.Services.AddAuthorization(o =>
{
    // Everything requires a signed-in caller unless an endpoint opts out explicitly.
    o.DefaultPolicy = new AuthorizationPolicyBuilder(TxAuth.Scheme).RequireAuthenticatedUser().Build();
    o.FallbackPolicy = o.DefaultPolicy;
    o.AddPolicy(TxAuth.AdminPolicy, p => p
        .AddAuthenticationSchemes(TxAuth.Scheme)
        .RequireAuthenticatedUser()
        .RequireClaim(TxAuth.ClaimAdmin, "1"));
    o.AddPolicy(TxAuth.PublicArenaReadPolicy, p => p
        .AddAuthenticationSchemes(TxAuth.Scheme)
        .AddRequirements(new PublicArenaReadRequirement()));
});

builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.OnRejected = async (ctx, ct) =>
        await ctx.HttpContext.Response.WriteAsJsonAsync(new { error = "Too many requests. Please slow down." }, ct);

    static RateLimitPartition<string> PerCaller(HttpContext http, string policy, Func<IServiceProvider, int> permitsPerMinute)
    {
        var caller = http.User.FindFirstValue(ClaimTypes.NameIdentifier)
                     ?? http.Connection.RemoteIpAddress?.ToString()
                     ?? "unknown";
        return RateLimitPartition.GetFixedWindowLimiter($"{policy}:{caller}", _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = Math.Max(1, permitsPerMinute(http.RequestServices)),
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
            AutoReplenishment = true
        });
    }

    o.AddPolicy(RateLimitPolicies.PoolMutations, http => PerCaller(http, RateLimitPolicies.PoolMutations,
        sp => sp.GetRequiredService<IOptions<MonitorOptions>>().Value.PoolMutationsPerMinute));
    o.AddPolicy(RateLimitPolicies.Orders, http => PerCaller(http, RateLimitPolicies.Orders,
        sp => sp.GetRequiredService<IOptions<ArenaOptions>>().Value.OrderRateLimitPerMinute));
    o.AddPolicy(RateLimitPolicies.Callouts, http => PerCaller(http, RateLimitPolicies.Callouts,
        sp => sp.GetRequiredService<IOptions<ArenaOptions>>().Value.CalloutRateLimitPerMinute));
    o.AddPolicy(RateLimitPolicies.SocialWrites, http => PerCaller(http, RateLimitPolicies.SocialWrites,
        sp => sp.GetRequiredService<IOptions<ArenaOptions>>().Value.SocialWritesPerMinute));
});

builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    // Trust local reverse proxies (e.g. Caddy on loopback); keep strict loopback trust by default
    o.ForwardLimit = 2;
});

var app = builder.Build();

// Fail closed: refuse to start on an unknown mode or a half-configured / missing authentication setup.
MonitorStartupValidator.ThrowIfInvalid(app.Services);
LogStartupPosture(app);

app.UseForwardedHeaders();
app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(15) });
app.UseCors("QuantMonitorCors");
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();

app.MapAuthAndAdminEndpoints();
if (app.Services.GetRequiredService<IOptions<MonitorOptions>>().Value.OwnerDesk.Enabled)
{
    app.MapOwnerDeskEndpoints();
    // Browser WebSocket upgrades cannot set Authorization. The first frame must
    // authenticate before the stream is allowed to access any account data.
    app.MapGet("/api/operator/stream", (HttpContext http, OwnerStream stream) =>
        stream.ServeAsync(http)).AllowAnonymous();
    // Research reports predate production account bindings and carry no account-holder information.
    app.MapGet("/api/library/backtests", (StrategyLibraryReader reader, IOptions<MonitorOptions> options) =>
        Results.Ok(reader.GetArchive() with { Studies = options.Value.OwnerDesk.Studies, Correlation = options.Value.OwnerDesk.Correlation }))
        .RequireAuthorization(TxAuth.PublicArenaReadPolicy);
}
else
{
    app.MapMonitorEndpoints();
    app.MapArenaEndpoints();
    app.MapLibraryEndpoints();
    app.MapHub<StrategyMonitorHub>("/hub/strategies").RequireAuthorization();
}

app.Run();

static void LogStartupPosture(WebApplication app)
{
    var log = app.Logger;
    var monitor = app.Services.GetRequiredService<IOptions<MonitorOptions>>().Value;
    var isDev = app.Environment.IsDevelopment();
    var origins = MonitorStartupValidator.ResolveAllowedOrigins(monitor, isDev);

    log.LogInformation(
        "Trading X API starting: Mode={Mode}, Environment={Env}, SupabaseAuth={Supabase}, ApiKeyAuth={ApiKey}, PublicArenaRead={PublicRead}, CorsOrigins={Origins}.",
        monitor.Mode, app.Environment.EnvironmentName, monitor.Auth.RequireSupabaseAuth, monitor.Auth.RequireApiKey,
        monitor.Auth.AllowPublicArenaRead, origins.Count);

    if (!monitor.Auth.AnyAuthEnabled)
        log.LogWarning("Authentication is DISABLED ({Reason}). Never expose this instance to the internet.",
            isDev ? "Development environment" : "Monitor:AllowAnonymous=true");
    if (monitor.IsDemoMode && !isDev)
        log.LogWarning("Monitor:Mode=Demo outside Development: all strategy data and quotes are SIMULATED and labelled [DEMO].");
    if (origins.Count == 0)
        log.LogWarning("No CORS origins configured (Monitor:AllowedOrigins). Browsers on other origins cannot call this API.");
    if (monitor.Cors.AllowNetlifyPreviewSubdomains)
        log.LogWarning("Monitor:Cors:AllowNetlifyPreviewSubdomains is obsolete and ignored. List exact origins in Monitor:AllowedOrigins.");
    if (monitor.Auth.RequireSupabaseAuth && monitor.AdminUserIds.Count == 0 && monitor.AdminEmails.Count == 0)
        log.LogWarning("No Monitor:AdminUserIds / Monitor:AdminEmails configured: only app_metadata.role=admin users and API-key callers are administrators.");
    if (!monitor.IsDemoMode && monitor.PublishedStrategyIds.Count == 0)
        log.LogWarning("Monitor:PublishedStrategyIds is empty: only administrators see strategy accounts, and the arena shows no strategy traders.");
}

public partial class Program;
