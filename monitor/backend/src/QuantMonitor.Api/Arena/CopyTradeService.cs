using Microsoft.Extensions.Options;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// Real copy trading. A task targets a trader; when that trader really opens a position (a deal of a published
/// strategy, or a fill of a public paper user) it is mirrored into the follower's paper account through the
/// normal order path – same validation, same quotes, same margin rules. A mirror that cannot be placed is
/// skipped and the reason is recorded on the task.
///
///   sizingMode   FIXED_LOT     fixedLots
///                PROPORTIONAL  leader lots x follower equity / leader equity
///                RISK_PCT      maxRiskUsd / (distance to the stop loss in USD per lot)
///   maxRiskUsd   caps the loss at the stop loss for every sizing mode (0 = no cap)
///   exitMode     MIRROR_AUTO   copy the leader's SL/TP and close when the leader closes
///                CUSTOM_TPSL   TP / SL at customTpPct / customSlPct percent of the entry price, no mirrored close
///                MANUAL        no SL/TP, no mirrored close
///   forceZeroOvernight         flags the copy zero-overnight (closed at the daily cutoff)
/// </summary>
public sealed class CopyTradeService
{
    public const int MaxTasksPerUser = 20;
    private static readonly string[] SizingModes = ["FIXED_LOT", "RISK_PCT", "PROPORTIONAL"];
    private static readonly string[] ExitModes = ["MIRROR_AUTO", "CUSTOM_TPSL", "MANUAL"];

    private readonly CopyTaskStore _tasks;
    private readonly TraderDirectory _directory;
    private readonly TradingEngine _engine;
    private readonly AccountStore _store;
    private readonly SymbolCatalog _catalog;
    private readonly CurrencyConverter _fx;
    private readonly MarketDataService _market;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;
    private readonly ILogger<CopyTradeService> _logger;

    public CopyTradeService(
        CopyTaskStore tasks,
        TraderDirectory directory,
        TradingEngine engine,
        AccountStore store,
        StrategyUniverse strategies,
        SymbolCatalog catalog,
        CurrencyConverter fx,
        MarketDataService market,
        IOptions<ArenaOptions> options,
        TimeProvider time,
        ILogger<CopyTradeService> logger)
    {
        _tasks = tasks;
        _directory = directory;
        _engine = engine;
        _store = store;
        _catalog = catalog;
        _fx = fx;
        _market = market;
        _options = options.Value;
        _time = time;
        _logger = logger;

        strategies.LeaderOpened += OnLeaderOpen;
        strategies.LeaderReduced += OnLeaderReduce;
        strategies.LeaderClosed += OnLeaderClose;
        strategies.SetFollowedKeys(FollowedKeysOf);
        engine.Filled += OnPaperFill;
    }

    // ======================= task management =======================

    public IReadOnlyList<PaperCopyTaskDto> List(string userKey)
    {
        lock (_engine.Gate) return _tasks.OfUser(userKey).Select(ToDto).ToList();
    }

