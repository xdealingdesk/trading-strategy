using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Services;

/// <summary>
/// Trading X — Institutional CFD Paper Trading ECN Matching Engine + Signal Radar,
/// Top Desk Avatar Markers, Verified Callouts, Copy-Trade Engine, 5m Flash Prediction,
/// and Weekend Historical Bar Replay.
/// </summary>
public sealed class PaperTradingArenaService
{
    private sealed class MarketState
    {
        public required string Symbol { get; init; }
        public required string DisplayName { get; init; }
        public required string Category { get; init; }
        public required double ContractSize { get; init; }
        public required string ContractUnitLabel { get; init; }
        public required double PipValuePerLotUsd { get; init; }
        public required double TickSize { get; init; }
        public required int Digits { get; init; }
        public required double BaseSpreadPts { get; init; }
        public required double VolPerBar { get; init; }
        public required double SwapLongPerLot { get; init; }
        public required double SwapShortPerLot { get; init; }
        public required List<OhlcBarDto> BaseM15Bars { get; init; }
        public string QuoteSource { get; set; } = "ECN_SIM";
        public DateTimeOffset LastExternalQuoteUtc { get; set; } = DateTimeOffset.MinValue;
        public double Mid { get; set; }
        public double Bid { get; set; }
        public double Ask { get; set; }
        public double SpreadPts { get; set; }
        public double Vol24hUsd { get; set; }
        public int Buys24h { get; set; }
        public int Sells24h { get; set; }
        public int OnlineViewers { get; set; }
        public int ActiveTraders { get; set; }
        public double LongRatioPct { get; set; }
        public double SmartMoneyNetLots { get; set; }
        public string EaResonanceLabel { get; set; } = "S1+S2 共振多";
        public bool EaResonancePositive { get; set; } = true;
        public string MacroRiskLabel { get; set; } = "2h内无高危数据";
        public bool MacroSafe { get; set; } = true;
    }

    private sealed class OpenPosInternal
    {
        public required string PositionId { get; init; }
        public required string Symbol { get; init; }
        public required string Side { get; init; }
        public double Lots { get; set; }
        public required double EntryPrice { get; init; }
        public double StopLoss { get; set; }
        public double TakeProfit { get; set; }
        public double Commission { get; set; }
        public double Swap { get; set; }
        public bool ZeroOvernight { get; set; }
        public required string PresetUsed { get; init; }
        public required string SourceTag { get; init; }
        public required long OpenTimeUnix { get; init; }
        public required string Comment { get; init; }
    }

    private sealed class CopyTaskInternal
    {
        public required string TaskId { get; init; }
        public required string TargetTraderId { get; init; }
        public required string TargetHandle { get; init; }
        public required string TargetBadge { get; init; }
        public required string SizingMode { get; init; }
        public double FixedLots { get; init; }
        public double MaxRiskUsd { get; init; }
        public required string ExitMode { get; init; }
        public double? CustomTpPct { get; init; }
        public double? CustomSlPct { get; init; }
        public bool ForceZeroOvernight { get; init; }
        public bool Active { get; set; }
        public int CopiedTradesCount { get; set; }
        public double CopiedNetPnlUsd { get; set; }
        public required DateTimeOffset CreatedAtUtc { get; init; }
    }

    private sealed class FlashSymbolState
    {
        public required string Symbol { get; init; }
        public long RoundNumber { get; set; }
        public long RoundStartUnix { get; set; }
        public long RoundEndUnix { get; set; }
        public double StrikePrice { get; set; }
        public int UpPoolPts { get; set; }
        public int DownPoolPts { get; set; }
        public List<FlashBetDto> ActiveBets { get; } = [];
        public List<FlashBetDto> SettledBets { get; } = [];
        public List<FlashSettledRoundDto> RecentRounds { get; } = [];
    }

    private readonly object _sync = new();
    private readonly Random _rng = new(20261211);
    private readonly Dictionary<string, MarketState> _markets = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, FlashSymbolState> _flashStates = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<SmartTraderProfileDto> _traders = [];
    private readonly Dictionary<string, List<SmartMoneyAvatarMarkerDto>> _markersBySymbol = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<ArenaActivityItemDto> _activities = [];
    private readonly List<CalloutPostDto> _callouts = [];
    private readonly List<OpenPosInternal> _openPositions = [];
    private readonly List<PaperClosedTradeDto> _closedTrades = [];
    private readonly List<CopyTaskInternal> _copyTasks = [];

    private string _accountMode = "RANKED_100X";
    private int _leverage = 100;
    private double _initialCapital = 100_000.0;
    private double _balance = 100_000.0;
    private double _peakEquity = 100_000.0;
    private double _maxDrawdownPct = 1.42;
    private bool _zeroOvernightDefault = true;
    private int _arenaPoints = 2_400;
    private int _flashWinStreak = 2;
    private int _flashTotalWins = 5;
    private int _flashTotalBets = 8;
    private int _tickCounter;
    private int _nextOrderSeq = 5001;
    private int _nextTaskSeq = 101;
    private int _nextCalloutSeq = 301;
    private int _nextBetSeq = 701;

    public PaperTradingArenaService()
    {
        InitializeMarkets();
        InitializeTraders();
        InitializeMarkersAndActivity();
        InitializeCallouts();
        InitializeUserSeedAccount();
        InitializeSeedCopyTasks();
        InitializeFlashArenas();
    }

