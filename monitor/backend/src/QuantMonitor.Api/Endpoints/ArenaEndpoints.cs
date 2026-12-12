using Microsoft.Extensions.Options;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Security;

namespace QuantMonitor.Api.Endpoints;

/// <summary>
/// Arena and paper-trading routes. Every account route works on the caller's own paper account
/// (key = JWT sub / "service" for the API key / "dev-local" in Development without auth).
/// </summary>
public static class ArenaEndpoints
{
    public static void MapArenaEndpoints(this IEndpointRouteBuilder app)
    {
        var pub = app.MapGroup("/api/arena").RequireAuthorization(TxAuth.PublicArenaReadPolicy);
        var arenaApi = app.MapGroup("/api/arena").RequireAuthorization();
        var paper = app.MapGroup("/api/paper").RequireAuthorization();

        // ---------------- public read ----------------

        pub.MapGet("/config", (IOptions<ArenaOptions> arenaOpts, IOptions<MonitorOptions> monitorOpts) =>
            Results.Ok(ArenaConfigDto.From(arenaOpts.Value, monitorOpts.Value)));

        pub.MapGet("/markets", (string? category, MarketViewService markets) => Results.Ok(markets.GetMarkets(category)));

        pub.MapGet("/trenches", (string? category, MarketViewService markets) => Results.Ok(markets.GetTrenches(category)));

        pub.MapGet("/terminal/{symbol}", async (string symbol, string? tf, int? bars, HttpContext http, TerminalService terminal, CancellationToken ct) =>
        {
            var caller = http.Caller();
            var term = await terminal.GetTerminalAsync(symbol, tf, bars, caller.UserKey, caller.HasAccount, ViewerKey(http), ct);
            return term is null ? UnknownSymbol(symbol) : Results.Ok(term);
        });

        pub.MapGet("/traders", (HttpContext http, TraderDirectory directory) =>
        {
            var caller = http.Caller();
            return Results.Ok(directory.GetTraders(caller.UserKey, caller.HasAccount));
        });

        pub.MapGet("/leaderboard", (string? mode, int? limit, HttpContext http, ProfileService profiles) =>
        {
            var (ok, error, rows) = profiles.Leaderboard(mode, limit, http.Caller().UserKey);
            return ok ? Results.Ok(rows) : Results.BadRequest(new { error });
        });

        pub.MapGet("/callouts", (string? symbol, int? limit, HttpContext http, CalloutService callouts, IOptions<ArenaOptions> o) =>
            o.Value.Features.Callouts
                ? Results.Ok(callouts.List(symbol, Math.Clamp(limit ?? 50, 1, 100), http.Caller().UserKey, ViewerKey(http), http.Caller().IsAdmin))
                : Results.NotFound());

        pub.MapGet("/replay/{symbol}", async (string symbol, string? tf, int? bars, TerminalService terminal, IOptions<ArenaOptions> o, CancellationToken ct) =>
        {
            if (!o.Value.Features.BarReplay) return Results.NotFound();
            var dataset = await terminal.GetReplayAsync(symbol, tf, bars, ct);
            return dataset is null ? UnknownSymbol(symbol) : Results.Ok(dataset);
        });

        pub.MapGet("/flash", (string? symbol, HttpContext http, FlashService flash) =>
        {
            if (!flash.Enabled) return Results.NotFound();
            var state = flash.GetState(symbol ?? "XAUUSD", http.Caller().UserKey);
            return state is null ? UnknownSymbol(symbol ?? string.Empty) : Results.Ok(state);
        });

        // ---------------- signed-in: profile, callouts, copy trading, flash ----------------

        arenaApi.MapGet("/profile", (HttpContext http, ProfileService profiles) =>
            WithAccount(http, userKey => Results.Ok(profiles.Get(userKey))));

        arenaApi.MapPut("/profile", (UpdateArenaProfileRequest req, HttpContext http, ProfileService profiles) =>
            WithAccount(http, userKey =>
            {
                var (ok, error, profile) = profiles.Update(userKey, req);
                return ok ? Results.Ok(profile) : Results.BadRequest(new { error });
            })).RequireRateLimiting(RateLimitPolicies.SocialWrites);

        arenaApi.MapPost("/callouts", (CreateCalloutRequest req, HttpContext http, CalloutService callouts, IOptions<ArenaOptions> o) =>
            !o.Value.Features.Callouts
                ? Results.NotFound()
                : WithAccount(http, userKey =>
                {
                    var (ok, error, callout) = callouts.Create(userKey, req);
                    return ok ? Results.Ok(callout) : Results.BadRequest(new { error });
                })).RequireRateLimiting(RateLimitPolicies.Callouts);

        arenaApi.MapPost("/callouts/{calloutId}/like", (string calloutId, HttpContext http, CalloutService callouts, IOptions<ArenaOptions> o) =>
            !o.Value.Features.Callouts
                ? Results.NotFound()
                : WithAccount(http, userKey => callouts.ToggleLike(userKey, calloutId) is { } like
                    ? Results.Ok(new { calloutId, liked = like.Liked, likes = like.Likes })
                    : Results.NotFound(new { error = "Callout not found." }))).RequireRateLimiting(RateLimitPolicies.SocialWrites);

        arenaApi.MapDelete("/callouts/{calloutId}", (string calloutId, HttpContext http, CalloutService callouts, IOptions<ArenaOptions> o) =>
            !o.Value.Features.Callouts
                ? Results.NotFound()
                : WithAccount(http, userKey => callouts.Delete(userKey, http.Caller().IsAdmin, calloutId)
                    ? Results.Ok(new { deleted = calloutId })
                    : Results.NotFound(new { error = "Callout not found." }))).RequireRateLimiting(RateLimitPolicies.SocialWrites);

        arenaApi.MapGet("/copy-tasks", (HttpContext http, CopyTradeService copy) =>
            WithAccount(http, userKey => Results.Ok(copy.List(userKey))));

        arenaApi.MapPost("/copy-tasks", (CreateCopyTaskRequest req, HttpContext http, CopyTradeService copy, IOptions<ArenaOptions> o) =>
            !o.Value.Features.CopyTrade
                ? Results.NotFound()
                : WithAccount(http, userKey =>
                {
                    var (ok, error, task) = copy.Create(userKey, req);
                    return ok ? Results.Ok(task) : Results.BadRequest(new { error });
                })).RequireRateLimiting(RateLimitPolicies.SocialWrites);

        arenaApi.MapPost("/copy-tasks/{taskId}/toggle", (string taskId, bool active, HttpContext http, CopyTradeService copy, IOptions<ArenaOptions> o) =>
            active && !o.Value.Features.CopyTrade
                ? Results.NotFound()
                : WithAccount(http, userKey => copy.Toggle(userKey, taskId, active)
                    ? Results.Ok(new { taskId, active })
                    : Results.NotFound(new { error = "Copy task not found." }))).RequireRateLimiting(RateLimitPolicies.SocialWrites);

        arenaApi.MapDelete("/copy-tasks/{taskId}", (string taskId, HttpContext http, CopyTradeService copy) =>
            WithAccount(http, userKey => copy.Delete(userKey, taskId)
                ? Results.Ok(new { deleted = taskId })
                : Results.NotFound(new { error = "Copy task not found." }))).RequireRateLimiting(RateLimitPolicies.SocialWrites);

        arenaApi.MapPost("/flash/bet", (PlaceFlashBetRequest req, HttpContext http, FlashService flash) =>
            !flash.Enabled
                ? Results.NotFound()
                : WithAccount(http, userKey =>
                {
                    var (ok, error, bet) = flash.PlaceBet(userKey, req);
                    var state = flash.GetState(req.Symbol, userKey);
                    return ok ? Results.Ok(new { bet, state }) : Results.BadRequest(new { error, state });
                })).RequireRateLimiting(RateLimitPolicies.Orders);

        // ---------------- the caller's paper account ----------------

        paper.MapGet("/account", (HttpContext http, TradingEngine engine) =>
            WithAccount(http, userKey => Results.Ok(engine.GetAccount(userKey))));

        paper.MapPost("/account/mode", (SwitchAccountModeRequest req, HttpContext http, TradingEngine engine) =>
            WithAccount(http, userKey =>
            {
                var result = engine.SwitchMode(userKey, req);
                return result.Ok ? Results.Ok(result.Account) : Results.BadRequest(new { error = result.Error, account = result.Account });
            })).RequireRateLimiting(RateLimitPolicies.Orders);

        paper.MapGet("/positions", (HttpContext http, TradingEngine engine) =>
            WithAccount(http, userKey => Results.Ok(engine.GetOpenPositions(userKey))));

        paper.MapGet("/trades", (int? limit, HttpContext http, TradingEngine engine) =>
            WithAccount(http, userKey => Results.Ok(engine.GetClosedTrades(userKey, Math.Clamp(limit ?? 200, 1, 1000)))));

        paper.MapPost("/orders", (PlacePaperOrderRequest req, HttpContext http, TradingEngine engine) =>
            WithAccount(http, userKey =>
            {
                var result = engine.PlaceOrder(userKey, req);
                return result.Ok
                    ? Results.Ok(new { position = result.Position, account = result.Account })
                    : Results.BadRequest(new { error = result.Error, account = result.Account });
            })).RequireRateLimiting(RateLimitPolicies.Orders);

        paper.MapPost("/positions/{positionId}/close", (string positionId, ClosePaperPositionRequest? req, HttpContext http, TradingEngine engine) =>
            WithAccount(http, userKey =>
            {
                var result = engine.ClosePosition(userKey, positionId, req ?? new ClosePaperPositionRequest());
                return result.Ok
                    ? Results.Ok(new { closedTrade = result.ClosedTrade, account = result.Account })
                    : Results.BadRequest(new { error = result.Error, account = result.Account });
            })).RequireRateLimiting(RateLimitPolicies.Orders);

        paper.MapPost("/positions/{positionId}/modify", (string positionId, ModifyPaperPositionRequest req, HttpContext http, TradingEngine engine) =>
            WithAccount(http, userKey =>
            {
                var result = engine.ModifyPosition(userKey, positionId, req);
                if (result.Ok) return Results.Ok(result.Position);
                return result.NotFound ? Results.NotFound(new { error = result.Error }) : Results.BadRequest(new { error = result.Error });
            })).RequireRateLimiting(RateLimitPolicies.Orders);
    }

