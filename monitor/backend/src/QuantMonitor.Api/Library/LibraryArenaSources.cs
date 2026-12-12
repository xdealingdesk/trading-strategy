using QuantMonitor.Api.Arena;

namespace QuantMonitor.Api.Library;

/// <summary>
/// Strategy library instances as arena traders and copy-trading leaders: one trader per magic. Opens and closes come
/// from the signals CSV (paired by ticket); every row of an arena symbol is a tape fill. Rows that were already in
/// the file when the reader first saw them are history (tape back-fill of the last 24 hours, never leader events).
/// </summary>
public sealed class LibraryTraderSource : IStrategyTraderSource
{
    /// <summary>A row older than this is not raised as a leader event even when it is new to the reader.</summary>
    private static readonly TimeSpan EventMaxAge = TimeSpan.FromMinutes(10);

    private readonly SymbolCatalog _catalog;
    private readonly CurrencyConverter _fx;
    private readonly FillFeed _fills;
    private readonly TimeProvider _time;
    private readonly ILogger<LibraryTraderSource> _logger;
    private readonly object _sync = new();
    private readonly Dictionary<string, DateTimeOffset> _openedAt = new(StringComparer.Ordinal);
    private readonly Dictionary<string, double> _openLots = new(StringComparer.Ordinal);
    private readonly HashSet<string> _closed = new(StringComparer.Ordinal);
    private volatile IReadOnlyList<StrategyView> _views = [];

    public LibraryTraderSource(
        StrategyLibraryReader reader, SymbolCatalog catalog, CurrencyConverter fx, FillFeed fills, TimeProvider time,
        ILogger<LibraryTraderSource> logger)
    {
        _catalog = catalog;
        _fx = fx;
        _fills = fills;
        _time = time;
        _logger = logger;
        reader.Polled += OnPolled;
    }

    public IReadOnlyList<StrategyView> Views => _views;
    public event Action<LeaderOpenEvent>? LeaderOpened;
    public event Action<LeaderReduceEvent>? LeaderReduced;
    public event Action<LeaderCloseEvent>? LeaderClosed;
    public Func<string, IReadOnlyCollection<string>>? FollowedKeys { get; set; }

    public static string PositionKey(long magic, long ticket) => $"{StrategyLibraryReader.TraderIdOf(magic)}-{ticket}";

    private void OnPolled(LibraryPoll poll)
    {
        lock (_sync)
        {
            var now = _time.GetUtcNow();
            _views = poll.Instances.Select(v => ToView(v, now)).ToList();
            foreach (var signal in poll.Signals) Process(signal, now);
            Reconcile(poll.Instances);
        }
    }

    private StrategyView ToView(LibraryInstanceView v, DateTimeOffset now)
    {
        var s = v.Snapshot;
        var floating = s.Position?.FloatingPnl ?? 0;
        var since = now.AddDays(-ArenaReturns.WindowDays);
        var realized30d = v.Trades.Where(t => t.ExitUtc >= since).Sum(t => t.Net);
        // Same caliber as the monitor feed (ArenaReturns): TxCore equity = allocated + realized + floating, so the
        // window start is equity minus the P&L made inside the window. Allocated capital is only the fallback.
        var return30d = s.Equity > 0
            ? ArenaReturns.TrailingReturnPct(s.Equity, realized30d + floating)
            : s.AllocatedCapital > 0 ? Math.Round((realized30d + floating) / s.AllocatedCapital * 100.0, 2) : 0;
        var positions = v.ArenaSymbol is null || !v.Online
            ? []
            : (s.Positions ?? []).Where(p => p.Lots > 0).Select(p => new StrategyPositionView(
                Key: PositionKey(v.Magic, p.Ticket),
                Symbol: v.ArenaSymbol,
                IsLong: string.Equals(p.Side, "LONG", StringComparison.OrdinalIgnoreCase),
                Lots: p.Lots,
                PriceOpen: p.Price,
                StopLoss: p.Sl,
                TakeProfit: p.Tp,
                OpenTimeUnix: TelemetryParser.ParseUtc(p.OpenedUtc)?.ToUnixTimeSeconds() ?? 0,
                FloatingUsd: p.Pnl)).ToList();

        return new StrategyView(
            TraderId: v.TraderId,
            Name: $"{v.Name} · {v.Symbol} {s.Timeframe}".Trim(),
            Tag: (s.Family ?? string.Empty).ToUpperInvariant(),
            AccountKind: v.AccountKindFor(v.RunMode),
            PrimarySymbol: v.Symbol,
            LinkedStrategyId: null,
            Online: v.Online,
            EquityUsd: s.Equity,
            Return30dPct: return30d,
            RealizedPnlUsd: s.RealizedPnl,
            UnrealizedPnlUsd: floating,
            WinRatePct: s.WinRatePct,
            ProfitFactor: s.ProfitFactor,
            MaxDrawdownPct: s.MaxDrawdownPct,
            TotalTrades: s.TotalTrades,
            AvgLongLots: AverageLots(v.Trades, "LONG"),
            AvgShortLots: AverageLots(v.Trades, "SHORT"),
            ZeroOvernightCompliant: v.Trades.Count > 0 && v.Trades.All(t => t.Swap == 0),   // no trades proves nothing
            Positions: positions,
            CopyBlockedReason: v.ArenaSymbol is null ? $"{v.Symbol} is not traded in the arena." : null);
    }

