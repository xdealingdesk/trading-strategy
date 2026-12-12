using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>How a trader is shown next to a fill, a callout or a copy task.</summary>
public sealed record TraderCard(
    string TraderId,
    string Handle,
    string DisplayName,
    string Badge,
    string AvatarColor,
    string Initials,
    string AccountKind,
    double WinRatePct,
    bool Copyable,
    string? StrategyId = null,
    string? UserKey = null,
    string? CopyBlockedReason = null);

/// <summary>
/// The people and machines of the arena. There are exactly two kinds of traders, and both are real:
/// (a) published strategies (monitor accounts and strategy-library instances),
/// (b) paper users who opted in to a public profile – shown by their handle, never by e-mail.
/// Every statistic comes from real trades; followers are real copy tasks.
/// </summary>
public sealed class TraderDirectory
{
    private static readonly string[] Palette =
    [
        "#F2C366", "#86D99F", "#6FB7F2", "#E58FB6", "#B79CF2", "#F29E6F", "#5FD3C8", "#D9D36A", "#F27F7F", "#8FA8F2"
    ];

    private readonly StrategyUniverse _strategies;
    private readonly AccountStore _store;
    private readonly TradingEngine _engine;
    private readonly CopyTaskStore _tasks;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;
    private readonly Dictionary<string, (string Symbol, DateTimeOffset At)> _primarySymbolCache = new(StringComparer.Ordinal);

    public TraderDirectory(
        StrategyUniverse strategies,
        AccountStore store,
        TradingEngine engine,
        CopyTaskStore tasks,
        IOptions<ArenaOptions> options,
        TimeProvider time)
    {
        _strategies = strategies;
        _store = store;
        _engine = engine;
        _tasks = tasks;
        _options = options.Value;
        _time = time;
    }

    /// <summary>Stable pseudonym of a user without a public handle.</summary>
    public static string AnonymousHandle(string userKey) =>
        "trader-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("tx-anon:" + userKey)))[..6];

    public static bool IsPublic(UserProfile? profile) => profile is { PublicProfile: true, Handle: not null };

    public StrategyUniverse Strategies => _strategies;

    /// <summary>Resolves a trader id for display. Unknown ids return null.</summary>
    public TraderCard? Find(string traderId, string? viewerUserKey = null)
    {
        if (_strategies.Find(traderId) is { } strategy) return StrategyCard(strategy);

        lock (_store.Gate)
        {
            var userKey = _store.UserKeyOfTrader(traderId);
            return userKey is null ? null : UserCard(userKey, viewerUserKey);
        }
    }

    public TraderCard StrategyCard(StrategyView view) =>
        new(
            TraderId: view.TraderId,
            Handle: Slug(view.Name),
            DisplayName: view.Name,
            Badge: "EA",
            AvatarColor: ColorOf(view.TraderId),
            Initials: InitialsOf(StripDemoPrefix(view.Name)),
            AccountKind: view.AccountKind,
            WinRatePct: view.WinRatePct,
            Copyable: view.CopyBlockedReason is null,
            StrategyId: view.LinkedStrategyId,
            CopyBlockedReason: view.CopyBlockedReason);

    /// <summary>Card of a paper user. Users without a public profile get a pseudonym and cannot be copied.</summary>
    public TraderCard UserCard(string userKey, string? viewerUserKey = null)
    {
        lock (_store.Gate)
        {
            var profile = _store.FindProfile(userKey);
            var isPublic = IsPublic(profile);
            var account = PrimaryRankedAccount(userKey);
            var traderId = AccountStore.TraderIdOf(userKey);
            var handle = isPublic ? profile!.Handle! : AnonymousHandle(userKey);
            var isSelf = viewerUserKey is not null && viewerUserKey == userKey;

            return new TraderCard(
                TraderId: traderId,
                Handle: handle,
                DisplayName: handle,
                Badge: isSelf ? "SELF" : account is not null && _engine.GetRank(account) == 1 ? "TOP1" : "PAPER",
                AvatarColor: ColorOf(traderId),
                Initials: InitialsOf(handle),
                AccountKind: AccountKinds.PaperUser,
                WinRatePct: account is { ClosedCount: > 0 } ? Math.Round(account.WinCount * 100.0 / account.ClosedCount, 1) : 0,
                Copyable: isPublic && account is not null,
                UserKey: userKey);
        }
    }