    public (bool Ok, string? Error, PaperCopyTaskDto? Task) Create(string userKey, CreateCopyTaskRequest req)
    {
        lock (_engine.Gate)
        {
            var target = string.IsNullOrWhiteSpace(req.TargetTraderId) ? null : _directory.Find(req.TargetTraderId.Trim());
            if (target is null) return (false, "Trader not found.", null);
            if (target.UserKey == userKey) return (false, "You cannot copy yourself.", null);
            if (!target.Copyable)
            {
                return (false, target.CopyBlockedReason is { } why
                    ? $"This trader cannot be copied: {why}"
                    : "This trader cannot be copied: the profile is not public.", null);
            }

            var mine = _tasks.OfUser(userKey);
            if (mine.Any(t => t.TargetTraderId == target.TraderId)) return (false, $"You already copy {target.Handle}.", null);
            if (mine.Count >= MaxTasksPerUser) return (false, $"Copy task limit reached ({MaxTasksPerUser}).", null);

            var sizing = (req.SizingMode ?? string.Empty).Trim().ToUpperInvariant();
            if (!SizingModes.Contains(sizing)) return (false, "sizingMode must be FIXED_LOT, RISK_PCT or PROPORTIONAL.", null);

            var exit = (req.ExitMode ?? string.Empty).Trim().ToUpperInvariant();
            if (!ExitModes.Contains(exit)) return (false, "exitMode must be MIRROR_AUTO, CUSTOM_TPSL or MANUAL.", null);

            if (!double.IsFinite(req.MaxRiskUsd) || req.MaxRiskUsd < 0) return (false, "maxRiskUsd must be 0 (no cap) or a positive amount.", null);
            if (sizing == "RISK_PCT" && req.MaxRiskUsd <= 0) return (false, "RISK_PCT sizing needs a positive maxRiskUsd.", null);

            var fixedLots = req.FixedLots;
            if (sizing == "FIXED_LOT")
            {
                if (!double.IsFinite(fixedLots) || fixedLots < 0.01 || fixedLots > 50)
                    return (false, "fixedLots must be between 0.01 and 50.", null);
                if (Math.Abs(fixedLots * 100 - Math.Round(fixedLots * 100)) > 1e-6)
                    return (false, "fixedLots must be a multiple of 0.01.", null);
            }
            else if (!double.IsFinite(fixedLots) || fixedLots < 0)
            {
                fixedLots = 0;
            }

            double? tpPct = null, slPct = null;
            if (exit == "CUSTOM_TPSL")
            {
                tpPct = req.CustomTpPct is > 0 ? req.CustomTpPct : null;
                slPct = req.CustomSlPct is > 0 ? req.CustomSlPct : null;
                if (tpPct is null && slPct is null) return (false, "CUSTOM_TPSL needs customTpPct and/or customSlPct (percent of the entry price).", null);
                if (tpPct is > 50 || slPct is > 50 || (tpPct is { } t && !double.IsFinite(t)) || (slPct is { } s && !double.IsFinite(s)))
                    return (false, "customTpPct / customSlPct must be at most 50 (percent of the entry price).", null);
            }

            var task = new CopyTaskState
            {
                TaskId = _store.NextId("cp"),
                UserKey = userKey,
                TargetTraderId = target.TraderId,
                SizingMode = sizing,
                FixedLots = Math.Round(fixedLots, 2),
                MaxRiskUsd = Math.Round(req.MaxRiskUsd, 2),
                ExitMode = exit,
                CustomTpPct = tpPct,
                CustomSlPct = slPct,
                ForceZeroOvernight = req.ForceZeroOvernight,
                Active = true,
                CreatedAtUnix = _time.GetUtcNow().ToUnixTimeSeconds()
            };
            _tasks.Save(task);
            return (true, null, ToDto(task));
        }
    }

    public bool Toggle(string userKey, string taskId, bool active)
    {
        lock (_engine.Gate)
        {
            var task = _tasks.Find(taskId);
            if (task is null || task.UserKey != userKey) return false;
            task.Active = active;     // pausing stops new copies; open copies keep following the leader's exit
            _tasks.Save(task);
            return true;
        }
    }

    public bool Delete(string userKey, string taskId)
    {
        lock (_engine.Gate)
        {
            var task = _tasks.Find(taskId);
            if (task is null || task.UserKey != userKey) return false;

            // The user takes over: positions opened by this task stay open and are no longer closed with the leader.
            foreach (var position in _store.OpenPositions.Where(p => p.CopyTaskId == taskId && p.MirrorLeaderExit).ToList())
            {
                position.MirrorLeaderExit = false;
                if (position.PendingCloseReason == ExitReasons.CopyExit) position.PendingCloseReason = null;
                position.PendingReduceToLots = null;
                position.PendingReduceReason = null;
                _store.SavePosition(position);
            }

            _tasks.Delete(taskId);
            return true;
        }
    }

    private PaperCopyTaskDto ToDto(CopyTaskState t)
    {
        var target = _directory.Find(t.TargetTraderId, t.UserKey);
        return new PaperCopyTaskDto(
            TaskId: t.TaskId,
            TargetTraderId: t.TargetTraderId,
            TargetHandle: target?.Handle ?? "unavailable",
            TargetBadge: target?.Badge ?? string.Empty,
            SizingMode: t.SizingMode,
            FixedLots: t.FixedLots,
            MaxRiskUsd: t.MaxRiskUsd,
            ExitMode: t.ExitMode,
            CustomTpPct: t.CustomTpPct,
            CustomSlPct: t.CustomSlPct,
            ForceZeroOvernight: t.ForceZeroOvernight,
            Active: t.Active,
            CopiedTradesCount: t.CopiedTradesCount,
            CopiedNetPnlUsd: Math.Round(t.CopiedNetPnlUsd, 2),
            CreatedAtUtc: DateTimeOffset.FromUnixTimeSeconds(t.CreatedAtUnix),
            SkippedCount: t.SkippedCount,
            LastSkipReason: t.LastSkipReason,
            LastSkipUnix: t.LastSkipUnix);
    }

    // ======================= leader events =======================

    /// <summary>
    /// Entry point: a leader really opened a position. Called for strategy deals and public users' fills;
    /// the strategy signal feed can call it as well.
    /// </summary>
    public void OnLeaderOpen(LeaderOpenEvent e)
    {
        if (!_options.Features.CopyTrade) return;

        lock (_engine.Gate)
        {
            foreach (var task in _tasks.ActiveFor(e.TraderId))
            {
                try
                {
                    Mirror(task, e);
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Copy task {TaskId} failed to mirror an open.", task.TaskId);
                    Skip(task, "Internal error while mirroring the trade.");
                }
            }
        }
    }

