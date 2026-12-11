using Microsoft.Extensions.Options;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Arena;

/// <summary>
/// "Flash predict": a points-only game on the direction of a symbol over a fixed round. Off unless
/// Arena:Features:FlashPredict is true. Rules (all public, nothing generated):
/// - rounds are floor(unixTime / RoundSeconds); bets close LockSeconds before the round ends;
/// - the strike of a bet is the live mid when it is placed; the round settles at the first real quote received at or
///   after the round end; a higher price wins UP, a lower price wins DOWN, an unchanged price is a push (stake back);
/// - no real quote within two minutes after the round end voids the round (stakes back);
/// - the payout multiplier is a fixed setting; pools show real stakes only (the platform adds nothing).
/// </summary>
public sealed class FlashService
{
    private const int SettleGraceSeconds = 120;

    public sealed class FlashBet
    {
        public string BetId { get; set; } = string.Empty;
        public string UserKey { get; set; } = string.Empty;
        public string Symbol { get; set; } = string.Empty;
        public long RoundNumber { get; set; }
        public string Direction { get; set; } = "UP";
        public int StakePts { get; set; }
        public double StrikePrice { get; set; }
        public double LockedMultiplier { get; set; }
        public string Status { get; set; } = "OPEN";
        public int PayoutPts { get; set; }
        public long PlacedUnix { get; set; }
        public long? SettledUnix { get; set; }
    }

    private readonly ArenaDatabase _db;
    private readonly AccountStore _store;
    private readonly TradingEngine _engine;
    private readonly MarketDataService _market;
    private readonly SymbolCatalog _catalog;
    private readonly ArenaOptions _options;
    private readonly TimeProvider _time;
    private readonly List<FlashBet> _open = [];
    private readonly Dictionary<string, (long Round, double OpenPrice)> _roundOpen = new(StringComparer.OrdinalIgnoreCase);
    private bool _loaded;

    public FlashService(
        ArenaDatabase db,
        AccountStore store,
        TradingEngine engine,
        MarketDataService market,
        SymbolCatalog catalog,
        IOptions<ArenaOptions> options,
        TimeProvider time)
    {
        _db = db;
        _store = store;
        _engine = engine;
        _market = market;
        _catalog = catalog;
        _options = options.Value;
        _time = time;
    }

    public bool Enabled => _options.Features.FlashPredict;

    private int RoundSeconds => Math.Max(60, _options.Flash.RoundSeconds);

    private long RoundOf(long unix) => unix / RoundSeconds;

    public FlashArenaStateDto? GetState(string symbol, string? userKey)
    {
        if (!_catalog.TryGetListed(symbol, out var spec)) return null;

        lock (_engine.Gate)
        {
            EnsureLoaded();
            var now = _time.GetUtcNow();
            var nowUnix = now.ToUnixTimeSeconds();
            var round = RoundOf(nowUnix);
            var start = round * RoundSeconds;
            var end = start + RoundSeconds;
            var mid = _market.GetQuote(spec.Symbol)?.Mid ?? 0;
            var strike = _roundOpen.TryGetValue(spec.Symbol, out var open) && open.Round == round ? open.OpenPrice : 0;
            var inRound = _open.Where(b => b.Symbol == spec.Symbol && b.RoundNumber == round).ToList();
            var profile = userKey is null ? null : _store.FindProfile(userKey);

            var mine = userKey is null
                ? []
                : _db.Query(
                    "SELECT data FROM arena_flash_bets WHERE user_key = $u AND symbol = $s ORDER BY round_number DESC LIMIT 40",
                    r => AccountStore.FromJson<FlashBet>(r.GetString(0)),
                    ("$u", userKey), ("$s", spec.Symbol));
            var rounds = _db.Query(
                "SELECT data FROM arena_flash_rounds WHERE symbol = $s ORDER BY round_number DESC LIMIT 10",
                r => AccountStore.FromJson<FlashSettledRoundDto>(r.GetString(0)),
                ("$s", spec.Symbol));

            return new FlashArenaStateDto(
                Symbol: spec.Symbol,
                CurrentRoundNumber: round,
                RoundStartUnix: start,
                RoundEndUnix: end,
                SecondsRemaining: (int)Math.Max(0, end - nowUnix),
                StrikePrice: strike,
                CurrentPrice: mid,
                PriceDelta: strike > 0 && mid > 0 ? Math.Round(mid - strike, spec.Digits) : 0,
                PriceDeltaPct: strike > 0 && mid > 0 ? Math.Round((mid - strike) / strike * 100.0, 4) : 0,
                UpPoolPts: inRound.Where(b => b.Direction == "UP").Sum(b => b.StakePts),
                DownPoolPts: inRound.Where(b => b.Direction == "DOWN").Sum(b => b.StakePts),
                UpMultiplier: _options.Flash.PayoutMultiplier,
                DownMultiplier: _options.Flash.PayoutMultiplier,
                ArenaPoints: profile?.ArenaPoints ?? 0,
                WinStreak: profile?.FlashStreak ?? 0,
                TotalWins: profile?.FlashWins ?? 0,
                TotalBets: profile?.FlashBets ?? 0,
                ActiveBets: mine.Where(b => b.Status == "OPEN").Select(ToDto).ToList(),
                RecentBets: mine.Where(b => b.Status != "OPEN").Take(20).Select(ToDto).ToList(),
                RecentRounds: rounds,
                UpdatedAtUtc: now);
        }
    }