    private void Process(LibraryNewSignal signal, DateTimeOffset now)
    {
        var v = signal.Instance;
        var row = signal.Row;
        if (v.ArenaSymbol is null || !_catalog.TryGet(v.ArenaSymbol, out var spec) || row.Lots <= 0 || row.Price <= 0) return;

        var nowUnix = now.ToUnixTimeSeconds();
        var time = Math.Min(nowUnix, row.Utc.ToUnixTimeSeconds());
        if (signal.History && time < nowUnix - 86_400) return;   // back-fill: the last 24 hours only

        var notional = v.ValuePerUnitUsd is { } valuePerUnit
            ? row.Lots * row.Price * valuePerUnit                    // broker contract, never tick_value
            : _fx.NotionalUsd(spec, row.Price, row.Lots) ?? 0;
        _fills.Add(new FillRecord
        {
            FillId = $"L-{v.Magic}-{row.Seq}-{row.Utc.ToUnixTimeSeconds()}",
            TimeUnix = time,
            Symbol = spec.Symbol,
            IsLong = row.IsLong,
            IsClose = !row.IsOpen,
            Lots = row.Lots,
            Price = row.Price,
            NotionalUsd = Math.Round(notional, 2),
            SpreadCostUsd = 0,
            RealizedPnlUsd = row.IsOpen ? null : signal.RealizedNet,
            Reason = row.IsOpen ? "OPEN" : row.Reason.Trim().ToUpperInvariant() is "SL" or "TP" ? row.Reason.Trim().ToUpperInvariant() : row.Reason,
            TraderId = v.TraderId,
            UserKey = null,
            Public = true
        });

        if (signal.History || row.Ticket is not { } ticket || now - row.Utc > EventMaxAge) return;

        var key = PositionKey(v.Magic, ticket);
        if (row.IsOpen)
        {
            _openedAt[key] = row.Utc;
            _openLots[key] = row.Lots;
            Raise(() => LeaderOpened?.Invoke(new LeaderOpenEvent(
                v.TraderId, key, spec.Symbol, row.IsLong, row.Lots, row.Price, row.Sl, row.Tp, v.Snapshot.Equity, v.ValuePerUnitUsd)));
        }
        else
        {
            var openMatch = (v.Snapshot.Positions ?? []).FirstOrDefault(p => p.Ticket == ticket && p.Lots > 0);
            if (openMatch is not null && _openLots.TryGetValue(key, out var prevLots) && openMatch.Lots < prevLots - 1e-6)
            {
                var fraction = Math.Clamp((prevLots - openMatch.Lots) / prevLots, 0.0, 1.0);
                _openLots[key] = openMatch.Lots;
                Raise(() => LeaderReduced?.Invoke(new LeaderReduceEvent(v.TraderId, key, fraction, openMatch.Lots)));
            }
            else if (openMatch is null && _closed.Add(key))
            {
                _openedAt.Remove(key);
                _openLots.Remove(key);
                Raise(() => LeaderClosed?.Invoke(new LeaderCloseEvent(v.TraderId, key)));
            }
        }
    }

