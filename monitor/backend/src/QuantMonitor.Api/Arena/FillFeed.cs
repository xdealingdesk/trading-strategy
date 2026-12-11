using Microsoft.Extensions.Options;

namespace QuantMonitor.Api.Arena;

/// <summary>Real executions of one symbol during the last 24 hours.</summary>
public readonly record struct MarketFlow(double VolumeUsd, int Transactions, int Buys, int Sells, IReadOnlySet<string> Traders);

/// <summary>
/// Every real execution the arena knows about: deals of published strategy accounts and paper fills.
/// It is the only source of the activity tape, the chart markers and the 24h market statistics.
/// Kept in memory for 48 hours and persisted in SQLite for a week.
/// </summary>
public sealed class FillFeed
{
    private static readonly TimeSpan MemoryWindow = TimeSpan.FromHours(48);
    private static readonly TimeSpan DiskWindow = TimeSpan.FromDays(7);

    private readonly object _sync = new();
    private readonly List<FillRecord> _fills = [];          // ordered by time, oldest first
    private readonly HashSet<string> _ids = new(StringComparer.Ordinal);
    private readonly ArenaDatabase _db;
    private readonly AccountStore _store;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;
    private long _sequence;
    private readonly List<(long Sequence, FillRecord Fill)> _recent = [];

    public FillFeed(ArenaDatabase db, TradingEngine engine, AccountStore store, IOptions<ArenaOptions> options, TimeProvider time)
    {
        _db = db;
        _store = store;
        _options = options.Value;
        _time = time;
        Load();
        engine.Filled += OnPaperFill;
    }

    /// <summary>Raised for every new fill (outside of the feed's own lock).</summary>
    public event Action<FillRecord>? Added;

    /// <summary>Monotonic counter of fills; lets a push loop ask "anything new since my last tick?".</summary>
    public long Sequence => Interlocked.Read(ref _sequence);

    /// <summary>Called under the engine lock for every paper execution.</summary>
    private void OnPaperFill(PaperFillEvent e)
    {
        var profile = _store.FindProfile(e.Account.UserKey);
        var ranked = _options.FindAccountMode(e.Account.Mode) is { Ranked: true };

        Add(new FillRecord
        {
            FillId = $"P-{e.Position.PositionId}-{(e.IsClose ? "C" : "O")}-{_store.NextId("FILL")}",
            TimeUnix = e.TimeUnix,
            Symbol = e.Position.Symbol,
            IsLong = e.Position.IsLong,
            IsClose = e.IsClose,
            Lots = e.Lots,
            Price = e.Price,
            NotionalUsd = Math.Round(e.NotionalUsd, 2),
            SpreadCostUsd = Math.Round(e.SpreadCostUsd, 2),
            RealizedPnlUsd = e.NetPnlUsd,
            Reason = e.Reason,
            TraderId = AccountStore.TraderIdOf(e.Account.UserKey),
            UserKey = e.Account.UserKey,
            // Only fills of ranked accounts of users who opted in are shown with an identity.
            Public = ranked && profile is { PublicProfile: true, Handle: not null }
        });
    }

    /// <summary>Adds a fill. Returns false when a fill with the same id is already known.</summary>
    public bool Add(FillRecord fill)
    {
        lock (_sync)
        {
            if (!_ids.Add(fill.FillId)) return false;

            var index = _fills.Count;
            while (index > 0 && _fills[index - 1].TimeUnix > fill.TimeUnix) index--;
            _fills.Insert(index, fill);

            var sequence = Interlocked.Increment(ref _sequence);
            _recent.Add((sequence, fill));
            if (_recent.Count > 400) _recent.RemoveRange(0, _recent.Count - 400);
        }

        _db.Execute(
            "INSERT OR IGNORE INTO arena_fills(fill_id, time, symbol, data) VALUES ($id, $t, $s, $d)",
            ("$id", fill.FillId), ("$t", fill.TimeUnix), ("$s", fill.Symbol), ("$d", AccountStore.ToJson(fill)));

        Added?.Invoke(fill);
        return true;
    }

    public bool Contains(string fillId)
    {
        lock (_sync) return _ids.Contains(fillId);
    }

