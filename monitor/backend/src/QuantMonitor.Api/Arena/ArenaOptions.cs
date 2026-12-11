namespace QuantMonitor.Api.Arena;

/// <summary>Configuration of the paper-trading arena (section "Arena").</summary>
public sealed class ArenaOptions
{
    public const string SectionName = "Arena";

    /// <summary>
    /// SQLite file of the arena. Empty = "arena_live.db" / "arena_demo.db" next to Monitor:SnapshotDbPath
    /// (simulated and live data never share a file). ":memory:" is supported for tests.
    /// </summary>
    public string DbPath { get; set; } = string.Empty;

    /// <summary>Interval of the single engine loop (SL/TP, stop-out, cutoff, swap, pushes).</summary>
    public int EngineIntervalMs { get; set; } = 1000;

    /// <summary>A quote older than this is STALE: no fills, no SL/TP triggers, no modifications.</summary>
    public int QuoteStaleSeconds { get; set; } = 15;

    /// <summary>Delayed Yahoo proxy quotes (labelled DELAYED_PROXY). null = allowed in Development only.</summary>
    public bool? AllowProxyQuotes { get; set; }

    /// <summary>
    /// Broker quote files (tradingx_live_quotes.json of the MT5 terminal / of the bridge poller), first fresh file wins.
    /// Empty = StrategyLibrary:TelemetryDir, the legacy terminal folder of the Administrator account and the folder of
    /// Monitor:RealMt5:SnapshotPath.
    /// </summary>
    public List<string> QuoteFiles { get; set; } = [];

    /// <summary>The one commission setting: USD per lot per side (charged on open and on close).</summary>
    public double CommissionPerLotPerSideUsd { get; set; } = 3.5;

    /// <summary>Margin level (equity / used margin * 100) below which positions are liquidated.</summary>
    public double StopOutMarginLevelPct { get; set; } = 50;

    public int MaxOpenPositions { get; set; } = 20;

    public string DefaultAccountMode { get; set; } = "RANKED_100X";

    /// <summary>Empty = built-in SANDBOX / RANKED_100X / PRO_500X (see <see cref="ResolveAccountModes"/>).</summary>
    public List<AccountModeOptions> AccountModes { get; set; } = [];

    public ArenaFeatureOptions Features { get; set; } = new();
    public ZeroOvernightCutoffOptions ZeroOvernightCutoff { get; set; } = new();

    /// <summary>Swap rollover, local time in <see cref="ZeroOvernightCutoffOptions.TimeZone"/>.</summary>
    public string RolloverLocalTime { get; set; } = "17:00";

    /// <summary>Day of week (0 = Sunday) whose rollover charges triple swap.</summary>
    public int TripleSwapDayOfWeek { get; set; } = 3;

    public string? Disclaimer { get; set; } =
        "Paper trading with virtual funds only. Nothing here is investment advice. CFDs are leveraged products and "
        + "simulated results do not predict real trading results.";

    /// <summary>Closed trades a ranked account needs before it appears on the leaderboard.</summary>
    public int LeaderboardMinClosedTrades { get; set; } = 5;

    public int OrderRateLimitPerMinute { get; set; } = 60;
    public int CalloutRateLimitPerMinute { get; set; } = 5;
    public int SocialWritesPerMinute { get; set; } = 30;
    public int CalloutMaxLength { get; set; } = 500;

    /// <summary>Days of self-aggregated M1 bars kept in SQLite.</summary>
    public int BarRetentionDays { get; set; } = 30;

    /// <summary>Account-group keywords that mark a strategy account as SHADOW (empty = test, demo, contest).</summary>
    public List<string> ShadowGroupKeywords { get; set; } = [];

    /// <summary>Per-symbol overrides, e.g. Arena:Symbols:XAUUSD:SwapLongUsdPerLot.</summary>
    public Dictionary<string, SymbolOverrideOptions> Symbols { get; set; } = new(StringComparer.OrdinalIgnoreCase);

