using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

public static class ExitReasons
{
    public const string Manual = "MANUAL";
    public const string Partial = "PARTIAL";
    public const string StopLoss = "SL";
    public const string TakeProfit = "TP";
    public const string StopOut = "STOP_OUT";
    public const string ZeroOvernight = "ZERO_OVERNIGHT";
    public const string CopyExit = "COPY_EXIT";
}

/// <summary>One row of the real ranking of a ranked account mode.</summary>
public sealed record RankRow(
    int Rank, string UserKey, string Mode, double ReturnPct, double NetPnl, int Trades, double WinRatePct, double MaxDrawdownPct);

/// <summary>
/// The periodic part of the engine. <see cref="Step"/> is called by exactly one background service:
/// end-of-day events (zero-overnight cutoff, swap rollover), SL/TP, stop-out, drawdown tracking.
/// Nothing here ever trades on a stale quote or in a closed market.
/// </summary>
public sealed partial class TradingEngine
{
    private const string CalendarCursorKey = "calendar:lastProcessedUnix";
    private static readonly TimeSpan MaxCalendarCatchUp = TimeSpan.FromDays(10);
    private static readonly TimeSpan RankingTtl = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan FlushInterval = TimeSpan.FromSeconds(10);

    private readonly HashSet<AccountState> _dirtyAccounts = [];
    private readonly Dictionary<string, List<RankRow>> _boards = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<(string UserKey, string Mode), int> _rankOf = new();
    private DateTimeOffset _rankingAt = DateTimeOffset.MinValue;
    private DateTimeOffset? _calendarCursor;
    private DateTimeOffset _cursorSavedAt = DateTimeOffset.MinValue;
    private DateTimeOffset _flushedAt = DateTimeOffset.MinValue;

    /// <summary>Advances the engine to "now". Idempotent: calling it twice for the same instant does nothing new.</summary>
    public void Step()
    {
        lock (Gate)
        {
            var now = _time.GetUtcNow();
            ProcessCalendar(now);

            foreach (var account in _store.Accounts.Where(a => a.Positions.Count > 0).ToList())
            {
                try
                {
                    StepAccount(account, now);
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Arena engine step failed for one account ({Mode}).", account.Mode);
                }
            }

            if ((now - _flushedAt).Duration() >= FlushInterval)
            {
                FlushDirty();
                _flushedAt = now;
            }

            DispatchPending();
        }
    }

    /// <summary>Persists accounts whose drawdown / day statistics changed since the last flush.</summary>
    public void FlushDirty()
    {
        lock (Gate)
        {
            if (_dirtyAccounts.Count == 0) return;
            _db.InTransaction(() =>
            {
                foreach (var account in _dirtyAccounts) _store.SaveAccount(account);
            });
            _dirtyAccounts.Clear();
        }
    }

    /// <summary>
    /// Partially closes a position proportionally on behalf of the system (M3: leader partial reduction).
    /// The reduction is owed, not best-effort: leader reductions compound on <see cref="PositionState.PendingReduceToLots"/>,
    /// it waits for a tradable quote like a system close does, and a part smaller than the minimum lot is kept until
    /// later reductions add up to a tradable size, so a copy never stays above its proportional size. A remainder
    /// below the minimum lot is closed with it.
    /// </summary>
    public void RequestSystemReduce(PositionState position, double closeFraction, string reason)
    {
        if (!double.IsFinite(closeFraction) || closeFraction <= 0) return;
        if (closeFraction >= 1.0 - Epsilon)
        {
            RequestSystemClose(position, reason);
            return;
        }

        lock (Gate)
        {
            if (!ReferenceEquals(_store.FindPosition(position.PositionId), position)) return;
            // Applies to what the copy holds (the user may have closed part of it by hand).
            var basis = Math.Min(position.PendingReduceToLots ?? position.Lots, position.Lots);
            position.PendingReduceToLots = Math.Round(basis * (1.0 - closeFraction), 6);
            position.PendingReduceReason = reason;

            var account = _store.AccountOf(position);
            var now = _time.GetUtcNow();
            if (!TryGetLiveQuote(position, now, out var quote) || !TryExecutePendingReduce(account, position, quote, now))
            {
                _store.SavePosition(position);
            }

            DispatchPending();
        }
    }