    public (bool Ok, string? Error, FlashBetDto? Bet) PlaceBet(string userKey, PlaceFlashBetRequest req)
    {
        if (!_catalog.TryGetListed(req.Symbol, out var spec)) return (false, $"Unknown symbol '{req.Symbol}'.", null);
        var direction = (req.Direction ?? string.Empty).Trim().ToUpperInvariant();
        if (direction is not ("UP" or "DOWN")) return (false, "Direction must be UP or DOWN.", null);
        if (req.StakePts < _options.Flash.MinStakePts || req.StakePts > _options.Flash.MaxStakePts)
        {
            return (false, $"The stake must be between {_options.Flash.MinStakePts} and {_options.Flash.MaxStakePts} points.", null);
        }

        lock (_engine.Gate)
        {
            EnsureLoaded();
            var now = _time.GetUtcNow();
            var nowUnix = now.ToUnixTimeSeconds();
            if (_market.WhyNotTradable(spec, now) is { } blocked) return (false, blocked, null);

            var round = RoundOf(nowUnix);
            var end = (round + 1) * RoundSeconds;
            if (end - nowUnix <= Math.Max(0, _options.Flash.LockSeconds))
            {
                return (false, "Bets for this round are closed; wait for the next round.", null);
            }

            var quote = _market.GetQuote(spec.Symbol)!;
            if (!_engine.TryAdjustPoints(userKey, -req.StakePts)) return (false, "Not enough arena points.", null);

            var profile = _store.GetOrCreateProfile(userKey);
            profile.FlashBets++;
            _store.SaveProfile(profile);

            var bet = new FlashBet
            {
                BetId = _store.NextId("FB"),
                UserKey = userKey,
                Symbol = spec.Symbol,
                RoundNumber = round,
                Direction = direction,
                StakePts = req.StakePts,
                StrikePrice = quote.Mid,
                LockedMultiplier = _options.Flash.PayoutMultiplier,
                PlacedUnix = nowUnix
            };
            _open.Add(bet);
            Save(bet);
            return (true, null, ToDto(bet));
        }
    }

