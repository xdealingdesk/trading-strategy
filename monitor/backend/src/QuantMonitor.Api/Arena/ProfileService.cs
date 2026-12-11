using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>The caller's public identity (handle only, never e-mail) and the real leaderboard.</summary>
public sealed partial class ProfileService
{
    private readonly AccountStore _store;
    private readonly TradingEngine _engine;
    private readonly ArenaOptions _options;

    public ProfileService(AccountStore store, TradingEngine engine, IOptions<ArenaOptions> options)
    {
        _store = store;
        _engine = engine;
        _options = options.Value;
    }

    [GeneratedRegex("^[A-Za-z0-9_]{3,20}$")]
    private static partial Regex HandlePattern();

    public ArenaProfileDto Get(string userKey)
    {
        lock (_engine.Gate)
        {
            var profile = _store.GetOrCreateProfile(userKey);
            var mode = _store.GetActiveAccount(userKey).Mode;
            return ToDto(profile, mode);
        }
    }

    public (bool Ok, string? Error, ArenaProfileDto? Profile) Update(string userKey, UpdateArenaProfileRequest req)
    {
        lock (_engine.Gate)
        {
            var profile = _store.GetOrCreateProfile(userKey);
            var handle = profile.Handle;

            if (req.Handle is not null)
            {
                var requested = req.Handle.Trim();
                if (requested.Length == 0)
                {
                    handle = null;
                }
                else
                {
                    if (!HandlePattern().IsMatch(requested))
                    {
                        return (false, "A handle has 3 to 20 characters: letters, digits and '_'.", null);
                    }

                    if (requested.StartsWith("trader-", StringComparison.OrdinalIgnoreCase) || _store.IsHandleTaken(requested, userKey))
                    {
                        return (false, "This handle is not available.", null);
                    }

                    handle = requested;
                }
            }

            var makePublic = req.PublicProfile ?? profile.PublicProfile;
            if (makePublic && handle is null) return (false, "Choose a handle before making the profile public.", null);

            profile.Handle = handle;
            profile.PublicProfile = makePublic;
            if (req.ZeroOvernightDefault is { } zeroOvernight) profile.ZeroOvernightDefault = zeroOvernight;
            _store.SaveProfile(profile);
            return (true, null, ToDto(profile, _store.GetActiveAccount(userKey).Mode));
        }
    }

    /// <summary>Ranked accounts of one mode by return %, with the minimum number of closed trades.</summary>
    public (bool Ok, string? Error, IReadOnlyList<LeaderboardEntryDto> Rows) Leaderboard(string? mode, int? limit, string? viewerUserKey)
    {
        var modeOptions = string.IsNullOrWhiteSpace(mode)
            ? _options.ResolveAccountModes().FirstOrDefault(m => m.Ranked)
            : _options.FindAccountMode(mode);
        if (modeOptions is null) return (false, $"Unknown account mode '{mode}'.", []);
        if (!modeOptions.Ranked) return (false, $"{modeOptions.Mode} is not a ranked mode.", []);

        lock (_engine.Gate)
        {
            var rows = _engine.GetRanking(modeOptions.Mode, Math.Clamp(limit ?? 50, 1, 200));
            return (true, null, rows.Select(r =>
            {
                var profile = _store.FindProfile(r.UserKey);
                var isPublic = TraderDirectory.IsPublic(profile);
                return new LeaderboardEntryDto(
                    Rank: r.Rank,
                    TraderId: isPublic ? AccountStore.TraderIdOf(r.UserKey) : null,
                    Handle: isPublic ? profile!.Handle! : TraderDirectory.AnonymousHandle(r.UserKey),
                    AccountKind: AccountKinds.PaperUser,
                    ReturnPct: r.ReturnPct,
                    NetPnl: r.NetPnl,
                    Trades: r.Trades,
                    WinRatePct: r.WinRatePct,
                    MaxDrawdownPct: r.MaxDrawdownPct,
                    IsSelf: viewerUserKey is not null && r.UserKey == viewerUserKey);
            }).ToList());
        }
    }

    private static ArenaProfileDto ToDto(UserProfile profile, string activeMode) =>
        new(AccountStore.TraderIdOf(profile.UserKey), profile.Handle, profile.PublicProfile, profile.ZeroOvernightDefault,
            profile.ArenaPoints, activeMode);
}
