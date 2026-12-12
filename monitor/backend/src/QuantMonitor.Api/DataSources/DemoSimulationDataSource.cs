using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.DataSources;

/// <summary>
/// High-fidelity quantitative simulation source anchored on GR-Quant-S1 & GR-Quant-S2 (XAUUSD No-Overnight CFD)
/// plus 14..100+ multi-asset peer strategies with synchronized OHLCV K-lines and MQ Deal ledgers.
/// </summary>
public sealed class DemoSimulationDataSource : IMt5MonitorDataSource, IMarketCandleSource
{
    private sealed record StrategySeed(
        string StrategyId,
        string Name,
        ulong Login,
        string Group,
        ulong Magic,
        string Symbol,
        string Timeframe,
        string Tag,
        double InitialCapital,
        double BaseLots,
        double WinRate,
        double RewardToRisk,
        int TradeCount,
        bool AllowOvernightSwap,
        int RandomSeed);

    private sealed class SimulatedStrategyState
    {
        public required StrategySeed Seed { get; init; }
        public required List<MqDealDto> Deals { get; init; }
        public required List<OpenPositionDto> OpenPositions { get; init; }
        public QuantAnalysisResult? CachedAnalysis { get; set; }
    }

    private sealed class SymbolMarketState
    {
        public required string Symbol { get; init; }
        public required double TickSize { get; init; }
        public required double ContractValuePerPointPerLot { get; init; }
        public required double VolatilityPerBar { get; init; }
        public required List<OhlcBarDto> BaseM15Bars { get; init; } // 15-min base bars covering ~75 days
        public double CurrentPrice { get; set; }
    }

    private readonly object _sync = new();
    private readonly Dictionary<string, SymbolMarketState> _markets = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<SimulatedStrategyState> _strategies = [];
    private readonly Dictionary<string, SimulatedStrategyState> _strategyMap = new(StringComparer.OrdinalIgnoreCase);
    private readonly Random _liveRng = new(20261211);
    private ulong _nextTicket = 90_000_001;
    private ulong _nextPositionId = 70_000_001;

    public const string DemoNamePrefix = "[DEMO] ";
    public const string DemoGroup = @"DEMO\SIMULATED";
    public const string SimulatedServerLabel = "SIMULATED";

    public string Mode => "Demo";

    private readonly IArenaQuoteSink? _quoteSink;
    private readonly SymbolCatalog? _catalog;

    public DemoSimulationDataSource(IOptions<MonitorOptions> options, IArenaQuoteSink? quoteSink = null, SymbolCatalog? catalog = null)
    {
        _quoteSink = quoteSink;
        _catalog = catalog;
        var count = Math.Clamp(options.Value.DemoStrategyCount, 2, 120);
        InitializeUniverse(count);
        lock (_sync) PublishQuotes();
    }

    /// <summary>
    /// Pushes the simulated prices into the arena, labelled SIMULATED (accepted in Demo mode only). The spread is the
    /// arena symbol's reference spread around the simulated price.
    /// </summary>
    private void PublishQuotes()
    {
        if (_quoteSink is null) return;
        var quotes = new Dictionary<string, (double Bid, double Ask)>(StringComparer.OrdinalIgnoreCase);
        foreach (var market in _markets.Values)
        {
            ArenaSymbolSpec? spec = null;
            var known = _catalog is not null && _catalog.TryGet(market.Symbol, out spec);
            var spread = known ? spec!.TypicalSpreadPoints * spec.TickSize : market.TickSize * 2;
            var digits = known ? spec!.Digits : 5;
            var half = spread / 2.0;
            // Rounded to the symbol's digits like a real feed (no 157.39350000000002 prices).
            quotes[market.Symbol] = (Math.Round(market.CurrentPrice - half, digits), Math.Round(market.CurrentPrice + half, digits));
        }

        _quoteSink.ApplyQuotes(quotes, QuoteSources.Simulated);
    }

    /// <summary>Simulated candles of an arena symbol from M15 upwards (never interpolated below M15).</summary>
    public Task<IReadOnlyList<OhlcBarDto>?> GetSymbolCandlesAsync(string arenaSymbol, string timeframe, int bars, CancellationToken ct)
    {
        var tf = BarAggregator.NormalizeTimeframe(timeframe);
        if (tf is "M1" or "M5") return Task.FromResult<IReadOnlyList<OhlcBarDto>?>(null);

        lock (_sync)
        {
            if (!_markets.TryGetValue(arenaSymbol, out var market)) return Task.FromResult<IReadOnlyList<OhlcBarDto>?>(null);
            var aggregated = BarAggregator.Aggregate(market.BaseM15Bars, tf);
            var count = Math.Clamp(bars, 1, 1500);
            IReadOnlyList<OhlcBarDto> slice = aggregated.Count > count ? aggregated.Skip(aggregated.Count - count).ToList() : aggregated.ToList();
            return Task.FromResult<IReadOnlyList<OhlcBarDto>?>(slice);
        }
    }