    /// <summary>Entry point: the leader partially reduced an open position. Mirror proportionally (M3).</summary>
    public void OnLeaderReduce(LeaderReduceEvent e)
    {
        if (e.CloseFraction <= 0) return;
        lock (_engine.Gate)
        {
            var copies = _store.OpenPositions
                .Where(p => p.MirrorLeaderExit && p.LeaderTraderId == e.TraderId && p.LeaderPositionKey == e.LeaderPositionKey)
                .ToList();
            foreach (var position in copies) _engine.RequestSystemReduce(position, e.CloseFraction, ExitReasons.CopyExit);
        }
    }

    /// <summary>Entry point: the leader's position is fully closed. Mirrored copies are closed at the market.</summary>
    public void OnLeaderClose(LeaderCloseEvent e)
    {
        lock (_engine.Gate)
        {
            var copies = _store.OpenPositions
                .Where(p => p.MirrorLeaderExit && p.LeaderTraderId == e.TraderId && p.LeaderPositionKey == e.LeaderPositionKey)
                .ToList();
            foreach (var position in copies) _engine.RequestSystemClose(position, ExitReasons.CopyExit);
        }
    }

    private IReadOnlyCollection<string> FollowedKeysOf(string traderId)
    {
        lock (_engine.Gate)
        {
            return _store.OpenPositions
                .Where(p => p.MirrorLeaderExit && p.LeaderTraderId == traderId && p.LeaderPositionKey is not null)
                .Select(p => p.LeaderPositionKey!)
                .Distinct()
                .ToList();
        }
    }

    /// <summary>Paper executions (called under the engine lock).</summary>
    private void OnPaperFill(PaperFillEvent e)
    {
        var position = e.Position;

        if (position.CopyTaskId is not null)
        {
            // A copy: account for it on its task. Copies never act as leader events (no copy chains or loops).
            if (e.IsClose && _tasks.Find(position.CopyTaskId) is { } task)
            {
                task.CopiedNetPnlUsd += e.NetPnlUsd ?? 0;
                _tasks.Save(task);
            }

            return;
        }

        // A manual trade leads followers only from a ranked account of a user with a public profile.
        if (_options.FindAccountMode(e.Account.Mode) is not { Ranked: true }) return;
        if (!TraderDirectory.IsPublic(_store.FindProfile(e.Account.UserKey))) return;

        var traderId = AccountStore.TraderIdOf(e.Account.UserKey);
        if (!e.IsClose)
        {
            OnLeaderOpen(new LeaderOpenEvent(
                traderId, position.PositionId, position.Symbol, position.IsLong, e.Lots, e.Price,
                position.StopLoss, position.TakeProfit, _engine.Equity(e.Account)));
        }
        else if (e.FullyClosed)
        {
            OnLeaderClose(new LeaderCloseEvent(traderId, position.PositionId));
        }
        else if (e.IsClose && e.Lots > 0)
        {
            var priorLots = position.Lots + e.Lots;
            if (priorLots > 1e-9)
            {
                var fraction = Math.Clamp(e.Lots / priorLots, 0.0, 1.0);
                OnLeaderReduce(new LeaderReduceEvent(traderId, position.PositionId, fraction, position.Lots));
            }
        }
    }

    // ======================= mirroring =======================

