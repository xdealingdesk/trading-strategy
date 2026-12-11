namespace QuantMonitor.Api.Arena;

public static class AccountKinds
{
    /// <summary>A strategy trading a real-money account.</summary>
    public const string LiveStrategy = "LIVE_STRATEGY";

    /// <summary>A strategy without real money: shadow (virtual fills), a test / demo account, or the Demo simulator.</summary>
    public const string ShadowStrategy = "SHADOW_STRATEGY";

    /// <summary>A user's paper account (virtual funds).</summary>
    public const string PaperUser = "PAPER_USER";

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
    string? CopyBlockedReason = null)   // e.g. the strategy trades a symbol the arena does not list
{
    public bool IsSimulated => AccountKinds.IsSimulated(AccountKind);
}

/// <summary>A feed of strategy traders: monitor accounts (MT5 Manager / bridge / Demo) or the strategy library.</summary>
public interface IStrategyTraderSource
{
    IReadOnlyList<StrategyView> Views { get; }

    /// <summary>A strategy really opened a position.</summary>
    event Action<LeaderOpenEvent>? LeaderOpened;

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
            source.LeaderClosed += e => LeaderClosed?.Invoke(e);
        }
    }

    public event Action<LeaderOpenEvent>? LeaderOpened;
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