    public Task<MonitorHealthDto> GetHealthAsync(CancellationToken ct = default)
    {
        lock (_sync)
        {
            var openCount = _strategies.Sum(s => s.OpenPositions.Count);
#if MT5_MANAGER_SDK
            const bool sdkCompiled = true;
#else
            const bool sdkCompiled = false;
#endif
            return Task.FromResult(new MonitorHealthDto(
                Status: "OK",
                Mode: Mode,
                Mt5SdkCompiled: sdkCompiled,
                Mt5Connected: false,
                Mt5Server: SimulatedServerLabel,
                StrategyCount: _strategies.Count,
                ActivePositionsCount: openCount,
                DotNetRuntime: RuntimeInformation.FrameworkDescription,
                ServerTimeUtc: DateTimeOffset.UtcNow,
                LastError: null));
        }
    }

    public Task<PortfolioOverviewDto> GetPortfolioOverviewAsync(CancellationToken ct = default)
    {
        lock (_sync)
        {
            var analyses = _strategies.Select(EnsureAnalysis).ToList();
            return Task.FromResult(QuantMetricsEngine.BuildPortfolioOverview(
                analyses.Select(a => a.Summary).ToList(), DateTimeOffset.UtcNow, CurveLookup(analyses)));
        }
    }

    public IReadOnlyList<EquityPointDto>? GetEquityCurve(string strategyId)
    {
        lock (_sync)
        {
            return _strategies.Select(EnsureAnalysis).FirstOrDefault(a => a.Summary.StrategyId == strategyId)?.EquityCurve;
        }
    }

    private static Func<string, IReadOnlyList<EquityPointDto>?> CurveLookup(IEnumerable<QuantAnalysisResult> analyses)
    {
        var curves = analyses.ToDictionary(a => a.Summary.StrategyId, a => a.EquityCurve, StringComparer.OrdinalIgnoreCase);
        return id => curves.GetValueOrDefault(id);
    }

    public Task<IReadOnlyList<StrategySummaryDto>> GetStrategiesAsync(CancellationToken ct = default)
    {
        lock (_sync)
        {
            IReadOnlyList<StrategySummaryDto> list = _strategies
                .Select(EnsureAnalysis)
                .Select(a => a.Summary)
                .ToList();
            return Task.FromResult(list);
        }
    }

    public Task<StrategyDetailDto?> GetStrategyDetailAsync(string strategyId, CancellationToken ct = default)
    {
        lock (_sync)
        {
            if (!_strategyMap.TryGetValue(strategyId, out var state))
            {
                return Task.FromResult<StrategyDetailDto?>(null);
            }

            var analysis = EnsureAnalysis(state);
            var trades = TradeReconstructor.BuildRoundTrips(state.Deals, state.Seed.InitialCapital)
                .OrderByDescending(t => t.ExitTimeUnix)
                .Take(200)
                .ToList();

            var detail = new StrategyDetailDto(
                Summary: analysis.Summary,
                EquityCurve: analysis.EquityCurve,
                MonthlyReturns: analysis.MonthlyReturns,
                OpenPositions: state.OpenPositions.ToList(),
                RecentTrades: trades,
                AvgWinUsd: analysis.AvgWinUsd,
                AvgLossUsd: analysis.AvgLossUsd,
                BestTradeUsd: analysis.BestTradeUsd,
                WorstTradeUsd: analysis.WorstTradeUsd,
                AvgHoldMinutes: analysis.AvgHoldMinutes,
                MaxConsecutiveWins: analysis.MaxConsecutiveWins,
                MaxConsecutiveLosses: analysis.MaxConsecutiveLosses,
                GrossProfitUsd: analysis.GrossProfitUsd,
                GrossLossUsd: analysis.GrossLossUsd);

            return Task.FromResult<StrategyDetailDto?>(detail);
        }
    }

    public Task<IReadOnlyList<MqDealDto>> GetDealsAsync(string strategyId, int limit = 500, CancellationToken ct = default)
    {
        lock (_sync)
        {
            if (!_strategyMap.TryGetValue(strategyId, out var state))
            {
                return Task.FromResult<IReadOnlyList<MqDealDto>>(Array.Empty<MqDealDto>());
            }

            IReadOnlyList<MqDealDto> deals = state.Deals
                .OrderByDescending(d => d.TimeUnix)
                .ThenByDescending(d => d.Ticket)
                .Take(Math.Clamp(limit, 1, 2000))
                .ToList();
            return Task.FromResult(deals);
        }
    }

