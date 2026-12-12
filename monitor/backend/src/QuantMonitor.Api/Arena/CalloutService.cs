using System.Text;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// Callouts are written by users only: persisted, sanitized and length-limited (the route is rate-limited).
/// <c>verifiedPosition</c> is true only when the author really held the referenced position; likes and views
/// are real counters (one like per user, one view per viewer).
/// </summary>
public sealed class CalloutService
{
    private const int MaxInMemory = 2000;

    private readonly object _sync = new();
    private readonly List<CalloutState> _callouts = [];          // newest first
    private readonly HashSet<(string CalloutId, string Viewer)> _views = [];
    private readonly HashSet<string> _dirty = new(StringComparer.Ordinal);
    private readonly ArenaDatabase _db;
    private readonly AccountStore _store;
    private readonly TradingEngine _engine;
    private readonly TraderDirectory _directory;
    private readonly CopyTaskStore _tasks;
    private readonly SymbolCatalog _catalog;
    private readonly MarketDataService _market;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;

    public CalloutService(
        ArenaDatabase db,
        AccountStore store,
        TradingEngine engine,
        TraderDirectory directory,
        CopyTaskStore tasks,
        SymbolCatalog catalog,
        MarketDataService market,
        IOptions<ArenaOptions> options,
        TimeProvider time)
    {
        _db = db;
        _store = store;
        _engine = engine;
        _directory = directory;
        _tasks = tasks;
        _catalog = catalog;
        _market = market;
        _options = options.Value;
        _time = time;

        _callouts.AddRange(_db.Query(
            "SELECT data FROM arena_callouts ORDER BY created_at DESC, rowid DESC LIMIT $l",
            r => AccountStore.FromJson<CalloutState>(r.GetString(0)), ("$l", MaxInMemory)));
    }

    public int Count
    {
        get
        {
            lock (_sync) return _callouts.Count;
        }
    }

    public (bool Ok, string? Error, CalloutPostDto? Callout) Create(string userKey, CreateCalloutRequest req)
    {
        if (!_catalog.TryGetListed(req.Symbol, out var spec)) return (false, $"Unknown symbol '{req.Symbol}'.", null);

        bool isLong;
        switch (req.Side?.Trim().ToUpperInvariant())
        {
            case "LONG" or "BUY": isLong = true; break;
            case "SHORT" or "SELL": isLong = false; break;
            default: return (false, "Side must be LONG or SHORT.", null);
        }

        var content = Sanitize(req.Content);
        var maxLength = Math.Max(1, _options.CalloutMaxLength);
        if (content.Length == 0) return (false, "A callout needs some text.", null);
        if (content.Length > maxLength) return (false, $"A callout can be at most {maxLength} characters (this one has {content.Length}).", null);

        var callout = new CalloutState
        {
            UserKey = userKey,
            Symbol = spec.Symbol,
            IsLong = isLong,
            Content = content,
            CreatedUnix = _time.GetUtcNow().ToUnixTimeSeconds()
        };

        lock (_engine.Gate)
        {
            if (!string.IsNullOrWhiteSpace(req.PositionId))
            {
                // "Verified" means: the author really holds this position, on this symbol and side.
                var position = _store.FindPosition(req.PositionId.Trim());
                if (position is null || position.UserKey != userKey)
                    return (false, "Position not found.", null);
                if (position.Symbol != spec.Symbol || position.IsLong != isLong)
                    return (false, "The referenced position is on a different symbol or side.", null);

                callout.PositionId = position.PositionId;
                callout.Verified = true;
                callout.EntryPrice = position.EntryPrice;
                callout.Lots = position.Lots;
            }
            else
            {
                // No position: the reference is the real market price at the time of posting (0 = no quote).
                var quote = _market.GetQuote(spec.Symbol);
                callout.EntryPrice = quote is null ? 0 : spec.RoundPrice(isLong ? quote.Ask : quote.Bid);
            }

            callout.CalloutId = _store.NextId("call");
        }

        _db.Execute(
            "INSERT INTO arena_callouts(callout_id, user_key, symbol, created_at, data) VALUES ($id, $u, $s, $t, $d)",
            ("$id", callout.CalloutId), ("$u", userKey), ("$s", callout.Symbol), ("$t", callout.CreatedUnix),
            ("$d", AccountStore.ToJson(callout)));

        lock (_sync)
        {
            _callouts.Insert(0, callout);
            if (_callouts.Count > MaxInMemory) _callouts.RemoveRange(MaxInMemory, _callouts.Count - MaxInMemory);
        }

        return (true, null, ToDto(callout, userKey));
    }

    /// <summary>Newest first. Every returned callout counts one view per distinct viewer.</summary>
    public IReadOnlyList<CalloutPostDto> List(string? symbol, int limit, string? viewerUserKey, string viewerKey, bool viewerIsAdmin = false)
    {
        limit = Math.Clamp(limit, 1, 100);
        var normSymbol = string.IsNullOrWhiteSpace(symbol) || symbol.Trim().Equals("ALL", StringComparison.OrdinalIgnoreCase)
            ? null
            : symbol.Trim();
        List<CalloutState> page;
        lock (_sync)
        {
            page = _callouts
                .Where(c => normSymbol is null || string.Equals(c.Symbol, normSymbol, StringComparison.OrdinalIgnoreCase))
                .Take(limit)
                .ToList();

            foreach (var callout in page)
            {
                if (_views.Count > 500_000) _views.Clear();
                if (!_views.Add((callout.CalloutId, viewerKey))) continue;
                callout.Views++;
                _dirty.Add(callout.CalloutId);
            }
        }

        return page.Select(c => ToDto(c, viewerUserKey, viewerIsAdmin)).ToList();
    }