    /// <summary>
    /// Anchors internal market prices to live London MT5 Terminal or live institutional feeds.
    /// </summary>
    public void ApplyExternalLiveQuotes(
        IReadOnlyDictionary<string, (double Bid, double Ask, string Source)> quotes)
    {
        if (quotes.Count == 0) return;

        lock (_sync)
        {
            var now = DateTimeOffset.UtcNow;
            var nowUnix = now.ToUnixTimeSeconds();
            var m15Bucket = nowUnix - (nowUnix % 900);

            foreach (var (symbol, q) in quotes)
            {
                if (!_markets.TryGetValue(symbol, out var m)) continue;
                if (q.Bid <= 0 || q.Ask <= 0) continue;

                // Never overwrite a fresh native London MT5 quote with a delayed public fallback quote
                if (!string.Equals(q.Source, "LONDON_MT5", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(m.QuoteSource, "LONDON_MT5", StringComparison.OrdinalIgnoreCase)
                    && (now - m.LastExternalQuoteUtc) < TimeSpan.FromSeconds(45))
                {
                    continue;
                }

                var mid = RoundPrice((q.Bid + q.Ask) * 0.5, m.TickSize, m.Digits);
                var prevMid = m.Mid;
                m.Bid = RoundPrice(q.Bid, m.TickSize, m.Digits);
                m.Ask = RoundPrice(Math.Max(q.Ask, q.Bid + m.TickSize), m.TickSize, m.Digits);
                m.Mid = mid;
                m.SpreadPts = Math.Max(1.0, Math.Round((m.Ask - m.Bid) / m.TickSize, 1));
                m.QuoteSource = q.Source;
                m.LastExternalQuoteUtc = now;

                // If first external anchor differs significantly from synthetic seed, shift historical bars cleanly
                if (prevMid > 0 && Math.Abs(mid - prevMid) / prevMid > 0.015)
                {
                    var ratio = mid / prevMid;
                    for (var i = 0; i < m.BaseM15Bars.Count; i++)
                    {
                        var b = m.BaseM15Bars[i];
                        m.BaseM15Bars[i] = b with
                        {
                            Open = RoundPrice(b.Open * ratio, m.TickSize, m.Digits),
                            High = RoundPrice(b.High * ratio, m.TickSize, m.Digits),
                            Low = RoundPrice(b.Low * ratio, m.TickSize, m.Digits),
                            Close = RoundPrice(b.Close * ratio, m.TickSize, m.Digits)
                        };
                    }

                    // Keep flash strike aligned cleanly if newly anchored
                    if (_flashStates.TryGetValue(symbol, out var fs))
                    {
                        fs.StrikePrice = mid;
                    }
                }
                else
                {
                    var last = m.BaseM15Bars[^1];
                    if (last.Time < m15Bucket)
                    {
                        m.BaseM15Bars.Add(new OhlcBarDto(m15Bucket, last.Close, Math.Max(last.Close, mid), Math.Min(last.Close, mid), mid, 150));
                        if (m.BaseM15Bars.Count > 1400) m.BaseM15Bars.RemoveAt(0);
                    }
                    else
                    {
                        m.BaseM15Bars[^1] = last with
                        {
                            High = Math.Max(last.High, mid),
                            Low = Math.Min(last.Low, mid),
                            Close = mid
                        };
                    }
                }
            }
        }
    }

    public IReadOnlyList<CfdMarketTickerDto> GetMarkets(string? category = null)
    {
        lock (_sync)
        {
            var now = DateTimeOffset.UtcNow;
            IEnumerable<MarketState> q = _markets.Values;
            if (!string.IsNullOrWhiteSpace(category) && !string.Equals(category, "ALL", StringComparison.OrdinalIgnoreCase))
            {
                q = q.Where(m => string.Equals(m.Category, category, StringComparison.OrdinalIgnoreCase));
            }

            return q.Select(m => BuildTickerUnlocked(m, now)).ToList();
        }
    }

    public TrenchesBoardDto GetTrenches(string? category = null)
    {
        lock (_sync)
        {
            var now = DateTimeOffset.UtcNow;
            var allMarkets = _markets.Values
                .Where(m => string.IsNullOrWhiteSpace(category)
                            || string.Equals(category, "ALL", StringComparison.OrdinalIgnoreCase)
                            || string.Equals(m.Category, category, StringComparison.OrdinalIgnoreCase))
                .ToList();

            if (allMarkets.Count == 0)
            {
                allMarkets = _markets.Values.ToList();
            }

            var setup = new List<TrenchCardDto>();
            var breakout = new List<TrenchCardDto>();
            var live = new List<TrenchCardDto>();

            var setupTemplates = new[]
            {
                ("亚盘箱体波动率压缩", "挤压预警", "GR-S1 SuperTrend"),
                ("伦敦流动性池扫盘准备", "SMC Sweep", "GR-S2 XHS AI"),
                ("VWAP 均值回归触及下轨", "均线乖离", "GR-S4 VWAP Revert"),
                ("关键前低支撑二次测试", "双底酝酿", "GR-S6 SMC Quant"),
                ("欧盘开盘前报价失衡", "点差收窄", "GR-S13 CVD Alpha"),
            };
            var breakoutTemplates = new[]
            {
                ("逼近伦敦日内高点突破", "距前高 0.12%", "GR-S3 London ORB"),
                ("4引擎 AI 委员会共识度 88%", "AI 临门一脚", "GR-S2 XHS AI"),
                ("美指现金开盘动能加速", "放量冲关", "GR-S5 Cash Open"),
                ("FVG 缺口回补即将完成", "SMC 结构确认", "GR-S6 SMC Quant"),
                ("机构席位多头净流入加速", "席位扫货", "GR-S16 Meta-Voter"),
            };
            var liveTemplates = new[]
            {
                ("放量突破主升浪已启动", "12家席位同向", "GR-S2 XHS AI"),
                ("SuperTrend 翻多 + EMA 多头", "趋势加速", "GR-S1 SuperTrend"),
                ("机构大单连续推升创新高", "主浪爆发", "GR-S5 Cash Open"),
                ("零过夜黄金高频突破主浪", "无仓息顺势", "GR-S3 London ORB"),
                ("宏观利率差驱动单边行情", "CTA 趋势", "GR-S9 Macro CTA"),
            };

            for (var i = 0; i < 6; i++)
            {
                var m1 = allMarkets[i % allMarkets.Count];
                var t1 = setupTemplates[i % setupTemplates.Length];
                setup.Add(BuildTrenchCardUnlocked($"setup-{i}-{m1.Symbol}", "SETUP", m1, t1.Item1, t1.Item2, t1.Item3, 12 + i * 29 + (_tickCounter % 15), 28 + (i * 11) % 38, now));

                var m2 = allMarkets[(i + 2) % allMarkets.Count];
                var t2 = breakoutTemplates[i % breakoutTemplates.Length];
                breakout.Add(BuildTrenchCardUnlocked($"brk-{i}-{m2.Symbol}", "BREAKOUT", m2, t2.Item1, t2.Item2, t2.Item3, 45 + i * 52 + (_tickCounter % 20), 76 + (i * 4) % 21, now));

                var m3 = allMarkets[(i + 4) % allMarkets.Count];
                var t3 = liveTemplates[i % liveTemplates.Length];
                live.Add(BuildTrenchCardUnlocked($"live-{i}-{m3.Symbol}", "LIVE", m3, t3.Item1, t3.Item2, t3.Item3, 180 + i * 115 + (_tickCounter % 30), 100, now));
            }

            return new TrenchesBoardDto(setup, breakout, live, now);
        }
    }

    public BattleTerminalResponseDto? GetBattleTerminal(string symbol, string timeframe = "M15", int bars = 260)
    {
        lock (_sync)
        {
            var key = string.IsNullOrWhiteSpace(symbol) ? "XAUUSD" : symbol.Trim().ToUpperInvariant();
            if (!_markets.TryGetValue(key, out var market))
            {
                return null;
            }

            var now = DateTimeOffset.UtcNow;
            var normTf = BarAggregator.NormalizeTimeframe(timeframe);
            var aggregated = normTf is "M1" or "M5"
                ? SubdivideBars(market.BaseM15Bars, normTf)
                : BarAggregator.Aggregate(market.BaseM15Bars, normTf);

            var clamped = Math.Clamp(bars, 60, 1000);
            var sliced = aggregated.Count > clamped
                ? aggregated.Skip(aggregated.Count - clamped).ToList()
                : aggregated.ToList();

            var minTime = sliced.Count > 0 ? sliced[0].Time : 0;
            var markers = _markersBySymbol.TryGetValue(market.Symbol, out var mList)
                ? mList.Where(m => m.TimeUnix >= minTime).OrderBy(m => m.TimeUnix).ToList()
                : [];

            var recentAct = _activities
                .Where(a => string.Equals(a.Symbol, market.Symbol, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(a => a.TimeUnix)
                .Take(80)
                .ToList();

            var topTraders = _traders
                .OrderByDescending(t => string.Equals(t.PrimarySymbol, market.Symbol, StringComparison.OrdinalIgnoreCase))
                .ThenByDescending(t => t.Return30dPct)
                .ToList();

            var openPos = _openPositions
                .Where(p => string.Equals(p.Symbol, market.Symbol, StringComparison.OrdinalIgnoreCase))
                .Select(BuildOpenPositionDtoUnlocked)
                .ToList();

            var closed = _closedTrades
                .Where(t => string.Equals(t.Symbol, market.Symbol, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(t => t.ExitTimeUnix)
                .Take(100)
                .ToList();

            var symCallouts = _callouts
                .Where(c => string.Equals(c.Symbol, market.Symbol, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(c => c.CreatedUnix)
                .Take(30)
                .ToList();

            return new BattleTerminalResponseDto(
                Market: BuildTickerUnlocked(market, now),
                Timeframe: normTf,
                Bars: sliced,
                AvatarMarkers: markers,
                RecentActivity: recentAct,
                TopTradersOnSymbol: topTraders,
                UserOpenPositions: openPos,
                UserClosedTrades: closed,
                SymbolCallouts: symCallouts);
        }
    }

    // ================= PHASE 3: 5M FLASH PREDICT =================

    public FlashArenaStateDto GetFlashState(string symbol = "XAUUSD")
    {
        lock (_sync)
        {
            var key = string.IsNullOrWhiteSpace(symbol) ? "XAUUSD" : symbol.Trim().ToUpperInvariant();
            if (!_flashStates.TryGetValue(key, out var fs))
            {
                fs = _flashStates["XAUUSD"];
            }

            var now = DateTimeOffset.UtcNow;
            var nowUnix = now.ToUnixTimeSeconds();
            EnsureFlashRoundCurrentUnlocked(fs, nowUnix);

            var market = _markets[fs.Symbol];
            var cur = market.Mid;
            var delta = Math.Round(cur - fs.StrikePrice, market.Digits);
            var deltaPct = fs.StrikePrice > 0 ? Math.Round((delta / fs.StrikePrice) * 100.0, 3) : 0.0;
            var totalPool = Math.Max(1, fs.UpPoolPts + fs.DownPoolPts);
            var upMult = Math.Clamp(Math.Round((totalPool * 0.96) / Math.Max(fs.UpPoolPts, 100), 2), 1.25, 3.80);
            var dnMult = Math.Clamp(Math.Round((totalPool * 0.96) / Math.Max(fs.DownPoolPts, 100), 2), 1.25, 3.80);

            return new FlashArenaStateDto(
                Symbol: fs.Symbol,
                CurrentRoundNumber: fs.RoundNumber,
                RoundStartUnix: fs.RoundStartUnix,
                RoundEndUnix: fs.RoundEndUnix,
                SecondsRemaining: Math.Max(0, (int)(fs.RoundEndUnix - nowUnix)),
                StrikePrice: fs.StrikePrice,
                CurrentPrice: cur,
                PriceDelta: delta,
                PriceDeltaPct: deltaPct,
                UpPoolPts: fs.UpPoolPts,
                DownPoolPts: fs.DownPoolPts,
                UpMultiplier: upMult,
                DownMultiplier: dnMult,
                ArenaPoints: _arenaPoints,
                WinStreak: _flashWinStreak,
                TotalWins: _flashTotalWins,
                TotalBets: _flashTotalBets,
                ActiveBets: fs.ActiveBets.ToList(),
                RecentBets: fs.SettledBets.Take(20).ToList(),
                RecentRounds: fs.RecentRounds.Take(16).ToList(),
                UpdatedAtUtc: now);
        }
    }

    public (bool Success, string? Error, FlashBetDto? Bet, FlashArenaStateDto State) PlaceFlashBet(PlaceFlashBetRequest req)
    {
        lock (_sync)
        {
            var key = string.IsNullOrWhiteSpace(req.Symbol) ? "XAUUSD" : req.Symbol.Trim().ToUpperInvariant();
            if (!_flashStates.TryGetValue(key, out var fs))
            {
                return (false, $"暂不支持 {key} 的 5m 闪电预测。", null, GetFlashState("XAUUSD"));
            }

            var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            EnsureFlashRoundCurrentUnlocked(fs, nowUnix);

            if (fs.RoundEndUnix - nowUnix < 10)
            {
                return (false, "本轮最后 10 秒已封盘，请等待下一轮开盘。", null, GetFlashState(fs.Symbol));
            }

            var stake = Math.Clamp(req.StakePts, 10, 5000);
            if (stake > _arenaPoints)
            {
                return (false, $"可用赛季积分不足（当前 {_arenaPoints} PTS）。", null, GetFlashState(fs.Symbol));
            }

            var dir = string.Equals(req.Direction, "DOWN", StringComparison.OrdinalIgnoreCase) ? "DOWN" : "UP";
            _arenaPoints -= stake;
            if (dir == "UP") fs.UpPoolPts += stake;
            else fs.DownPoolPts += stake;

            var totalPool = Math.Max(1, fs.UpPoolPts + fs.DownPoolPts);
            var mult = dir == "UP"
                ? Math.Clamp(Math.Round((totalPool * 0.96) / Math.Max(fs.UpPoolPts, 100), 2), 1.25, 3.80)
                : Math.Clamp(Math.Round((totalPool * 0.96) / Math.Max(fs.DownPoolPts, 100), 2), 1.25, 3.80);

            var bet = new FlashBetDto(
                BetId: $"FL-{_nextBetSeq++}",
                RoundNumber: fs.RoundNumber,
                Symbol: fs.Symbol,
                Direction: dir,
                StakePts: stake,
                StrikePrice: fs.StrikePrice,
                LockedMultiplier: mult,
                Status: "OPEN",
                PayoutPts: 0,
                PlacedUnix: nowUnix);

            fs.ActiveBets.Insert(0, bet);
            return (true, null, bet, GetFlashState(fs.Symbol));
        }
    }

    // ================= PHASE 3: WEEKEND HISTORICAL BAR REPLAY =================

    public BarReplayDatasetDto? GetBarReplayDataset(string symbol, string timeframe = "M15", int bars = 420)
    {
        lock (_sync)
        {
            var key = string.IsNullOrWhiteSpace(symbol) ? "XAUUSD" : symbol.Trim().ToUpperInvariant();
            if (!_markets.TryGetValue(key, out var m))
            {
                return null;
            }

            var normTf = BarAggregator.NormalizeTimeframe(timeframe);
            var aggregated = normTf is "M1" or "M5"
                ? SubdivideBars(m.BaseM15Bars, normTf)
                : BarAggregator.Aggregate(m.BaseM15Bars, normTf);

            var clamped = Math.Clamp(bars, 120, 1000);
            var sliced = aggregated.Count > clamped
                ? aggregated.Skip(aggregated.Count - clamped).ToList()
                : aggregated.ToList();

            return new BarReplayDatasetDto(
                Symbol: m.Symbol,
                DisplayName: m.DisplayName,
                Timeframe: normTf,
                ContractSize: m.ContractSize,
                ContractUnitLabel: m.ContractUnitLabel,
                PipValuePerLotUsd: m.PipValuePerLotUsd,
                SpreadPts: m.SpreadPts,
                TickSize: m.TickSize,
                Digits: m.Digits,
                Bars: sliced);
        }
    }

    public PaperAccountDto GetPaperAccount()
    {
        lock (_sync)
        {
            return BuildPaperAccountUnlocked(DateTimeOffset.UtcNow);
        }
    }

    public IReadOnlyList<PaperPositionDto> GetOpenPositions()
    {
        lock (_sync)
        {
            return _openPositions.Select(BuildOpenPositionDtoUnlocked).OrderByDescending(p => p.OpenTimeUnix).ToList();
        }
    }

    public IReadOnlyList<PaperClosedTradeDto> GetClosedTrades(int limit = 200)
    {
        lock (_sync)
        {
            return _closedTrades.OrderByDescending(t => t.ExitTimeUnix).Take(Math.Clamp(limit, 1, 1000)).ToList();
        }
    }

    public IReadOnlyList<SmartTraderProfileDto> GetSmartTraders()
    {
        lock (_sync)
        {
            return _traders.OrderByDescending(t => t.Return30dPct).ToList();
        }
    }

    public IReadOnlyList<CalloutPostDto> GetCallouts(string? symbol = null, int limit = 50)
    {
        lock (_sync)
        {
            IEnumerable<CalloutPostDto> q = _callouts;
            if (!string.IsNullOrWhiteSpace(symbol) && !string.Equals(symbol, "ALL", StringComparison.OrdinalIgnoreCase))
            {
                q = q.Where(c => string.Equals(c.Symbol, symbol, StringComparison.OrdinalIgnoreCase));
            }
            return q.OrderByDescending(c => c.CreatedUnix).Take(Math.Clamp(limit, 1, 200)).ToList();
        }
    }

    public CalloutPostDto CreateCallout(CreateCalloutRequest req)
    {
        lock (_sync)
        {
            var symbol = (req.Symbol ?? "XAUUSD").Trim().ToUpperInvariant();
            if (!_markets.TryGetValue(symbol, out var market))
            {
                market = _markets["XAUUSD"];
                symbol = market.Symbol;
            }

            var linkedPos = !string.IsNullOrWhiteSpace(req.PositionId)
                ? _openPositions.FirstOrDefault(p => p.PositionId == req.PositionId)
                : _openPositions.FirstOrDefault(p => string.Equals(p.Symbol, symbol, StringComparison.OrdinalIgnoreCase));

            var side = linkedPos?.Side ?? (string.Equals(req.Side, "SHORT", StringComparison.OrdinalIgnoreCase) ? "SHORT" : "LONG");
            var entry = linkedPos?.EntryPrice ?? (side == "LONG" ? market.Ask : market.Bid);
            var lots = linkedPos?.Lots ?? 0.5;
            var pnl = linkedPos is not null ? ComputeFloatingPnlUnlocked(linkedPos, market) : 0.0;
            var retPct = Math.Round((pnl / Math.Max(_initialCapital, 1.0)) * 100.0, 2);

            var post = new CalloutPostDto(
                CalloutId: $"call-{_nextCalloutSeq++}",
                TraderId: "self-trader",
                Handle: "@You_TradingX",
                Badge: "SELF",
                AvatarColor: "#158FFF",
                Initials: "ME",
                FollowersCount: 128,
                Symbol: symbol,
                Side: side,
                EntryPrice: entry,
                CurrentPnlUsd: pnl,
                CurrentReturnPct: retPct,
                Lots: lots,
                Content: string.IsNullOrWhiteSpace(req.Content) ? $"{symbol} {side} 实仓验证进场！" : req.Content.Trim(),
                Likes: 1,
                Views: 1,
                CreatedUnix: DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                VerifiedPosition: linkedPos is not null);

            _callouts.Insert(0, post);
            if (_callouts.Count > 200) _callouts.RemoveAt(_callouts.Count - 1);
            return post;
        }
    }

    public (bool Success, string? Error, PaperPositionDto? Position, PaperAccountDto Account) PlacePaperOrder(PlacePaperOrderRequest req)
    {
        lock (_sync)
        {
            var now = DateTimeOffset.UtcNow;
            var symbol = (req.Symbol ?? "XAUUSD").Trim().ToUpperInvariant();
            if (!_markets.TryGetValue(symbol, out var market))
            {
                return (false, $"未知交易品种: {symbol}", null, BuildPaperAccountUnlocked(now));
            }

            var lots = Math.Round(req.Lots, 2);
            if (lots < 0.01 || lots > 50.0)
            {
                return (false, "手数范围必须为 0.01 至 50.00 Lots。", null, BuildPaperAccountUnlocked(now));
            }

            var isLong = !string.Equals(req.Side, "SHORT", StringComparison.OrdinalIgnoreCase)
                         && !string.Equals(req.Side, "SELL", StringComparison.OrdinalIgnoreCase);
            var side = isLong ? "LONG" : "SHORT";

            var fillPrice = isLong ? market.Ask : market.Bid;
            var requiredMargin = ComputeRequiredMargin(fillPrice, lots, market.ContractSize, _leverage);
            var account = BuildPaperAccountUnlocked(now);
            if (requiredMargin > account.FreeMargin)
            {
                return (false, $"可用保证金不足（需要 ${requiredMargin:N2}，可用 ${account.FreeMargin:N2}）。", null, account);
            }

            var openCommission = Math.Round(-3.5 * lots, 2);
            _balance = Math.Round(_balance + openCommission, 2);

            var posId = $"TX-{_nextOrderSeq++}";
            var pos = new OpenPosInternal
            {
                PositionId = posId,
                Symbol = symbol,
                Side = side,
                Lots = lots,
                EntryPrice = fillPrice,
                StopLoss = req.StopLoss.GetValueOrDefault(0),
                TakeProfit = req.TakeProfit.GetValueOrDefault(0),
                Commission = openCommission,
                Swap = 0.0,
                ZeroOvernight = req.ZeroOvernight,
                PresetUsed = string.IsNullOrWhiteSpace(req.Preset) ? "P1" : req.Preset.ToUpperInvariant(),
                SourceTag = "MANUAL",
                OpenTimeUnix = now.ToUnixTimeSeconds(),
                Comment = string.IsNullOrWhiteSpace(req.Comment)
                    ? $"{req.Preset?.ToUpperInvariant() ?? "P1"} {(req.ZeroOvernight ? "零过夜" : "常规")}"
                    : req.Comment.Trim()
            };

            _openPositions.Add(pos);

            AddActivityAndMarkerUnlocked(
                market: market,
                action: side,
                price: fillPrice,
                lots: lots,
                realizedPnl: null,
                traderId: "self-trader",
                handle: "@You_TradingX",
                badge: "SELF",
                avatarColor: "#158FFF",
                initials: "ME",
                winRatePct: account.WinRatePct,
                note: $"{side} {lots:F2}L @ {fillPrice}",
                nowUnix: pos.OpenTimeUnix);

            var dto = BuildOpenPositionDtoUnlocked(pos);
            return (true, null, dto, BuildPaperAccountUnlocked(now));
        }
    }

    public (bool Success, string? Error, PaperClosedTradeDto? ClosedTrade, PaperAccountDto Account) ClosePaperPosition(
        string positionId,
        ClosePaperPositionRequest req)
    {
        lock (_sync)
        {
            var now = DateTimeOffset.UtcNow;
            var pos = _openPositions.FirstOrDefault(p => string.Equals(p.PositionId, positionId, StringComparison.OrdinalIgnoreCase));
            if (pos is null)
            {
                return (false, $"未找到模拟持仓 {positionId}。", null, BuildPaperAccountUnlocked(now));
            }

            var pct = Math.Clamp(req.ClosePercent, 5.0, 100.0);
            var closed = ExecuteCloseUnlocked(pos, pct, req.Reason, now);
            return (true, null, closed, BuildPaperAccountUnlocked(now));
        }
    }

    public (bool Success, string? Error, PaperPositionDto? Position) ModifyPaperPosition(
        string positionId,
        ModifyPaperPositionRequest req)
    {
        lock (_sync)
        {
            var pos = _openPositions.FirstOrDefault(p => string.Equals(p.PositionId, positionId, StringComparison.OrdinalIgnoreCase));
            if (pos is null)
            {
                return (false, $"未找到持仓 {positionId}。", null);
            }

            if (req.StopLoss.HasValue) pos.StopLoss = Math.Max(0, req.StopLoss.Value);
            if (req.TakeProfit.HasValue) pos.TakeProfit = Math.Max(0, req.TakeProfit.Value);
            if (req.ZeroOvernight.HasValue) pos.ZeroOvernight = req.ZeroOvernight.Value;
            return (true, null, BuildOpenPositionDtoUnlocked(pos));
        }
    }

    public PaperAccountDto SwitchAccountMode(SwitchAccountModeRequest req)
    {
        lock (_sync)
        {
            var mode = (req.AccountMode ?? "RANKED_100X").Trim().ToUpperInvariant();
            _accountMode = mode switch
            {
                "SANDBOX" => "SANDBOX",
                "PRO_500X" => "PRO_500X",
                _ => "RANKED_100X"
            };
            _leverage = _accountMode == "PRO_500X" ? 500 : 100;

            if (req.ResetBalance)
            {
                _openPositions.Clear();
                _closedTrades.Clear();
                _balance = _initialCapital;
                _peakEquity = _initialCapital;
                _maxDrawdownPct = 0.0;
            }

            return BuildPaperAccountUnlocked(DateTimeOffset.UtcNow);
        }
    }

    public IReadOnlyList<PaperCopyTaskDto> GetCopyTasks()
    {
        lock (_sync)
        {
            return _copyTasks.Select(ToCopyTaskDto).OrderByDescending(t => t.CreatedAtUtc).ToList();
        }
    }

    public (bool Success, string? Error, PaperCopyTaskDto? Task) CreateCopyTask(CreateCopyTaskRequest req)
    {
        lock (_sync)
        {
            if (_copyTasks.Count >= 10)
            {
                return (false, "最多支持同时运行 10 个并发模拟跟单任务。", null);
            }

            var target = _traders.FirstOrDefault(t => string.Equals(t.TraderId, req.TargetTraderId, StringComparison.OrdinalIgnoreCase));
            if (target is null)
            {
                return (false, $"未找到目标席位/策略: {req.TargetTraderId}", null);
            }

            var task = new CopyTaskInternal
            {
                TaskId = $"cp-{_nextTaskSeq++}",
                TargetTraderId = target.TraderId,
                TargetHandle = target.Handle,
                TargetBadge = target.Badge,
                SizingMode = string.IsNullOrWhiteSpace(req.SizingMode) ? "FIXED_LOT" : req.SizingMode.ToUpperInvariant(),
                FixedLots = Math.Clamp(req.FixedLots, 0.01, 20.0),
                MaxRiskUsd = Math.Clamp(req.MaxRiskUsd, 50, 20_000),
                ExitMode = string.IsNullOrWhiteSpace(req.ExitMode) ? "MIRROR_AUTO" : req.ExitMode.ToUpperInvariant(),
                CustomTpPct = req.CustomTpPct,
                CustomSlPct = req.CustomSlPct,
                ForceZeroOvernight = req.ForceZeroOvernight,
                Active = true,
                CopiedTradesCount = 0,
                CopiedNetPnlUsd = 0,
                CreatedAtUtc = DateTimeOffset.UtcNow
            };

            _copyTasks.Add(task);
            return (true, null, ToCopyTaskDto(task));
        }
    }

    public bool ToggleCopyTask(string taskId, bool active)
    {
        lock (_sync)
        {
            var task = _copyTasks.FirstOrDefault(t => string.Equals(t.TaskId, taskId, StringComparison.OrdinalIgnoreCase));
            if (task is null) return false;
            task.Active = active;
            return true;
        }
    }

    public bool DeleteCopyTask(string taskId)
    {
        lock (_sync)
        {
            return _copyTasks.RemoveAll(t => string.Equals(t.TaskId, taskId, StringComparison.OrdinalIgnoreCase)) > 0;
        }
    }

    public ArenaLiveTickDto StepLiveTick()
    {
        lock (_sync)
        {
            _tickCounter++;
            var now = DateTimeOffset.UtcNow;
            var nowUnix = now.ToUnixTimeSeconds();
            var m15Bucket = nowUnix - (nowUnix % 900);

            MarketState? biggestMover = null;
            double biggestMoveAbs = 0;

            foreach (var m in _markets.Values)
            {
                // Apply subtle micro-tick jitter around external live anchor (smaller jitter if fresh live quote)
                var hasFreshExternal = (now - m.LastExternalQuoteUtc) < TimeSpan.FromSeconds(25);
                var jitterScale = hasFreshExternal ? 0.025 : 0.11;
                var step = NextGaussian(_rng) * m.VolPerBar * jitterScale;
                var nextMid = Math.Max(m.TickSize * 20, RoundPrice(m.Mid + step, m.TickSize, m.Digits));
                var movePct = Math.Abs((nextMid - m.Mid) / Math.Max(m.Mid, 1e-6)) * 100.0;
                if (movePct > biggestMoveAbs)
                {
                    biggestMoveAbs = movePct;
                    biggestMover = m;
                }

                m.Mid = nextMid;
                var spreadJitter = m.BaseSpreadPts * (0.88 + _rng.NextDouble() * 0.28);
                m.SpreadPts = Math.Round(spreadJitter, 1);
                var halfSpread = (m.SpreadPts * m.TickSize) * 0.5;
                m.Bid = RoundPrice(m.Mid - halfSpread, m.TickSize, m.Digits);
                m.Ask = RoundPrice(m.Mid + halfSpread, m.TickSize, m.Digits);

                var last = m.BaseM15Bars[^1];
                if (last.Time < m15Bucket)
                {
                    m.BaseM15Bars.Add(new OhlcBarDto(
                        Time: m15Bucket,
                        Open: last.Close,
                        High: Math.Max(last.Close, m.Mid),
                        Low: Math.Min(last.Close, m.Mid),
                        Close: m.Mid,
                        Volume: _rng.Next(90, 340)));
                    if (m.BaseM15Bars.Count > 1400) m.BaseM15Bars.RemoveAt(0);
                }
                else
                {
                    m.BaseM15Bars[^1] = last with
                    {
                        High = Math.Max(last.High, m.Mid),
                        Low = Math.Min(last.Low, m.Mid),
                        Close = m.Mid,
                        Volume = last.Volume + _rng.Next(4, 24)
                    };
                }

                m.Vol24hUsd += _rng.Next(8_000, 65_000);
                if (_rng.NextDouble() >= 0.48) m.Buys24h++;
                else m.Sells24h++;
            }

            // Advance 5m Flash Prediction rounds & auto-settle on rollover
            foreach (var fs in _flashStates.Values)
            {
                EnsureFlashRoundCurrentUnlocked(fs, nowUnix);
                if (_tickCounter % 3 == 0)
                {
                    if (_rng.NextDouble() >= 0.48) fs.UpPoolPts += _rng.Next(20, 120);
                    else fs.DownPoolPts += _rng.Next(20, 120);
                }
            }

            // Evaluate SL / TP triggers on live paper positions
            var triggered = new List<(OpenPosInternal Pos, string Reason)>();
            foreach (var pos in _openPositions)
            {
                var market = _markets[pos.Symbol];
                var closeRef = pos.Side == "LONG" ? market.Bid : market.Ask;
                if (pos.Side == "LONG")
                {
                    if (pos.StopLoss > 0 && closeRef <= pos.StopLoss) triggered.Add((pos, "SL"));
                    else if (pos.TakeProfit > 0 && closeRef >= pos.TakeProfit) triggered.Add((pos, "TP"));
                }
                else
                {
                    if (pos.StopLoss > 0 && closeRef >= pos.StopLoss) triggered.Add((pos, "SL"));
                    else if (pos.TakeProfit > 0 && closeRef <= pos.TakeProfit) triggered.Add((pos, "TP"));
                }
            }

            foreach (var (pos, reason) in triggered)
            {
                ExecuteCloseUnlocked(pos, 100.0, reason, now);
            }

            // Stop-Out protection (< 50% margin level closes worst losing position)
            var acctCheck = BuildPaperAccountUnlocked(now);
            if (_openPositions.Count > 0 && acctCheck.UsedMargin > 0 && acctCheck.MarginLevelPct < 50.0)
            {
                var worst = _openPositions
                    .OrderBy(p => ComputeFloatingPnlUnlocked(p, _markets[p.Symbol]))
                    .First();
                ExecuteCloseUnlocked(worst, 100.0, "STOP_OUT", now);
            }

            // Emit 1 realistic desk / EA tape trade every 2 ticks
            ArenaActivityItemDto? latestActivity = null;
            if (_tickCounter % 2 == 0)
            {
                var trader = _traders[_rng.Next(_traders.Count)];
                var targetMarket = _markets.TryGetValue(trader.PrimarySymbol, out var tm) ? tm : _markets["XAUUSD"];
                var isLong = _rng.NextDouble() < (targetMarket.LongRatioPct / 100.0);
                var action = isLong ? "LONG" : "SHORT";
                var lots = Math.Round(0.2 + _rng.NextDouble() * 2.5, 2);
                var fill = isLong ? targetMarket.Ask : targetMarket.Bid;

                latestActivity = AddActivityAndMarkerUnlocked(
                    market: targetMarket,
                    action: action,
                    price: fill,
                    lots: lots,
                    realizedPnl: null,
                    traderId: trader.TraderId,
                    handle: trader.Handle,
                    badge: trader.Badge,
                    avatarColor: trader.AvatarColor,
                    initials: trader.Initials,
                    winRatePct: trader.WinRatePct,
                    note: $"{action} {lots:F2}L · 胜率 {trader.WinRatePct:F0}%",
                    nowUnix: nowUnix);

                var activeCopy = _copyTasks.FirstOrDefault(t => t.Active && t.TargetTraderId == trader.TraderId);
                if (activeCopy is not null && _openPositions.Count < 8 && _tickCounter % 18 == 0)
                {
                    var reqMargin = ComputeRequiredMargin(fill, activeCopy.FixedLots, targetMarket.ContractSize, _leverage);
                    var currentAcc = BuildPaperAccountUnlocked(now);
                    if (reqMargin <= currentAcc.FreeMargin)
                    {
                        var slDist = targetMarket.VolPerBar * 2.4;
                        var tpDist = targetMarket.VolPerBar * 3.6;
                        var sl = RoundPrice(isLong ? fill - slDist : fill + slDist, targetMarket.TickSize, targetMarket.Digits);
                        var tp = RoundPrice(isLong ? fill + tpDist : fill - tpDist, targetMarket.TickSize, targetMarket.Digits);
                        var comm = Math.Round(-3.5 * activeCopy.FixedLots, 2);
                        _balance = Math.Round(_balance + comm, 2);

                        _openPositions.Add(new OpenPosInternal
                        {
                            PositionId = $"CP-{_nextOrderSeq++}",
                            Symbol = targetMarket.Symbol,
                            Side = action,
                            Lots = activeCopy.FixedLots,
                            EntryPrice = fill,
                            StopLoss = sl,
                            TakeProfit = tp,
                            Commission = comm,
                            Swap = 0,
                            ZeroOvernight = activeCopy.ForceZeroOvernight,
                            PresetUsed = "COPY",
                            SourceTag = $"COPY:{activeCopy.TargetHandle}",
                            OpenTimeUnix = nowUnix,
                            Comment = $"自动跟单 {activeCopy.TargetHandle}"
                        });
                        activeCopy.CopiedTradesCount++;
                    }
                }
            }

            string? surgeToast = null;
            if (_tickCounter % 5 == 0 && biggestMover is not null)
            {
                var ticker = BuildTickerUnlocked(biggestMover, now);
                var sign = ticker.Change1hPct >= 0 ? "+" : "";
                surgeToast = $"⚡ {ticker.Symbol} 1H 波动 {sign}{ticker.Change1hPct:F2}% · {ticker.Audit.EaResonanceLabel}";
            }

            var allTickers = _markets.Values.Select(m => BuildTickerUnlocked(m, now)).ToList();
            var finalAccount = BuildPaperAccountUnlocked(now);
            var openDtos = _openPositions.Select(BuildOpenPositionDtoUnlocked).OrderByDescending(p => p.OpenTimeUnix).ToList();

            return new ArenaLiveTickDto(allTickers, finalAccount, openDtos, latestActivity, surgeToast, now);
        }
    }

    private void EnsureFlashRoundCurrentUnlocked(FlashSymbolState fs, long nowUnix)
    {
        const long intervalSec = 300; // 5-minute rounds
        var bucketStart = nowUnix - (nowUnix % intervalSec);
        if (bucketStart <= fs.RoundStartUnix) return;

        // Settle previous round
        var market = _markets[fs.Symbol];
        var closePrice = market.Mid;
        var outcome = closePrice > fs.StrikePrice ? "UP" : (closePrice < fs.StrikePrice ? "DOWN" : "FLAT");

        fs.RecentRounds.Insert(0, new FlashSettledRoundDto(
            RoundNumber: fs.RoundNumber,
            Symbol: fs.Symbol,
            OpenPrice: fs.StrikePrice,
            ClosePrice: closePrice,
            Outcome: outcome,
            SettledUnix: fs.RoundEndUnix));
        if (fs.RecentRounds.Count > 30) fs.RecentRounds.RemoveAt(fs.RecentRounds.Count - 1);

        foreach (var bet in fs.ActiveBets)
        {
            _flashTotalBets++;
            string status;
            int payout;
            if (outcome == "FLAT")
            {
                status = "PUSH";
                payout = bet.StakePts;
                _arenaPoints += payout;
            }
            else if (bet.Direction == outcome)
            {
                status = "WON";
                payout = (int)Math.Round(bet.StakePts * bet.LockedMultiplier);
                _arenaPoints += payout;
                _flashTotalWins++;
                _flashWinStreak++;
            }
            else
            {
                status = "LOST";
                payout = 0;
                _flashWinStreak = 0;
            }

            fs.SettledBets.Insert(0, bet with { Status = status, PayoutPts = payout });
        }
        fs.ActiveBets.Clear();
        if (fs.SettledBets.Count > 40) fs.SettledBets.RemoveRange(40, fs.SettledBets.Count - 40);

        // Open new 5m round
        fs.RoundNumber++;
        fs.RoundStartUnix = bucketStart;
        fs.RoundEndUnix = bucketStart + intervalSec;
        fs.StrikePrice = market.Mid;
        fs.UpPoolPts = 900 + _rng.Next(150, 900);
        fs.DownPoolPts = 900 + _rng.Next(150, 900);
    }

    private PaperClosedTradeDto ExecuteCloseUnlocked(
        OpenPosInternal pos,
        double closePercent,
        string reason,
        DateTimeOffset now)
    {
        var market = _markets[pos.Symbol];
        var isFull = closePercent >= 99.5 || pos.Lots <= 0.01;
        var closeLots = isFull ? pos.Lots : Math.Max(0.01, Math.Round(pos.Lots * (closePercent / 100.0), 2));
        if (closeLots >= pos.Lots)
        {
            closeLots = pos.Lots;
            isFull = true;
        }

        var exitPrice = pos.Side == "LONG" ? market.Bid : market.Ask;
        var dir = pos.Side == "LONG" ? 1.0 : -1.0;
        var grossPnl = Math.Round((exitPrice - pos.EntryPrice) * dir * market.ContractSize * closeLots, 2);
        var closeCommission = Math.Round(-3.5 * closeLots, 2);
        var entryCommPortion = Math.Round(pos.Commission * (closeLots / Math.Max(pos.Lots, 0.01)), 2);
        var totalComm = Math.Round(entryCommPortion + closeCommission, 2);
        var swapPortion = pos.ZeroOvernight ? 0.0 : Math.Round(pos.Swap * (closeLots / Math.Max(pos.Lots, 0.01)), 2);
        var netPnl = Math.Round(grossPnl + totalComm + swapPortion, 2);

        _balance = Math.Round(_balance + grossPnl + closeCommission + swapPortion, 2);

        if (netPnl > 0)
        {
            _arenaPoints += pos.ZeroOvernight ? 35 : 20;
        }

        var closedTrade = new PaperClosedTradeDto(
            TradeId: $"TR-{_nextOrderSeq++}",
            PositionId: pos.PositionId,
            Symbol: pos.Symbol,
            Side: pos.Side,
            Lots: closeLots,
            EntryPrice: pos.EntryPrice,
            ExitPrice: exitPrice,
            StopLoss: pos.StopLoss,
            TakeProfit: pos.TakeProfit,
            GrossPnl: grossPnl,
            Commission: totalComm,
            Swap: swapPortion,
            NetPnl: netPnl,
            ReturnPct: Math.Round((netPnl / Math.Max(_initialCapital, 1.0)) * 100.0, 3),
            HoldMinutes: Math.Max(0.1, Math.Round((now.ToUnixTimeSeconds() - pos.OpenTimeUnix) / 60.0, 1)),
            ExitReason: isFull ? reason.ToUpperInvariant() : $"PARTIAL_{(int)Math.Round(closePercent)}%",
            SourceTag: pos.SourceTag,
            EntryTimeUnix: pos.OpenTimeUnix,
            ExitTimeUnix: now.ToUnixTimeSeconds());

        _closedTrades.Insert(0, closedTrade);
        if (_closedTrades.Count > 1000) _closedTrades.RemoveAt(_closedTrades.Count - 1);

        if (isFull)
        {
            _openPositions.Remove(pos);
        }
        else
        {
            pos.Lots = Math.Round(pos.Lots - closeLots, 2);
            pos.Commission = Math.Round(pos.Commission - entryCommPortion, 2);
        }

        if (pos.SourceTag.StartsWith("COPY:", StringComparison.OrdinalIgnoreCase))
        {
            var handle = pos.SourceTag["COPY:".Length..];
            var cp = _copyTasks.FirstOrDefault(t => string.Equals(t.TargetHandle, handle, StringComparison.OrdinalIgnoreCase));
            if (cp is not null)
            {
                cp.CopiedNetPnlUsd = Math.Round(cp.CopiedNetPnlUsd + netPnl, 2);
            }
        }

        AddActivityAndMarkerUnlocked(
            market: market,
            action: pos.Side == "LONG" ? "CLOSE_LONG" : "CLOSE_SHORT",
            price: exitPrice,
            lots: closeLots,
            realizedPnl: netPnl,
            traderId: "self-trader",
            handle: "@You_TradingX",
            badge: "SELF",
            avatarColor: "#158FFF",
            initials: "ME",
            winRatePct: BuildPaperAccountUnlocked(now).WinRatePct,
            note: $"平仓 {(netPnl >= 0 ? "+" : "")}${netPnl:F0} ({closedTrade.ExitReason})",
            nowUnix: now.ToUnixTimeSeconds());

        return closedTrade;
    }

    private ArenaActivityItemDto AddActivityAndMarkerUnlocked(
        MarketState market,
        string action,
        double price,
        double lots,
        double? realizedPnl,
        string traderId,
        string handle,
        string badge,
        string avatarColor,
        string initials,
        double winRatePct,
        string note,
        long nowUnix)
    {
        var notional = Math.Round(price * market.ContractSize * lots, 2);
        var spreadCost = Math.Round(market.SpreadPts * market.TickSize * market.ContractSize * lots, 2);
        var item = new ArenaActivityItemDto(
            ActivityId: $"act-{_nextOrderSeq++}",
            TimeUnix: nowUnix,
            Symbol: market.Symbol,
            Action: action,
            Price: price,
            Lots: lots,
            NotionalUsd: notional,
            SpreadCostUsd: spreadCost,
            RealizedPnlUsd: realizedPnl,
            TraderId: traderId,
            TraderHandle: handle,
            TraderBadge: badge,
            AvatarColor: avatarColor,
            TraderTxCount: _rng.Next(18, 420));

        _activities.Insert(0, item);
        if (_activities.Count > 500) _activities.RemoveAt(_activities.Count - 1);

        if (!_markersBySymbol.TryGetValue(market.Symbol, out var list))
        {
            list = [];
            _markersBySymbol[market.Symbol] = list;
        }

        var markerSide = action switch
        {
            "LONG" => "BUY",
            "SHORT" => "SELL",
            _ => "CLOSE"
        };

        list.Add(new SmartMoneyAvatarMarkerDto(
            MarkerId: $"mk-{_nextOrderSeq++}",
            TraderId: traderId,
            Handle: handle,
            Badge: badge,
            AvatarColor: avatarColor,
            Initials: initials,
            WinRatePct: winRatePct,
            Symbol: market.Symbol,
            Side: markerSide,
            Lots: lots,
            Price: price,
            PnlUsd: realizedPnl ?? 0.0,
            TimeUnix: nowUnix,
            Note: note));

        if (list.Count > 180) list.RemoveAt(0);
        return item;
    }

    private CfdMarketTickerDto BuildTickerUnlocked(MarketState m, DateTimeOffset now)
    {
        var bars = m.BaseM15Bars;
        var lastClose = m.Mid;
        double PctSince(int barsBack)
        {
            var idx = Math.Max(0, bars.Count - 1 - barsBack);
            var refPrice = bars[idx].Open;
            return refPrice > 0 ? Math.Round(((lastClose - refPrice) / refPrice) * 100.0, 2) : 0.0;
        }

        var daySlice = bars.Skip(Math.Max(0, bars.Count - 96)).ToList();
        var dayHigh = daySlice.Max(b => b.High);
        var dayLow = daySlice.Min(b => b.Low);
        var atr14 = Math.Round(bars.Skip(Math.Max(0, bars.Count - 14)).Average(b => b.High - b.Low), m.Digits);
        var adrUsed = Math.Clamp(Math.Round(((dayHigh - dayLow) / Math.Max(atr14 * 4.8, m.TickSize)) * 100.0, 0), 18, 138);

        var spark = bars.Skip(Math.Max(0, bars.Count - 30)).Select(b => b.Close).ToArray();
        var utcHour = now.UtcDateTime.Hour;
        var session = utcHour is >= 12 and <= 16 ? "欧美重叠·极佳流动性"
            : utcHour is >= 7 and < 12 ? "伦敦主盘·高流动性"
            : utcHour is > 16 and <= 21 ? "纽约主盘·高活跃"
            : "亚盘时段·轻流动性";

        var audit = new CfdAuditDto(
            SpreadPts: m.SpreadPts,
            SpreadHealthy: m.SpreadPts <= m.BaseSpreadPts * 1.35,
            LongCrowdingPct: m.LongRatioPct,
            EaResonanceLabel: m.EaResonanceLabel,
            EaResonancePositive: m.EaResonancePositive,
            SmartMoneyNetLots: Math.Round(m.SmartMoneyNetLots, 1),
            AdrUsedPct: adrUsed,
            MacroRiskLabel: m.MacroRiskLabel,
            MacroSafe: m.MacroSafe,
            SessionQuality: session,
            OvernightSwapLong: m.SwapLongPerLot,
            OvernightSwapShort: m.SwapShortPerLot,
            ZeroOvernightShieldReady: true,
            LondonDirectFeed: true,
            RealSlippageMode: true);

        return new CfdMarketTickerDto(
            Symbol: m.Symbol,
            DisplayName: m.DisplayName,
            Category: m.Category,
            Bid: m.Bid,
            Ask: m.Ask,
            Mid: m.Mid,
            SpreadPts: m.SpreadPts,
            Change5mPct: Math.Round(PctSince(1) * 0.45, 2),
            Change1hPct: PctSince(4),
            Change6hPct: PctSince(24),
            Change24hPct: PctSince(96),
            DayHigh: dayHigh,
            DayLow: dayLow,
            Atr14: atr14,
            Vol24hUsd: Math.Round(m.Vol24hUsd, 0),
            Tx24h: m.Buys24h + m.Sells24h,
            Buys24h: m.Buys24h,
            Sells24h: m.Sells24h,
            OnlineViewers: m.OnlineViewers,
            ActiveTradersCount: m.ActiveTraders,
            LongRatioPct: m.LongRatioPct,
            ContractSize: m.ContractSize,
            ContractUnitLabel: m.ContractUnitLabel,
            PipValuePerLotUsd: m.PipValuePerLotUsd,
            MarginPerLot100xUsd: ComputeRequiredMargin(m.Mid, 1.0, m.ContractSize, 100),
            MinLot: 0.01,
            LotStep: 0.01,
            MaxLot: 50.0,
            QuoteSource: m.QuoteSource,
            TickSize: m.TickSize,
            Digits: m.Digits,
            Sparkline: spark,
            Audit: audit,
            UpdatedAtUtc: now);
    }

    private TrenchCardDto BuildTrenchCardUnlocked(
        string id,
        string column,
        MarketState m,
        string setupTitle,
        string catalystTag,
        string primaryEa,
        int ageSec,
        double progressPct,
        DateTimeOffset now)
    {
        var ticker = BuildTickerUnlocked(m, now);
        var bias = m.SmartMoneyNetLots >= 1.5 ? "LONG" : (m.SmartMoneyNetLots <= -1.5 ? "SHORT" : "NEUTRAL");
        return new TrenchCardDto(
            CardId: id,
            Column: column,
            Symbol: m.Symbol,
            DisplayName: m.DisplayName,
            Category: m.Category,
            DirectionBias: bias,
            SetupTitle: setupTitle,
            CatalystTag: catalystTag,
            AgeSeconds: ageSec,
            ProgressPct: progressPct,
            Price: m.Mid,
            ChangePct: column == "SETUP" ? ticker.Change5mPct : (column == "BREAKOUT" ? ticker.Change1hPct : ticker.Change24hPct),
            VolUsd: ticker.Vol24hUsd,
            TxCount: ticker.Tx24h,
            Viewers: m.OnlineViewers,
            SmartMoneyCount: Math.Max(3, (int)Math.Abs(m.SmartMoneyNetLots) + 4),
            PrimaryEaName: primaryEa,
            Audit: ticker.Audit);
    }

    private PaperPositionDto BuildOpenPositionDtoUnlocked(OpenPosInternal pos)
    {
        var market = _markets[pos.Symbol];
        var currentPrice = pos.Side == "LONG" ? market.Bid : market.Ask;
        var floating = ComputeFloatingPnlUnlocked(pos, market);
        var margin = ComputeRequiredMargin(pos.EntryPrice, pos.Lots, market.ContractSize, _leverage);
        var rom = margin > 0 ? Math.Round((floating / margin) * 100.0, 2) : 0.0;

        return new PaperPositionDto(
            PositionId: pos.PositionId,
            Symbol: pos.Symbol,
            Side: pos.Side,
            Lots: pos.Lots,
            EntryPrice: pos.EntryPrice,
            CurrentPrice: currentPrice,
            StopLoss: pos.StopLoss,
            TakeProfit: pos.TakeProfit,
            UsedMargin: margin,
            FloatingPnl: floating,
            ReturnOnMarginPct: rom,
            Commission: pos.Commission,
            Swap: pos.Swap,
            ZeroOvernight: pos.ZeroOvernight,
            PresetUsed: pos.PresetUsed,
            SourceTag: pos.SourceTag,
            OpenTimeUnix: pos.OpenTimeUnix,
            Comment: pos.Comment);
    }

    private PaperAccountDto BuildPaperAccountUnlocked(DateTimeOffset now)
    {
        double floating = 0, usedMargin = 0;
        foreach (var p in _openPositions)
        {
            var m = _markets[p.Symbol];
            floating += ComputeFloatingPnlUnlocked(p, m);
            usedMargin += ComputeRequiredMargin(p.EntryPrice, p.Lots, m.ContractSize, _leverage);
        }

        floating = Math.Round(floating, 2);
        usedMargin = Math.Round(usedMargin, 2);
        var equity = Math.Round(_balance + floating, 2);
        var freeMargin = Math.Round(Math.Max(0, equity - usedMargin), 2);
        var marginLevel = usedMargin > 0 ? Math.Round((equity / usedMargin) * 100.0, 1) : 9999.0;

        if (equity > _peakEquity) _peakEquity = equity;
        var curDd = _peakEquity > 0 ? ((_peakEquity - equity) / _peakEquity) * 100.0 : 0.0;
        if (curDd > _maxDrawdownPct) _maxDrawdownPct = Math.Round(curDd, 2);

        var todayStartUnix = new DateTimeOffset(now.Year, now.Month, now.Day, 0, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();
        var todayRealized = _closedTrades.Where(t => t.ExitTimeUnix >= todayStartUnix).Sum(t => t.NetPnl);
        var todayPnl = Math.Round(todayRealized + floating, 2);
        var todayRet = Math.Round((todayPnl / Math.Max(_initialCapital, 1.0)) * 100.0, 2);
        var cumRet = Math.Round(((equity - _initialCapital) / Math.Max(_initialCapital, 1.0)) * 100.0, 2);

        var wins = _closedTrades.Where(t => t.NetPnl > 0).ToList();
        var losses = _closedTrades.Where(t => t.NetPnl < 0).ToList();
        var wr = _closedTrades.Count > 0 ? Math.Round((wins.Count * 100.0) / _closedTrades.Count, 1) : 0.0;
        var gp = wins.Sum(t => t.NetPnl);
        var gl = Math.Abs(losses.Sum(t => t.NetPnl));
        var pf = gl > 0 ? Math.Round(gp / gl, 2) : (gp > 0 ? 9.99 : 0.0);
        var totalComm = Math.Round(_closedTrades.Sum(t => t.Commission) + _openPositions.Sum(p => p.Commission), 2);
        var totalSwap = Math.Round(_closedTrades.Sum(t => t.Swap) + _openPositions.Sum(p => p.Swap), 2);

        return new PaperAccountDto(
            AccountMode: _accountMode,
            Leverage: _leverage,
            InitialCapital: _initialCapital,
            Balance: _balance,
            Equity: equity,
            FloatingPnl: floating,
            UsedMargin: usedMargin,
            FreeMargin: freeMargin,
            MarginLevelPct: marginLevel,
            TodayPnl: todayPnl,
            TodayReturnPct: todayRet,
            CumulativeReturnPct: cumRet,
            MaxDrawdownPct: _maxDrawdownPct,
            WinRatePct: wr,
            ProfitFactor: pf,
            TotalCommissionPaid: totalComm,
            TotalSwapPaid: totalSwap,
            ZeroOvernightDefault: _zeroOvernightDefault,
            OpenPositionsCount: _openPositions.Count,
            ClosedTradesCount: _closedTrades.Count,
            RankPosition: cumRet >= 3.0 ? 14 : 42,
            ArenaPoints: _arenaPoints,
            UpdatedAtUtc: now);
    }

    private double ComputeFloatingPnlUnlocked(OpenPosInternal pos, MarketState market)
    {
        var current = pos.Side == "LONG" ? market.Bid : market.Ask;
        var dir = pos.Side == "LONG" ? 1.0 : -1.0;
        return Math.Round((current - pos.EntryPrice) * dir * market.ContractSize * pos.Lots, 2);
    }

    private static double ComputeRequiredMargin(double price, double lots, double contractSize, int leverage) =>
        Math.Round((price * contractSize * lots) / Math.Max(leverage, 1), 2);

    private static PaperCopyTaskDto ToCopyTaskDto(CopyTaskInternal t) =>
        new(
            t.TaskId, t.TargetTraderId, t.TargetHandle, t.TargetBadge, t.SizingMode,
            t.FixedLots, t.MaxRiskUsd, t.ExitMode, t.CustomTpPct, t.CustomSlPct,
            t.ForceZeroOvernight, t.Active, t.CopiedTradesCount, t.CopiedNetPnlUsd, t.CreatedAtUtc);

    private void InitializeMarkets()
    {
        var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var endBucket = nowUnix - (nowUnix % 900);

        // Pure Institutional CFD Universe (Metals, Equity Indices, Major FX, Energy — zero crypto tokens)
        AddMarket("XAUUSD", "现货黄金 Spot Gold", "METALS", 2816.40, 100.0, "100 oz / Lot", 1.0, 0.01, 2, 16.0, 2.25, -18.5, 4.2, 64, 18.4, "S1多 + S2多共振", true, "2h内无高危数据", true, 48_200_000, 1284, 814, 312, 842, endBucket, 801);
        AddMarket("XAGUSD", "现货白银 Spot Silver", "METALS", 31.850, 5000.0, "5,000 oz / Lot", 5.0, 0.001, 3, 18.0, 0.09, -11.2, 2.6, 61, 11.2, "白银波动率突破", true, "2h内无高危数据", true, 22_900_000, 680, 440, 184, 510, endBucket, 809);
        AddMarket("NAS100", "纳斯达克100 US Tech", "INDICES", 21420.50, 20.0, "20 指数点 / Lot", 5.0, 0.25, 2, 6.0, 24.0, -24.0, 5.5, 58, 12.6, "S5多 + S6多共振", true, "美盘开盘前 45m", true, 39_600_000, 962, 695, 248, 690, endBucket, 802);
        AddMarket("US30", "道琼斯30 Wall St", "INDICES", 44180.0, 5.0, "5 指数点 / Lot", 5.0, 1.0, 1, 2.0, 38.0, -19.0, 3.0, 54, 6.2, "S11多 趋势延续", true, "2h内无高危数据", true, 21_500_000, 512, 434, 134, 380, endBucket, 803);
        AddMarket("GER40", "德国DAX40 Frankfurt", "INDICES", 20380.0, 25.0, "25 欧元/点 · Lot", 27.0, 0.5, 1, 3.0, 22.0, -16.0, 2.8, 56, 8.4, "欧盘突破主浪", true, "法兰克福主力盘", true, 26_400_000, 620, 470, 162, 430, endBucket, 810);
        AddMarket("EURUSD", "欧元/美元 Euro", "FOREX", 1.05920, 100_000.0, "100,000 EUR / Lot", 10.0, 0.00001, 5, 8.0, 0.00078, -9.2, 3.1, 47, -4.8, "S7空 亚盘回归", true, "欧央行讲话 1h⚠️", false, 31_800_000, 740, 822, 195, 540, endBucket, 804);
        AddMarket("GBPUSD", "英镑/美元 Cable", "FOREX", 1.27380, 100_000.0, "100,000 GBP / Lot", 10.0, 0.00001, 5, 11.0, 0.00102, -7.8, 2.4, 52, 3.5, "S8多 伦敦动能", true, "2h内无高危数据", true, 18_900_000, 480, 441, 128, 310, endBucket, 805);
        AddMarket("USDJPY", "美元/日元 Yen", "FOREX", 152.340, 100_000.0, "100,000 USD / Lot", 6.56, 0.001, 3, 9.0, 0.12, 11.4, -22.5, 69, 9.8, "S9多 利差顺势", true, "日央行干预警戒⚠️", false, 24_300_000, 698, 310, 176, 465, endBucket, 806);
        AddMarket("WTI", "美国原油 Crude Oil", "ENERGY", 70.85, 1000.0, "1,000 桶 / Lot", 10.0, 0.01, 2, 3.0, 0.21, -8.5, 1.2, 43, -7.4, "S12空 通道压制", true, "EIA库存倒计时⚠️", false, 16_400_000, 390, 520, 118, 295, endBucket, 807);
    }

    private void AddMarket(
        string symbol, string name, string category, double endMid, double contractSize, string unitLabel, double pipVal,
        double tick, int digits, double spreadPts, double volBar, double swapL, double swapS, double longRatio, double smNet,
        string eaLabel, bool eaPos, string macroLabel, bool macroSafe,
        double vol24h, int buys, int sells, int viewers, int traders, long endBucket, int seed)
    {
        var rng = new Random(seed);
        const int barCount = 1100;
        var raw = new double[barCount];
        raw[barCount - 1] = endMid;
        for (var i = barCount - 2; i >= 0; i--)
        {
            raw[i] = Math.Max(tick * 30, raw[i + 1] - NextGaussian(rng) * volBar);
        }

        var bars = new List<OhlcBarDto>(barCount);
        var startUnix = endBucket - (barCount - 1) * 900L;
        for (var i = 0; i < barCount; i++)
        {
            var open = i == 0 ? raw[0] : raw[i - 1];
            var close = raw[i];
            var hi = Math.Max(open, close) + Math.Abs(NextGaussian(rng)) * volBar * 0.45;
            var lo = Math.Max(tick * 15, Math.Min(open, close) - Math.Abs(NextGaussian(rng)) * volBar * 0.45);
            bars.Add(new OhlcBarDto(
                Time: startUnix + i * 900L,
                Open: RoundPrice(open, tick, digits),
                High: RoundPrice(hi, tick, digits),
                Low: RoundPrice(lo, tick, digits),
                Close: RoundPrice(close, tick, digits),
                Volume: rng.Next(220, 1650)));
        }

        var half = spreadPts * tick * 0.5;
        _markets[symbol] = new MarketState
        {
            Symbol = symbol,
            DisplayName = name,
            Category = category,
            ContractSize = contractSize,
            ContractUnitLabel = unitLabel,
            PipValuePerLotUsd = pipVal,
            TickSize = tick,
            Digits = digits,
            BaseSpreadPts = spreadPts,
            SpreadPts = spreadPts,
            VolPerBar = volBar,
            SwapLongPerLot = swapL,
            SwapShortPerLot = swapS,
            BaseM15Bars = bars,
            Mid = bars[^1].Close,
            Bid = RoundPrice(bars[^1].Close - half, tick, digits),
            Ask = RoundPrice(bars[^1].Close + half, tick, digits),
            Vol24hUsd = vol24h,
            Buys24h = buys,
            Sells24h = sells,
            OnlineViewers = viewers,
            ActiveTraders = traders,
            LongRatioPct = longRatio,
            SmartMoneyNetLots = smNet,
            EaResonanceLabel = eaLabel,
            EaResonancePositive = eaPos,
            MacroRiskLabel = macroLabel,
            MacroSafe = macroSafe
        };
    }

    private void InitializeTraders()
    {
        _traders.AddRange([
            new("ea-gr-s2", "@GR_S2_XHS_AI", "GR-Quant-S2 XHS AI 4-Engine", "EA", "#86D99F", "S2", "XAUUSD", true, "gr-s2-xhs-ai-h1", 121_734, 21.73, 21_734, 485, 48.2, 1.46, 7.8, 1_420, 146, 0.60, 0.60, true),
            new("ea-gr-s1", "@GR_S1_SuperTrend", "GR-Quant-S1 SuperTrend+EMA", "EA", "#158FFF", "S1", "XAUUSD", true, "gr-s1-supertrend-m30", 109_840, 9.84, 9_840, 310, 49.5, 1.34, 6.9, 986, 118, 0.50, 0.50, true),
            new("tr-london-sniper", "@LondonGoldSniper", "伦敦黄金狙击手", "TOP1", "#F2C366", "LG", "XAUUSD", false, null, 142_680, 42.68, 41_200, 1_480, 66.4, 2.31, 5.4, 3_812, 214, 1.50, 1.20, true),
            new("tr-nas-ghost", "@NasdaqGhost", "美指开盘幽灵", "TOP1", "#A78BFA", "NG", "NAS100", false, null, 134_920, 34.92, 33_900, 1_020, 61.8, 1.98, 6.2, 2_640, 188, 0.50, 0.45, true),
            new("tr-smc-king", "@SMC_LiquidityKing", "SMC流动性猎人", "DESK", "#38BDF8", "SM", "XAUUSD", false, null, 128_410, 28.41, 28_410, 0, 58.9, 1.84, 8.1, 4_520, 165, 1.10, 1.00, true),
            new("tr-zurich-whale", "@ZurichMacroDesk", "苏黎世外汇宏观席位", "PROP", "#34D399", "ZM", "EURUSD", false, null, 285_400, 18.92, 44_200, 1_120, 57.2, 1.72, 4.9, 1_910, 94, 3.00, 2.50, true),
            new("ea-gr-s3", "@GR_S3_LondonORB", "GR-S3 London Open Breakout", "EA", "#2DD4BF", "S3", "XAUUSD", true, "gr-s3-gold-london-orb", 114_250, 14.25, 14_250, 0, 53.4, 1.52, 5.1, 740, 92, 0.40, 0.40, true),
            new("tr-zero-monk", "@ZeroSwapMonk", "零仓息日内苦行僧", "DESK", "#F472B6", "ZS", "XAUUSD", false, null, 119_300, 19.30, 19_300, 0, 63.1, 1.89, 3.8, 2_190, 152, 0.80, 0.80, true),
            new("tr-tokyo-yen", "@TokyoCarryDesk", "东京日元利差席位", "PROP", "#FB923C", "TC", "USDJPY", false, null, 196_800, 16.40, 26_900, 640, 55.6, 1.61, 6.5, 1_180, 82, 2.20, 1.80, false),
            new("tr-dax-frankfurt", "@DAX_FrankfurtDesk", "法兰克福欧指自营盘", "TOP1", "#FACC15", "DF", "GER40", false, null, 131_100, 31.10, 30_200, 900, 56.4, 1.81, 6.8, 2_380, 136, 0.60, 0.50, true),
        ]);
    }

    private void InitializeMarkersAndActivity()
    {
        var rng = new Random(9090);
        foreach (var m in _markets.Values)
        {
            var bars = m.BaseM15Bars;
            var markers = new List<SmartMoneyAvatarMarkerDto>();
            var startIdx = Math.Max(20, bars.Count - 160);

            for (var i = 0; i < 24; i++)
            {
                var barIdx = Math.Min(bars.Count - 2, startIdx + i * 6 + rng.Next(0, 4));
                var bar = bars[barIdx];
                var trader = _traders[(i + m.Symbol.Length) % _traders.Count];
                var isBuy = (bar.Close >= bar.Open) ? (rng.NextDouble() < 0.72) : (rng.NextDouble() < 0.28);
                var lots = Math.Round(0.3 + rng.NextDouble() * 1.8, 2);
                var pnl = Math.Round((rng.NextDouble() - 0.32) * 1400, 2);
                var price = isBuy ? bar.Low + (bar.High - bar.Low) * 0.25 : bar.High - (bar.High - bar.Low) * 0.25;
                price = RoundPrice(price, m.TickSize, m.Digits);

                markers.Add(new SmartMoneyAvatarMarkerDto(
                    MarkerId: $"seed-mk-{m.Symbol}-{i}",
                    TraderId: trader.TraderId,
                    Handle: trader.Handle,
                    Badge: trader.Badge,
                    AvatarColor: trader.AvatarColor,
                    Initials: trader.Initials,
                    WinRatePct: trader.WinRatePct,
                    Symbol: m.Symbol,
                    Side: isBuy ? "BUY" : "SELL",
                    Lots: lots,
                    Price: price,
                    PnlUsd: pnl,
                    TimeUnix: bar.Time,
                    Note: $"{(isBuy ? "做多" : "做空")} {lots:F2}L · 胜率 {trader.WinRatePct:F0}%"));

                _activities.Add(new ArenaActivityItemDto(
                    ActivityId: $"seed-act-{m.Symbol}-{i}",
                    TimeUnix: bar.Time,
                    Symbol: m.Symbol,
                    Action: isBuy ? "LONG" : "SHORT",
                    Price: price,
                    Lots: lots,
                    NotionalUsd: Math.Round(price * m.ContractSize * lots, 2),
                    SpreadCostUsd: Math.Round(m.SpreadPts * m.TickSize * m.ContractSize * lots, 2),
                    RealizedPnlUsd: i % 3 == 0 ? pnl : null,
                    TraderId: trader.TraderId,
                    TraderHandle: trader.Handle,
                    TraderBadge: trader.Badge,
                    AvatarColor: trader.AvatarColor,
                    TraderTxCount: trader.TotalTrades));
            }

            _markersBySymbol[m.Symbol] = markers;
        }
    }

    private void InitializeCallouts()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var xau = _markets["XAUUSD"];
        var nas = _markets["NAS100"];
        var ger = _markets["GER40"];
        var eur = _markets["EURUSD"];

        _callouts.AddRange([
            new("call-101", "tr-london-sniper", "@LondonGoldSniper", "TOP1", "#F2C366", "LG", 3812, "XAUUSD", "LONG", RoundPrice(xau.Mid - 6.4, xau.TickSize, xau.Digits), 960.0, 0.96, 1.50, "伦敦早盘回踩 M30 流动性低点确认反转，1.50 手（150 oz 合约）零过夜止盈先看前高 +$12，绝不过夜吃仓息！", 148, 2840, now - 420, true),
            new("call-102", "ea-gr-s2", "@GR_S2_XHS_AI", "EA", "#86D99F", "S2", 1420, "XAUUSD", "LONG", RoundPrice(xau.Mid - 4.1, xau.TickSize, xau.Digits), 246.0, 0.25, 0.60, "[EA 实仓同步] 4引擎 AI 委员会达成 3/4 多头共识（SMC Sweep + TimesFM 低波动放大），自动开仓 0.60 手，21:30 UTC 自动强平。", 94, 1920, now - 980, true),
            new("call-103", "tr-nas-ghost", "@NasdaqGhost", "TOP1", "#A78BFA", "NG", 2640, "NAS100", "LONG", RoundPrice(nas.Mid - 42.0, nas.TickSize, nas.Digits), 420.0, 0.42, 0.50, "纳指 M15 突破亚盘区间，先拿 0.50 手底仓（每点价值 $10），跌破 VWAP 立刻止损。", 112, 2190, now - 1650, true),
            new("call-104", "tr-smc-king", "@SMC_LiquidityKing", "DESK", "#38BDF8", "SM", 4520, "XAUUSD", "LONG", RoundPrice(xau.Mid - 8.2, xau.TickSize, xau.Digits), 902.0, 0.90, 1.10, "刚刚把 50% 黄金仓位用一键分批平仓落袋了，剩下 0.55 手推保本 SL，Trading X 的手数与保证金计算非常精准。", 216, 4610, now - 2800, true),
            new("call-105", "tr-zurich-whale", "@ZurichMacroDesk", "PROP", "#34D399", "ZM", 1910, "EURUSD", "SHORT", RoundPrice(eur.Mid + 0.0018, eur.TickSize, eur.Digits), 540.0, 0.54, 3.00, "欧元区 PMI 偏弱 + 美债收益率反弹，3.00 标准手（30万欧元合约）做空 EURUSD，注意 1 小时后欧央行讲话风控红灯。", 67, 1340, now - 4100, true),
            new("call-106", "tr-dax-frankfurt", "@DAX_FrankfurtDesk", "TOP1", "#FACC15", "DF", 2380, "GER40", "LONG", RoundPrice(ger.Mid - 34.0, ger.TickSize, ger.Digits), 510.0, 0.51, 0.60, "法兰克福开盘放量突破前日高点，GER40 点差仅 3 pts，0.60 手顺势跟进看欧洲午盘延续。", 83, 1780, now - 5400, true),
        ]);
    }

    private void InitializeUserSeedAccount()
    {
        var xau = _markets["XAUUSD"];
        var nas = _markets["NAS100"];
        var bars = xau.BaseM15Bars;
        var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        double runningBal = _initialCapital;
        var seedPnls = new[] { 640.0, -290.0, 820.0, 415.0, -340.0, 1180.0, -210.0, 745.0 };
        for (var i = 0; i < seedPnls.Length; i++)
        {
            var entryIdx = Math.Max(10, bars.Count - 120 + i * 13);
            var exitIdx = Math.Min(bars.Count - 5, entryIdx + 6);
            var isLong = i % 3 != 1;
            var lots = 0.50;
            var entryP = bars[entryIdx].Open;
            var gross = seedPnls[i];
            var exitP = RoundPrice(entryP + (gross / (xau.ContractSize * lots)) * (isLong ? 1 : -1), xau.TickSize, xau.Digits);
            var comm = -3.50;
            var net = Math.Round(gross + comm, 2);
            runningBal = Math.Round(runningBal + net, 2);

            _closedTrades.Add(new PaperClosedTradeDto(
                TradeId: $"TR-SEED-{i + 1}",
                PositionId: $"TX-SEED-{i + 1}",
                Symbol: "XAUUSD",
                Side: isLong ? "LONG" : "SHORT",
                Lots: lots,
                EntryPrice: entryP,
                ExitPrice: exitP,
                StopLoss: RoundPrice(entryP + (isLong ? -6.0 : 6.0), xau.TickSize, xau.Digits),
                TakeProfit: RoundPrice(entryP + (isLong ? 10.0 : -10.0), xau.TickSize, xau.Digits),
                GrossPnl: gross,
                Commission: comm,
                Swap: 0.0,
                NetPnl: net,
                ReturnPct: Math.Round((net / _initialCapital) * 100.0, 3),
                HoldMinutes: 90.0,
                ExitReason: gross > 0 ? "TP" : "SL",
                SourceTag: i % 2 == 0 ? "MANUAL" : "COPY:@GR_S2_XHS_AI",
                EntryTimeUnix: bars[entryIdx].Time,
                ExitTimeUnix: bars[exitIdx].Time));
        }

        _balance = runningBal;
        _peakEquity = runningBal;

        _openPositions.Add(new OpenPosInternal
        {
            PositionId = "TX-LIVE-1",
            Symbol = "XAUUSD",
            Side = "LONG",
            Lots = 0.60,
            EntryPrice = RoundPrice(xau.Mid - 3.80, xau.TickSize, xau.Digits),
            StopLoss = RoundPrice(xau.Mid - 11.50, xau.TickSize, xau.Digits),
            TakeProfit = RoundPrice(xau.Mid + 14.00, xau.TickSize, xau.Digits),
            Commission = -2.10,
            Swap = 0.0,
            ZeroOvernight = true,
            PresetUsed = "P2",
            SourceTag = "COPY:@GR_S2_XHS_AI",
            OpenTimeUnix = nowUnix - 2700,
            Comment = "跟随 GR-S2 XHS AI 零过夜多单"
        });

        _openPositions.Add(new OpenPosInternal
        {
            PositionId = "TX-LIVE-2",
            Symbol = "NAS100",
            Side = "LONG",
            Lots = 0.25,
            EntryPrice = RoundPrice(nas.Mid - 28.50, nas.TickSize, nas.Digits),
            StopLoss = RoundPrice(nas.Mid - 85.00, nas.TickSize, nas.Digits),
            TakeProfit = RoundPrice(nas.Mid + 110.00, nas.TickSize, nas.Digits),
            Commission = -0.88,
            Swap = 0.0,
            ZeroOvernight = true,
            PresetUsed = "P1",
            SourceTag = "MANUAL",
            OpenTimeUnix = nowUnix - 1600,
            Comment = "P1 纳指开盘突破试仓"
        });
    }

    private void InitializeSeedCopyTasks()
    {
        _copyTasks.Add(new CopyTaskInternal
        {
            TaskId = "cp-1",
            TargetTraderId = "ea-gr-s2",
            TargetHandle = "@GR_S2_XHS_AI",
            TargetBadge = "EA",
            SizingMode = "FIXED_LOT",
            FixedLots = 0.60,
            MaxRiskUsd = 600,
            ExitMode = "MIRROR_AUTO",
            ForceZeroOvernight = true,
            Active = true,
            CopiedTradesCount = 14,
            CopiedNetPnlUsd = 2_180.50,
            CreatedAtUtc = DateTimeOffset.UtcNow.AddDays(-6)
        });

        _copyTasks.Add(new CopyTaskInternal
        {
            TaskId = "cp-2",
            TargetTraderId = "tr-london-sniper",
            TargetHandle = "@LondonGoldSniper",
            TargetBadge = "TOP1",
            SizingMode = "RISK_PCT",
            FixedLots = 0.50,
            MaxRiskUsd = 800,
            ExitMode = "CUSTOM_TPSL",
            CustomTpPct = 1.8,
            CustomSlPct = 0.9,
            ForceZeroOvernight = true,
            Active = true,
            CopiedTradesCount = 9,
            CopiedNetPnlUsd = 1_445.00,
            CreatedAtUtc = DateTimeOffset.UtcNow.AddDays(-3)
        });
    }

    private void InitializeFlashArenas()
    {
        var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        const long interval = 300;
        var bucketStart = nowUnix - (nowUnix % interval);

        foreach (var sym in new[] { "XAUUSD", "NAS100", "EURUSD", "WTI" })
        {
            var m = _markets[sym];
            var fs = new FlashSymbolState
            {
                Symbol = sym,
                RoundNumber = bucketStart / interval,
                RoundStartUnix = bucketStart,
                RoundEndUnix = bucketStart + interval,
                StrikePrice = m.Mid,
                UpPoolPts = 1280 + _rng.Next(100, 600),
                DownPoolPts = 1140 + _rng.Next(100, 600)
            };

            // Seed 12 recent 5-minute settled rounds (bead road)
            var p = m.Mid;
            for (var i = 1; i <= 12; i++)
            {
                var diff = (NextGaussian(_rng) * m.VolPerBar * 0.45);
                var openP = RoundPrice(p - diff, m.TickSize, m.Digits);
                var closeP = RoundPrice(p, m.TickSize, m.Digits);
                fs.RecentRounds.Add(new FlashSettledRoundDto(
                    RoundNumber: fs.RoundNumber - i,
                    Symbol: sym,
                    OpenPrice: openP,
                    ClosePrice: closeP,
                    Outcome: closeP >= openP ? "UP" : "DOWN",
                    SettledUnix: bucketStart - (i - 1) * interval));
                p = openP;
            }

            _flashStates[sym] = fs;
        }
    }

    private static IReadOnlyList<OhlcBarDto> SubdivideBars(IReadOnlyList<OhlcBarDto> m15Bars, string tf)
    {
        var factor = tf == "M5" ? 3 : 15;
        var stepSec = tf == "M5" ? 300 : 60;
        var tail = m15Bars.Skip(Math.Max(0, m15Bars.Count - 200)).ToList();
        var result = new List<OhlcBarDto>(tail.Count * factor);

        foreach (var bar in tail)
        {
            var prev = bar.Open;
            for (var k = 0; k < factor; k++)
            {
                var frac = (k + 1.0) / factor;
                var next = k == factor - 1 ? bar.Close : bar.Open + (bar.Close - bar.Open) * frac;
                var hi = k == factor / 2 ? bar.High : Math.Max(prev, next);
                var lo = k == factor / 3 ? bar.Low : Math.Min(prev, next);
                result.Add(new OhlcBarDto(
                    Time: bar.Time + k * stepSec,
                    Open: Math.Round(prev, 5),
                    High: Math.Round(Math.Max(hi, Math.Max(prev, next)), 5),
                    Low: Math.Round(Math.Min(lo, Math.Min(prev, next)), 5),
                    Close: Math.Round(next, 5),
                    Volume: Math.Round(bar.Volume / factor, 1)));
                prev = next;
            }
        }
        return result;
    }

    private static double RoundPrice(double price, double tick, int digits) =>
        Math.Round(Math.Round(price / tick) * tick, digits);

    private static double NextGaussian(Random rng)
    {
        var u1 = 1.0 - rng.NextDouble();
        var u2 = 1.0 - rng.NextDouble();
        return Math.Sqrt(-2.0 * Math.Log(u1)) * Math.Sin(2.0 * Math.PI * u2);
    }
}