    public Task<IReadOnlyList<MqTradeRoundTripDto>> GetTradesAsync(string strategyId, int limit = 500, CancellationToken ct = default)
    {
        lock (_sync)
        {
            if (!_strategyMap.TryGetValue(strategyId, out var state))
            {
                return Task.FromResult<IReadOnlyList<MqTradeRoundTripDto>>(Array.Empty<MqTradeRoundTripDto>());
            }

            IReadOnlyList<MqTradeRoundTripDto> trades = TradeReconstructor
                .BuildRoundTrips(state.Deals, state.Seed.InitialCapital)
                .OrderByDescending(t => t.ExitTimeUnix)
                .Take(Math.Clamp(limit, 1, 2000))
                .ToList();
            return Task.FromResult(trades);
        }
    }

    public Task<StrategyCandlesResponseDto?> GetCandlesAsync(
        string strategyId,
        string? symbol,
        string timeframe,
        int bars = 300,
        CancellationToken ct = default)
    {
        lock (_sync)
        {
            if (!_strategyMap.TryGetValue(strategyId, out var state))
            {
                return Task.FromResult<StrategyCandlesResponseDto?>(null);
            }

            var targetSymbol = string.IsNullOrWhiteSpace(symbol) ? state.Seed.Symbol : symbol.Trim().ToUpperInvariant();
            if (!_markets.TryGetValue(targetSymbol, out var market))
            {
                market = _markets[state.Seed.Symbol];
                targetSymbol = state.Seed.Symbol;
            }

            var normTf = BarAggregator.NormalizeTimeframe(timeframe);
            var aggregated = normTf is "M1" or "M5"
                ? SubdivideBars(market.BaseM15Bars, normTf)
                : BarAggregator.Aggregate(market.BaseM15Bars, normTf);

            var clampedBars = Math.Clamp(bars, 50, 1500);
            var slicedBars = aggregated.Count > clampedBars
                ? aggregated.Skip(aggregated.Count - clampedBars).ToList()
                : aggregated.ToList();

            var minTime = slicedBars.Count > 0 ? slicedBars[0].Time : 0;
            var maxTime = slicedBars.Count > 0 ? slicedBars[^1].Time + BarAggregator.ParseTimeframeSeconds(normTf) : long.MaxValue;

            var tradesInRange = TradeReconstructor
                .BuildRoundTrips(state.Deals, state.Seed.InitialCapital)
                .Where(t => string.Equals(t.Symbol, targetSymbol, StringComparison.OrdinalIgnoreCase)
                            && (t.ExitTimeUnix >= minTime || t.EntryTimeUnix >= minTime)
                            && t.EntryTimeUnix <= maxTime)
                .OrderBy(t => t.EntryTimeUnix)
                .ToList();

            var openPos = state.OpenPositions
                .Where(p => string.Equals(p.Symbol, targetSymbol, StringComparison.OrdinalIgnoreCase))
                .ToList();

            return Task.FromResult<StrategyCandlesResponseDto?>(new StrategyCandlesResponseDto(
                StrategyId: strategyId,
                Symbol: targetSymbol,
                Timeframe: normTf,
                Bars: slicedBars,
                TradesInRange: tradesInRange,
                OpenPositions: openPos));
        }
    }

    public Task<StrategyComparisonResponseDto> CompareStrategiesAsync(
        IReadOnlyList<string> strategyIds,
        CancellationToken ct = default)
    {
        lock (_sync)
        {
            var selected = strategyIds.Count > 0
                ? strategyIds.Where(_strategyMap.ContainsKey).Distinct(StringComparer.OrdinalIgnoreCase).Take(20).ToList()
                : _strategies.Take(5).Select(s => s.Seed.StrategyId).ToList();

            var series = new List<StrategyComparisonSeriesDto>(selected.Count);
            var corrInputs = new List<(string Id, string Name, IReadOnlyList<EquityPointDto> Curve)>(selected.Count);

            foreach (var id in selected)
            {
                var state = _strategyMap[id];
                var analysis = EnsureAnalysis(state);
                series.Add(new StrategyComparisonSeriesDto(
                    StrategyId: analysis.Summary.StrategyId,
                    Name: analysis.Summary.Name,
                    Symbol: analysis.Summary.PrimarySymbol,
                    Tag: analysis.Summary.Tag,
                    ReturnPct: analysis.Summary.ReturnPct,
                    MaxDrawdownPct: analysis.Summary.MaxDrawdownPct,
                    SharpeRatio: analysis.Summary.SharpeRatio,
                    Points: analysis.EquityCurve));
                corrInputs.Add((analysis.Summary.StrategyId, analysis.Summary.Name, analysis.EquityCurve));
            }

            var correlation = QuantMetricsEngine.ComputeCorrelationMatrix(corrInputs);
            return Task.FromResult(new StrategyComparisonResponseDto(series, correlation));
        }
    }