    /// <summary>
    /// Copies of a leader position that is no longer in the strategy's fresh snapshot were closed while nobody was
    /// watching (API restart, missed row): close them. A snapshot older than the open is not evidence.
    /// </summary>
    private void Reconcile(IReadOnlyList<LibraryInstanceView> instances)
    {
        if (FollowedKeys is null) return;
        var stillFollowed = new HashSet<string>(StringComparer.Ordinal);
        foreach (var v in instances)
        {
            var followed = FollowedKeys(v.TraderId);
            stillFollowed.UnionWith(followed);
            if (!v.Online || followed.Count == 0) continue;

            var openMap = (v.Snapshot.Positions ?? [])
                .Where(p => p.Lots > 0)
                .ToDictionary(p => PositionKey(v.Magic, p.Ticket), p => p.Lots, StringComparer.Ordinal);
            foreach (var key in followed)
            {
                if (openMap.TryGetValue(key, out var curLots))
                {
                    if (_openLots.TryGetValue(key, out var prevLots) && prevLots > 0 && curLots < prevLots - 1e-6)
                    {
                        var fraction = Math.Clamp((prevLots - curLots) / prevLots, 0.0, 1.0);
                        _openLots[key] = curLots;
                        Raise(() => LeaderReduced?.Invoke(new LeaderReduceEvent(v.TraderId, key, fraction, curLots)));
                    }
                    else
                    {
                        _openLots[key] = curLots;
                    }
                    continue;
                }
                if (_closed.Contains(key)) continue;
                var openedAt = _openedAt.TryGetValue(key, out var at) ? at : OpenTimeOf(v, key);
                if (openedAt is not null && v.UpdatedUtc <= openedAt.Value.AddSeconds(5)) continue;

                _closed.Add(key);
                _openedAt.Remove(key);
                _openLots.Remove(key);
                Raise(() => LeaderClosed?.Invoke(new LeaderCloseEvent(v.TraderId, key)));
            }
        }

        _closed.IntersectWith(stillFollowed);
    }

    private static DateTimeOffset? OpenTimeOf(LibraryInstanceView v, string key)
    {
        for (var i = v.Signals.Count - 1; i >= 0; i--)
        {
            var row = v.Signals[i];
            if (row.IsOpen && row.Ticket is { } t && PositionKey(v.Magic, t) == key) return row.Utc;
        }

        return null;
    }

    private static double AverageLots(IReadOnlyList<TxTradeRow> trades, string side)
    {
        var lots = trades.Where(t => t.Side == side).Select(t => t.Lots).ToList();
        return lots.Count > 0 ? Math.Round(lots.Average(), 2) : 0;
    }

    private void Raise(Action action)
    {
        try
        {
            action();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Strategy library subscriber failed.");
        }
    }
}

/// <summary>Trenches "setup" / "breakout" columns from the library: SETUP → SETUP, ARMED → BREAKOUT (online instances only).</summary>
public sealed class LibraryTrenchSignalSource(StrategyLibraryReader reader) : ITrenchSignalSource
{
    public IReadOnlyList<TrenchSignal> GetSignals()
    {
        var result = new List<TrenchSignal>();
        foreach (var v in reader.Instances)
        {
            if (!v.Online || v.ArenaSymbol is null) continue;
            var column = (v.Snapshot.Stage ?? string.Empty).ToUpperInvariant() switch
            {
                "SETUP" => "SETUP",
                "ARMED" => "BREAKOUT",
                _ => null
            };
            if (column is null) continue;

            result.Add(new TrenchSignal(
                SignalId: $"lib-{v.Magic}",
                Column: column,
                Symbol: v.ArenaSymbol,
                DirectionBias: string.IsNullOrWhiteSpace(v.Snapshot.Bias) ? "NEUTRAL" : v.Snapshot.Bias.ToUpperInvariant(),
                Title: v.Snapshot.Note ?? string.Empty,
                CatalystTag: (v.Snapshot.Family ?? string.Empty).ToUpperInvariant(),
                StrategyName: v.Name,
                ProgressPct: Math.Clamp(v.Snapshot.Score, 0, 100),
                CreatedAtUtc: v.StageSinceUtc));
        }

        return result;
    }
}
