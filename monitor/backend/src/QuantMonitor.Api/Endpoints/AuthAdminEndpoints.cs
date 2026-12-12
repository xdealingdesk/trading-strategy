using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Security;
using QuantMonitor.Api.Services;

namespace QuantMonitor.Api.Endpoints;

public static class RateLimitPolicies
{
    public const string PoolMutations = "pool-mutations";
    public const string Orders = "orders";
    public const string Callouts = "callouts";
    public const string SocialWrites = "social-writes";
}

/// <summary>Public auth/health probes, and the administrator-only surface (diagnostics, MT5 account pool).</summary>
public static class AuthAdminEndpoints
{
    public static void MapAuthAndAdminEndpoints(this IEndpointRouteBuilder app)
    {
        // ---- public probes (no secrets, no account data) ----

        app.MapGet("/api/auth/config", (IOptions<MonitorOptions> opts, IHostEnvironment env) =>
        {
            var monitor = opts.Value;
            var auth = monitor.Auth;
            return Results.Ok(new
            {
                requireAuth = auth.AnyAuthEnabled,
                supabaseAuth = auth.RequireSupabaseAuth,
                apiKeyAuth = auth.RequireApiKey,
                allowAnonymous = !auth.AnyAuthEnabled && (env.IsDevelopment() || monitor.AllowAnonymous),
                publicArenaRead = !monitor.OwnerDesk.Enabled && (!auth.AnyAuthEnabled || auth.AllowPublicArenaRead)
            });
        }).AllowAnonymous();

        app.MapGet("/api/auth/me", (HttpContext http) =>
        {
            var caller = http.Caller();
            return Results.Ok(new
            {
                authenticated = caller.PresentedCredentials,
                hasAccount = caller.HasAccount,
                userId = caller.UserKey,
                email = caller.Email,
                isAdmin = caller.IsAdmin,
                authMode = caller.AuthMode
            });
        }).AllowAnonymous();

        app.MapGet("/api/health", async (IMt5MonitorDataSource ds, CancellationToken ct) =>
        {
            // Status flags only: no server address, login, file path, error text or account counts.
            var health = await ds.GetHealthAsync(ct);
            return Results.Ok(health with
            {
                Mt5Server = null,
                StrategyCount = 0,
                ActivePositionsCount = 0,
                DotNetRuntime = string.Empty,
                LastError = null
            });
        }).AllowAnonymous();

        // ---- administrators only ----

        var admin = app.MapGroup("/api").RequireAuthorization(TxAuth.AdminPolicy);

        admin.MapGet("/admin/diagnostics", async (
            IMt5MonitorDataSource ds,
            IOptions<MonitorOptions> opts,
            IHostEnvironment env,
            Mt5AccountPoolStore poolStore,
            IServiceProvider services,
            CancellationToken ct) =>
        {
            var monitor = opts.Value;
            var health = await ds.GetHealthAsync(ct);
            int? poolAccounts = null;
            string? poolError = null;
            try
            {
                poolAccounts = (await poolStore.LoadRawAsync(ct)).Count;
            }
            catch (Mt5AccountPoolUnavailableException ex)
            {
                poolError = ex.Message;
            }

            return Results.Ok(new
            {
                health,
                environment = env.EnvironmentName,
                auth = new
                {
                    supabaseAuth = monitor.Auth.RequireSupabaseAuth,
                    apiKeyAuth = monitor.Auth.RequireApiKey,
                    allowAnonymous = monitor.AllowAnonymous,
                    publicArenaRead = monitor.Auth.AllowPublicArenaRead,
                    adminUserIds = monitor.AdminUserIds.Count,
                    adminEmails = monitor.AdminEmails.Count
                },
                allowedOrigins = MonitorStartupValidator.ResolveAllowedOrigins(monitor, env.IsDevelopment()),
                publishedStrategyIds = monitor.PublishedStrategyIds,
                pool = new
                {
                    accounts = poolAccounts,
                    error = poolError,
                    maxAccounts = monitor.MaxPoolAccounts,
                    allowedServers = poolStore.ResolveAllowedServers()
                },
                arena = services.GetService<IArenaDiagnostics>()?.GetDiagnostics()
            });
        });

        // Read-only investor logins of the real strategy pool. Passwords are never returned.
        // A pool file that cannot be read or decrypted is reported (503) and never rewritten (review item 12).
        admin.MapGet("/mt5/pool", async (IMt5MonitorDataSource ds, Mt5AccountPoolStore poolStore, CancellationToken ct) =>
        {
            if (ds is LiveMt5ManagerDataSource liveDs)
            {
                return Results.Ok(await liveDs.GetPoolAccountsAsync(ct));
            }

            IReadOnlyList<Mt5AccountPoolStore.StoredMt5Account> raw;
            try
            {
                if (ds is RealMt5BridgeDataSource realDs)
                {
                    return Results.Ok(await realDs.GetPoolAccountsAsync(ct));
                }

                raw = await poolStore.LoadRawAsync(ct);
            }
            catch (Mt5AccountPoolUnavailableException ex)
            {
                return PoolUnavailable(ex);
            }

            var publicList = raw.Select(a => new Mt5PoolAccountDto(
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

        admin.MapPost("/mt5/pool", async (AddMt5PoolAccountRequest req, Mt5AccountPoolStore poolStore, CancellationToken ct) =>
        {
            try
            {
                var (ok, err, acct) = await poolStore.UpsertAccountAsync(req, ct);
                return ok ? Results.Ok(acct) : Results.BadRequest(new { error = err });
            }
            catch (Mt5AccountPoolUnavailableException ex)
            {
                return PoolUnavailable(ex);
            }
        }).RequireRateLimiting(RateLimitPolicies.PoolMutations);

        admin.MapDelete("/mt5/pool/{login:long}", async (long login, Mt5AccountPoolStore poolStore, CancellationToken ct) =>
        {
            if (login <= 0) return Results.BadRequest(new { error = "Invalid MT5 login." });
            try
            {
                var removed = await poolStore.RemoveAccountAsync((ulong)login, ct);
                return removed
                    ? Results.Ok(new { removed = login })
                    : Results.NotFound(new { error = $"MT5 login {login} not found in pool." });
            }
            catch (Mt5AccountPoolUnavailableException ex)
            {
                return PoolUnavailable(ex);
            }
        }).RequireRateLimiting(RateLimitPolicies.PoolMutations);
    }

    private static IResult PoolUnavailable(Mt5AccountPoolUnavailableException ex) =>
        Results.Json(new { error = ex.Message }, statusCode: StatusCodes.Status503ServiceUnavailable);
}

/// <summary>Implemented by the arena so the admin diagnostics page can show feed and engine state.</summary>
public interface IArenaDiagnostics
{
    object GetDiagnostics();
}