    public Task<LiveSnapshotBroadcastDto> RefreshAndBuildLiveSnapshotAsync(CancellationToken ct = default)
    {
        lock (_sync)
        {
            var now = DateTimeOffset.UtcNow;
            var nowUnix = now.ToUnixTimeSeconds();
            var currentM15Bucket = nowUnix - (nowUnix % 900);

            // Advance each symbol's live price smoothly
            foreach (var market in _markets.Values)
            {
                var step = (NextGaussian(_liveRng) * market.VolatilityPerBar * 0.14);
                var nextPrice = Math.Max(market.TickSize * 10, market.CurrentPrice + step);
                nextPrice = RoundToTick(nextPrice, market.TickSize);
                market.CurrentPrice = nextPrice;

                var lastBar = market.BaseM15Bars[^1];
                if (lastBar.Time < currentM15Bucket)
                {
                    market.BaseM15Bars.Add(new OhlcBarDto(
                        Time: currentM15Bucket,
                        Open: lastBar.Close,
                        High: Math.Max(lastBar.Close, nextPrice),
                        Low: Math.Min(lastBar.Close, nextPrice),
                        Close: nextPrice,
                        Volume: _liveRng.Next(120, 480)));
                    if (market.BaseM15Bars.Count > 5200)
                    {
                        market.BaseM15Bars.RemoveAt(0);
                    }
                }
                else
                {
                    market.BaseM15Bars[^1] = lastBar with
                    {
                        High = Math.Max(lastBar.High, nextPrice),
                        Low = Math.Min(lastBar.Low, nextPrice),
                        Close = nextPrice,
                        Volume = lastBar.Volume + _liveRng.Next(8, 35)
                    };
                }
            }

            PublishQuotes();

            // Mark open positions to market & refresh cached analyses
            foreach (var state in _strategies)
            {
                var market = _markets[state.Seed.Symbol];
                for (var i = 0; i < state.OpenPositions.Count; i++)
                {
                    var p = state.OpenPositions[i];
                    var direction = string.Equals(p.Side, "LONG", StringComparison.OrdinalIgnoreCase) ? 1.0 : -1.0;
                    var pnl = Math.Round((market.CurrentPrice - p.PriceOpen) * direction * market.ContractValuePerPointPerLot * p.Lots, 2);
                    state.OpenPositions[i] = p with
                    {
                        PriceCurrent = market.CurrentPrice,
                        FloatingProfit = pnl
                    };
                }

                state.CachedAnalysis = null;
            }

            var analyses = _strategies.Select(EnsureAnalysis).ToList();
            var summaries = analyses.Select(a => a.Summary).ToList();
            var overview = QuantMetricsEngine.BuildPortfolioOverview(summaries, now, CurveLookup(analyses));
            return Task.FromResult(new LiveSnapshotBroadcastDto(overview, summaries, now));
        }
    }

    private QuantAnalysisResult EnsureAnalysis(SimulatedStrategyState state)
    {
        if (state.CachedAnalysis is not null)
        {
            return state.CachedAnalysis;
        }

        var roundTrips = TradeReconstructor.BuildRoundTrips(state.Deals, state.Seed.InitialCapital);
        var analysis = QuantMetricsEngine.AnalyzeStrategy(
            strategyId: state.Seed.StrategyId,
            name: state.Seed.Name,
            accountLogin: state.Seed.Login,
            accountGroup: state.Seed.Group,
            magicNumber: state.Seed.Magic,
            primarySymbol: state.Seed.Symbol,
            timeframe: state.Seed.Timeframe,
            tag: state.Seed.Tag,
            status: "ONLINE",
            initialCapital: state.Seed.InitialCapital,
            roundTrips: roundTrips,
            openPositions: state.OpenPositions,
            nowUtc: DateTimeOffset.UtcNow,
            accountTradeMode: "DEMO",
            accountCurrency: "USD");

        state.CachedAnalysis = analysis;
        return analysis;
    }