    /// <summary>Executes the tradable part of a pending reduction. True when a close was executed.</summary>
    private bool TryExecutePendingReduce(AccountState account, PositionState position, QuoteSnapshot quote, DateTimeOffset now)
    {
        if (position.PendingReduceToLots is not { } target) return false;
        if (position.Lots <= target + Epsilon)
        {
            position.PendingReduceToLots = null;     // nothing owed (e.g. the user already closed that much)
            position.PendingReduceReason = null;
            return false;
        }

        var spec = SpecOf(position);
        var closeLots = Math.Round(Math.Floor((position.Lots - target) / spec.LotStep + 1e-6) * spec.LotStep, 4);
        if (position.Lots - closeLots < spec.MinLot - Epsilon) closeLots = position.Lots;   // no untradable remainder
        if (closeLots < spec.MinLot - Epsilon) return false;                                 // wait for more

        ExecuteClose(account, position, closeLots, quote, position.PendingReduceReason ?? ExitReasons.CopyExit, now);
        return true;
    }

    /// <summary>
    /// Closes a position on behalf of the system (copy trading: the leader closed). When the quote is not
    /// tradable the close is queued and executed at the next tradable quote.
    /// </summary>
    public void RequestSystemClose(PositionState position, string reason)
    {
        lock (Gate)
        {
            if (!ReferenceEquals(_store.FindPosition(position.PositionId), position)) return;

            var account = _store.AccountOf(position);
            var now = _time.GetUtcNow();
            if (TryGetLiveQuote(position, now, out var quote))
            {
                ExecuteClose(account, position, position.Lots, quote, reason, now);
                DispatchPending();
            }
            else if (position.PendingCloseReason is null)
            {
                position.PendingCloseReason = reason;
                _store.SavePosition(position);
            }
        }
    }

    /// <summary>Adds (or removes) arena points. Returns false when the balance would become negative.</summary>
    public bool TryAdjustPoints(string userKey, int delta)
    {
        lock (Gate)
        {
            var profile = _store.GetOrCreateProfile(userKey);
            if (profile.ArenaPoints + delta < 0) return false;
            profile.ArenaPoints += delta;
            _store.SaveProfile(profile);
            return true;
        }
    }

    // ======================= end-of-day events =======================

    private void ProcessCalendar(DateTimeOffset now)
    {
        if (_calendarCursor is null)
        {
            // First run ever: start now. After downtime: catch up on the events that were missed.
            var stored = _db.GetMeta(CalendarCursorKey);
            var cursor = long.TryParse(stored, out var unix) ? DateTimeOffset.FromUnixTimeSeconds(unix) : now;
            if (now - cursor > MaxCalendarCatchUp) cursor = now - MaxCalendarCatchUp;
            _calendarCursor = cursor;
            if (stored is null) SaveCursor(cursor, now);
        }

        if (now <= _calendarCursor.Value) return;

        var events = _calendar.EventsBetween(_calendarCursor.Value, now, _market.IsDemoMode);
        foreach (var e in events)
        {
            if (e.Kind == CalendarEventKind.ZeroOvernightCutoff) ApplyCutoff(e);
            else ApplyRollover(e);
        }

        _calendarCursor = now;
        if (events.Count > 0 || (now - _cursorSavedAt).Duration() >= TimeSpan.FromSeconds(30)) SaveCursor(now, now);
    }

    private void SaveCursor(DateTimeOffset cursor, DateTimeOffset now)
    {
        _db.SetMeta(CalendarCursorKey, cursor.ToUnixTimeSeconds().ToString());
        _cursorSavedAt = now;
    }