    private void Mirror(CopyTaskState task, LeaderOpenEvent e)
    {
        // The same leader position is mirrored at most once per task (a feed may report an open twice).
        if (_store.OpenPositions.Any(p => p.CopyTaskId == task.TaskId && p.LeaderPositionKey == e.LeaderPositionKey)) return;

        if (!_catalog.TryGetListed(e.Symbol, out var spec))
        {
            Skip(task, $"{e.Symbol} is not tradable in the arena.");
            return;
        }

        var now = _time.GetUtcNow();
        var blocked = _market.WhyNotTradable(spec, now);
        var quote = _market.GetQuote(spec.Symbol);
        var rate = _fx.QuoteToUsd(spec);
        if (blocked is not null || quote is null || rate is null)
        {
            Skip(task, blocked ?? $"No live price or conversion rate for {spec.Symbol}.");
            return;
        }

        // The follower trades at the current quote, not at the leader's price.
        var entry = e.IsLong ? quote.Ask : quote.Bid;
        var direction = e.IsLong ? 1.0 : -1.0;

        double stopLoss = 0, takeProfit = 0;
        switch (task.ExitMode)
        {
            case "MIRROR_AUTO":
                stopLoss = e.StopLoss > 0 ? spec.RoundPrice(e.StopLoss) : 0;
                takeProfit = e.TakeProfit > 0 ? spec.RoundPrice(e.TakeProfit) : 0;
                break;
            case "CUSTOM_TPSL":
                if (task.CustomSlPct is > 0) stopLoss = spec.RoundPrice(entry * (1 - direction * task.CustomSlPct.Value / 100.0));
                if (task.CustomTpPct is > 0) takeProfit = spec.RoundPrice(entry * (1 + direction * task.CustomTpPct.Value / 100.0));
                break;
        }

        // A level that is no longer valid at the current quote (the market already ran past it) is dropped.
        if (stopLoss > 0 && TradingEngine.ValidateStops(spec, e.IsLong, quote, stopLoss, 0) is not null) stopLoss = 0;
        if (takeProfit > 0 && TradingEngine.ValidateStops(spec, e.IsLong, quote, 0, takeProfit) is not null) takeProfit = 0;

        var riskPerLot = stopLoss > 0 ? Math.Abs(_fx.PnlUsd(spec, e.IsLong, entry, stopLoss, 1.0) ?? 0) : 0;
        var account = _store.GetActiveAccount(task.UserKey);

        double lots;
        switch (task.SizingMode)
        {
            case "PROPORTIONAL":
                var leaderEquity = e.LeaderEquityUsd > 0 ? e.LeaderEquityUsd : _directory.LeaderEquity(e.TraderId) ?? 0;
                if (leaderEquity <= 0)
                {
                    var cur = e.LeaderCurrency?.Trim() ?? string.Empty;
                    Skip(task, cur.Length == 0
                        ? "The leader's deposit currency is unknown: PROPORTIONAL sizing blocked."
                        : !string.Equals(cur, "USD", StringComparison.OrdinalIgnoreCase)
                            ? $"Missing live FX rate to convert leader equity from {cur} to USD: PROPORTIONAL sizing blocked."
                            : "The leader's equity is unknown: PROPORTIONAL sizing is not possible.");
                    return;
                }

                lots = e.Lots * Math.Max(0, _engine.Equity(account)) / leaderEquity;

                // Same USD exposure when the leader's contract differs from the arena's
                // (e.g. NAS100: about 1 USD per point and lot at the broker, 20 USD in the arena).
                var arenaValuePerUnit = _fx.PnlUsd(spec, true, entry, entry + 1.0, 1.0) ?? 0;
                if (e.LeaderValuePerUnitUsd is > 0 && arenaValuePerUnit > 0) lots *= e.LeaderValuePerUnitUsd.Value / arenaValuePerUnit;
                break;

            case "RISK_PCT":
                if (riskPerLot <= 0)
                {
                    Skip(task, "RISK_PCT sizing needs a valid stop loss (the leader's, or customSlPct).");
                    return;
                }

                lots = task.MaxRiskUsd / riskPerLot;
                break;

            default:
                lots = task.FixedLots;
                break;
        }

        if (task.MaxRiskUsd > 0 && riskPerLot > 0) lots = Math.Min(lots, task.MaxRiskUsd / riskPerLot);

        lots = Math.Min(spec.MaxLot, Math.Floor(lots / spec.LotStep + 1e-9) * spec.LotStep);
        lots = Math.Round(lots, 4);
        if (lots < spec.MinLot)
        {
            Skip(task, $"The computed volume is below the minimum of {spec.MinLot} lots for {spec.Symbol}.");
            return;
        }

        var leader = _directory.Find(e.TraderId);
        var handle = leader?.Handle ?? e.TraderId;
        var result = _engine.PlaceOrder(
            task.UserKey,
            new PlacePaperOrderRequest(
                Symbol: spec.Symbol,
                Side: e.IsLong ? "LONG" : "SHORT",
                Lots: lots,
                StopLoss: stopLoss > 0 ? stopLoss : null,
                TakeProfit: takeProfit > 0 ? takeProfit : null,
                ZeroOvernight: task.ForceZeroOvernight,
                Preset: "COPY",
                Comment: $"Copy of {handle}"),
            new OrderOrigin(
                SourceTag: $"COPY:@{handle}",
                CopyTaskId: task.TaskId,
                LeaderTraderId: e.TraderId,
                LeaderPositionKey: e.LeaderPositionKey,
                MirrorLeaderExit: task.ExitMode == "MIRROR_AUTO"));

        if (!result.Ok)
        {
            Skip(task, result.Error ?? "The order was rejected.");
            return;
        }

        task.CopiedTradesCount++;
        _tasks.Save(task);
    }

    private void Skip(CopyTaskState task, string reason)
    {
        task.SkippedCount++;
        task.LastSkipReason = reason.Length > 240 ? reason[..240] : reason;
        task.LastSkipUnix = _time.GetUtcNow().ToUnixTimeSeconds();
        _tasks.Save(task);
        _logger.LogInformation("Copy task {TaskId} skipped a trade: {Reason}", task.TaskId, reason);
    }
}