    private void InitializeUniverse(int strategyCount)
    {
        var now = DateTimeOffset.UtcNow;
        var nowUnix = now.ToUnixTimeSeconds();
        var endBucket = nowUnix - (nowUnix % 900);

        // Create coherent 42-day M15 OHLCV histories (~4032 bars) for all 9 arena instruments (including GER40)
        CreateMarket("XAUUSD", startPrice: 2790.0, tickSize: 0.01, contractVal: 100.0, volPerBar: 2.35, drift: 0.032, endBucket, seed: 101);
        CreateMarket("NAS100", startPrice: 21150.0, tickSize: 0.25, contractVal: 20.0, volPerBar: 26.0, drift: 0.24, endBucket, seed: 102);
        CreateMarket("US30", startPrice: 43800.0, tickSize: 1.0, contractVal: 5.0, volPerBar: 45.0, drift: 0.30, endBucket, seed: 103);
        CreateMarket("GER40", startPrice: 20450.0, tickSize: 0.5, contractVal: 25.0, volPerBar: 22.0, drift: 0.18, endBucket, seed: 109);
        CreateMarket("EURUSD", startPrice: 1.0580, tickSize: 0.00001, contractVal: 100000.0, volPerBar: 0.00085, drift: 0.000004, endBucket, seed: 104);
        CreateMarket("GBPUSD", startPrice: 1.2720, tickSize: 0.00001, contractVal: 100000.0, volPerBar: 0.00110, drift: -0.000003, endBucket, seed: 105);
        CreateMarket("USDJPY", startPrice: 151.80, tickSize: 0.001, contractVal: 660.0, volPerBar: 0.13, drift: 0.0012, endBucket, seed: 106);
        CreateMarket("XAGUSD", startPrice: 31.40, tickSize: 0.001, contractVal: 5000.0, volPerBar: 0.09, drift: 0.0011, endBucket, seed: 107);
        CreateMarket("WTI", startPrice: 70.40, tickSize: 0.01, contractVal: 1000.0, volPerBar: 0.22, drift: 0.0015, endBucket, seed: 108);

        var presets = new List<StrategySeed>
        {
            // Flagship Golden River London EC2 dual strategies
            new("gr-s1-supertrend-m30", "GR-Quant-S1 SuperTrend+EMA", 881001, @"demo\GR", 20262101, "XAUUSD", "M30", "Intraday-CFD", 100_000, 0.50, 0.49, 1.38, 118, false, 1001),
            new("gr-s2-xhs-ai-h1", "GR-Quant-S2 XHS AI 4-Engine", 881002, @"demo\GR", 20262102, "XAUUSD", "H1", "AI-Committee", 100_000, 0.60, 0.48, 1.48, 146, false, 1002),
            // Realistic 14 additional strategies covering multi-asset quant desk
            new("gr-s3-gold-london-orb", "Gold London Open Range Breakout", 881003, @"demo\GR", 20262103, "XAUUSD", "M15", "London-Breakout", 100_000, 0.40, 0.53, 1.24, 92, false, 1003),
            new("gr-s4-gold-vwap-reversion", "Gold NY Session VWAP Revert", 881004, @"demo\GR", 20262104, "XAUUSD", "M15", "Mean-Reversion", 100_000, 0.45, 0.61, 0.94, 134, false, 1004),
            new("gr-s5-nas-momentum-m15", "NAS100 Cash Open Momentum", 881005, @"demo\GR", 20262105, "NAS100", "M15", "Momentum", 100_000, 0.20, 0.51, 1.35, 110, false, 1005),
            new("gr-s6-nas-smc-liquidity", "NAS100 SMC Sweep + FVG", 881006, @"demo\GR", 20262106, "NAS100", "M30", "SMC-Quant", 100_000, 0.25, 0.46, 1.56, 86, false, 1006),
            new("gr-s7-eur-asian-fade", "EURUSD Asian Range Fade", 881007, @"demo\GR", 20262107, "EURUSD", "M30", "Mean-Reversion", 50_000, 1.20, 0.59, 0.96, 128, false, 1007),
            new("gr-s8-gbp-london-impulse", "GBPUSD London Macro Impulse", 881008, @"demo\GR", 20262108, "GBPUSD", "H1", "London-Breakout", 50_000, 1.00, 0.47, 1.42, 74, false, 1008),
            new("gr-s9-usdjpy-yield-trend", "USDJPY Rate-Diff Trend", 881009, @"demo\GR", 20262109, "USDJPY", "H1", "Trend-Following", 75_000, 1.10, 0.44, 1.58, 68, false, 1009),
            new("gr-s10-silver-vol-expansion", "XAGUSD Silver Volatility Squeeze", 881010, @"demo\GR", 20262110, "XAGUSD", "H1", "Vol-Breakout", 100_000, 0.25, 0.46, 1.62, 82, false, 1010),
            new("gr-s11-us30-opening-drive", "US30 Institutional Drive", 881011, @"demo\GR", 20262111, "US30", "M30", "Momentum", 80_000, 0.35, 0.52, 1.18, 88, false, 1011),
            new("gr-s12-wti-inventory-alpha", "WTI Crude Intraday Channel", 881012, @"demo\GR", 20262112, "WTI", "H1", "Commodity-CTA", 60_000, 0.40, 0.43, 1.22, 64, false, 1012),
            new("gr-s13-gold-orderflow-delta", "Gold CVD Footprint Alpha", 881013, @"demo\GR", 20262113, "XAUUSD", "M15", "OrderFlow", 100_000, 0.35, 0.39, 1.12, 165, false, 1013),
            new("gr-s14-gold-carry-swing", "Gold Multi-Day Swing (Has Swap)", 881014, @"demo\GR", 20262114, "XAUUSD", "H4", "Swing-Overnight", 100_000, 0.40, 0.54, 1.32, 42, true, 1014),
            new("gr-s15-nas-mean-revert", "NAS100 Intraday Z-Score", 881015, @"demo\GR", 20262115, "NAS100", "M15", "Stat-Arb", 100_000, 0.20, 0.56, 1.10, 122, false, 1015),
            new("gr-s16-xau-ai-ensemble", "XAUUSD Multi-Model Meta-Voter", 881016, @"demo\GR", 20262116, "XAUUSD", "M30", "AI-Committee", 150_000, 0.70, 0.52, 1.44, 132, false, 1016),
        };

        var symbols = _markets.Keys.ToArray();
        var tags = new[] { "Intraday-CFD", "AI-Committee", "Mean-Reversion", "Momentum", "London-Breakout", "Stat-Arb", "SMC-Quant" };
        var timeframes = new[] { "M15", "M30", "H1" };

        // Support scaling smoothly to 50 or 100+ strategies
        while (presets.Count < strategyCount)
        {
            var idx = presets.Count + 1;
            var sym = symbols[(idx - 1) % symbols.Length];
            var tag = tags[(idx - 1) % tags.Length];
            var tf = timeframes[(idx - 1) % timeframes.Length];
            var rng = new Random(5000 + idx);
            presets.Add(new StrategySeed(
                StrategyId: $"gr-s{idx}-alpha-{sym.ToLowerInvariant()}",
                Name: $"GR-Alpha-{idx:D3} {sym} {tag}",
                Login: (ulong)(881000 + idx),
                Group: @"demo\GR",
                Magic: (ulong)(20262100 + idx),
                Symbol: sym,
                Timeframe: tf,
                Tag: tag,
                InitialCapital: 50_000 + rng.Next(0, 4) * 25_000,
                BaseLots: sym is "XAUUSD" or "WTI" ? 0.35 : (sym is "EURUSD" or "GBPUSD" or "USDJPY" ? 0.80 : 0.20),
                WinRate: 0.42 + rng.NextDouble() * 0.18,
                RewardToRisk: 0.95 + rng.NextDouble() * 0.65,
                TradeCount: 55 + rng.Next(0, 75),
                AllowOvernightSwap: idx % 19 == 0,
                RandomSeed: 2000 + idx));
        }

        var index = 0;
        foreach (var preset in presets.Take(strategyCount))
        {
            // Simulated accounts must be unmistakable: [DEMO] name prefix, a DEMO group and login / magic numbers
            // from a reserved fake range (never the magic numbers of the real EAs).
            index++;
            var seed = preset with
            {
                Name = DemoNamePrefix + preset.Name,
                Group = DemoGroup,
                Login = 9_900_000UL + (ulong)index,
                Magic = 99_000_000UL + (ulong)index
            };
            var state = BuildSimulatedStrategy(seed);
            _strategies.Add(state);
            _strategyMap[seed.StrategyId] = state;
        }
    }

