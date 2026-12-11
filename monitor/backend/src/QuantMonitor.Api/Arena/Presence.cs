using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// Who is looking at a symbol right now: callers that requested its terminal during the last minute plus hub
/// connections that subscribed with WatchSymbol. This is the only source of "online viewers".
/// </summary>
public sealed class PresenceTracker(TimeProvider time)
{
    private static readonly TimeSpan Window = TimeSpan.FromSeconds(60);

    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, DateTimeOffset>> _recent = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, (string Symbol, string Viewer)> _watching = new(StringComparer.Ordinal);

    /// <summary>Key of a signed-out viewer: a hash of the remote address (the address itself is never stored).</summary>
    public static string AnonymousViewerKey(string? remoteAddress) =>
        "ip:" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("tx-viewer:" + (remoteAddress ?? "unknown"))))[..12];

    public void Touch(string symbol, string viewerKey)
    {
        var viewers = _recent.GetOrAdd(symbol, _ => new ConcurrentDictionary<string, DateTimeOffset>(StringComparer.Ordinal));
        if (viewers.Count < 50_000) viewers[viewerKey] = time.GetUtcNow();
    }

    public void Watch(string connectionId, string symbol, string viewerKey) => _watching[connectionId] = (symbol, viewerKey);

    public void Unwatch(string connectionId) => _watching.TryRemove(connectionId, out _);

    /// <summary>Distinct viewers of the symbol.</summary>
    public int Viewers(string symbol)
    {
        var cutoff = time.GetUtcNow() - Window;
        var distinct = new HashSet<string>(StringComparer.Ordinal);

        if (_recent.TryGetValue(symbol, out var recent))
        {
            foreach (var (viewer, at) in recent)
            {
                if (at >= cutoff) distinct.Add(viewer);
            }
        }

        foreach (var (_, watch) in _watching)
        {
            if (string.Equals(watch.Symbol, symbol, StringComparison.OrdinalIgnoreCase)) distinct.Add(watch.Viewer);
        }

        return distinct.Count;
    }

    public void Prune()
    {
        var cutoff = time.GetUtcNow() - Window;
        foreach (var (_, viewers) in _recent)
        {
            foreach (var (viewer, at) in viewers)
            {
                if (at < cutoff) viewers.TryRemove(viewer, out _);
            }
        }
    }
}

/// <summary>Live hub connections and the paper account each one belongs to.</summary>
public sealed class HubConnectionRegistry
{
    private readonly ConcurrentDictionary<string, string> _userByConnection = new(StringComparer.Ordinal);

    public void Add(string connectionId, string userKey) => _userByConnection[connectionId] = userKey;

    public void Remove(string connectionId) => _userByConnection.TryRemove(connectionId, out _);

    public int Count => _userByConnection.Count;

    /// <summary>Connections grouped by user: every connection only ever receives its own user's account.</summary>
    public IReadOnlyList<(string UserKey, IReadOnlyList<string> ConnectionIds)> ByUser() =>
        _userByConnection
            .GroupBy(kv => kv.Value, kv => kv.Key, StringComparer.Ordinal)
            .Select(g => (g.Key, (IReadOnlyList<string>)g.ToList()))
            .ToList();
}
