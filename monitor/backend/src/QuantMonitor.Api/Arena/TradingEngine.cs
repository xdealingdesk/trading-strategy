using Microsoft.Extensions.Options;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>Where a non-manual order comes from (copy trading).</summary>
public sealed record OrderOrigin(
    string SourceTag,
    string? CopyTaskId = null,
    string? LeaderTraderId = null,
    string? LeaderPositionKey = null,
    bool MirrorLeaderExit = false);

public sealed record OrderResult(bool Ok, string? Error, PaperPositionDto? Position, PaperAccountDto Account);
public sealed record CloseResult(bool Ok, string? Error, PaperClosedTradeDto? ClosedTrade, PaperAccountDto Account);
public sealed record ModifyResult(bool Ok, bool NotFound, string? Error, PaperPositionDto? Position);
public sealed record ModeResult(bool Ok, string? Error, PaperAccountDto Account);

/// <summary>
/// Paper-trading execution for per-user accounts: order validation, fills at the real bid/ask, commission,
/// margin, closes and account views. Nothing is silently clamped – an invalid request is rejected with a
/// message that says why. The periodic part (SL/TP, stop-out, zero-overnight, swap) is in TradingEngine.Lifecycle.cs.
/// </summary>
public sealed partial class TradingEngine
{
    private const double Epsilon = 1e-9;
    private static readonly HashSet<string> KnownPresets = new(["P1", "P2", "P3"], StringComparer.OrdinalIgnoreCase);

    private readonly AccountStore _store;
    private readonly MarketDataService _market;
    private readonly CurrencyConverter _fx;
    private readonly SymbolCatalog _catalog;
    private readonly TradingCalendar _calendar;
    private readonly ArenaDatabase _db;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;
    private readonly ILogger<TradingEngine> _logger;
    private readonly List<PaperFillEvent> _pendingEvents = [];
    private bool _dispatching;

    public TradingEngine(
        AccountStore store,
        MarketDataService market,
        CurrencyConverter fx,
        SymbolCatalog catalog,
        TradingCalendar calendar,
        ArenaDatabase db,
        IOptions<ArenaOptions> options,
        TimeProvider time,
        ILogger<TradingEngine> logger)
    {
        _store = store;
        _market = market;
        _fx = fx;
        _catalog = catalog;
        _calendar = calendar;
        _db = db;
        _options = options.Value;
        _time = time;
        _logger = logger;
    }

    /// <summary>Raised (under the engine lock, after the mutation completed) for every paper execution.</summary>
    public event Action<PaperFillEvent>? Filled;

    public object Gate => _store.Gate;

    // ======================= orders =======================