    private void CreateMarket(
        string symbol,
        double startPrice,
        double tickSize,
        double contractVal,
        double volPerBar,
        double drift,
        long endBucketUnix,
        int seed)
    {
        var rng = new Random(seed);
        const int totalBars = 4032; // 42 days of M15 bars
        var bars = new List<OhlcBarDto>(totalBars);
        var price = startPrice;
        var startUnix = endBucketUnix - (totalBars - 1) * 900L;

        for (var i = 0; i < totalBars; i++)
        {
            var ts = startUnix + i * 900L;
            var open = price;
            var regimeWave = Math.Sin(i / 180.0) * volPerBar * 0.18;
            var delta = drift + regimeWave + NextGaussian(rng) * volPerBar;
            var close = Math.Max(tickSize * 20, open + delta);
            var wickUp = Math.Abs(NextGaussian(rng)) * volPerBar * 0.55;
            var wickDn = Math.Abs(NextGaussian(rng)) * volPerBar * 0.55;
            var high = Math.Max(open, close) + wickUp;
            var low = Math.Max(tickSize * 10, Math.Min(open, close) - wickDn);

            open = RoundToTick(open, tickSize);
            high = RoundToTick(high, tickSize);
            low = RoundToTick(low, tickSize);
            close = RoundToTick(close, tickSize);

            bars.Add(new OhlcBarDto(
                Time: ts,
                Open: open,
                High: Math.Max(high, Math.Max(open, close)),
                Low: Math.Min(low, Math.Min(open, close)),
                Close: close,
                Volume: rng.Next(180, 1450)));

            price = close;
        }

        _markets[symbol] = new SymbolMarketState
        {
            Symbol = symbol,
            TickSize = tickSize,
            ContractValuePerPointPerLot = contractVal,
            VolatilityPerBar = volPerBar,
            BaseM15Bars = bars,
            CurrentPrice = bars[^1].Close
        };
    }

