namespace QuantMonitor.Api.Arena;

public static class AccountKinds
{
    /// <summary>A strategy trading a real-money account.</summary>
    public const string LiveStrategy = "LIVE_STRATEGY";

    /// <summary>A strategy without real money: shadow (virtual fills), a test / demo account, or the Demo simulator.</summary>
    public const string ShadowStrategy = "SHADOW_STRATEGY";

    /// <summary>Broker orders from a designated test, demo or contest account.</summary>
    public const string TestStrategy = "TEST_STRATEGY";

    /// <summary>A user's paper account (virtual funds).</summary>
    public const string PaperUser = "PAPER_USER";

    /// <summary>
    /// Broker orders from an account whose money is not established (e.g. a REAL account that is neither verified nor
    /// marked as test). Shown as simulated, never as real money.
    /// </summary>
    public const string Unverified = "UNVERIFIED";

    /// <summary>Everything except a real-money strategy is simulated and must be labelled as such.</summary>
    public static bool IsSimulated(string accountKind) => accountKind != LiveStrategy;
}

/// <summary>An open position of a strategy, mapped to an arena symbol.</summary>
public sealed record StrategyPositionView(
    string Key,
    string Symbol,
    bool IsLong,
    double Lots,
    double PriceOpen,
    double StopLoss,
    double TakeProfit,
    long OpenTimeUnix,
    double FloatingUsd);

/// <summary>A strategy as the arena sees it, whatever feed it comes from.</summary>
public sealed record StrategyView(
    string TraderId,
    string Name,
    string Tag,
    string AccountKind,
    string PrimarySymbol,
    string? LinkedStrategyId,      // id on the monitor pages (embeds the MT5 login: signed-in callers only)
    bool Online,
    double EquityUsd,
    double Return30dPct,
    double RealizedPnlUsd,
    double UnrealizedPnlUsd,
    double WinRatePct,
    double ProfitFactor,
    double MaxDrawdownPct,
    int TotalTrades,
    double AvgLongLots,
    double AvgShortLots,
    bool ZeroOvernightCompliant,
    IReadOnlyList<StrategyPositionView> Positions,
    string? CopyBlockedReason = null,   // e.g. the strategy trades a symbol the arena does not list
    string AccountCurrency = "USD")
{
    public bool IsSimulated => AccountKinds.IsSimulated(AccountKind);
}

/// <summary>
/// The arena leaderboard's one 30-day return caliber for every trader source: the equity change over the trailing
/// 30 days divided by the equity at the start of that window (deposits and withdrawals excluded). The monitor feed
/// reads both ends off its normalized equity curve; the library derives the window start from the strategy's
/// sub-ledger (equity now minus the P&L made inside the window).
/// </summary>
public static class ArenaReturns
{
    public const int WindowDays = 30;

    /// <param name="equityNow">Equity now (closed P&L plus floating).</param>
    /// <param name="changeInWindow">P&L made inside the window: closed in it plus the current floating P&L.</param>
    public static double TrailingReturnPct(double equityNow, double changeInWindow)
    {
        var windowStart = equityNow - changeInWindow;
        return windowStart > 0 ? Math.Round(changeInWindow / windowStart * 100.0, 2) : 0;
    }
}

/// <summary>The strategy library's instances by MT5 login and magic, so each strategy is one arena trader.</summary>
public interface ILibraryInstanceDirectory
{
    /// <summary>
    /// True when a library instance publishes this monitor account's strategy: an instance with this magic on this
    /// login (or with this magic when its telemetry names no login), or, for magic 0 (the account has not traded
    /// yet, so the Manager API sees no magic), an instance on this login.
    /// </summary>
    bool Publishes(ulong login, ulong magic);
}

/// <summary>A feed of strategy traders: monitor accounts (MT5 Manager / bridge / Demo) or the strategy library.</summary>
public interface IStrategyTraderSource
{
    IReadOnlyList<StrategyView> Views { get; }

    /// <summary>A strategy really opened a position.</summary>
    event Action<LeaderOpenEvent>? LeaderOpened;

    /// <summary>A strategy partially reduced an open position.</summary>
    event Action<LeaderReduceEvent>? LeaderReduced;

    /// <summary>A strategy's position is completely closed.</summary>
    event Action<LeaderCloseEvent>? LeaderClosed;

    /// <summary>
    /// Leader position keys that followers still mirror for a trader (set by copy trading), so a feed can detect
    /// positions that were closed while nobody was watching.
    /// </summary>
    Func<string, IReadOnlyCollection<string>>? FollowedKeys { get; set; }
}

/// <summary>All strategy traders of the arena, across feeds.</summary>
public sealed class StrategyUniverse
{
    private readonly IStrategyTraderSource[] _sources;

    public StrategyUniverse(IEnumerable<IStrategyTraderSource> sources)
    {
        _sources = sources.ToArray();
        foreach (var source in _sources)
        {
            source.LeaderOpened += e => LeaderOpened?.Invoke(e);
            source.LeaderReduced += e => LeaderReduced?.Invoke(e);
            source.LeaderClosed += e => LeaderClosed?.Invoke(e);
        }
    }

    public event Action<LeaderOpenEvent>? LeaderOpened;
    public event Action<LeaderReduceEvent>? LeaderReduced;
    public event Action<LeaderCloseEvent>? LeaderClosed;

    public IReadOnlyList<StrategyView> Views
    {
        get
        {
            if (_sources.Length == 1) return _sources[0].Views;
            var all = new List<StrategyView>();
            foreach (var source in _sources) all.AddRange(source.Views);
            return all;
        }
    }

    public StrategyView? Find(string traderId)
    {
        foreach (var source in _sources)
        {
            foreach (var view in source.Views)
            {
                if (view.TraderId == traderId) return view;
            }
        }

        return null;
    }

    public void SetFollowedKeys(Func<string, IReadOnlyCollection<string>> provider)
    {
        foreach (var source in _sources) source.FollowedKeys = provider;
    }
}