    private static IResult WithAccount(HttpContext http, Func<string, IResult> action)
    {
        var caller = http.Caller();
        return caller.HasAccount ? action(caller.UserKey!) : Results.Unauthorized();
    }

    private static string ViewerKey(HttpContext http)
    {
        var caller = http.Caller();
        return caller.HasAccount ? "u:" + caller.UserKey : PresenceTracker.AnonymousViewerKey(http.Connection.RemoteIpAddress?.ToString());
    }

    private static IResult UnknownSymbol(string symbol) => Results.NotFound(new { error = $"Unknown symbol '{symbol}'." });
}

/// <summary>Response of GET /api/arena/config (shape agreed with the web client).</summary>
public sealed record ArenaConfigDto(
    string Environment,
    double CommissionPerLotPerSideUsd,
    IReadOnlyList<ArenaAccountModeDto> AccountModes,
    ArenaFeaturesDto Features,
    ArenaCutoffDto ZeroOvernightCutoff,
    int QuoteStaleSeconds,
    double StopOutMarginLevelPct,
    int MaxOpenPositions,
    string? Disclaimer)
{
    public static ArenaConfigDto From(ArenaOptions arena, MonitorOptions monitor) => new(
        Environment: monitor.IsDemoMode ? "DEMO" : "LIVE",
        CommissionPerLotPerSideUsd: arena.CommissionPerLotPerSideUsd,
        AccountModes: arena.ResolveAccountModes()
            .Select(m => new ArenaAccountModeDto(m.Mode, m.Leverage, m.InitialCapital, m.Ranked, m.Resettable))
            .ToList(),
        Features: new ArenaFeaturesDto(
            arena.Features.FlashPredict, arena.Features.Callouts, arena.Features.CopyTrade, arena.Features.BarReplay),
        ZeroOvernightCutoff: new ArenaCutoffDto(arena.ZeroOvernightCutoff.TimeZone, arena.ZeroOvernightCutoff.LocalTime),
        QuoteStaleSeconds: arena.QuoteStaleSeconds,
        StopOutMarginLevelPct: arena.StopOutMarginLevelPct,
        MaxOpenPositions: arena.MaxOpenPositions,
        Disclaimer: string.IsNullOrWhiteSpace(arena.Disclaimer) ? null : arena.Disclaimer);
}

public sealed record ArenaAccountModeDto(string Mode, int Leverage, double InitialCapital, bool Ranked, bool Resettable);
public sealed record ArenaFeaturesDto(bool FlashPredict, bool Callouts, bool CopyTrade, bool BarReplay);
public sealed record ArenaCutoffDto(string TimeZone, string LocalTime);