    private SimulatedStrategyState BuildSimulatedStrategy(StrategySeed seed)
    {
        var market = _markets[seed.Symbol];
        var bars = market.BaseM15Bars;
        var rng = new Random(seed.RandomSeed);
        var deals = new List<MqDealDto>(seed.TradeCount * 2 + 1);

        // Initial MQ Deposit Deal
        deals.Add(new MqDealDto(
            Ticket: _nextTicket++,
            OrderTicket: 0,
            PositionId: 0,
            Login: seed.Login,
            MagicNumber: 0,
            Symbol: string.Empty,
            Side: "BALANCE",
            EntryType: "IN",
            Lots: 0,
            Price: 0,
            StopLoss: 0,
            TakeProfit: 0,
            Profit: seed.InitialCapital,
            Commission: 0,
            Swap: 0,
            Fee: 0,
            NetProfit: seed.InitialCapital,
            TimeUnix: bars[0].Time - 3600,
            Reason: "DEALER",
            Comment: "Initial Demo Capital"));

        // Snap trades onto actual historical M15 candles so K-line markers align precisely
        var usableStart = 40;
        var usableEnd = bars.Count - 16;
        var stride = Math.Max(6, (usableEnd - usableStart) / Math.Max(seed.TradeCount, 1));
        var cursor = usableStart + rng.Next(0, Math.Min(20, stride));

        for (var i = 0; i < seed.TradeCount && cursor < usableEnd - 12; i++)
        {
            var entryIdx = cursor;
            var holdBars = seed.AllowOvernightSwap ? rng.Next(16, 72) : rng.Next(2, 18); // intraday vs multi-day
            var exitIdx = Math.Min(bars.Count - 4, entryIdx + holdBars);

            var entryBar = bars[entryIdx];
            var exitBar = bars[exitIdx];

            // Choose trade direction with slight trend/win-rate edge matching real candle movement
            var barMove = exitBar.Close - entryBar.Open;
            var shouldWin = rng.NextDouble() < seed.WinRate;
            bool isLong;
            if (Math.Abs(barMove) > market.TickSize * 2)
            {
                isLong = shouldWin ? barMove >= 0 : barMove < 0;
            }
            else
            {
                isLong = rng.NextDouble() >= 0.5;
            }

            var lots = Math.Round(seed.BaseLots * (0.85 + rng.NextDouble() * 0.30), 2);
            var entryPrice = RoundToTick(entryBar.Open + (entryBar.Close - entryBar.Open) * 0.25, market.TickSize);
            var rawExitPrice = RoundToTick(exitBar.Close, market.TickSize);

            // Enforce realistic stop-loss / take-profit cap so RewardToRisk stays calibrated
            var riskPoints = market.VolatilityPerBar * (2.2 + rng.NextDouble() * 1.4);
            var rewardPoints = riskPoints * seed.RewardToRisk;
            var slPrice = RoundToTick(isLong ? entryPrice - riskPoints : entryPrice + riskPoints, market.TickSize);
            var tpPrice = RoundToTick(isLong ? entryPrice + rewardPoints : entryPrice - rewardPoints, market.TickSize);

            var dir = isLong ? 1.0 : -1.0;
            var realizedMove = (rawExitPrice - entryPrice) * dir;
            string exitReason;
            double exitPrice;

            if (realizedMove <= -riskPoints)
            {
                exitPrice = slPrice;
                exitReason = "SL";
            }
            else if (realizedMove >= rewardPoints)
            {
                exitPrice = tpPrice;
                exitReason = "TP";
            }
            else
            {
                exitPrice = rawExitPrice;
                exitReason = seed.AllowOvernightSwap ? "EXPERT" : "EOD_FLAT";
            }

            var grossProfit = Math.Round((exitPrice - entryPrice) * dir * market.ContractValuePerPointPerLot * lots, 2);
            var commissionPerSide = Math.Round(-3.5 * lots, 2);
            var swap = seed.AllowOvernightSwap ? Math.Round(-4.8 * lots * (holdBars / 16.0), 2) : 0.0;
            var posId = _nextPositionId++;
            var entryTicket = _nextTicket++;
            var exitTicket = _nextTicket++;

            deals.Add(new MqDealDto(
                Ticket: entryTicket,
                OrderTicket: entryTicket + 1000,
                PositionId: posId,
                Login: seed.Login,
                MagicNumber: seed.Magic,
                Symbol: seed.Symbol,
                Side: isLong ? "BUY" : "SELL",
                EntryType: "IN",
                Lots: lots,
                Price: entryPrice,
                StopLoss: slPrice,
                TakeProfit: tpPrice,
                Profit: 0.0,
                Commission: commissionPerSide,
                Swap: 0.0,
                Fee: 0.0,
                NetProfit: commissionPerSide,
                TimeUnix: entryBar.Time,
                Reason: "EXPERT",
                Comment: $"{seed.Tag} #{seed.Magic}"));

            deals.Add(new MqDealDto(
                Ticket: exitTicket,
                OrderTicket: exitTicket + 1000,
                PositionId: posId,
                Login: seed.Login,
                MagicNumber: seed.Magic,
                Symbol: seed.Symbol,
                Side: isLong ? "SELL" : "BUY",
                EntryType: "OUT",
                Lots: lots,
                Price: exitPrice,
                StopLoss: slPrice,
                TakeProfit: tpPrice,
                Profit: grossProfit,
                Commission: commissionPerSide,
                Swap: swap,
                Fee: 0.0,
                NetProfit: Math.Round(grossProfit + commissionPerSide + swap, 2),
                TimeUnix: exitBar.Time,
                Reason: exitReason,
                Comment: exitReason == "EOD_FLAT" ? "No-Overnight EOD Close" : $"Exit {exitReason}"));

            cursor = exitIdx + Math.Max(2, rng.Next(Math.Max(2, stride / 2), Math.Max(4, stride)));
        }

        // Give roughly half of strategies (including GR-S1 and GR-S2) a live open intraday position so SL/TP lines render immediately!
        var openPositions = new List<OpenPositionDto>();
        if (seed.RandomSeed is 1001 or 1002 || seed.RandomSeed % 2 == 1)
        {
            var openBarIdx = Math.Max(0, bars.Count - rng.Next(3, 10));
            var openBar = bars[openBarIdx];
            var isLong = seed.RandomSeed == 1001 || (seed.RandomSeed != 1002 && rng.NextDouble() >= 0.45);
            var openPrice = openBar.Close;
            var riskPts = market.VolatilityPerBar * 2.5;
            var sl = RoundToTick(isLong ? openPrice - riskPts : openPrice + riskPts, market.TickSize);
            var tp = RoundToTick(isLong ? openPrice + riskPts * seed.RewardToRisk : openPrice - riskPts * seed.RewardToRisk, market.TickSize);
            var dir = isLong ? 1.0 : -1.0;
            var floating = Math.Round((market.CurrentPrice - openPrice) * dir * market.ContractValuePerPointPerLot * seed.BaseLots, 2);

            openPositions.Add(new OpenPositionDto(
                PositionId: _nextPositionId++,
                Login: seed.Login,
                MagicNumber: seed.Magic,
                Symbol: seed.Symbol,
                Side: isLong ? "LONG" : "SHORT",
                Lots: seed.BaseLots,
                PriceOpen: openPrice,
                PriceCurrent: market.CurrentPrice,
                StopLoss: sl,
                TakeProfit: tp,
                FloatingProfit: floating,
                Swap: 0.0,
                OpenTimeUnix: openBar.Time,
                Comment: $"{seed.Name} Live Intraday"));
        }

        return new SimulatedStrategyState
        {
            Seed = seed,
            Deals = deals,
            OpenPositions = openPositions
        };
    }

    private static IReadOnlyList<OhlcBarDto> SubdivideBars(IReadOnlyList<OhlcBarDto> m15Bars, string tf)
    {
        var factor = tf == "M5" ? 3 : 15;
        var stepSec = tf == "M5" ? 300 : 60;
        var tail = m15Bars.Skip(Math.Max(0, m15Bars.Count - 260)).ToList();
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

    private static double RoundToTick(double price, double tickSize) =>
        Math.Round(Math.Round(price / tickSize) * tickSize, 5);

    private static double NextGaussian(Random rng)
    {
        var u1 = 1.0 - rng.NextDouble();
        var u2 = 1.0 - rng.NextDouble();
        return Math.Sqrt(-2.0 * Math.Log(u1)) * Math.Sin(2.0 * Math.PI * u2);
    }
}
