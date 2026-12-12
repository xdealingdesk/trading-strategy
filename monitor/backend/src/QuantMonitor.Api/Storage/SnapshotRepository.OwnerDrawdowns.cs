using Microsoft.Data.Sqlite;
using QuantMonitor.Api.Operator;

namespace QuantMonitor.Api.Storage;

public sealed partial class SnapshotRepository
{
    // Scope belongs to the execution binding, never to the administrator reading it.
    // A different funding ticket, symbol or start time identifies a different strategy history.
    internal async Task<OwnerReading> ObserveOwnerAsync(OwnerDeskOptions desk, IReadOnlyList<OwnerRow> rows, CancellationToken ct)
    {
        if (!rows.Any(r => r.BrokerVerified)) return new(rows, null);
        await InitializeAsync(ct);
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(ct);
        // Both the background sampler and the authenticated GET may observe the same Manager refresh.
        // Serialize the whole batch, with a strictly increasing timestamp per series.
        using var tx = connection.BeginTransaction(deferred: false);
        var enriched = rows.ToArray();
        var members = new List<string>();
        long totalCents = 0;
        for (var i = 0; i < rows.Count; i++)
        {
            var row = rows[i];
            if (!row.BrokerVerified || row.BrokerAsOfUtc is not { } at ||
                row.OpeningBalance is not { } capital || row.TotalPnl is not { } pnl) continue;
            var binding = desk.Strategies.Single(b => b.Magic == row.Magic);
            var id = binding.Fingerprint(desk);
            // Fixed initial capital + reconciled trading P&L excludes subsequent cash transfers.
            long cents = checked((long)Math.Round((capital + pnl) * 100, MidpointRounding.AwayFromZero));
            var mark = await ObserveAsync(connection, tx, id, id, at.UtcTicks, cents, ct);
            enriched[i] = row with { Drawdown = mark };
            if (mark is null) continue;
            members.Add(id);
            totalCents = checked(totalCents + cents);
        }
        SampledDrawdown? portfolio = null;
        if (members.Count == desk.Strategies.Count && members.Count == rows.Count &&
            rows.All(r => r.BrokerAsOfUtc == rows[0].BrokerAsOfUtc))
        {
            var composition = string.Join("/", members.Order(StringComparer.Ordinal));
            portfolio = await ObserveAsync(connection, tx, "portfolio", composition, rows[0].BrokerAsOfUtc!.Value.UtcTicks, totalCents, ct);
        }
        tx.Commit();
        return new(enriched, portfolio);
    }

    private static async Task<SampledDrawdown?> ObserveAsync(SqliteConnection connection, SqliteTransaction tx,
        string scope, string composition, long ticks, long cents, CancellationToken ct)
    {
        using var cmd = connection.CreateCommand();
        cmd.Transaction = tx;
        cmd.Parameters.AddWithValue("$scope", scope);
        cmd.CommandText = """
            SELECT composition, since_ticks, last_ticks, samples, longest_gap, peak_cents, last_cents, max_pct
            FROM operator_drawdowns WHERE scope = $scope
            """;
        long since = ticks, last = 0, samples = 0, longestGap = 0, peak = cents;
        double max = 0;
        await using (var reader = await cmd.ExecuteReaderAsync(ct))
        {
            if (await reader.ReadAsync(ct))
            {
                if (ticks < reader.GetInt64(2)) return null;
                if (reader.GetString(0) == composition)
                {
                    since = reader.GetInt64(1);
                    last = reader.GetInt64(2);
                    samples = reader.GetInt64(3);
                    longestGap = reader.GetInt64(4);
                    peak = Math.Max(peak, reader.GetInt64(5));
                    if (ticks == last && cents != reader.GetInt64(6)) return null;
                    max = reader.GetDouble(7);
                }
            }
        }
        if (peak <= 0) return null;
        var current = 100.0 * (peak - (double)cents) / peak;
        if (ticks > last)
        {
            if (last > 0) longestGap = Math.Max(longestGap, ticks - last);
            samples++;
            max = Math.Max(max, current);
            cmd.CommandText = """
                INSERT OR REPLACE INTO operator_drawdowns
                  (scope, composition, since_ticks, last_ticks, samples, longest_gap, peak_cents, last_cents, max_pct)
                VALUES ($scope,$composition,$since,$last,$samples,$gap,$peak,$equity,$max)
                """;
            cmd.Parameters.AddWithValue("$composition", composition);
            cmd.Parameters.AddWithValue("$since", since);
            cmd.Parameters.AddWithValue("$last", ticks);
            cmd.Parameters.AddWithValue("$samples", samples);
            cmd.Parameters.AddWithValue("$gap", longestGap);
            cmd.Parameters.AddWithValue("$peak", peak);
            cmd.Parameters.AddWithValue("$equity", cents);
            cmd.Parameters.AddWithValue("$max", max);
            await cmd.ExecuteNonQueryAsync(ct);
        }
        return new(peak / 100.0, samples > 1 ? Math.Round(current, 4) : null, samples > 1 ? Math.Round(max, 4) : null,
            samples, new(since, TimeSpan.Zero), new(ticks, TimeSpan.Zero), TimeSpan.FromTicks(longestGap).TotalSeconds);
    }
}
