using QuantMonitor.Api.Library;
using QuantMonitor.Api.Security;

namespace QuantMonitor.Api.Endpoints;

/// <summary>Strategy library (contract v1): read-only, same authentication as the arena's public read routes.</summary>
public static class LibraryEndpoints
{
    public static void MapLibraryEndpoints(this IEndpointRouteBuilder app)
    {
        var lib = app.MapGroup("/api/library").RequireAuthorization(TxAuth.PublicArenaReadPolicy);

        lib.MapGet("/status", (StrategyLibraryReader reader) => Results.Ok(reader.GetStatus()));
        lib.MapGet("/backtests", (StrategyLibraryReader reader) => Results.Ok(reader.GetArchive()));

        lib.MapGet("/strategies", (StrategyLibraryReader reader) => Results.Ok(reader.GetStrategies()));

        lib.MapGet("/strategies/{magic:long}", (long magic, StrategyLibraryReader reader) =>
            reader.GetStrategy(magic) is { } detail
                ? Results.Ok(detail)
                : Results.NotFound(new { error = $"Unknown strategy {magic}." }));

        lib.MapGet("/signals", (int? limit, StrategyLibraryReader reader) =>
            Results.Ok(reader.GetSignals(Math.Clamp(limit ?? 50, 1, 200))));
    }
}
