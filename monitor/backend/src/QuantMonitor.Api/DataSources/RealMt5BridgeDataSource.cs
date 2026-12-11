using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Services;

namespace QuantMonitor.Api.DataSources;

/// <summary>
/// Strictly REAL-DATA MT5 monitor data source (`Monitor:Mode = "RealMt5"`).
/// Consumes authoritative MT5 account info, deal history, open positions, and broker OHLCV bars
/// produced by the headless London EC2 MT5 read-only investor bridge (`real_mt5_snapshot.json`).
/// ZERO simulated/fake strategies are generated in this mode.
/// </summary>
public sealed class RealMt5BridgeDataSource : IMt5MonitorDataSource, IBrokerClock
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly MonitorOptions _options;
    private readonly Mt5AccountPoolStore _poolStore;
    private readonly IBrokerContractSource _broker;
    private readonly DrawdownWatermarks _drawdowns;
    private readonly ILogger<RealMt5BridgeDataSource> _logger;
    private readonly SemaphoreSlim _reloadLock = new(1, 1);

    private sealed record CachedBundle(
        StrategySummaryDto Summary,
        QuantAnalysisResult Analysis,
        IReadOnlyList<MqDealDto> Deals,
        IReadOnlyList<MqTradeRoundTripDto> RoundTrips,
        IReadOnlyList<OpenPositionDto> OpenPositions);

    private DateTime _lastFileWriteUtc = DateTime.MinValue;
    private DateTimeOffset _snapshotUpdatedUtc = DateTimeOffset.MinValue;
    private string _brokerServer = "GoldenRiverHolding-Trade";
    private string? _lastError;
    private RealMt5SnapshotFile? _latestRaw;
    private Dictionary<string, CachedBundle> _bundles = new(StringComparer.OrdinalIgnoreCase);

    public string Mode => "RealMt5";

    public RealMt5BridgeDataSource(
        IOptions<MonitorOptions> options,
        Mt5AccountPoolStore poolStore,
        IBrokerContractSource broker,
        DrawdownWatermarks drawdowns,
        ILogger<RealMt5BridgeDataSource> logger)
    {
        _options = options.Value;
        _poolStore = poolStore;
        _broker = broker;
        _drawdowns = drawdowns;
        _logger = logger;
    }

    /// <summary>
    /// B5: the poller writes MT5 times, which are broker server time. Offset (server − UTC) from configuration, else
    /// from the snapshot, else from the library's market feed; null = unknown (times stay as written).
    /// </summary>
    public int? ServerUtcOffsetSeconds =>
        _options.RealMt5.ServerUtcOffsetSeconds ?? _latestRaw?.ServerUtcOffsetSec ?? _broker.ServerUtcOffsetSeconds;

    private bool IsFresh =>
        _snapshotUpdatedUtc > DateTimeOffset.MinValue
        && DateTimeOffset.UtcNow - _snapshotUpdatedUtc <= TimeSpan.FromSeconds(Math.Max(15, _options.RealMt5.StaleThresholdSeconds));

    /// <summary>F2: a stale snapshot means the poller (or its terminal) is gone: nothing is ONLINE then.</summary>
    private StrategySummaryDto Current(CachedBundle b) =>
        IsFresh || b.Summary.Status != "ONLINE" ? b.Summary : b.Summary with { Status = "OFFLINE" };

    public IReadOnlyList<EquityPointDto>? GetEquityCurve(string strategyId) =>
        _bundles.TryGetValue(strategyId, out var b) ? b.Analysis.EquityCurve : null;

    public async Task<IReadOnlyList<Mt5PoolAccountDto>> GetPoolAccountsAsync(CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        var configured = await _poolStore.LoadRawAsync(ct);
        var liveByLogin = (_latestRaw?.Accounts ?? [])
            .GroupBy(a => a.Login)
            .ToDictionary(g => g.Key, g => g.First());

        var result = new List<Mt5PoolAccountDto>();
        var seen = new HashSet<ulong>();

        foreach (var cfg in configured)
        {
            seen.Add(cfg.Login);
            if (liveByLogin.TryGetValue(cfg.Login, out var live))
            {
                result.Add(new Mt5PoolAccountDto(
                    Login: live.Login,
                    Name: string.IsNullOrWhiteSpace(live.Name) ? cfg.Name : live.Name,
                    Group: string.IsNullOrWhiteSpace(live.Group) ? cfg.Group : live.Group,
                    Server: string.IsNullOrWhiteSpace(live.Server) ? cfg.Server : live.Server,
                    Timeframe: string.IsNullOrWhiteSpace(live.Timeframe) ? cfg.Timeframe : live.Timeframe,
                    Tag: string.IsNullOrWhiteSpace(live.Tag) ? cfg.Tag : live.Tag,
                    Connected: live.Connected,
                    TradeMode: live.TradeMode ?? "UNKNOWN",
                    Leverage: live.Leverage,
                    Balance: live.Balance,
                    Equity: live.Equity,
                    DealsCount: live.Deals?.Count ?? 0,
                    OpenPositionsCount: live.Positions?.Count ?? 0,
                    Error: live.Error));
            }
            else
            {
                result.Add(new Mt5PoolAccountDto(
                    Login: cfg.Login,
                    Name: cfg.Name,
                    Group: cfg.Group,
                    Server: cfg.Server,
                    Timeframe: cfg.Timeframe,
                    Tag: cfg.Tag,
                    Connected: false,
                    TradeMode: "SYNCING",
                    Leverage: 0,
                    Balance: 0,
                    Equity: 0,
                    DealsCount: 0,
                    OpenPositionsCount: 0,
                    Error: "等待伦敦 MT5 同步周期 (每 5 秒刷新)"));
            }
        }

        // Also surface any live snapshot accounts not yet in configured file
        foreach (var live in liveByLogin.Values)
        {
            if (seen.Contains(live.Login)) continue;
            result.Add(new Mt5PoolAccountDto(
                Login: live.Login,
                Name: live.Name ?? $"MT5 {live.Login}",
                Group: live.Group ?? string.Empty,
                Server: live.Server ?? _brokerServer,
                Timeframe: live.Timeframe ?? "M30",
                Tag: live.Tag ?? "GR-Test-STP",
                Connected: live.Connected,
                TradeMode: live.TradeMode ?? "UNKNOWN",
                Leverage: live.Leverage,
                Balance: live.Balance,
                Equity: live.Equity,
                DealsCount: live.Deals?.Count ?? 0,
                OpenPositionsCount: live.Positions?.Count ?? 0,
                Error: live.Error));
        }

        return result.OrderBy(a => a.Login).ToList();
    }

    public async Task<MonitorHealthDto> GetHealthAsync(CancellationToken ct = default)
    {
#if MT5_MANAGER_SDK
        const bool sdkCompiled = true;
#else
        const bool sdkCompiled = false;
#endif
        await EnsureLoadedAsync(ct);

        var isFresh = IsFresh;
        var connectedCount = _latestRaw?.Accounts?.Count(a => a.Connected) ?? 0;
        var mt5Connected = isFresh && connectedCount > 0;

        string? err = _lastError;
        if (!mt5Connected && err is null)
        {
            err = _snapshotUpdatedUtc == DateTimeOffset.MinValue
                ? $"Waiting for real MT5 snapshot at {_options.RealMt5.SnapshotPath}"
                : $"Real MT5 snapshot stale (last update {_snapshotUpdatedUtc:O}, connected accounts: {connectedCount})";
        }

        var bundles = _bundles;
        return new MonitorHealthDto(
            Status: mt5Connected ? "OK" : "DEGRADED",
            Mode: Mode,
            Mt5SdkCompiled: sdkCompiled,
            Mt5Connected: mt5Connected,
            Mt5Server: _brokerServer,
            StrategyCount: bundles.Count,
            ActivePositionsCount: bundles.Values.Sum(b => b.OpenPositions.Count),
            DotNetRuntime: RuntimeInformation.FrameworkDescription,
            ServerTimeUtc: DateTimeOffset.UtcNow,
            LastError: err);
    }

    public async Task<PortfolioOverviewDto> GetPortfolioOverviewAsync(CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        var summaries = _bundles.Values.Select(Current).ToList();
        return QuantMetricsEngine.BuildPortfolioOverview(summaries, DateTimeOffset.UtcNow, GetEquityCurve);
    }

    public async Task<IReadOnlyList<StrategySummaryDto>> GetStrategiesAsync(CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        return _bundles.Values
            .Select(Current)
            .OrderByDescending(s => s.ReturnPct)
            .ThenBy(s => s.AccountLogin)
            .ToList();
    }

    public async Task<StrategyDetailDto?> GetStrategyDetailAsync(string strategyId, CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        if (!_bundles.TryGetValue(strategyId, out var b))
        {
            return null;
        }

        return new StrategyDetailDto(
            Summary: Current(b),
            EquityCurve: b.Analysis.EquityCurve,
            MonthlyReturns: b.Analysis.MonthlyReturns,
            OpenPositions: b.OpenPositions,
            RecentTrades: b.RoundTrips.OrderByDescending(t => t.ExitTimeUnix).Take(250).ToList(),
            AvgWinUsd: b.Analysis.AvgWinUsd,
            AvgLossUsd: b.Analysis.AvgLossUsd,
            BestTradeUsd: b.Analysis.BestTradeUsd,
            WorstTradeUsd: b.Analysis.WorstTradeUsd,
            AvgHoldMinutes: b.Analysis.AvgHoldMinutes,
            MaxConsecutiveWins: b.Analysis.MaxConsecutiveWins,
            MaxConsecutiveLosses: b.Analysis.MaxConsecutiveLosses,
            GrossProfitUsd: b.Analysis.GrossProfitUsd,
            GrossLossUsd: b.Analysis.GrossLossUsd);
    }

    public async Task<IReadOnlyList<MqDealDto>> GetDealsAsync(string strategyId, int limit = 500, CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        if (!_bundles.TryGetValue(strategyId, out var b))
        {
            return Array.Empty<MqDealDto>();
        }

        return b.Deals
            .OrderByDescending(d => d.TimeUnix)
            .ThenByDescending(d => d.Ticket)
            .Take(Math.Clamp(limit, 1, 2000))
            .ToList();
    }

    public async Task<IReadOnlyList<MqTradeRoundTripDto>> GetTradesAsync(string strategyId, int limit = 500, CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        if (!_bundles.TryGetValue(strategyId, out var b))
        {
            return Array.Empty<MqTradeRoundTripDto>();
        }

        return b.RoundTrips
            .OrderByDescending(t => t.ExitTimeUnix)
            .Take(Math.Clamp(limit, 1, 2000))
            .ToList();
    }

    public async Task<StrategyCandlesResponseDto?> GetCandlesAsync(
        string strategyId,
        string? symbol,
        string timeframe,
        int bars = 300,
        CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        if (!_bundles.TryGetValue(strategyId, out var b))
        {
            return null;
        }

        var targetSymbol = string.IsNullOrWhiteSpace(symbol) ? b.Summary.PrimarySymbol : symbol.Trim();
        var normTf = BarAggregator.NormalizeTimeframe(timeframe);
        var tfSeconds = BarAggregator.ParseTimeframeSeconds(normTf);
        var clampedBars = Math.Clamp(bars, 50, 1500);

        var sourceBars = ResolveRealBars(targetSymbol, normTf);
        var aggregated = sourceBars.Count > 0
            ? BarAggregator.Aggregate(sourceBars, normTf)
            : Array.Empty<OhlcBarDto>();

        if (aggregated.Count > clampedBars)
        {
            aggregated = aggregated.Skip(aggregated.Count - clampedBars).ToList();
        }

        var minTime = aggregated.Count > 0 ? aggregated[0].Time : 0L;
        var maxTime = aggregated.Count > 0 ? aggregated[^1].Time + tfSeconds : DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        var tradesInRange = b.RoundTrips
            .Where(t => SymbolsMatch(t.Symbol, targetSymbol)
                        && (t.ExitTimeUnix >= minTime || t.EntryTimeUnix >= minTime)
                        && t.EntryTimeUnix <= maxTime)
            .OrderBy(t => t.EntryTimeUnix)
            .ToList();

        var openPos = b.OpenPositions
            .Where(p => SymbolsMatch(p.Symbol, targetSymbol))
            .ToList();

        return new StrategyCandlesResponseDto(
            StrategyId: strategyId,
            Symbol: targetSymbol,
            Timeframe: normTf,
            Bars: aggregated,
            TradesInRange: tradesInRange,
            OpenPositions: openPos);
    }

    public async Task<StrategyComparisonResponseDto> CompareStrategiesAsync(
        IReadOnlyList<string> strategyIds,
        CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        var bundles = _bundles;
        var selected = strategyIds.Count > 0
            ? strategyIds.Where(bundles.ContainsKey).Distinct(StringComparer.OrdinalIgnoreCase).Take(20).ToList()
            : bundles.Keys.Take(10).ToList();

        var series = new List<StrategyComparisonSeriesDto>(selected.Count);
        var corrInputs = new List<(string Id, string Name, IReadOnlyList<EquityPointDto> Curve)>(selected.Count);

        foreach (var id in selected)
        {
            var b = bundles[id];
            series.Add(new StrategyComparisonSeriesDto(
                StrategyId: b.Summary.StrategyId,
                Name: b.Summary.Name,
                Symbol: b.Summary.PrimarySymbol,
                Tag: b.Summary.Tag,
                ReturnPct: b.Summary.ReturnPct,
                MaxDrawdownPct: b.Summary.MaxDrawdownPct,
                SharpeRatio: b.Summary.SharpeRatio,
                Points: b.Analysis.EquityCurve));
            corrInputs.Add((b.Summary.StrategyId, b.Summary.Name, b.Analysis.EquityCurve));
        }

        var correlation = QuantMetricsEngine.ComputeCorrelationMatrix(corrInputs);
        return new StrategyComparisonResponseDto(series, correlation);
    }

    public async Task<LiveSnapshotBroadcastDto> RefreshAndBuildLiveSnapshotAsync(CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        var now = DateTimeOffset.UtcNow;
        var summaries = _bundles.Values
            .Select(Current)
            .OrderByDescending(s => s.ReturnPct)
            .ThenBy(s => s.AccountLogin)
            .ToList();
        var overview = QuantMetricsEngine.BuildPortfolioOverview(summaries, now, GetEquityCurve);
        return new LiveSnapshotBroadcastDto(overview, summaries, now);
    }

    private async Task EnsureLoadedAsync(CancellationToken ct)
    {
        var path = _options.RealMt5.SnapshotPath;
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
        {
            _lastError = $"Real MT5 snapshot file not found at '{path}'.";
            return;
        }

        var fileWriteUtc = File.GetLastWriteTimeUtc(path);
        if (fileWriteUtc == _lastFileWriteUtc && _latestRaw is not null)
        {
            return;
        }

        await _reloadLock.WaitAsync(ct);
        try
        {
            fileWriteUtc = File.GetLastWriteTimeUtc(path);
            if (fileWriteUtc == _lastFileWriteUtc && _latestRaw is not null)
            {
                return;
            }

            RealMt5SnapshotFile? parsed = null;
            for (var attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                    using var sr = new StreamReader(fs, Encoding.UTF8);
                    var rawJson = await sr.ReadToEndAsync(ct);
                    parsed = JsonSerializer.Deserialize<RealMt5SnapshotFile>(rawJson, JsonOpts);
                    break;
                }
                catch (IOException) when (attempt < 2)
                {
                    await Task.Delay(40, ct);
                }
            }

            if (parsed is null)
            {
                _lastError = "Failed to deserialize real MT5 snapshot JSON.";
                return;
            }

            RebuildBundles(parsed);
            _latestRaw = parsed;
            _lastFileWriteUtc = fileWriteUtc;
            _snapshotUpdatedUtc = DateTimeOffset.TryParse(parsed.UpdatedAtUtc, out var ts)
                ? ts
                : new DateTimeOffset(fileWriteUtc, TimeSpan.Zero);
            if (!string.IsNullOrWhiteSpace(parsed.Server))
            {
                _brokerServer = parsed.Server;
            }
            _lastError = null;
        }
        catch (Exception ex)
        {
            _lastError = ex.Message;
            _logger.LogWarning(ex, "Failed to reload real MT5 snapshot from {Path}", path);
        }
        finally
        {
            _reloadLock.Release();
        }
    }

    private void RebuildBundles(RealMt5SnapshotFile snapshot)
    {
        var nowUtc = DateTimeOffset.TryParse(snapshot.UpdatedAtUtc, out var ts) ? ts : DateTimeOffset.UtcNow;
        var groupByMagic = _options.RealMt5.GroupByMagic;
        var next = new Dictionary<string, CachedBundle>(StringComparer.OrdinalIgnoreCase);
        var offset = _options.RealMt5.ServerUtcOffsetSeconds ?? snapshot.ServerUtcOffsetSec ?? _broker.ServerUtcOffsetSeconds ?? 0;
        long ToUtc(long brokerUnix) => brokerUnix > 0 ? brokerUnix - offset : brokerUnix;

        foreach (var acc in snapshot.Accounts ?? [])
        {
            var deals = (acc.Deals ?? [])
                .Select(d => new MqDealDto(
                    Ticket: d.Ticket,
                    OrderTicket: d.OrderTicket,
                    PositionId: d.PositionId,
                    Login: d.Login > 0 ? d.Login : acc.Login,
                    MagicNumber: d.MagicNumber,
                    Symbol: d.Symbol ?? string.Empty,
                    Side: d.Side ?? "OTHER",
                    EntryType: d.EntryType ?? "IN",
                    Lots: d.Lots,
                    Price: d.Price,
                    StopLoss: d.StopLoss,
                    TakeProfit: d.TakeProfit,
                    Profit: d.Profit,
                    Commission: d.Commission,
                    Swap: d.Swap,
                    Fee: d.Fee,
                    NetProfit: d.NetProfit,
                    TimeUnix: ToUtc(d.TimeUnix),
                    Reason: d.Reason ?? "BROKER",
                    Comment: d.Comment ?? string.Empty))
                .ToList();

            var positions = (acc.Positions ?? [])
                .Select(p => new OpenPositionDto(
                    PositionId: p.PositionId,
                    Login: p.Login > 0 ? p.Login : acc.Login,
                    MagicNumber: p.MagicNumber,
                    Symbol: p.Symbol ?? string.Empty,
                    Side: p.Side ?? "LONG",
                    Lots: p.Lots,
                    PriceOpen: p.PriceOpen,
                    PriceCurrent: p.PriceCurrent,
                    StopLoss: p.StopLoss,
                    TakeProfit: p.TakeProfit,
                    FloatingProfit: p.FloatingProfit,
                    Swap: p.Swap,
                    OpenTimeUnix: ToUtc(p.OpenTimeUnix),
                    Comment: p.Comment ?? string.Empty))
                .ToList();

            var realizedFromTrades = deals
                .Where(d => d.Side is "BUY" or "SELL")
                .Sum(d => d.NetProfit);
            var fallbackInitial = acc.Connected ? TradeReconstructor.FallbackCapital(acc.Balance, realizedFromTrades) : 1.0;
            var (initialCapital, laterFlows) = TradeReconstructor.ExtractCapital(deals, fallbackInitial);

            var magics = groupByMagic
                ? deals.Where(d => d.Side is "BUY" or "SELL").Select(d => d.MagicNumber)
                    .Concat(positions.Select(p => p.MagicNumber))
                    .Distinct()
                    .DefaultIfEmpty(0UL)
                    .ToList()
                : new List<ulong> { 0UL };

            var singleStrategyOnAccount = magics.Count == 1;
            var accountBaseName = string.IsNullOrWhiteSpace(acc.Name)
                ? (string.IsNullOrWhiteSpace(acc.AccountHolder) ? $"MT5 {acc.Login}" : acc.AccountHolder)
                : acc.Name;

            foreach (var magic in magics)
            {
                // B2: balance operations belong to the account, not to every magic of it. A strategy that shares an
                // account gets its configured allocation (Monitor:Mt5Manager:StrategyLabels:{magic}:AllocatedCapital)
                // or an equal share of the account's capital.
                var wholeAccount = !groupByMagic || singleStrategyOnAccount;
                var stratDeals = wholeAccount
                    ? deals
                    : deals.Where(d => d.MagicNumber == magic && d.Side is "BUY" or "SELL").ToList();
                var stratPos = wholeAccount
                    ? positions
                    : positions.Where(p => p.MagicNumber == magic).ToList();
                _options.Mt5Manager.StrategyLabels.TryGetValue(magic.ToString(), out var label);
                var strategyCapital = wholeAccount
                    ? initialCapital
                    : label?.AllocatedCapital is > 0
                        ? label.AllocatedCapital.Value
                        : Math.Max(initialCapital + laterFlows.Sum(f => f.Amount), 1.0) / magics.Count;

                var roundTrips = TradeReconstructor.BuildRoundTrips(stratDeals, strategyCapital);
                var strategyId = magic > 0 ? $"mt5-{acc.Login}-{magic}" : $"mt5-{acc.Login}";
                var displayName = singleStrategyOnAccount
                    ? accountBaseName
                    : $"{accountBaseName} [Magic {magic}]";

                var primarySymbol = stratPos.FirstOrDefault()?.Symbol
                    ?? roundTrips.GroupBy(t => t.Symbol).OrderByDescending(g => g.Count()).FirstOrDefault()?.Key
                    ?? (!string.IsNullOrWhiteSpace(acc.PrimarySymbol) ? acc.PrimarySymbol : "XAUUSD");

                double? authBal = acc.Connected && singleStrategyOnAccount ? acc.Balance : null;
                double? authEq = acc.Connected && singleStrategyOnAccount ? acc.Equity : null;

                var analysis = QuantMetricsEngine.AnalyzeStrategy(
                    strategyId: strategyId,
                    name: displayName,
                    accountLogin: acc.Login,
                    accountGroup: string.IsNullOrWhiteSpace(acc.Group) ? @"GR\Test\STP_TEST" : acc.Group,
                    magicNumber: magic,
                    primarySymbol: primarySymbol,
                    timeframe: string.IsNullOrWhiteSpace(acc.Timeframe) ? "M30" : acc.Timeframe,
                    tag: string.IsNullOrWhiteSpace(acc.Tag) ? "GR-Test-STP" : acc.Tag,
                    status: acc.Connected ? "ONLINE" : "OFFLINE",
                    initialCapital: strategyCapital,
                    roundTrips: roundTrips,
                    openPositions: stratPos,
                    nowUtc: nowUtc,
                    authoritativeBalance: authBal,
                    authoritativeEquity: authEq,
                    capitalFlows: wholeAccount ? laterFlows : null);

                next[strategyId] = new CachedBundle(
                    Summary: _drawdowns.Apply(analysis.Summary),
                    Analysis: analysis,
                    Deals: stratDeals,
                    RoundTrips: roundTrips,
                    OpenPositions: stratPos);
            }
        }

        _bundles = next;
    }

    private IReadOnlyList<OhlcBarDto> ResolveRealBars(string symbol, string normTf)
    {
        var raw = _latestRaw;
        if (raw is null) return Array.Empty<OhlcBarDto>();

        var preferredMaps = normTf switch
        {
            "M1" or "M5" => new[] { raw.BarsM5BySymbol, raw.BarsM15BySymbol, raw.BarsH1BySymbol },
            "H1" or "H4" or "D1" => new[] { raw.BarsH1BySymbol, raw.BarsM15BySymbol, raw.BarsM5BySymbol },
            _ => new[] { raw.BarsM15BySymbol, raw.BarsM5BySymbol, raw.BarsH1BySymbol }
        };

        foreach (var map in preferredMaps)
        {
            if (map is null || map.Count == 0) continue;

            if (TryFindBarsInMap(map, symbol, out var list) && list.Count > 0)
            {
                var offset = ServerUtcOffsetSeconds ?? 0;   // B5: bar times are broker server time
                return list.Select(b => new OhlcBarDto(b.Time - offset, b.Open, b.High, b.Low, b.Close, b.Volume)).ToList();
            }
        }

        return Array.Empty<OhlcBarDto>();
    }

    private static bool TryFindBarsInMap(
        Dictionary<string, List<RawOhlcBar>> map,
        string symbol,
        out List<RawOhlcBar> bars)
    {
        foreach (var (key, value) in map)
        {
            if (string.Equals(key, symbol, StringComparison.OrdinalIgnoreCase))
            {
                bars = value;
                return true;
            }
        }

        foreach (var (key, value) in map)
        {
            if (SymbolsMatch(key, symbol))
            {
                bars = value;
                return true;
            }
        }

        bars = [];
        return false;
    }

    private static bool SymbolsMatch(string a, string b)
    {
        if (string.Equals(a, b, StringComparison.OrdinalIgnoreCase)) return true;
        var ca = CleanSymbol(a);
        var cb = CleanSymbol(b);
        return ca.Length >= 4 && cb.Length >= 4
               && (ca.StartsWith(cb, StringComparison.OrdinalIgnoreCase)
                   || cb.StartsWith(ca, StringComparison.OrdinalIgnoreCase));
    }

    private static string CleanSymbol(string s)
    {
        if (string.IsNullOrWhiteSpace(s)) return string.Empty;
        var dot = s.IndexOf('.');
        return (dot > 0 ? s[..dot] : s).Trim();
    }

    // ================= JSON SCHEMA MODELS =================
    private sealed class RealMt5SnapshotFile
    {
        public string? UpdatedAtUtc { get; set; }
        public string? Server { get; set; }
        public int? ServerUtcOffsetSec { get; set; }
        public List<RealMt5AccountPayload>? Accounts { get; set; }
        public Dictionary<string, List<RawOhlcBar>>? BarsM5BySymbol { get; set; }
        public Dictionary<string, List<RawOhlcBar>>? BarsM15BySymbol { get; set; }
        public Dictionary<string, List<RawOhlcBar>>? BarsH1BySymbol { get; set; }
    }

    private sealed class RealMt5AccountPayload
    {
        public ulong Login { get; set; }
        public string? Name { get; set; }
        public string? AccountHolder { get; set; }
        public string? Server { get; set; }
        public string? Group { get; set; }
        public string? Currency { get; set; }
        public string? TradeMode { get; set; }
        public int Leverage { get; set; }
        public string? Timeframe { get; set; }
        public string? Tag { get; set; }
        public string? PrimarySymbol { get; set; }
        public bool Connected { get; set; }
        public double Balance { get; set; }
        public double Equity { get; set; }
        public double FloatingPnl { get; set; }
        public double Margin { get; set; }
        public double MarginFree { get; set; }
        public double MarginLevel { get; set; }
        public string? Error { get; set; }
        public List<RawDeal>? Deals { get; set; }
        public List<RawPosition>? Positions { get; set; }
    }

    private sealed class RawDeal
    {
        public ulong Ticket { get; set; }
        public ulong OrderTicket { get; set; }
        public ulong PositionId { get; set; }
        public ulong Login { get; set; }
        public ulong MagicNumber { get; set; }
        public string? Symbol { get; set; }
        public string? Side { get; set; }
        public string? EntryType { get; set; }
        public double Lots { get; set; }
        public double Price { get; set; }
        public double StopLoss { get; set; }
        public double TakeProfit { get; set; }
        public double Profit { get; set; }
        public double Commission { get; set; }
        public double Swap { get; set; }
        public double Fee { get; set; }
        public double NetProfit { get; set; }
        public long TimeUnix { get; set; }
        public string? Reason { get; set; }
        public string? Comment { get; set; }
    }

    private sealed class RawPosition
    {
        public ulong PositionId { get; set; }
        public ulong Login { get; set; }
        public ulong MagicNumber { get; set; }
        public string? Symbol { get; set; }
        public string? Side { get; set; }
        public double Lots { get; set; }
        public double PriceOpen { get; set; }
        public double PriceCurrent { get; set; }
        public double StopLoss { get; set; }
        public double TakeProfit { get; set; }
        public double FloatingProfit { get; set; }
        public double Swap { get; set; }
        public long OpenTimeUnix { get; set; }
        public string? Comment { get; set; }
    }

    private sealed class RawOhlcBar
    {
        public long Time { get; set; }
        public double Open { get; set; }
        public double High { get; set; }
        public double Low { get; set; }
        public double Close { get; set; }
        public double Volume { get; set; }
    }
}