    public OrderResult PlaceOrder(string userKey, PlacePaperOrderRequest req, OrderOrigin? origin = null)
    {
        lock (Gate)
        {
            var account = _store.GetActiveAccount(userKey);
            var now = _time.GetUtcNow();

            OrderResult Reject(string error) => new(false, error, null, BuildAccountDto(account));

            if (!_catalog.TryGet(req.Symbol, out var spec))
                return Reject($"Unknown symbol '{req.Symbol}'.");
            if (!spec.Enabled)
                return Reject($"{spec.Symbol} is not available for new orders.");

            bool isLong;
            switch (req.Side?.Trim().ToUpperInvariant())
            {
                case "LONG" or "BUY": isLong = true; break;
                case "SHORT" or "SELL": isLong = false; break;
                default: return Reject("Side must be LONG or SHORT.");
            }

            var lotError = ValidateLots(spec, req.Lots, out var lots);
            if (lotError is not null) return Reject(lotError);

            var blocked = _market.WhyNotTradable(spec, now);
            if (blocked is not null) return Reject(blocked);

            if (account.Positions.Count >= _options.MaxOpenPositions)
                return Reject($"Open position limit reached ({_options.MaxOpenPositions}). Close a position first.");

            if (req.ZeroOvernight && _calendar.IsBetweenCutoffAndRollover(now, _market.IsDemoMode))
                return Reject(ZeroOvernightWindowMessage("opened"));

            var quote = _market.GetQuote(spec.Symbol)!;
            if (!TryNormalizeStop(req.StopLoss, spec, out var stopLoss) || !TryNormalizeStop(req.TakeProfit, spec, out var takeProfit))
                return Reject("Stop loss / take profit must be a positive price, or omitted.");

            var stopError = ValidateStops(spec, isLong, quote, stopLoss, takeProfit);
            if (stopError is not null) return Reject(stopError);

            // LONG buys at the ask, SHORT sells at the bid – exactly the quote that was received.
            var fillPrice = isLong ? quote.Ask : quote.Bid;
            var margin = _fx.MarginUsd(spec, fillPrice, lots, account.Leverage);
            var notional = _fx.NotionalUsd(spec, fillPrice, lots);
            if (margin is null || notional is null || _fx.QuoteToUsd(spec) is null)
                return Reject($"No live conversion rate to USD for {spec.Symbol} ({spec.BaseCurrency ?? spec.QuoteCurrency}/{spec.QuoteCurrency}). Try again when the FX feed is back.");

            var commission = Math.Round(_options.CommissionPerLotPerSideUsd * lots, 2);
            var equity = Equity(account);
            var freeMargin = equity - UsedMargin(account);
            if (margin.Value + commission > freeMargin + Epsilon)
            {
                return Reject(
                    $"Insufficient free margin: this order needs ${margin.Value:0.00} margin + ${commission:0.00} commission, "
                    + $"free margin is ${Math.Max(0, freeMargin):0.00}.");
            }

            var position = new PositionState
            {
                UserKey = account.UserKey,
                Mode = account.Mode,
                Symbol = spec.Symbol,
                IsLong = isLong,
                Lots = lots,
                EntryPrice = fillPrice,
                StopLoss = stopLoss,
                TakeProfit = takeProfit,
                MarginUsd = Math.Round(margin.Value, 2),
                CommissionPaid = commission,
                ZeroOvernight = req.ZeroOvernight,
                Preset = origin is not null ? "COPY" : (KnownPresets.Contains(req.Preset ?? string.Empty) ? req.Preset!.ToUpperInvariant() : "P1"),
                SourceTag = origin?.SourceTag ?? "MANUAL",
                Comment = SanitizeText(req.Comment, 120),
                OpenTimeUnix = now.ToUnixTimeSeconds(),
                CopyTaskId = origin?.CopyTaskId,
                LeaderTraderId = origin?.LeaderTraderId,
                LeaderPositionKey = origin?.LeaderPositionKey,
                MirrorLeaderExit = origin?.MirrorLeaderExit ?? false
            };

            var prevBalance = account.Balance;
            var prevCommission = account.TotalCommission;
            var prevLongTrades = account.LongTrades;
            var prevLongLots = account.LongLots;
            var prevShortTrades = account.ShortTrades;
            var prevShortLots = account.ShortLots;
            var prevPeak = account.PeakEquity;
            var prevMaxDd = account.MaxDrawdownPct;

            try
            {
                _db.InTransaction(() =>
                {
                    account.Balance -= commission;
                    account.TotalCommission += commission;
                    if (isLong)
                    {
                        account.LongTrades++;
                        account.LongLots += lots;
                    }
                    else
                    {
                        account.ShortTrades++;
                        account.ShortLots += lots;
                    }

                    position.PositionId = _store.NextId(origin?.CopyTaskId is null ? "TX" : "CP");
                    _store.AddPosition(account, position);
                    TrackDrawdown(account);
                    _store.SaveAccount(account);
                });
            }
            catch
            {
                account.Balance = prevBalance;
                account.TotalCommission = prevCommission;
                account.LongTrades = prevLongTrades;
                account.LongLots = prevLongLots;
                account.ShortTrades = prevShortTrades;
                account.ShortLots = prevShortLots;
                account.PeakEquity = prevPeak;
                account.MaxDrawdownPct = prevMaxDd;
                account.Positions.Remove(position);
                throw;
            }
            _rankingAt = DateTimeOffset.MinValue;

            Enqueue(new PaperFillEvent(
                account, position, IsClose: false, FullyClosed: false, lots, fillPrice, notional.Value,
                _fx.SpreadCostUsd(spec, quote.Bid, quote.Ask, lots) ?? 0, null, "OPEN", position.OpenTimeUnix));

            var result = new OrderResult(true, null, ToDto(position), BuildAccountDto(account));
            DispatchPending();
            return result;
        }
    }