    public ArenaPointsOptions Points { get; set; } = new();
    public FlashOptions Flash { get; set; } = new();

    public IReadOnlyList<AccountModeOptions> ResolveAccountModes()
    {
        var configured = AccountModes
            .Where(m => !string.IsNullOrWhiteSpace(m.Mode) && m.Leverage > 0 && m.InitialCapital > 0)
            .GroupBy(m => m.Mode.Trim().ToUpperInvariant())
            .Select(g => g.Last() with { Mode = g.Key })
            .ToList();
        if (configured.Count > 0) return configured;

        return
        [
            new AccountModeOptions { Mode = "SANDBOX", Leverage = 100, InitialCapital = 100_000, Ranked = false, Resettable = true },
            new AccountModeOptions { Mode = "RANKED_100X", Leverage = 100, InitialCapital = 100_000, Ranked = true, Resettable = false },
            new AccountModeOptions { Mode = "PRO_500X", Leverage = 500, InitialCapital = 100_000, Ranked = true, Resettable = false }
        ];
    }

    public AccountModeOptions? FindAccountMode(string? mode)
    {
        if (string.IsNullOrWhiteSpace(mode)) return null;
        var key = mode.Trim();
        return ResolveAccountModes().FirstOrDefault(m => string.Equals(m.Mode, key, StringComparison.OrdinalIgnoreCase));
    }

    public AccountModeOptions ResolveDefaultAccountMode()
    {
        var modes = ResolveAccountModes();
        return FindAccountMode(DefaultAccountMode) ?? modes.FirstOrDefault(m => m.Ranked) ?? modes[0];
    }

    public IReadOnlyList<string> ResolveShadowGroupKeywords() =>
        ShadowGroupKeywords.Count > 0 ? ShadowGroupKeywords : ["test", "demo", "contest"];
}

public sealed record AccountModeOptions
{
    public string Mode { get; set; } = string.Empty;
    public int Leverage { get; set; } = 100;
    public double InitialCapital { get; set; } = 100_000;

    /// <summary>Counts for the leaderboard and <c>rankPosition</c>.</summary>
    public bool Ranked { get; set; }

    /// <summary>Only resettable (sandbox) modes accept <c>resetBalance</c>.</summary>
    public bool Resettable { get; set; }
}

public sealed class ArenaFeatureOptions
{
    /// <summary>Binary-option style points game. Off by default: its routes return 404.</summary>
    public bool FlashPredict { get; set; }
    public bool Callouts { get; set; } = true;
    public bool CopyTrade { get; set; } = true;
    public bool BarReplay { get; set; } = true;
}

public sealed class ZeroOvernightCutoffOptions
{
    public string TimeZone { get; set; } = "America/New_York";
    public string LocalTime { get; set; } = "16:55";
}

public sealed class SymbolOverrideOptions
{
    /// <summary>USD per lot per night credited (+) or charged (-) to LONG positions at rollover.</summary>
    public double? SwapLongUsdPerLot { get; set; }
    public double? SwapShortUsdPerLot { get; set; }

    /// <summary>Minimum SL/TP distance from the market in points (ticks).</summary>
    public double? MinStopDistancePoints { get; set; }
    public double? MaxLot { get; set; }
    public bool? Enabled { get; set; }
}

public sealed class ArenaPointsOptions
{
    public int Starting { get; set; }
    public int WinClose { get; set; } = 20;
    public int WinCloseZeroOvernight { get; set; } = 35;

    /// <summary>A winning close only earns points when the position was held at least this long.</summary>
    public int MinHoldSeconds { get; set; } = 60;
}

public sealed class FlashOptions
{
    public int RoundSeconds { get; set; } = 300;
    public int LockSeconds { get; set; } = 10;

    /// <summary>Fixed, published payout multiplier on the stake (stake included).</summary>
    public double PayoutMultiplier { get; set; } = 1.9;
    public int MinStakePts { get; set; } = 10;
    public int MaxStakePts { get; set; } = 5000;
}