    /// <summary>
    /// Newest first. Contains fills that may be shown with an identity (strategies, public users) plus the
    /// viewer's own fills.
    /// </summary>
    public IReadOnlyList<FillRecord> Recent(string? symbol, int limit, string? viewerUserKey)
    {
        limit = Math.Clamp(limit, 1, 500);
        var result = new List<FillRecord>(Math.Min(limit, 64));
        lock (_sync)
        {
            for (var i = _fills.Count - 1; i >= 0 && result.Count < limit; i--)
            {
                var fill = _fills[i];
                if (symbol is not null && !string.Equals(fill.Symbol, symbol, StringComparison.OrdinalIgnoreCase)) continue;
                if (fill.Public || (viewerUserKey is not null && fill.UserKey == viewerUserKey)) result.Add(fill);
            }
        }

        return result;
    }

    /// <summary>
    /// The newest fill added after <paramref name="afterSequence"/> that the viewer may see
    /// (public, or the viewer's own), or null.
    /// </summary>
    public FillRecord? LatestVisibleSince(long afterSequence, string? viewerUserKey)
    {
        lock (_sync)
        {
            for (var i = _recent.Count - 1; i >= 0 && _recent[i].Sequence > afterSequence; i--)
            {
                var fill = _recent[i].Fill;
                if (fill.Public || (viewerUserKey is not null && fill.UserKey == viewerUserKey)) return fill;
            }

            return null;
        }
    }

    /// <summary>24h statistics per symbol over ALL real fills (identities are not exposed by an aggregate).</summary>
    public IReadOnlyDictionary<string, MarketFlow> GetFlows(DateTimeOffset now)
    {
        var from = now.AddHours(-24).ToUnixTimeSeconds();
        var acc = new Dictionary<string, (double Volume, int Tx, int Buys, int Sells, HashSet<string> Traders)>(StringComparer.OrdinalIgnoreCase);

        lock (_sync)
        {
            for (var i = _fills.Count - 1; i >= 0; i--)
            {
                var fill = _fills[i];
                if (fill.TimeUnix < from) break;

                if (!acc.TryGetValue(fill.Symbol, out var a)) a = (0, 0, 0, 0, new HashSet<string>(StringComparer.Ordinal));
                a.Volume += fill.NotionalUsd;
                a.Tx++;
                if (fill.IsBuyDeal) a.Buys++;
                else a.Sells++;
                a.Traders.Add(fill.TraderId);
                acc[fill.Symbol] = a;
            }
        }

        return acc.ToDictionary(
            kv => kv.Key,
            kv => new MarketFlow(Math.Round(kv.Value.Volume, 2), kv.Value.Tx, kv.Value.Buys, kv.Value.Sells, kv.Value.Traders),
            StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>Number of fills per trader during the last 24 hours.</summary>
    public IReadOnlyDictionary<string, int> GetTraderFillCounts(DateTimeOffset now)
    {
        var from = now.AddHours(-24).ToUnixTimeSeconds();
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        lock (_sync)
        {
            for (var i = _fills.Count - 1; i >= 0; i--)
            {
                var fill = _fills[i];
                if (fill.TimeUnix < from) break;
                counts[fill.TraderId] = counts.GetValueOrDefault(fill.TraderId) + 1;
            }
        }

        return counts;
    }

    public void Prune(DateTimeOffset now)
    {
        var memoryCutoff = (now - MemoryWindow).ToUnixTimeSeconds();
        lock (_sync)
        {
            var remove = 0;
            while (remove < _fills.Count && _fills[remove].TimeUnix < memoryCutoff) remove++;
            if (remove > 0)
            {
                for (var i = 0; i < remove; i++) _ids.Remove(_fills[i].FillId);
                _fills.RemoveRange(0, remove);
            }
        }

        _db.Execute("DELETE FROM arena_fills WHERE time < $t", ("$t", (now - DiskWindow).ToUnixTimeSeconds()));
    }

    private void Load()
    {
        var from = (_time.GetUtcNow() - MemoryWindow).ToUnixTimeSeconds();
        var rows = _db.Query(
            "SELECT data FROM arena_fills WHERE time >= $t ORDER BY time, rowid",
            r => AccountStore.FromJson<FillRecord>(r.GetString(0)), ("$t", from));
        foreach (var fill in rows)
        {
            if (_ids.Add(fill.FillId)) _fills.Add(fill);
        }
    }
}