    /// <summary>Positions flagged zero-overnight that were opened before the cutoff are closed (at the next tradable quote).</summary>
    private void ApplyCutoff(CalendarEvent e)
    {
        var at = e.AtUtc.ToUnixTimeSeconds();
        var flagged = 0;
        foreach (var position in _store.OpenPositions)
        {
            if (!position.ZeroOvernight || position.OpenTimeUnix >= at) continue;
            if (position.PendingCloseReason == ExitReasons.ZeroOvernight) continue;
            position.PendingCloseReason = ExitReasons.ZeroOvernight;
            _store.SavePosition(position);
            flagged++;
        }

        if (flagged > 0) _logger.LogInformation("Zero-overnight cutoff {Date}: {Count} position(s) queued for close.", e.LocalDate, flagged);
    }

    /// <summary>Positions held over the rollover without the zero-overnight flag are charged (or credited) swap.</summary>
    private void ApplyRollover(CalendarEvent e)
    {
        var at = e.AtUtc.ToUnixTimeSeconds();
        var charged = 0;
        _db.InTransaction(() =>
        {
            foreach (var position in _store.OpenPositions)
            {
                if (position.OpenTimeUnix >= at) continue;

                if (position.ZeroOvernight)
                {
                    // Never charged. It should already be queued by the cutoff; make sure it is.
                    if (position.PendingCloseReason != ExitReasons.ZeroOvernight)
                    {
                        position.PendingCloseReason = ExitReasons.ZeroOvernight;
                        _store.SavePosition(position);
                    }

                    continue;
                }

                if (!_catalog.TryGet(position.Symbol, out var spec)) continue;
                var rate = position.IsLong ? spec.SwapLongUsdPerLot : spec.SwapShortUsdPerLot;
                var swap = Math.Round(rate * position.Lots * e.SwapMultiplier, 2);
                if (swap == 0) continue;

                position.Swap = Math.Round(position.Swap + swap, 2);
                _store.SavePosition(position);
                charged++;
            }
        });

        if (charged > 0)
        {
            _logger.LogInformation("Swap rollover {Date} (x{Multiplier}): {Count} position(s) adjusted.", e.LocalDate, e.SwapMultiplier, charged);
        }
    }

    // ======================= per-account step =======================

    private void StepAccount(AccountState account, DateTimeOffset now)
    {
        RollDay(account, now);

        foreach (var position in account.Positions.ToArray())
        {
            if (!TryGetLiveQuote(position, now, out var quote)) continue;

            if (position.PendingCloseReason is { } pending)
            {
                ExecuteClose(account, position, position.Lots, quote, pending, now);
                continue;
            }

            if (position.PendingReduceToLots is not null && TryExecutePendingReduce(account, position, quote, now)
                && !account.Positions.Contains(position))
            {
                continue;   // the reduction closed what was left
            }

            // A LONG is closed at the bid, a SHORT at the ask – those are the prices that trigger SL / TP.
            var price = position.IsLong ? quote.Bid : quote.Ask;
            if (position.StopLoss > 0 && (position.IsLong ? price <= position.StopLoss : price >= position.StopLoss))
            {
                ExecuteClose(account, position, position.Lots, quote, ExitReasons.StopLoss, now);
            }
            else if (position.TakeProfit > 0 && (position.IsLong ? price >= position.TakeProfit : price <= position.TakeProfit))
            {
                ExecuteClose(account, position, position.Lots, quote, ExitReasons.TakeProfit, now);
            }
        }

        StopOut(account, now);
        if (TrackDrawdown(account)) _dirtyAccounts.Add(account);
    }

