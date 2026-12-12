using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Operator;
using QuantMonitor.Api.Security;
using QuantMonitor.Api.Storage;

namespace QuantMonitor.Api.Endpoints;

public static class OwnerDeskEndpoints
{
    public sealed record EditReview(string? Note, DateOnly? NextReviewDate, int? Version);

    public static void MapOwnerDeskEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/operator").RequireAuthorization(TxAuth.AdminPolicy);
        group.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "private, no-store";
            return await next(context);
        });

        group.MapGet("/portfolio", async (HttpContext http, IOptions<MonitorOptions> options,
            OwnerDeskReader reader, SnapshotRepository db,
            TimeProvider clock, CancellationToken ct) =>
        {
            var desk = options.Value.OwnerDesk;
            var now = clock.GetUtcNow();
            var reviews = await db.ReadOwnerReviewsAsync(http.Caller().UserKey!, ct);
            var rows = reader.Read(now, reviews);
            return Results.Ok(OwnerPortfolio.Aggregate(rows, desk.Currency, now));
        });

        group.MapPut("/strategies/{magic:long}/review", async (long magic, EditReview edit, HttpContext http,
            IOptions<MonitorOptions> options, SnapshotRepository db, TimeProvider clock, CancellationToken ct) =>
        {
            var desk = options.Value.OwnerDesk;
            var binding = desk.Strategies.SingleOrDefault(b => b.Magic == magic);
            if (binding is null) return Results.NotFound();
            if (edit.Note is null || edit.Note.Length > 2000 || edit.Version is null or < 0 or int.MaxValue ||
                edit.NextReviewDate is { Year: < 2000 or > 2100 })
                return Results.BadRequest(new { error = "运营备注最多 2000 字，版本必须有效，日期范围为 2000–2100 年。" });
            var result = await db.SaveOwnerReviewAsync(http.Caller().UserKey!, binding.ReviewKey(desk.Server),
                edit.Note.Trim(), edit.NextReviewDate, edit.Version.Value, clock.GetUtcNow(), ct);
            return result is null
                ? Results.Conflict(new { error = "运营记录已更新，请刷新后再保存。" })
                : Results.Ok(result);
        });
    }
}
