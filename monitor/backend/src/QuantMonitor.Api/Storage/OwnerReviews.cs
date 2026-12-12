using System.Globalization;
using Microsoft.Data.Sqlite;
using QuantMonitor.Api.Operator;

namespace QuantMonitor.Api.Storage;

public sealed partial class SnapshotRepository
{
    internal async Task<IReadOnlyDictionary<string, ReviewNote>> ReadOwnerReviewsAsync(string owner, CancellationToken ct)
    {
        await InitializeAsync(ct);
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(ct);
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT binding,note,next_review,version,updated_utc FROM operator_reviews WHERE owner=$owner";
        command.Parameters.AddWithValue("$owner", owner);
        using var reader = await command.ExecuteReaderAsync(ct);
        var result = new Dictionary<string, ReviewNote>();
        while (await reader.ReadAsync(ct))
            result.Add(reader.GetString(0), new ReviewNote(reader.GetString(1),
                reader.IsDBNull(2) ? null : DateOnly.ParseExact(reader.GetString(2), "yyyy-MM-dd", CultureInfo.InvariantCulture),
                reader.GetInt32(3), DateTimeOffset.Parse(reader.GetString(4), CultureInfo.InvariantCulture)));
        return result;
    }

    internal async Task<ReviewNote?> SaveOwnerReviewAsync(string owner, string binding, string note,
        DateOnly? date, int version, DateTimeOffset now, CancellationToken ct)
    {
        await InitializeAsync(ct);
        using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(ct);
        using var command = connection.CreateCommand();
        command.CommandText = version == 0
            ? "INSERT INTO operator_reviews(owner,binding,note,next_review,version,updated_utc) VALUES($owner,$binding,$note,$date,1,$utc) ON CONFLICT(owner,binding) DO NOTHING"
            : "UPDATE operator_reviews SET note=$note,next_review=$date,version=version+1,updated_utc=$utc WHERE owner=$owner AND binding=$binding AND version=$version";
        if (version > 0) command.Parameters.AddWithValue("$version", version);
        command.Parameters.AddWithValue("$owner", owner);
        command.Parameters.AddWithValue("$binding", binding);
        command.Parameters.AddWithValue("$note", note);
        command.Parameters.AddWithValue("$date", (object?)date?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? DBNull.Value);
        command.Parameters.AddWithValue("$utc", now.ToString("O", CultureInfo.InvariantCulture));
        return await command.ExecuteNonQueryAsync(ct) == 1 ? new ReviewNote(note, date, version + 1, now) : null;
    }
}