    public CloseResult ClosePosition(string userKey, string positionId, ClosePaperPositionRequest req)
    {
        lock (Gate)
        {
            var position = _store.FindPosition(positionId);
            if (position is null || position.UserKey != userKey)
            {
                // Somebody else's position is indistinguishable from a missing one.
                return new CloseResult(false, "Position not found.", null, BuildAccountDto(_store.GetActiveAccount(userKey)));
            }

            var account = _store.AccountOf(position);
            var now = _time.GetUtcNow();
            CloseResult Reject(string error) => new(false, error, null, BuildAccountDto(account));

            var spec = SpecOf(position);
            var percent = req.ClosePercent;
            if (!double.IsFinite(percent) || percent <= 0 || percent > 100)
                return Reject("closePercent must be greater than 0 and at most 100.");

            var blocked = _market.WhyNotTradable(spec, now);
            if (blocked is not null) return Reject(blocked + " A position can only be closed at a live price.");
            if (_fx.QuoteToUsd(spec) is null)
                return Reject($"No live conversion rate from {spec.QuoteCurrency} to USD yet. Try again in a moment.");

            var closeLots = position.Lots;
            var partial = percent < 100 - Epsilon;
            if (partial)
            {
                closeLots = Math.Floor(position.Lots * percent / 100.0 / spec.LotStep + 1e-6) * spec.LotStep;
                closeLots = Math.Round(closeLots, 4);
                if (closeLots < spec.MinLot - Epsilon)
                    return Reject($"{percent:0.##}% of {position.Lots:0.##} lots is below the minimum volume of {spec.MinLot} lots.");

                // Never leave a remainder that could not be traded on its own.
                if (position.Lots - closeLots < spec.MinLot - Epsilon)
                {
                    closeLots = position.Lots;
                    partial = false;
                }
            }

            var quote = _market.GetQuote(spec.Symbol)!;
            var closed = ExecuteClose(account, position, closeLots, quote, partial ? "PARTIAL" : "MANUAL", now);
            var result = new CloseResult(true, null, closed, BuildAccountDto(account));
            DispatchPending();
            return result;
        }
    }

    public ModifyResult ModifyPosition(string userKey, string positionId, ModifyPaperPositionRequest req)
    {
        lock (Gate)
        {
            var position = _store.FindPosition(positionId);
            if (position is null || position.UserKey != userKey)
                return new ModifyResult(false, true, "Position not found.", null);

            var spec = SpecOf(position);
            var now = _time.GetUtcNow();
            ModifyResult Reject(string error) => new(false, false, error, null);

            // Validate everything first, then apply: a rejected request changes nothing.
            // SL/TP: null = leave unchanged, 0 = remove, price = set. Only the levels being changed are checked.
            var stopLoss = position.StopLoss;
            var takeProfit = position.TakeProfit;
            if (req.StopLoss is not null || req.TakeProfit is not null)
            {
                if (req.StopLoss is not null && !TryNormalizeStop(req.StopLoss, spec, out stopLoss))
                    return Reject("Stop loss must be a positive price, or 0 to remove it.");
                if (req.TakeProfit is not null && !TryNormalizeStop(req.TakeProfit, spec, out takeProfit))
                    return Reject("Take profit must be a positive price, or 0 to remove it.");

                var blocked = _market.WhyNotTradable(spec, now);
                if (blocked is not null) return Reject(blocked + " Stop loss / take profit can only be changed at a live price.");

                var stopError = ValidateStops(
                    spec, position.IsLong, _market.GetQuote(spec.Symbol)!,
                    req.StopLoss is not null ? stopLoss : 0,
                    req.TakeProfit is not null ? takeProfit : 0);
                if (stopError is not null) return Reject(stopError);
            }

            var zeroOvernight = req.ZeroOvernight ?? position.ZeroOvernight;
            if (zeroOvernight != position.ZeroOvernight)
            {
                if (!zeroOvernight && position.PendingCloseReason == ExitReasons.ZeroOvernight)
                    return Reject("This position is already past the zero-overnight cutoff and will be closed at the next tradable quote.");
                if (zeroOvernight && _calendar.IsBetweenCutoffAndRollover(now, _market.IsDemoMode))
                    return Reject(ZeroOvernightWindowMessage("flagged"));
            }

            position.StopLoss = stopLoss;
            position.TakeProfit = takeProfit;
            position.ZeroOvernight = zeroOvernight;
            _store.SavePosition(position);
            return new ModifyResult(true, false, null, ToDto(position));
        }
    }