    /// <summary>
    /// The account that represents a user in public: the active one when it is ranked, otherwise the ranked
    /// account with the most closed trades. Sandbox accounts are never public (they can be reset).
    /// </summary>
    public AccountState? PrimaryRankedAccount(string userKey)
    {
        lock (_store.Gate)
        {
            var ranked = _options.ResolveAccountModes().Where(m => m.Ranked).Select(m => m.Mode).ToList();
            var profile = _store.FindProfile(userKey);
            if (profile is not null && ranked.Contains(profile.ActiveMode) && _store.FindAccount(userKey, profile.ActiveMode) is { } active)
            {
                return active;
            }

            return ranked
                .Select(mode => _store.FindAccount(userKey, mode))
                .Where(a => a is not null)
                .OrderByDescending(a => a!.ClosedCount)
                .FirstOrDefault();
        }
    }

    /// <summary>Equity of a leader in USD (PROPORTIONAL copy sizing), or null when unknown.</summary>
    public double? LeaderEquity(string traderId)
    {
        if (_strategies.Find(traderId) is { } strategy) return strategy.EquityUsd > 0 ? strategy.EquityUsd : null;

        lock (_store.Gate)
        {
            var userKey = _store.UserKeyOfTrader(traderId);
            var account = userKey is null ? null : PrimaryRankedAccount(userKey);
            return account is null ? null : _engine.Equity(account);
        }
    }

    /// <summary>All traders: published strategies first, then public paper users; each group by 30-day return.</summary>
    public IReadOnlyList<SmartTraderProfileDto> GetTraders(string? viewerUserKey, bool viewerIsSignedIn)
    {
        var result = new List<SmartTraderProfileDto>();

        foreach (var view in _strategies.Views.OrderByDescending(v => v.Return30dPct))
        {
            var card = StrategyCard(view);
            result.Add(new SmartTraderProfileDto(
                TraderId: card.TraderId,
                Handle: card.Handle,
                DisplayName: card.DisplayName,
                Badge: card.Badge,
                AvatarColor: card.AvatarColor,
                Initials: card.Initials,
                PrimarySymbol: view.PrimarySymbol,
                IsOfficialEa: true,
                // The monitor id embeds the MT5 login: only signed-in callers get the link to the monitor page.
                LinkedStrategyId: viewerIsSignedIn ? view.LinkedStrategyId : null,
                EquityUsd: Math.Round(view.EquityUsd, 2),
                Return30dPct: view.Return30dPct,
                RealizedPnlUsd: Math.Round(view.RealizedPnlUsd, 2),
                UnrealizedPnlUsd: Math.Round(view.UnrealizedPnlUsd, 2),
                WinRatePct: view.WinRatePct,
                ProfitFactor: view.ProfitFactor,
                MaxDrawdownPct: view.MaxDrawdownPct,
                FollowersCount: _tasks.FollowersOf(card.TraderId),
                TotalTrades: view.TotalTrades,
                AvgLongLots: view.AvgLongLots,
                AvgShortLots: view.AvgShortLots,
                ZeroOvernightCompliant: view.ZeroOvernightCompliant,
                AccountKind: view.AccountKind,
                Copyable: card.Copyable,
                CopyBlockedReason: card.CopyBlockedReason));
        }

        lock (_store.Gate)
        {
            var now = _time.GetUtcNow();
            var users = new List<SmartTraderProfileDto>();
            foreach (var profile in _store.Profiles.Where(IsPublic))
            {
                var account = PrimaryRankedAccount(profile.UserKey);
                if (account is null) continue;

                var card = UserCard(profile.UserKey, viewerUserKey);
                var equity = _engine.Equity(account);
                var floating = equity - account.Balance;
                var realized30d = _store.RealizedNetSince(account.UserKey, account.Mode, now.AddDays(-30).ToUnixTimeSeconds());

                users.Add(new SmartTraderProfileDto(
                    TraderId: card.TraderId,
                    Handle: card.Handle,
                    DisplayName: card.DisplayName,
                    Badge: card.Badge,
                    AvatarColor: card.AvatarColor,
                    Initials: card.Initials,
                    PrimarySymbol: PrimarySymbol(account, now),
                    IsOfficialEa: false,
                    LinkedStrategyId: null,
                    EquityUsd: Math.Round(equity, 2),
                    Return30dPct: account.InitialCapital > 0 ? Math.Round((realized30d + floating) / account.InitialCapital * 100.0, 2) : 0,
                    RealizedPnlUsd: Math.Round(account.RealizedNet, 2),
                    UnrealizedPnlUsd: Math.Round(floating, 2),
                    WinRatePct: card.WinRatePct,
                    ProfitFactor: TradingEngine.ProfitFactor(account.GrossProfit, account.GrossLoss),
                    MaxDrawdownPct: Math.Round(account.MaxDrawdownPct, 2),
                    FollowersCount: _tasks.FollowersOf(card.TraderId),
                    TotalTrades: account.ClosedCount,
                    AvgLongLots: account.LongTrades > 0 ? Math.Round(account.LongLots / account.LongTrades, 2) : 0,
                    AvgShortLots: account.ShortTrades > 0 ? Math.Round(account.ShortLots / account.ShortTrades, 2) : 0,
                    ZeroOvernightCompliant: account.TotalSwap == 0 && account.Positions.All(p => p.Swap == 0),
                    AccountKind: AccountKinds.PaperUser,
                    Copyable: card.Copyable,
                    CopyBlockedReason: card.CopyBlockedReason));
            }

            result.AddRange(users.OrderByDescending(u => u.Return30dPct));
        }

        return result;
    }

