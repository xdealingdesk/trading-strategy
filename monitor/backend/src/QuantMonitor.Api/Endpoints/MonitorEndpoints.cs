using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Security;

namespace QuantMonitor.Api.Endpoints;

/// <summary>
/// Read-only monitor routes over the real MT5 strategy accounts. Signed-in users only; non-administrators are
/// limited to Monitor:PublishedStrategyIds on every route (nothing when that list is empty, except in Demo mode).
/// </summary>
public static class MonitorEndpoints
{
    public static void MapMonitorEndpoints(this IEndpointRouteBuilder app)
    {
        var api = app.MapGroup("/api").RequireAuthorization();

        api.MapGet("/portfolio/overview", async (
            HttpContext http, IMt5MonitorDataSource ds, StrategyVisibility visibility, CancellationToken ct) =>
        {
            var isAdmin = http.Caller().IsAdmin;
            if (!visibility.IsRestricted(isAdmin))
            {
                return Results.Ok(await ds.GetPortfolioOverviewAsync(ct));
            }

            var visible = visibility.Filter(isAdmin, await ds.GetStrategiesAsync(ct));
            return Results.Ok(QuantMetricsEngine.BuildPortfolioOverview(visible, DateTimeOffset.UtcNow, ds.GetEquityCurve));
        });

        api.MapGet("/strategies", async (
            HttpContext http,
            IMt5MonitorDataSource ds,
            StrategyVisibility visibility,
            string? search,
            string? tag,
            string? symbol,
            string? sortBy,
            bool desc = true,
            CancellationToken ct = default) =>
        {
            var list = visibility.Filter(http.Caller().IsAdmin, await ds.GetStrategiesAsync(ct));
            IEnumerable<StrategySummaryDto> q = list;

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

        // A strategy the caller may not see behaves exactly like one that does not exist.
        api.MapGet("/strategies/{id}", async (
            string id, HttpContext http, IMt5MonitorDataSource ds, StrategyVisibility visibility, CancellationToken ct) =>
        {
            var detail = visibility.CanSee(http.Caller().IsAdmin, id) ? await ds.GetStrategyDetailAsync(id, ct) : null;
            return detail is null ? Results.NotFound(new { error = $"Strategy '{id}' not found." }) : Results.Ok(detail);
        });

        api.MapGet("/strategies/{id}/deals", async (
            string id, int? limit, HttpContext http, IMt5MonitorDataSource ds, StrategyVisibility visibility, CancellationToken ct) =>
            visibility.CanSee(http.Caller().IsAdmin, id)
                ? Results.Ok(await ds.GetDealsAsync(id, limit ?? 500, ct))
                : Results.Ok(Array.Empty<MqDealDto>()));

        api.MapGet("/strategies/{id}/trades", async (
            string id, int? limit, HttpContext http, IMt5MonitorDataSource ds, StrategyVisibility visibility, CancellationToken ct) =>
            visibility.CanSee(http.Caller().IsAdmin, id)
                ? Results.Ok(await ds.GetTradesAsync(id, limit ?? 500, ct))
                : Results.Ok(Array.Empty<MqTradeRoundTripDto>()));

        api.MapGet("/strategies/{id}/candles", async (
            string id,
            string? symbol,
            string? tf,
            int? bars,
            HttpContext http,
            IMt5MonitorDataSource ds,
            StrategyVisibility visibility,
            CancellationToken ct) =>
        {
            var res = visibility.CanSee(http.Caller().IsAdmin, id)
                ? await ds.GetCandlesAsync(id, symbol, tf ?? "M30", bars ?? 320, ct)
                : null;
            return res is null ? Results.NotFound(new { error = $"Strategy '{id}' not found." }) : Results.Ok(res);
        });

        api.MapGet("/portfolio/compare", async (
            string? ids, HttpContext http, IMt5MonitorDataSource ds, StrategyVisibility visibility, CancellationToken ct) =>
        {
            var isAdmin = http.Caller().IsAdmin;
            IReadOnlyList<string> idList = string.IsNullOrWhiteSpace(ids)
                ? Array.Empty<string>()
                : ids.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

            if (visibility.IsRestricted(isAdmin))
            {
                // Never let the data source pick its own defaults from accounts the caller may not see.
                idList = idList.Count > 0
                    ? idList.Where(id => visibility.CanSee(isAdmin, id)).ToList()
                    : visibility.Filter(isAdmin, await ds.GetStrategiesAsync(ct)).Take(5).Select(s => s.StrategyId).ToList();

                if (idList.Count == 0)
                {
                    return Results.Ok(new StrategyComparisonResponseDto(
                        Array.Empty<StrategyComparisonSeriesDto>(),
                        QuantMetricsEngine.ComputeCorrelationMatrix([])));
                }
            }

            return Results.Ok(await ds.CompareStrategiesAsync(idList, ct));
        });
    }
}