    public ModeResult SwitchMode(string userKey, SwitchAccountModeRequest req)
    {
        lock (Gate)
        {
            var mode = _options.FindAccountMode(req.AccountMode);
            if (mode is null)
            {
                var known = string.Join(", ", _options.ResolveAccountModes().Select(m => m.Mode));
                return new ModeResult(false, $"Unknown account mode '{req.AccountMode}'. Available: {known}.", BuildAccountDto(_store.GetActiveAccount(userKey)));
            }

            if (req.ResetBalance && !mode.Resettable)
            {
                return new ModeResult(
                    false,
                    $"The balance of {mode.Mode} cannot be reset. Only sandbox modes are resettable.",
                    BuildAccountDto(_store.GetActiveAccount(userKey)));
            }

            var profile = _store.GetOrCreateProfile(userKey);
            profile.ActiveMode = mode.Mode;
            _store.SaveProfile(profile);

            var account = _store.GetOrCreateAccount(userKey, mode);
            if (req.ResetBalance) _store.ResetAccount(account, mode);
            _rankingAt = DateTimeOffset.MinValue;
            return new ModeResult(true, null, BuildAccountDto(account));
        }
    }

    // ======================= reads =======================

    public PaperAccountDto GetAccount(string userKey)
    {
        lock (Gate) return BuildAccountDto(_store.GetActiveAccount(userKey));
    }