    /// <summary>
    /// While the margin level (equity / used margin) is below the stop-out level, the position with the
    /// largest loss is liquidated at the current quote – like MT5 does. Positions whose market is closed or
    /// stale cannot be liquidated until a live quote arrives.
    /// </summary>
    private void StopOut(AccountState account, DateTimeOffset now)
    {
        var threshold = _options.StopOutMarginLevelPct;
        if (threshold <= 0) return;

        for (var guard = 0; guard < 500 && account.Positions.Count > 0; guard++)
        {
            var used = UsedMargin(account);
            if (used <= 0) return;

            var level = Equity(account) / used * 100.0;
            if (level >= threshold) return;

            PositionState? worst = null;
            QuoteSnapshot? worstQuote = null;
            var worstPnl = double.MaxValue;
            foreach (var position in account.Positions)
            {
                if (!TryGetLiveQuote(position, now, out var quote)) continue;
                var pnl = FloatingGross(position) + position.Swap;
                if (pnl >= worstPnl) continue;
                worst = position;
                worstQuote = quote;
                worstPnl = pnl;
            }

            if (worst is null || worstQuote is null) return;

            _logger.LogInformation(
                "Stop-out: margin level {Level:0.0}% < {Threshold:0.0}%, liquidating {Symbol} {Side} {Lots} lots.",
                level, threshold, worst.Symbol, worst.Side, worst.Lots);
            ExecuteClose(account, worst, worst.Lots, worstQuote, ExitReasons.StopOut, now);
        }
    }

    private bool TryGetLiveQuote(PositionState position, DateTimeOffset now, out QuoteSnapshot quote)
    {
        quote = null!;
        if (!_catalog.TryGet(position.Symbol, out var spec)) return false;
        if (!_market.GetState(spec, now).Tradable) return false;
        if (_fx.QuoteToUsd(spec) is null) return false;
        quote = _market.GetQuote(spec.Symbol)!;
        return quote is not null;
    }

    // ======================= close execution =======================