    /// <summary>Records round open prices and settles finished rounds. Called by the engine loop.</summary>
    public void Step()
    {
        if (!Enabled) return;

        lock (_engine.Gate)
        {
            EnsureLoaded();
            var now = _time.GetUtcNow();
            var nowUnix = now.ToUnixTimeSeconds();
            var round = RoundOf(nowUnix);

            foreach (var spec in _catalog.Listed)
            {
                var quote = _market.GetQuote(spec.Symbol);
                var roundStart = round * RoundSeconds;
                if (quote is not null
                    && quote.ReceivedAtUtc.ToUnixTimeSeconds() >= roundStart
                    && (!_roundOpen.TryGetValue(spec.Symbol, out var open) || open.Round != round))
                {
                    if (_roundOpen.TryGetValue(spec.Symbol, out var previous) && previous.Round < round)
                    {
                        SaveRound(spec.Symbol, previous.Round, previous.OpenPrice, quote.Mid, nowUnix);
                    }

                    _roundOpen[spec.Symbol] = (round, quote.Mid);
                }
            }

            foreach (var group in _open.Where(b => b.RoundNumber < round).GroupBy(b => (b.Symbol, b.RoundNumber)).ToList())
            {
                var end = (group.Key.RoundNumber + 1) * RoundSeconds;
                var quote = _market.GetQuote(group.Key.Symbol);
                double? settle = quote is not null && quote.ReceivedAtUtc.ToUnixTimeSeconds() >= end ? quote.Mid : null;
                if (settle is null && nowUnix < end + SettleGraceSeconds) continue;

                foreach (var bet in group) SettleBet(bet, settle, nowUnix);
            }
        }
    }

    private void SettleBet(FlashBet bet, double? price, long nowUnix)
    {
        var profile = _store.GetOrCreateProfile(bet.UserKey);
        if (price is null || Math.Abs(price.Value - bet.StrikePrice) < 1e-12)
        {
            bet.Status = "PUSH";
            bet.PayoutPts = bet.StakePts;
        }
        else
        {
            var up = price.Value > bet.StrikePrice;
            var won = (bet.Direction == "UP") == up;
            bet.Status = won ? "WON" : "LOST";
            bet.PayoutPts = won ? (int)Math.Floor(bet.StakePts * bet.LockedMultiplier) : 0;
            profile.FlashWins += won ? 1 : 0;
            profile.FlashStreak = won ? profile.FlashStreak + 1 : 0;
            _store.SaveProfile(profile);
        }

        bet.SettledUnix = nowUnix;
        if (bet.PayoutPts > 0) _engine.TryAdjustPoints(bet.UserKey, bet.PayoutPts);
        _open.Remove(bet);
        Save(bet);
    }

    private void SaveRound(string symbol, long round, double open, double close, long nowUnix)
    {
        var outcome = close > open ? "UP" : close < open ? "DOWN" : "FLAT";
        var dto = new FlashSettledRoundDto(round, symbol, open, close, outcome, nowUnix);
        _db.Execute(
            "INSERT OR REPLACE INTO arena_flash_rounds(symbol, round_number, data) VALUES ($s, $r, $d)",
            ("$s", symbol), ("$r", round), ("$d", AccountStore.ToJson(dto)));
        _db.Execute(
            "DELETE FROM arena_flash_rounds WHERE symbol = $s AND round_number < $r",
            ("$s", symbol), ("$r", round - 2000));
    }

    private void Save(FlashBet bet) =>
        _db.Execute(
            "INSERT OR REPLACE INTO arena_flash_bets(bet_id, user_key, symbol, round_number, status, data) VALUES ($id, $u, $s, $r, $st, $d)",
            ("$id", bet.BetId), ("$u", bet.UserKey), ("$s", bet.Symbol), ("$r", bet.RoundNumber), ("$st", bet.Status),
            ("$d", AccountStore.ToJson(bet)));

    private void EnsureLoaded()
    {
        if (_loaded) return;
        _open.AddRange(_db.Query(
            "SELECT data FROM arena_flash_bets WHERE status = 'OPEN'",
            r => AccountStore.FromJson<FlashBet>(r.GetString(0))));
        _loaded = true;
    }

    private static FlashBetDto ToDto(FlashBet b) =>
        new(b.BetId, b.RoundNumber, b.Symbol, b.Direction, b.StakePts, b.StrikePrice, b.LockedMultiplier, b.Status, b.PayoutPts, b.PlacedUnix);
}