    public IReadOnlyList<PaperPositionDto> GetOpenPositions(string userKey, string? symbol = null)
    {
        lock (Gate)
        {
            return _store.GetActiveAccount(userKey).Positions
                .Where(p => symbol is null || string.Equals(p.Symbol, symbol, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(p => p.OpenTimeUnix)
                .Select(ToDto)
                .ToList();
        }
    }

    public IReadOnlyList<PaperClosedTradeDto> GetClosedTrades(string userKey, int limit, string? symbol = null)
    {
        lock (Gate)
        {
            var account = _store.GetActiveAccount(userKey);
            return _store.GetClosedTrades(account.UserKey, account.Mode, limit, symbol);
        }
    }

    // ======================= valuation =======================

    private ArenaSymbolSpec SpecOf(PositionState position)
    {
        _catalog.TryGet(position.Symbol, out var spec);
        return spec ?? throw new InvalidOperationException($"Position {position.PositionId} refers to unknown symbol {position.Symbol}.");
    }

    /// <summary>Price a close would get right now: bid for LONG, ask for SHORT (entry price when no quote exists).</summary>
    public double MarkPrice(PositionState position)
    {
        var quote = _market.GetQuote(position.Symbol);
        if (quote is null) return position.EntryPrice;
        return position.IsLong ? quote.Bid : quote.Ask;
    }

    /// <summary>Floating price PnL in USD (without swap). 0 when no conversion rate is known.</summary>
    public double FloatingGross(PositionState position)
    {
        if (!_catalog.TryGet(position.Symbol, out var spec)) return 0;
        return _fx.PnlUsd(spec, position.IsLong, position.EntryPrice, MarkPrice(position), position.Lots) ?? 0;
    }

    public double Equity(AccountState account) =>
        account.Balance + account.Positions.Sum(p => FloatingGross(p) + p.Swap);

    public static double UsedMargin(AccountState account) => account.Positions.Sum(p => p.MarginUsd);

    public double ReturnPct(AccountState account) =>
        account.InitialCapital > 0 ? (Equity(account) - account.InitialCapital) / account.InitialCapital * 100.0 : 0;

    public PaperPositionDto ToDto(PositionState p)
    {
        var gross = FloatingGross(p);
        return new PaperPositionDto(
            PositionId: p.PositionId,
            Symbol: p.Symbol,
            Side: p.Side,
            Lots: p.Lots,
            EntryPrice: p.EntryPrice,
            CurrentPrice: MarkPrice(p),
            StopLoss: p.StopLoss,
            TakeProfit: p.TakeProfit,
            UsedMargin: Math.Round(p.MarginUsd, 2),
            FloatingPnl: Math.Round(gross, 2),
            ReturnOnMarginPct: p.MarginUsd > 0 ? Math.Round((gross + p.Swap) / p.MarginUsd * 100.0, 2) : 0,
            Commission: -Math.Round(p.CommissionPaid, 2),
            Swap: Math.Round(p.Swap, 2),
            ZeroOvernight: p.ZeroOvernight,
            PresetUsed: p.Preset,
            SourceTag: p.SourceTag,
            OpenTimeUnix: p.OpenTimeUnix,
            Comment: p.Comment);
    }

    public PaperAccountDto BuildAccountDto(AccountState account)
    {
        var now = _time.GetUtcNow();
        RollDay(account, now);

        var floating = account.Positions.Sum(p => FloatingGross(p) + p.Swap);
        var equity = account.Balance + floating;
        var used = UsedMargin(account);
        var profile = _store.GetOrCreateProfile(account.UserKey);
        var todayPnl = equity - account.DayStartEquity;

        return new PaperAccountDto(
            AccountMode: account.Mode,
            Leverage: account.Leverage,
            InitialCapital: account.InitialCapital,
            Balance: Math.Round(account.Balance, 2),
            Equity: Math.Round(equity, 2),
            FloatingPnl: Math.Round(floating, 2),
            UsedMargin: Math.Round(used, 2),
            FreeMargin: Math.Round(equity - used, 2),
            MarginLevelPct: used > 0 ? Math.Round(equity / used * 100.0, 2) : 0,
            TodayPnl: Math.Round(todayPnl, 2),
            TodayReturnPct: account.DayStartEquity > 0 ? Math.Round(todayPnl / account.DayStartEquity * 100.0, 3) : 0,
            CumulativeReturnPct: account.InitialCapital > 0
                ? Math.Round((equity - account.InitialCapital) / account.InitialCapital * 100.0, 3)
                : 0,
            MaxDrawdownPct: Math.Round(account.MaxDrawdownPct, 2),
            WinRatePct: account.ClosedCount > 0 ? Math.Round(account.WinCount * 100.0 / account.ClosedCount, 1) : 0,
            ProfitFactor: ProfitFactor(account.GrossProfit, account.GrossLoss),
            TotalCommissionPaid: Math.Round(account.TotalCommission, 2),
            TotalSwapPaid: Math.Round(-account.TotalSwap, 2) is var swapPaid && swapPaid == 0 ? 0.0 : swapPaid,
            ZeroOvernightDefault: profile.ZeroOvernightDefault,
            OpenPositionsCount: account.Positions.Count,
            ClosedTradesCount: account.ClosedCount,
            RankPosition: GetRank(account),
            ArenaPoints: profile.ArenaPoints,
            UpdatedAtUtc: now);
    }

    /// <summary>Gross profit / gross loss. 0 = no closed trades; capped at 99.99 while there are no losing trades.</summary>
    public static double ProfitFactor(double grossProfit, double grossLoss)
    {
        if (grossLoss > 0) return Math.Round(Math.Min(99.99, grossProfit / grossLoss), 2);
        return grossProfit > 0 ? 99.99 : 0;
    }

    // ======================= validation helpers =======================

    private static string? ValidateLots(ArenaSymbolSpec spec, double requested, out double lots)
    {
        lots = 0;
        if (!double.IsFinite(requested) || requested <= 0)
            return "Lots must be a positive number.";
        if (requested < spec.MinLot - Epsilon)
            return $"Volume {requested} is below the minimum of {spec.MinLot} lots for {spec.Symbol}.";
        if (requested > spec.MaxLot + Epsilon)
            return $"Volume {requested} is above the maximum of {spec.MaxLot} lots for {spec.Symbol}.";

        var steps = Math.Round(requested / spec.LotStep);
        if (Math.Abs(requested - steps * spec.LotStep) > 1e-6)
            return $"Volume {requested} is not a multiple of the lot step {spec.LotStep} for {spec.Symbol}.";

        lots = Math.Round(steps * spec.LotStep, 4);
        return null;
    }

    /// <summary>null or 0 = no level. Negative / non-finite values are invalid.</summary>
    private static bool TryNormalizeStop(double? requested, ArenaSymbolSpec spec, out double level)
    {
        level = 0;
        if (requested is null || requested.Value == 0) return true;
        if (!double.IsFinite(requested.Value) || requested.Value < 0) return false;
        level = spec.RoundPrice(requested.Value);
        return level > 0;
    }

    /// <summary>
    /// SL/TP are checked against the price a close would get (LONG: bid, SHORT: ask), like MT5 does:
    /// LONG needs SL below and TP above it, SHORT the opposite, each at least the minimum stop distance away.
    /// </summary>
    internal static string? ValidateStops(ArenaSymbolSpec spec, bool isLong, QuoteSnapshot quote, double stopLoss, double takeProfit)
    {
        var reference = isLong ? quote.Bid : quote.Ask;
        var referenceName = isLong ? "bid" : "ask";
        var minDistance = spec.MinStopDistance;
        var side = isLong ? "LONG" : "SHORT";

        if (stopLoss > 0)
        {
            if (isLong ? stopLoss >= reference : stopLoss <= reference)
                return $"Stop loss {Fmt(spec, stopLoss)} is on the wrong side: for a {side} position it must be {(isLong ? "below" : "above")} the current {referenceName} {Fmt(spec, reference)}.";
            if (Math.Abs(reference - stopLoss) < minDistance - Epsilon)
                return $"Stop loss {Fmt(spec, stopLoss)} is too close to the market: minimum distance is {spec.MinStopDistancePoints:0.##} points ({Fmt(spec, minDistance)}) from the {referenceName} {Fmt(spec, reference)}.";
        }

        if (takeProfit > 0)
        {
            if (isLong ? takeProfit <= reference : takeProfit >= reference)
                return $"Take profit {Fmt(spec, takeProfit)} is on the wrong side: for a {side} position it must be {(isLong ? "above" : "below")} the current {referenceName} {Fmt(spec, reference)}.";
            if (Math.Abs(takeProfit - reference) < minDistance - Epsilon)
                return $"Take profit {Fmt(spec, takeProfit)} is too close to the market: minimum distance is {spec.MinStopDistancePoints:0.##} points ({Fmt(spec, minDistance)}) from the {referenceName} {Fmt(spec, reference)}.";
        }

        return null;
    }

    private static string Fmt(ArenaSymbolSpec spec, double price) =>
        price.ToString("F" + spec.Digits, System.Globalization.CultureInfo.InvariantCulture);

    public static string SanitizeText(string? text, int maxLength)
    {
        if (string.IsNullOrWhiteSpace(text)) return string.Empty;
        var clean = new string(text.Where(c => !char.IsControl(c)).ToArray()).Trim();
        return clean.Length > maxLength ? clean[..maxLength] : clean;
    }

    // ======================= event dispatch =======================

    private void Enqueue(PaperFillEvent e) => _pendingEvents.Add(e);

    /// <summary>
    /// Handlers (social feed, copy trading) may place or close orders themselves; those nested calls only
    /// enqueue, and the outermost call drains the queue after its own state is consistent.
    /// </summary>
    private void DispatchPending()
    {
        if (_dispatching) return;
        _dispatching = true;
        try
        {
            for (var i = 0; i < _pendingEvents.Count && i < 10_000; i++)
            {
                try
                {
                    Filled?.Invoke(_pendingEvents[i]);
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Arena fill handler failed.");
                }
            }
        }
        finally
        {
            _pendingEvents.Clear();
            _dispatching = false;
        }
    }
}