    /// <summary>Closes <paramref name="closeLots"/> of a position at the quote: LONG at the bid, SHORT at the ask.</summary>
    private PaperClosedTradeDto ExecuteClose(
        AccountState account, PositionState position, double closeLots, QuoteSnapshot quote, string reason, DateTimeOffset now)
    {
        var spec = SpecOf(position);
        var nowUnix = now.ToUnixTimeSeconds();
        var full = closeLots >= position.Lots - Epsilon;
        if (full) closeLots = position.Lots;
        var fraction = full ? 1.0 : closeLots / position.Lots;

        var exitPrice = position.IsLong ? quote.Bid : quote.Ask;
        var gross = Math.Round(_fx.PnlUsd(spec, position.IsLong, position.EntryPrice, exitPrice, closeLots) ?? 0, 2);
        var swapPart = full ? position.Swap : Math.Round(position.Swap * fraction, 2);
        var openCommissionPart = full ? position.CommissionPaid : Math.Round(position.CommissionPaid * fraction, 2);
        var marginPart = full ? position.MarginUsd : Math.Round(position.MarginUsd * fraction, 2);
        var closeCommission = Math.Round(_options.CommissionPerLotPerSideUsd * closeLots, 2);
        var net = Math.Round(gross + swapPart - openCommissionPart - closeCommission, 2);

        // Compute new state and apply in-memory mutations inside the SQLite transaction with rollback restoration
        // so a failed DB commit never leaves in-memory balances or positions drifted from SQLite.
        var prevBalance = account.Balance;
        var prevCommission = account.TotalCommission;
        var prevSwap = account.TotalSwap;
        var prevRealized = account.RealizedNet;
        var prevClosed = account.ClosedCount;
        var prevWins = account.WinCount;
        var prevGrossProfit = account.GrossProfit;
        var prevGrossLoss = account.GrossLoss;
        var prevPeak = account.PeakEquity;
        var prevMaxDd = account.MaxDrawdownPct;
        var prevLots = position.Lots;
        var prevPosSwap = position.Swap;
        var prevPosComm = position.CommissionPaid;
        var prevPosMargin = position.MarginUsd;

        var stopLoss = position.StopLoss;
        var takeProfit = position.TakeProfit;
        PaperClosedTradeDto trade = null!;

        try
        {
            _db.InTransaction(() =>
            {
                account.Balance = Math.Round(account.Balance + gross + swapPart - closeCommission, 2);
                account.TotalCommission += closeCommission;
                account.TotalSwap += swapPart;
                account.RealizedNet += net;
                account.ClosedCount++;
                if (net > 0)
                {
                    account.WinCount++;
                    account.GrossProfit += net;
                }
                else if (net < 0)
                {
                    account.GrossLoss += -net;
                }

                trade = new PaperClosedTradeDto(
                    TradeId: _store.NextId("TR"),
                    PositionId: position.PositionId,
                    Symbol: position.Symbol,
                    Side: position.Side,
                    Lots: closeLots,
                    EntryPrice: position.EntryPrice,
                    ExitPrice: exitPrice,
                    StopLoss: stopLoss,
                    TakeProfit: takeProfit,
                    GrossPnl: gross,
                    Commission: -Math.Round(openCommissionPart + closeCommission, 2),
                    Swap: swapPart,
                    NetPnl: net,
                    ReturnPct: marginPart > 0 ? Math.Round(net / marginPart * 100.0, 2) : 0,
                    HoldMinutes: Math.Round(Math.Max(0, nowUnix - position.OpenTimeUnix) / 60.0, 1),
                    ExitReason: reason,
                    SourceTag: position.SourceTag,
                    EntryTimeUnix: position.OpenTimeUnix,
                    ExitTimeUnix: nowUnix);

                if (full)
                {
                    _store.RemovePosition(account, position);
                }
                else
                {
                    position.Lots = Math.Round(position.Lots - closeLots, 4);
                    position.Swap = Math.Round(position.Swap - swapPart, 2);
                    position.CommissionPaid = Math.Round(position.CommissionPaid - openCommissionPart, 2);
                    position.MarginUsd = Math.Round(position.MarginUsd - marginPart, 2);
                    _store.SavePosition(position);
                }

                _store.InsertClosedTrade(account, trade);
                AwardPoints(account, position, net, full, reason, nowUnix);
                TrackDrawdown(account);
                _store.SaveAccount(account);
            });
        }
        catch
        {
            account.Balance = prevBalance;
            account.TotalCommission = prevCommission;
            account.TotalSwap = prevSwap;
            account.RealizedNet = prevRealized;
            account.ClosedCount = prevClosed;
            account.WinCount = prevWins;
            account.GrossProfit = prevGrossProfit;
            account.GrossLoss = prevGrossLoss;
            account.PeakEquity = prevPeak;
            account.MaxDrawdownPct = prevMaxDd;
            position.Lots = prevLots;
            position.Swap = prevPosSwap;
            position.CommissionPaid = prevPosComm;
            position.MarginUsd = prevPosMargin;
            if (full && !account.Positions.Contains(position))
            {
                account.Positions.Add(position);
            }
            throw;
        }

        _dirtyAccounts.Remove(account);
        _rankingAt = DateTimeOffset.MinValue;

        Enqueue(new PaperFillEvent(
            account, position, IsClose: true, FullyClosed: full, closeLots, exitPrice,
            _fx.NotionalUsd(spec, exitPrice, closeLots) ?? 0,
            _fx.SpreadCostUsd(spec, quote.Bid, quote.Ask, closeLots) ?? 0,
            net, reason, nowUnix));

        return trade;
    }

    /// <summary>
    /// Arena points: a profitable, fully closed position of a ranked account that was held long enough.
    /// Liquidations never earn points.
    /// </summary>
    private void AwardPoints(AccountState account, PositionState position, double net, bool full, string reason, long nowUnix)
    {
        if (!full || net <= 0 || reason == ExitReasons.StopOut) return;
        if (_options.FindAccountMode(account.Mode) is not { Ranked: true }) return;
        if (nowUnix - position.OpenTimeUnix < _options.Points.MinHoldSeconds) return;

        var points = position.ZeroOvernight ? _options.Points.WinCloseZeroOvernight : _options.Points.WinClose;
        if (points <= 0) return;

        var profile = _store.GetOrCreateProfile(account.UserKey);
        profile.ArenaPoints += points;
        _store.SaveProfile(profile);
    }

    // ======================= statistics =======================