    private string PrimarySymbol(AccountState account, DateTimeOffset now)
    {
        var key = account.UserKey + "|" + account.Mode;
        if (_primarySymbolCache.TryGetValue(key, out var cached) && (now - cached.At).Duration() < TimeSpan.FromSeconds(60))
        {
            return cached.Symbol;
        }

        var symbol = _store.MostTradedSymbol(account.UserKey, account.Mode)
                     ?? account.Positions.FirstOrDefault()?.Symbol
                     ?? string.Empty;
        _primarySymbolCache[key] = (symbol, now);
        return symbol;
    }

    public static string ColorOf(string traderId)
    {
        var hash = 17;
        foreach (var c in traderId) hash = unchecked(hash * 31 + c);
        return Palette[(hash & 0x7FFFFFFF) % Palette.Length];
    }

    private static string StripDemoPrefix(string name) =>
        name.StartsWith("[DEMO]", StringComparison.OrdinalIgnoreCase) ? name[6..].Trim() : name;

    /// <summary>"[DEMO] GR-Quant-S1 SuperTrend+EMA" → "DEMO_GR_Quant_S1_SuperTrend_EMA".</summary>
    private static string Slug(string name)
    {
        var sb = new StringBuilder(name.Length);
        foreach (var c in name)
        {
            if (char.IsLetterOrDigit(c)) sb.Append(c);
            else if (sb.Length > 0 && sb[^1] != '_') sb.Append('_');
        }

        var slug = sb.ToString().Trim('_');
        if (slug.Length > 32) slug = slug[..32].TrimEnd('_');
        return slug.Length > 0 ? slug : "strategy";
    }

    private static string InitialsOf(string name)
    {
        var words = name.Split([' ', '-', '_', '.', '+'], StringSplitOptions.RemoveEmptyEntries)
            .Where(w => char.IsLetterOrDigit(w[0]))
            .ToList();
        if (words.Count == 0) return "?";
        var initials = words.Count == 1
            ? words[0][..Math.Min(2, words[0].Length)]
            : string.Concat(words[0][0], words[1][0]);
        return initials.ToUpperInvariant();
    }
}