    /// <summary>Toggles the caller's like. Returns null when the callout does not exist.</summary>
    public (bool Liked, int Likes)? ToggleLike(string userKey, string calloutId)
    {
        lock (_sync)
        {
            var callout = _callouts.FirstOrDefault(c => c.CalloutId == calloutId);
            if (callout is null) return null;

            var removed = _db.Execute(
                "DELETE FROM arena_callout_likes WHERE callout_id = $c AND user_key = $u", ("$c", calloutId), ("$u", userKey));
            if (removed == 0)
            {
                _db.Execute("INSERT INTO arena_callout_likes(callout_id, user_key) VALUES ($c, $u)", ("$c", calloutId), ("$u", userKey));
            }

            callout.Likes = (int)_db.Scalar<long>("SELECT COUNT(*) FROM arena_callout_likes WHERE callout_id = $c", ("$c", calloutId));
            Persist(callout);
            return (removed == 0, callout.Likes);
        }
    }

    /// <summary>Removes a callout. Only its author or an administrator may do that.</summary>
    public bool Delete(string userKey, bool isAdmin, string calloutId)
    {
        lock (_sync)
        {
            var callout = _callouts.FirstOrDefault(c => c.CalloutId == calloutId);
            if (callout is null || (!isAdmin && callout.UserKey != userKey)) return false;

            _callouts.Remove(callout);
            _dirty.Remove(calloutId);
            _db.Execute("DELETE FROM arena_callouts WHERE callout_id = $c", ("$c", calloutId));
            _db.Execute("DELETE FROM arena_callout_likes WHERE callout_id = $c", ("$c", calloutId));
            return true;
        }
    }

    /// <summary>Persists view counters that changed since the last flush.</summary>
    public void Flush()
    {
        lock (_sync)
        {
            if (_dirty.Count == 0) return;
            var changed = _callouts.Where(c => _dirty.Contains(c.CalloutId)).ToList();
            _dirty.Clear();
            _db.InTransaction(() =>
            {
                foreach (var callout in changed) Persist(callout);
            });
        }
    }

    private void Persist(CalloutState callout) =>
        _db.Execute("UPDATE arena_callouts SET data = $d WHERE callout_id = $c", ("$d", AccountStore.ToJson(callout)), ("$c", callout.CalloutId));

    private CalloutPostDto ToDto(CalloutState c, string? viewerUserKey, bool viewerIsAdmin = false)
    {
        var author = _directory.UserCard(c.UserKey, viewerUserKey);

        // Live PnL exists only while the verified position is still open.
        double pnl = 0, returnPct = 0;
        if (c.Verified && c.PositionId is not null)
        {
            lock (_engine.Gate)
            {
                if (_store.FindPosition(c.PositionId) is { } position && position.UserKey == c.UserKey)
                {
                    var dto = _engine.ToDto(position);
                    pnl = Math.Round(dto.FloatingPnl + dto.Swap, 2);
                    returnPct = dto.ReturnOnMarginPct;
                }
            }
        }

        var likedByMe = !string.IsNullOrWhiteSpace(viewerUserKey)
            && _db.Scalar<long>(
                "SELECT COUNT(*) FROM arena_callout_likes WHERE callout_id = $c AND user_key = $u",
                ("$c", c.CalloutId), ("$u", viewerUserKey)) > 0;
        var canDelete = !string.IsNullOrWhiteSpace(viewerUserKey)
            && (viewerIsAdmin || string.Equals(c.UserKey, viewerUserKey, StringComparison.Ordinal));

        return new CalloutPostDto(
            CalloutId: c.CalloutId,
            TraderId: author.TraderId,
            Handle: author.Handle,
            Badge: author.Badge,
            AvatarColor: author.AvatarColor,
            Initials: author.Initials,
            FollowersCount: _tasks.FollowersOf(author.TraderId),
            Symbol: c.Symbol,
            Side: c.IsLong ? "LONG" : "SHORT",
            EntryPrice: c.EntryPrice,
            CurrentPnlUsd: pnl,
            CurrentReturnPct: returnPct,
            Lots: c.Lots,
            Content: c.Content,
            Likes: c.Likes,
            Views: c.Views,
            CreatedUnix: c.CreatedUnix,
            VerifiedPosition: c.Verified,
            LikedByMe: likedByMe,
            CanDelete: canDelete);
    }

    /// <summary>Removes control characters and collapses whitespace; the text itself is not rewritten.</summary>
    public static string Sanitize(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return string.Empty;

        try
        {
            text = text.Normalize(NormalizationForm.FormC);
        }
        catch (ArgumentException)
        {
            // Invalid UTF-16 (unpaired surrogates): keep the text as it is, the filter below still applies.
        }

        var sb = new StringBuilder(text.Length);
        var previousWasSpace = false;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (char.IsSurrogate(c))
            {
                // Keep valid pairs (emoji, CJK extensions), drop unpaired halves.
                if (char.IsHighSurrogate(c) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
                {
                    sb.Append(c).Append(text[++i]);
                    previousWasSpace = false;
                }

                continue;
            }

            var isSpace = char.IsWhiteSpace(c);
            if (!isSpace && (char.IsControl(c) || char.GetUnicodeCategory(c) is System.Globalization.UnicodeCategory.Format)) continue;

            if (isSpace)
            {
                if (!previousWasSpace && sb.Length > 0) sb.Append(' ');
                previousWasSpace = true;
            }
            else
            {
                sb.Append(c);
                previousWasSpace = false;
            }
        }

        return sb.ToString().Trim();
    }
}