    /// <summary>Updates peak equity and maximum drawdown. Returns true when something changed.</summary>
    private bool TrackDrawdown(AccountState account)
    {
        var equity = Equity(account);
        var changed = false;
        if (equity > account.PeakEquity)
        {
            account.PeakEquity = equity;
            changed = true;
        }

        if (account.PeakEquity > 0)
        {
            var drawdown = (account.PeakEquity - equity) / account.PeakEquity * 100.0;
            if (drawdown > account.MaxDrawdownPct + 0.005)
            {
                account.MaxDrawdownPct = drawdown;
                changed = true;
            }
        }

        return changed;
    }

    /// <summary>"Today" is the UTC day: the day's reference equity is taken at the first step after midnight UTC.</summary>
    private void RollDay(AccountState account, DateTimeOffset now)
    {
        var key = now.UtcDateTime.ToString("yyyy-MM-dd");
        if (account.DayKey == key) return;
        account.DayKey = key;
        account.DayStartEquity = Equity(account);
        _dirtyAccounts.Add(account);
    }

    private string ZeroOvernightWindowMessage(string verb) =>
        $"A zero-overnight position cannot be {verb} between the daily cutoff ({_options.ZeroOvernightCutoff.LocalTime}) and the rollover "
        + $"({_options.RolloverLocalTime}, {_options.ZeroOvernightCutoff.TimeZone}): it could not be closed before the rollover any more. "
        + "Turn zero-overnight off or wait until after the rollover.";

    // ======================= ranking =======================

    /// <summary>Real rank of the account inside its (ranked) mode; 0 = unranked.</summary>
    public int GetRank(AccountState account)
    {
        EnsureRanking();
        return _rankOf.GetValueOrDefault((account.UserKey, account.Mode));
    }

    /// <summary>Ranking of one ranked mode by return % (equity based), best first. Empty for unranked modes.</summary>
    public IReadOnlyList<RankRow> GetRanking(string mode, int limit)
    {
        lock (Gate)
        {
            EnsureRanking();
            return _boards.TryGetValue(mode, out var rows) ? rows.Take(Math.Clamp(limit, 1, 500)).ToList() : [];
        }
    }

    private void EnsureRanking()
    {
        var now = _time.GetUtcNow();
        if (_rankingAt != DateTimeOffset.MinValue && (now - _rankingAt).Duration() < RankingTtl) return;

        _rankingAt = now;
        _boards.Clear();
        _rankOf.Clear();

        var minTrades = Math.Max(0, _options.LeaderboardMinClosedTrades);
        foreach (var mode in _options.ResolveAccountModes().Where(m => m.Ranked))
        {
            var rows = _store.Accounts
                .Where(a => a.Mode == mode.Mode && a.ClosedCount >= minTrades && a.InitialCapital > 0)
                .Select(a =>
                {
                    var equity = Equity(a);
                    return (Account: a, Net: equity - a.InitialCapital, ReturnPct: (equity - a.InitialCapital) / a.InitialCapital * 100.0);
                })
                .OrderByDescending(x => x.ReturnPct)
                .ThenByDescending(x => x.Account.ClosedCount)
                .ThenBy(x => x.Account.CreatedAtUnix)
                .ThenBy(x => x.Account.UserKey, StringComparer.Ordinal)
                .Select((x, index) => new RankRow(
                    Rank: index + 1,
                    UserKey: x.Account.UserKey,
                    Mode: x.Account.Mode,
                    ReturnPct: Math.Round(x.ReturnPct, 3),
                    NetPnl: Math.Round(x.Net, 2),
                    Trades: x.Account.ClosedCount,
                    WinRatePct: x.Account.ClosedCount > 0 ? Math.Round(x.Account.WinCount * 100.0 / x.Account.ClosedCount, 1) : 0,
                    MaxDrawdownPct: Math.Round(x.Account.MaxDrawdownPct, 2)))
                .ToList();

            _boards[mode.Mode] = rows;
            foreach (var row in rows) _rankOf[(row.UserKey, row.Mode)] = row.Rank;
        }
    }
}
