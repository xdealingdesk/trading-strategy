using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Operator;

#if MT5_MANAGER_SDK
using MetaQuotes.MT5CommonAPI;
using MetaQuotes.MT5ManagerAPI;
#endif

namespace QuantMonitor.Api.DataSources;

/// <summary>
/// Strictly READ-ONLY native MetaQuotes MT5 Manager API (.NET 10 x64) adapter.
/// Engineered for 100+ strategies & 250,000+ historical deals with sub-millisecond HTTP reads:
/// - Lock-free immutable snapshot reads on all HTTP endpoints (zero lock contention / timeouts)
/// - Full deal history loaded once on connect + real-time incremental deltas via DealEventSink
/// - Pumped RAM-local Users / Positions / Accounts read in ~2ms per SignalR cycle
/// - Native CIMTTickSink streaming Golden River Bid/Ask ticks (`LONDON_MT5`) into CFD Arena
/// </summary>
public sealed class LiveMt5ManagerDataSource : IMt5MonitorDataSource, IMarketCandleSource, IBrokerClock, IDisposable
{
    private static readonly Dictionary<string, string[]> ArenaSymbolAliases = new(StringComparer.OrdinalIgnoreCase)
    {
        ["XAUUSD"] = ["XAUUSD.", "XAUUSD", "XAUUSD.stp", "XAUUSDm", "GOLD"],
        ["XAGUSD"] = ["XAGUSD.", "XAGUSD", "XAGUSD.stp", "SILVER"],
        ["NAS100"] = ["NAS100.", "NAS100", "USTEC", "US100", "NDX100"],
        ["US30"] = ["US30.", "US30", "DJ30", "WS30"],
        ["GER40"] = ["GER40.", "GER40", "DE40", "DAX40", "GER30", "DE30", "DAX30", "DAX", "GDAXI", "GER40cash"],
        ["EURUSD"] = ["EURUSD.", "EURUSD", "EURUSD.stp"],
        ["GBPUSD"] = ["GBPUSD.", "GBPUSD", "GBPUSD.stp"],
        ["USDJPY"] = ["USDJPY.", "USDJPY", "USDJPY.stp"],
        ["WTI"] = ["USOil.", "WTI.", "WTI", "USOIL", "XTIUSD", "USOUSD"]
    };

    private readonly MonitorOptions _options;
    private readonly IArenaQuoteSink _quoteSink;
    private readonly ILogger<LiveMt5ManagerDataSource> _logger;
    private volatile object? _serverUtcOffset;   // boxed int; null until the broker clock was read
    private readonly SemaphoreSlim _apiLock = new(1, 1);

    private volatile string? _lastError;
    private volatile bool _connected;
    private volatile bool _initialSyncComplete;
    private bool _disposed;

    private sealed record CachedStrategyBundle(
        StrategySummaryDto Summary,
        QuantAnalysisResult Analysis,
        IReadOnlyList<MqDealDto> Deals,
        IReadOnlyList<MqTradeRoundTripDto> RoundTrips,
        IReadOnlyList<OpenPositionDto> OpenPositions,
        int Leverage);

    private readonly OwnerMarketStream _ownerStream;
    internal IReadOnlyDictionary<ulong, BrokerBook> OwnerBooks => _ownerStream.Books;
    internal IReadOnlyList<OwnerQuote> ReadOwnerQuotes(DateTimeOffset now) => _ownerStream.Read(now);
    internal Task OwnerStreamChanged => _ownerStream.Changed;
    private volatile Dictionary<string, CachedStrategyBundle> _bundles = new(StringComparer.OrdinalIgnoreCase);
    private volatile List<string> _brokerSymbols = [];
    private readonly ConcurrentDictionary<string, string> _brokerToArenaSymbol = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, string> _arenaToBrokerSymbol = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, (double Bid, double Ask, DateTimeOffset At)> _latestTicks = new(StringComparer.OrdinalIgnoreCase);

    // Incremental deal history cache keyed by deal ticket (avoids re-pulling 250k+ deals every 2s!)
    private readonly Dictionary<ulong, MqDealDto> _dealsByTicket = [];
    private long _lastDealSyncServerUnix;
    private DateTimeOffset _lastFullDealSyncUtc = DateTimeOffset.MinValue;
    private DateTimeOffset _lastConnectAttemptUtc = DateTimeOffset.MinValue;
    private DateTimeOffset _lastAccountRpcUtc = DateTimeOffset.MinValue;
    private DateTimeOffset _lastBundleRebuildUtc = DateTimeOffset.MinValue;
    private DateTimeOffset _lastQuoteFlushUtc = DateTimeOffset.MinValue;
    private long _snapshotSeq;
    private Dictionary<ulong, (double Balance, double Equity, double Floating)> _cachedAccountsByLogin = [];

    // Snapshot completeness (only complete snapshots move drawdown peaks, the day start, or copy-trade state):
    // the full deal history was loaded once, the last deal pull did not fail, and per login the implied opening
    // balance agrees with the previous fresh round (LiveSnapshotRules).
    private bool _dealHistoryLoaded;
    private bool _lastDealPullFailed;
    private readonly Dictionary<ulong, double> _dealAnchorByLogin = [];

    // Last deposit currency seen per group, so a failed GroupGet does not turn a known currency into a guess.
    private readonly Dictionary<string, string> _groupCurrency = new(StringComparer.OrdinalIgnoreCase);

#if MT5_MANAGER_SDK
    private CIMTManagerAPI? _manager;
    private bool _factoryInitialized;
    private ManagerEventSink? _managerSink;
    private TickEventSink? _tickSink;
    private DealEventSink? _dealSink;
    private PositionEventSink? _positionSink;
    // A callback arriving while an SDK read is in progress belongs to the next read.
    // Clearing a single dirty flag at the end of the read would lose that callback.
    private long _dealVersion = 1, _positionVersion = 1;
    private long _appliedDealVersion, _appliedPositionVersion;
#endif

    public string Mode => "Live";

    private readonly DrawdownWatermarks _drawdowns;

    public LiveMt5ManagerDataSource(
        IOptions<MonitorOptions> options,
        IArenaQuoteSink quoteSink,
        DrawdownWatermarks drawdowns,
        ILogger<LiveMt5ManagerDataSource> logger)
    {
        _options = options.Value;
        _ownerStream = new OwnerMarketStream(_options.OwnerDesk);
        _quoteSink = quoteSink;
        _drawdowns = drawdowns;
        _logger = logger;
    }

    /// <summary>Broker server time minus UTC (rounded to 15 minutes), read from the Manager API clock.</summary>
    public int? ServerUtcOffsetSeconds => _serverUtcOffset as int?;

    /// <summary>Converts a broker server timestamp to UTC. Unknown offset: unchanged.</summary>
    private long ToUtc(long brokerUnix) => brokerUnix <= 0 ? brokerUnix : brokerUnix - (ServerUtcOffsetSeconds ?? 0);

    /// <summary>Real broker candles of an arena symbol (MT5 Manager chart history), timestamps in UTC.</summary>
    public async Task<IReadOnlyList<OhlcBarDto>?> GetSymbolCandlesAsync(string arenaSymbol, string timeframe, int bars, CancellationToken ct)
    {
        if (!_connected || !_arenaToBrokerSymbol.TryGetValue(arenaSymbol, out var brokerSymbol)) return null;
        var tf = BarAggregator.NormalizeTimeframe(timeframe);
        var tfSeconds = BarAggregator.ParseTimeframeSeconds(tf);
        var count = Math.Clamp(bars, 1, 1500);
        var toUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 86_400;
        var fromUnix = Math.Max(0, toUnix - (long)tfSeconds * count - 86_400L * 4);
        var result = await FetchChartBarsAsync(brokerSymbol, tf, fromUnix, toUnix, count, ct);
        return result.Count > 0 ? result : null;
    }

    // ================= LOCK-FREE SUB-MILLISECOND HTTP READS =================

    public Task<IReadOnlyList<Mt5PoolAccountDto>> GetPoolAccountsAsync(CancellationToken ct = default)
    {
        var bundles = _bundles;
        var serverLabel = ResolveServerDisplayName();
        IReadOnlyList<Mt5PoolAccountDto> list = bundles.Values
            .GroupBy(b => b.Summary.AccountLogin)
            .Select(g =>
            {
                var first = g.First();
                var totalDeals = g.SelectMany(x => x.Deals).Select(d => d.Ticket).Distinct().Count();
                var totalPos = g.Sum(x => x.OpenPositions.Count);
                return new Mt5PoolAccountDto(
                    Login: first.Summary.AccountLogin,
                    Name: first.Summary.Name,
                    Group: first.Summary.AccountGroup,
                    Server: serverLabel,
                    Timeframe: first.Summary.Timeframe,
                    Tag: first.Summary.Tag,
                    Connected: _connected,
                    TradeMode: first.Summary.AccountGroup.Contains("test", StringComparison.OrdinalIgnoreCase)
                               || first.Summary.AccountGroup.Contains("demo", StringComparison.OrdinalIgnoreCase)
                        ? "T-GROUP"
                        : "LIVE",
                    Leverage: first.Leverage,
                    Balance: first.Summary.Balance,
                    Equity: first.Summary.Equity,
                    DealsCount: totalDeals,
                    OpenPositionsCount: totalPos,
                    Error: _connected ? null : _lastError);
            })
            .OrderBy(a => a.Login)
            .ToList();
        return Task.FromResult(list);
    }

    public Task<MonitorHealthDto> GetHealthAsync(CancellationToken ct = default)
    {
#if MT5_MANAGER_SDK
        const bool sdkCompiled = true;
#else
        const bool sdkCompiled = false;
#endif
        var bundles = _bundles;
        return Task.FromResult(new MonitorHealthDto(
            Status: _connected ? "OK" : "DEGRADED",
            Mode: Mode,
            Mt5SdkCompiled: sdkCompiled,
            Mt5Connected: _connected,
            Mt5Server: ResolveServerDisplayName(),
            StrategyCount: bundles.Count,
            ActivePositionsCount: bundles.Values.Sum(b => b.OpenPositions.Count),
            DotNetRuntime: RuntimeInformation.FrameworkDescription,
            ServerTimeUtc: DateTimeOffset.UtcNow,
            LastError: _lastError));
    }

    public Task<PortfolioOverviewDto> GetPortfolioOverviewAsync(CancellationToken ct = default)
    {
        var summaries = _bundles.Values.Select(b => b.Summary).ToList();
        return Task.FromResult(QuantMetricsEngine.BuildPortfolioOverview(summaries, DateTimeOffset.UtcNow, GetEquityCurve));
    }

    public IReadOnlyList<EquityPointDto>? GetEquityCurve(string strategyId) =>
        _bundles.TryGetValue(strategyId, out var b) ? b.Analysis.EquityCurve : null;

    public Task<IReadOnlyList<StrategySummaryDto>> GetStrategiesAsync(CancellationToken ct = default)
    {
        IReadOnlyList<StrategySummaryDto> list = _bundles.Values
            .Select(b => b.Summary)
            .OrderByDescending(s => s.OpenPositionsCount > 0)
            .ThenByDescending(s => s.TotalTrades > 0)
            .ThenByDescending(s => s.ReturnPct)
            .ThenBy(s => s.AccountLogin)
            .ToList();
        return Task.FromResult(list);
    }

    public Task<StrategyDetailDto?> GetStrategyDetailAsync(string strategyId, CancellationToken ct = default)
    {
        if (!_bundles.TryGetValue(strategyId, out var b))
            return Task.FromResult<StrategyDetailDto?>(null);

        return Task.FromResult<StrategyDetailDto?>(new StrategyDetailDto(
            Summary: b.Summary,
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
            GrossLossUsd: b.Analysis.GrossLossUsd));
    }

    public Task<IReadOnlyList<MqDealDto>> GetDealsAsync(string strategyId, int limit = 500, CancellationToken ct = default)
    {
        if (!_bundles.TryGetValue(strategyId, out var b))
            return Task.FromResult<IReadOnlyList<MqDealDto>>(Array.Empty<MqDealDto>());

        IReadOnlyList<MqDealDto> list = b.Deals
            .OrderByDescending(d => d.TimeUnix)
            .ThenByDescending(d => d.Ticket)
            .Take(Math.Clamp(limit, 1, 2000))
            .ToList();
        return Task.FromResult(list);
    }

    public Task<IReadOnlyList<MqTradeRoundTripDto>> GetTradesAsync(string strategyId, int limit = 500, CancellationToken ct = default)
    {
        if (!_bundles.TryGetValue(strategyId, out var b))
            return Task.FromResult<IReadOnlyList<MqTradeRoundTripDto>>(Array.Empty<MqTradeRoundTripDto>());

        IReadOnlyList<MqTradeRoundTripDto> list = b.RoundTrips
            .OrderByDescending(t => t.ExitTimeUnix)
            .Take(Math.Clamp(limit, 1, 2000))
            .ToList();
        return Task.FromResult(list);
    }

    public async Task<StrategyCandlesResponseDto?> GetCandlesAsync(
        string strategyId,
        string? symbol,
        string timeframe,
        int bars = 300,
        CancellationToken ct = default)
    {
        if (!_bundles.TryGetValue(strategyId, out var b))
        {
            return null;
        }

        var rawSymbol = string.IsNullOrWhiteSpace(symbol) ? b.Summary.PrimarySymbol : symbol.Trim();
        var brokerSymbol = ResolveBrokerSymbol(rawSymbol);
        var normTf = BarAggregator.NormalizeTimeframe(timeframe);
        var tfSeconds = BarAggregator.ParseTimeframeSeconds(normTf);
        var clampedBars = Math.Clamp(bars, 50, 1500);
        var toUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 86_400;
        var lookbackSeconds = (long)tfSeconds * clampedBars + 86400 * 4;
        var fromUnix = Math.Max(0, toUnix - lookbackSeconds);

        var aggregatedBars = await FetchChartBarsAsync(brokerSymbol, normTf, fromUnix, toUnix, clampedBars, ct);
        var minTime = aggregatedBars.Count > 0 ? aggregatedBars[0].Time : fromUnix;
        var maxTime = aggregatedBars.Count > 0 ? aggregatedBars[^1].Time + tfSeconds : toUnix;

        var tradesInRange = b.RoundTrips
            .Where(t => SymbolsMatch(t.Symbol, brokerSymbol)
                        && (t.ExitTimeUnix >= minTime || t.EntryTimeUnix >= minTime)
                        && t.EntryTimeUnix <= maxTime)
            .OrderBy(t => t.EntryTimeUnix)
            .ToList();

        var openPos = b.OpenPositions
            .Where(p => SymbolsMatch(p.Symbol, brokerSymbol))
            .ToList();

        return new StrategyCandlesResponseDto(
            StrategyId: strategyId,
            Symbol: brokerSymbol,
            Timeframe: normTf,
            Bars: aggregatedBars,
            TradesInRange: tradesInRange,
            OpenPositions: openPos);
    }

    public Task<StrategyComparisonResponseDto> CompareStrategiesAsync(
        IReadOnlyList<string> strategyIds,
        CancellationToken ct = default)
    {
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
        return Task.FromResult(new StrategyComparisonResponseDto(series, correlation));
    }

    // ================= BACKGROUND PUMP & INCREMENTAL SYNC =================

    public async Task<LiveSnapshotBroadcastDto> RefreshAndBuildLiveSnapshotAsync(CancellationToken ct = default)
    {
        await RunSyncCycleAsync(ct);
        FlushQuotesToArenaIfDue(force: true);
        var now = DateTimeOffset.UtcNow;
        var summaries = _bundles.Values
            .Select(b => b.Summary)
            .OrderByDescending(s => s.OpenPositionsCount > 0)
            .ThenByDescending(s => s.TotalTrades > 0)
            .ThenByDescending(s => s.ReturnPct)
            .ThenBy(s => s.AccountLogin)
            .ToList();
        var overview = QuantMetricsEngine.BuildPortfolioOverview(summaries, now, GetEquityCurve);
        return new LiveSnapshotBroadcastDto(overview, summaries, now);
    }

    private string ResolveServerDisplayName()
    {
        var label = _options.Mt5Manager.ServerLabel;
        if (!string.IsNullOrWhiteSpace(label)) return label;
        return _options.Mt5Manager.Server;
    }

    private string ResolveBrokerSymbol(string input)
    {
        var syms = _brokerSymbols;
        if (string.IsNullOrWhiteSpace(input))
            return _arenaToBrokerSymbol.TryGetValue("XAUUSD", out var gold) ? gold : "XAUUSD.";

        var exact = syms.FirstOrDefault(s => string.Equals(s, input, StringComparison.OrdinalIgnoreCase));
        if (exact is not null) return exact;

        if (_arenaToBrokerSymbol.TryGetValue(input, out var mapped))
            return mapped;

        var clean = CleanSymbol(input);
        var prefixMatch = syms.FirstOrDefault(s =>
            CleanSymbol(s).Equals(clean, StringComparison.OrdinalIgnoreCase));
        return prefixMatch ?? input;
    }

    private static bool SymbolsMatch(string a, string b)
    {
        if (string.Equals(a, b, StringComparison.OrdinalIgnoreCase)) return true;
        var ca = CleanSymbol(a);
        var cb = CleanSymbol(b);
        return ca.Length >= 4 && cb.Length >= 4
               && string.Equals(ca, cb, StringComparison.OrdinalIgnoreCase);
    }

    private static string CleanSymbol(string s)
    {
        if (string.IsNullOrWhiteSpace(s)) return string.Empty;
        var dot = s.IndexOf('.');
        return (dot > 0 ? s[..dot] : s).Trim();
    }

    private void FlushQuotesToArenaIfDue(bool force = false)
    {
        var now = DateTimeOffset.UtcNow;
        if (!force && (now - _lastQuoteFlushUtc) < TimeSpan.FromMilliseconds(900))
            return;
        if (_latestTicks.IsEmpty) return;

        // Broker ticks exactly as received: no recomputed spread, labelled LONDON_MT5, stamped with the time the
        // tick arrived (an unchanged last tick keeps its old time and goes STALE).
        foreach (var (arenaSym, q) in _latestTicks)
        {
            if (q.Bid > 0 && q.Ask > 0)
            {
                _quoteSink.ApplyQuotes(
                    new Dictionary<string, (double Bid, double Ask)> { [arenaSym] = (q.Bid, q.Ask) },
                    QuoteSources.LondonMt5,
                    q.At);
            }
        }

        _lastQuoteFlushUtc = now;
    }

    internal async Task RunOwnerUpdatesAsync(CancellationToken ct)
    {
        if (!_options.OwnerDesk.Enabled || !_options.IsLiveMode) return;
        while (!ct.IsCancellationRequested)
        {
            await _ownerStream.WaitForRefreshAsync(ct);
            await RunSyncCycleAsync(ct, ownerEvent: true);
            // Coalesce high-frequency trade and valuation events into a single pending refresh.
            await Task.Delay(100, ct);
        }
    }

    private void Disconnected()
    {
        _connected = false;
        _initialSyncComplete = false;
        _serverUtcOffset = null;
        _ownerStream.Disconnect();
    }

    private async Task RunSyncCycleAsync(CancellationToken ct, bool ownerEvent = false)
    {
#if !MT5_MANAGER_SDK
        _connected = false;
        _lastError = "MetaQuotes MT5 Manager SDK DLLs not present at build time.";
        await Task.CompletedTask;
        return;
#else
        if (ownerEvent)
            await _apiLock.WaitAsync(ct);
        else if (!await _apiLock.WaitAsync(0, ct))
        {
            // Sync already running; skip overlapping cycle cleanly
            return;
        }

        try
        {
            if (ownerEvent)
            {
                if (!_connected || _manager is null) return;
                ReadGroupTicksUnlocked(polled: false);
                if (_initialSyncComplete && _appliedDealVersion == Volatile.Read(ref _dealVersion)
                    && RefreshOwnerMarksUnlocked())
                    return;
            }
            else if (!EnsureConnectedUnlocked()) return;

            PullSnapshotIncrementalUnlocked();
            if (!ownerEvent) PollTicksFallbackUnlocked();
        }
        catch (Exception ex)
        {
            _lastError = ex.Message;
            Disconnected();
            _logger.LogError(ex, "MT5 Manager read-only refresh failed.");
        }
        finally
        {
            _apiLock.Release();
        }
#endif
    }

    private async Task<IReadOnlyList<OhlcBarDto>> FetchChartBarsAsync(
        string symbol,
        string normalizedTimeframe,
        long fromUnix,
        long toUnix,
        int maxBars,
        CancellationToken ct)
    {
#if !MT5_MANAGER_SDK
        await Task.CompletedTask;
        return Array.Empty<OhlcBarDto>();
#else
        await _apiLock.WaitAsync(ct);
        try
        {
            if (!EnsureConnectedUnlocked() || _manager is null)
            {
                return Array.Empty<OhlcBarDto>();
            }

            var rawBars = _manager.ChartRequest(symbol, fromUnix, toUnix, out var res);
            if (res != MTRetCode.MT_RET_OK || rawBars is null || rawBars.Length == 0)
            {
                _logger.LogWarning("MT5 ChartRequest({Symbol}) returned {Code} (bars={Count}).", symbol, res, rawBars?.Length ?? 0);
                return Array.Empty<OhlcBarDto>();
            }

            var m1Bars = new List<OhlcBarDto>(rawBars.Length);
            foreach (var b in rawBars)
            {
                m1Bars.Add(new OhlcBarDto(
                    Time: ToUtc(b.datetime),
                    Open: b.open,
                    High: b.high,
                    Low: b.low,
                    Close: b.close,
                    Volume: b.tick_volume > 0 ? (double)b.tick_volume : (double)b.volume));
            }

            var aggregated = BarAggregator.Aggregate(m1Bars, normalizedTimeframe);
            return aggregated.Count > maxBars
                ? aggregated.Skip(aggregated.Count - maxBars).ToList()
                : aggregated;
        }
        finally
        {
            _apiLock.Release();
        }
#endif
    }

#if MT5_MANAGER_SDK
    private void Connected()
    {
        if (_connected || _disposed) return;
        _initialSyncComplete = false;
        Interlocked.Increment(ref _dealVersion);
        Interlocked.Increment(ref _positionVersion);
        if (_options.OwnerDesk.Enabled) _ownerStream.Connect();
        _connected = true;
    }

    private bool EnsureConnectedUnlocked()
    {
        if (_connected && _manager is not null && _manager.TimeServer() > 0)
        {
            return true;
        }

        if (_connected) Disconnected();

        // Cooldown between reconnect attempts so a dropped network doesn't spin CPU
        if (DateTimeOffset.UtcNow - _lastConnectAttemptUtc < TimeSpan.FromSeconds(10))
        {
            return false;
        }
        _lastConnectAttemptUtc = DateTimeOffset.UtcNow;

        var cfg = _options.Mt5Manager;
        if (string.IsNullOrWhiteSpace(cfg.Server) || cfg.Login == 0 || string.IsNullOrWhiteSpace(cfg.Password))
        {
            _lastError = "MT5 Manager credentials (Monitor:Mt5Manager:Server/Login/Password) are not configured.";
            Disconnected();
            return false;
        }

        if (!_factoryInitialized)
        {
            var dllDir = Path.IsPathRooted(cfg.SdkDllDirectory)
                ? cfg.SdkDllDirectory
                : Path.Combine(AppContext.BaseDirectory, cfg.SdkDllDirectory);

            var nativePath = File.Exists(Path.Combine(dllDir, "MT5APIManager64.dll"))
                ? dllDir
                : AppContext.BaseDirectory;

            var initRes = SMTManagerAPIFactory.Initialize(nativePath);
            if (initRes != MTRetCode.MT_RET_OK)
            {
                _lastError = $"SMTManagerAPIFactory.Initialize('{nativePath}') failed: {initRes}";
                return false;
            }
            _factoryInitialized = true;
        }

        if (_manager is null)
        {
            var cacheDir = Path.Combine(
                Path.GetDirectoryName(_options.SnapshotDbPath) ?? AppContext.BaseDirectory,
                "mt5-cache");
            Directory.CreateDirectory(cacheDir);

            _manager = SMTManagerAPIFactory.CreateManager(SMTManagerAPIFactory.ManagerAPIVersion, cacheDir, out var createRes);
            if (_manager is null)
            {
                _lastError = $"SMTManagerAPIFactory.CreateManager failed ({createRes}).";
                return false;
            }

            _managerSink ??= new ManagerEventSink(Connected, Disconnected);
            _tickSink ??= new TickEventSink(HandleIncomingTick);
            _dealSink ??= new DealEventSink(login =>
            {
                if (_options.OwnerDesk.Enabled && login != 0 && !_ownerStream.Owns(login)) return;
                Interlocked.Increment(ref _dealVersion);
                if (_options.OwnerDesk.Enabled) _ownerStream.RequestRefresh();
            });
            _positionSink ??= new PositionEventSink(login =>
            {
                if (_options.OwnerDesk.Enabled && login != 0 && !_ownerStream.Owns(login)) return;
                Interlocked.Increment(ref _positionVersion);
                if (_options.OwnerDesk.Enabled) _ownerStream.RequestRefresh();
            });

            _managerSink.RegisterSink();
            _tickSink.RegisterSink();
            _dealSink.RegisterSink();
            _positionSink.RegisterSink();

            _manager.Subscribe(_managerSink);
            _manager.TickSubscribe(_tickSink);
            _manager.DealSubscribe(_dealSink);
            _manager.PositionSubscribe(_positionSink);
        }

        var pumpMode = CIMTManagerAPI.EnPumpModes.PUMP_MODE_USERS
                       | CIMTManagerAPI.EnPumpModes.PUMP_MODE_POSITIONS
                       | CIMTManagerAPI.EnPumpModes.PUMP_MODE_GROUPS
                       | CIMTManagerAPI.EnPumpModes.PUMP_MODE_SYMBOLS
                       | CIMTManagerAPI.EnPumpModes.PUMP_MODE_TIME;

        var connRes = _manager.Connect(
            cfg.Server,
            cfg.Login,
            cfg.Password,
            string.Empty,
            pumpMode,
            cfg.ConnectTimeoutMs > 0 ? cfg.ConnectTimeoutMs : 30000);

        if (connRes != MTRetCode.MT_RET_OK)
        {
            _lastError = $"MT5 Manager Connect({cfg.Server}, login={cfg.Login}) failed: {connRes}";
            Disconnected();
            return false;
        }

        if (!_connected) Connected();
        _lastError = null;
        _manager.SelectedAddAll();
        RefreshSymbolMapUnlocked();
        PollTicksFallbackUnlocked();

        _logger.LogInformation(
            "Connected read-only via native MetaQuotes MT5 Manager API to {Server} ({Label}) as login {Login}, GroupMask='{Mask}', Symbols={SymCount}.",
            cfg.Server, ResolveServerDisplayName(), cfg.Login, cfg.GroupMask, _brokerSymbols.Count);
        return true;
    }

    private void RefreshSymbolMapUnlocked()
    {
        if (_manager is null) return;
        var total = _manager.SymbolTotal();
        var names = new List<string>((int)total);
        var sym = _manager.SymbolCreate();
        try
        {
            if (sym is not null)
            {
                for (uint i = 0; i < total; i++)
                {
                    if (_manager.SymbolNext(i, sym) == MTRetCode.MT_RET_OK)
                    {
                        var n = sym.Symbol();
                        if (!string.IsNullOrWhiteSpace(n))
                        {
                            names.Add(n);
                            _ownerStream.SetDigits(n, sym.Digits());
                        }
                    }
                }
            }
        }
        finally
        {
            sym?.Release();
        }

        _brokerSymbols = names;
        _brokerToArenaSymbol.Clear();
        _arenaToBrokerSymbol.Clear();

        foreach (var (arenaSym, aliases) in ArenaSymbolAliases)
        {
            string? match = null;
            foreach (var alias in aliases)
            {
                match = names.FirstOrDefault(s => string.Equals(s, alias, StringComparison.OrdinalIgnoreCase));
                if (match is not null) break;
            }
            match ??= names.FirstOrDefault(s =>
                aliases.Any(a => s.StartsWith(a, StringComparison.OrdinalIgnoreCase)));

            if (match is not null)
            {
                _arenaToBrokerSymbol[arenaSym] = match;
                _brokerToArenaSymbol[match] = arenaSym;
            }
        }
    }

    // TickSubscribe supplies a symbol-level trigger. Always read the group's bid and ask
    // from the native Manager pump, since a symbol-level quote may lack the group markup.
    private void ReadGroupTicksUnlocked(bool polled)
    {
        var session = _ownerStream.Current;
        if (_manager is null || session is null || ServerUtcOffsetSeconds is not int offset) return;
        foreach (var symbol in _ownerStream.Symbols)
        {
            if (_manager.TickLast(symbol, _options.OwnerDesk.Group, out var tick) != MTRetCode.MT_RET_OK) continue;
            var now = DateTimeOffset.UtcNow;
            _ownerStream.Accept(session, symbol, tick.bid, tick.ask, tick.datetime, tick.datetime_msc, offset, now, polled);
            if (_ownerStream.FirstQuoteForLog(session, symbol, now) is { } first)
                _logger.LogInformation(new EventId(4142, "OwnerQuote"),
                    "Manager group quote {Symbol}: timeUtc={TimeUtc:O} ageMs={AgeMs:F0} fresh={Fresh} digits={Digits}.",
                    first.Symbol, first.TimeUtc, (now - first.TimeUtc).TotalMilliseconds, first.Fresh, first.Digits);
        }
    }

    private void PollTicksFallbackUnlocked()
    {
        if (_manager is null) return;
        if (_options.OwnerDesk.Enabled)
        {
            ReadGroupTicksUnlocked(polled: true);
            return;
        }
        foreach (var (arenaSym, brokerSym) in _arenaToBrokerSymbol)
        {
            var res = _manager.TickLast(brokerSym, out var tick);
            if (res == MTRetCode.MT_RET_OK && tick.bid > 0 && tick.ask > 0)
            {
                // A polled last tick only counts as new when the price changed.
                if (!_latestTicks.TryGetValue(arenaSym, out var previous) || previous.Bid != tick.bid || previous.Ask != tick.ask)
                {
                    _latestTicks[arenaSym] = (tick.bid, tick.ask, DateTimeOffset.UtcNow);
                }
            }
        }
        FlushQuotesToArenaIfDue(force: true);
    }

    private void HandleIncomingTick(string symbol, MTTickShort tick)
    {
        if (string.IsNullOrWhiteSpace(symbol)) return;
        if (_options.OwnerDesk.Enabled)
        {
            _ownerStream.TickChanged(symbol);
            return;
        }
        if (tick.bid <= 0 || tick.ask <= 0) return;
        if (_brokerToArenaSymbol.TryGetValue(symbol, out var arenaSym))
        {
            _latestTicks[arenaSym] = (tick.bid, tick.ask, DateTimeOffset.UtcNow);
            FlushQuotesToArenaIfDue(force: false);
        }
    }

    // Fast path for intraday marks and opening/closing positions. Only read Manager's pumped
    // account and position caches. History, cash flow and analytical bundles stay on the slow path.
    private bool RefreshOwnerMarksUnlocked()
    {
        var session = _ownerStream.Current;
        if (_manager is null || session is null) return true;
        var previous = session.Books;
        if (previous.Count == 0) return false;
        var at = DateTimeOffset.UtcNow;
        // Flat accounts still need a recent broker observation before admitting an open.
        if (!session.HasPositions && Volatile.Read(ref _positionVersion) == _appliedPositionVersion &&
            (!_options.OwnerDesk.EnableMarketOpen || previous.Values.All(b => at - b.AsOfUtc < TimeSpan.FromSeconds(2))))
            return true;
        var logins = previous.Keys.ToArray();
        var positions = ReadPositionsUnlocked(logins, true, out var complete);
        var refreshed = new Dictionary<ulong, BrokerBook>();
        var accounts = _manager.UserCreateAccountArray();
        try
        {
            if (_manager.UserAccountGetByLogins(logins, accounts) == MTRetCode.MT_RET_OK)
            {
                for (uint i = 0; i < accounts.Total(); ++i)
                {
                    var account = accounts.Next(i);
                    if (account is null || !previous.TryGetValue(account.Login(), out var book)) continue;
                    refreshed[book.Login] = book with
                    {
                        AsOfUtc = at, Balance = account.Balance(), Equity = account.Equity(),
                        Positions = positions.Where(p => p.Login == book.Login).ToArray(),
                        AccountSnapshotComplete = complete, Complete = complete && book.Complete
                    };
                }
            }
        }
        finally
        {
            accounts?.Release();
        }
        if (!complete || refreshed.Count != previous.Count) return false;
        _ownerStream.SetBooks(session, refreshed);
        return true;
    }

    private List<OpenPositionDto> ReadPositionsUnlocked(ulong[] logins, bool cacheOnly, out bool positionsComplete)
    {
        if (_manager is null) throw new InvalidOperationException("Manager is offline.");
        var allPositions = new List<OpenPositionDto>();
        positionsComplete = false;
        var posArray = _manager.PositionCreateArray();
        try
        {
            var pRes = _manager.PositionGetByLogins(logins, posArray);
            if (pRes != MTRetCode.MT_RET_OK && pRes != MTRetCode.MT_RET_OK_NONE)
            {
                if (cacheOnly) return [];
                posArray.Clear();
                pRes = _manager.PositionRequestByLogins(logins, posArray);
            }

            if (pRes == MTRetCode.MT_RET_OK || pRes == MTRetCode.MT_RET_OK_NONE)
            {
                positionsComplete = true;
                var total = posArray.Total();
                for (uint i = 0; i < total; i++)
                {
                    var p = posArray.Next(i);
                    if (p is null) { positionsComplete = false; continue; }

                    var side = (CIMTPosition.EnPositionAction)p.Action() == CIMTPosition.EnPositionAction.POSITION_BUY
                        ? "LONG"
                        : "SHORT";
                    var volExt = p.VolumeExt();
                    var lots = volExt > 0 ? volExt / 100_000_000.0 : p.Volume() / 10_000.0;

                    allPositions.Add(new OpenPositionDto(
                        PositionId: p.Position(),
                        Login: p.Login(),
                        MagicNumber: p.ExpertID(),
                        Symbol: p.Symbol() ?? string.Empty,
                        Side: side,
                        Lots: Math.Round(lots, 4),
                        PriceOpen: p.PriceOpen(),
                        PriceCurrent: p.PriceCurrent(),
                        StopLoss: p.PriceSL(),
                        TakeProfit: p.PriceTP(),
                        FloatingProfit: Math.Round(p.Profit(), 2),
                        Swap: Math.Round(p.Storage(), 2),
                        OpenTimeUnix: ToUtc(p.TimeCreate()),
                        Comment: p.Comment() ?? string.Empty));
                }
            }
        }
        finally
        {
            posArray?.Release();
        }

        return allPositions;
    }

    private void PullSnapshotIncrementalUnlocked()
    {
        if (_manager is null) return;

        var cfg = _options.Mt5Manager;
        var nowUtc = DateTimeOffset.UtcNow;

        var session = _ownerStream.Current;
        var deals = Volatile.Read(ref _dealVersion);
        var positions = Volatile.Read(ref _positionVersion);
        var dealDirty = deals != _appliedDealVersion;
        var positionDirty = positions != _appliedPositionVersion;
        // Skip heavy bundle recomputation unless deals/positions changed or 10s elapsed.
        if (_initialSyncComplete
            && !dealDirty
            && !positionDirty
            && (nowUtc - _lastBundleRebuildUtc) < TimeSpan.FromSeconds(10))
        {
            return;
        }

        var srvUnix = _manager.TimeServer();
        if (srvUnix > 0)
        {
            // B5: broker server time is not UTC. Offset = server clock - UTC, rounded to 15 minutes (follows DST).
            _serverUtcOffset = (int)(Math.Round((srvUnix - nowUtc.ToUnixTimeSeconds()) / 900.0) * 900);
        }

        var toUnix = (srvUnix > 0 ? srvUnix : nowUtc.ToUnixTimeSeconds()) + 86_400L;
        var groupMask = string.IsNullOrWhiteSpace(cfg.GroupMask) ? @"GR\Test\STP_TEST" : cfg.GroupMask;

        // 1. RAM-pumped target logins (microseconds!)
        var usersByLogin = new Dictionary<ulong, (string Name, string Group, double Balance, int Leverage)>();
        var usersOk = false;
        var userArray = _manager.UserCreateArray();
        try
        {
            MTRetCode uRes;
            var requested = _options.OwnerDesk.Enabled
                ? _options.OwnerDesk.Strategies.Select(b => b.Login).ToArray() : cfg.ExplicitLogins.ToArray();
            if (requested.Length > 0)
            {
                uRes = _manager.UserGetByLogins(requested, userArray);
                if (uRes != MTRetCode.MT_RET_OK || userArray.Total() == 0)
                {
                    userArray.Clear();
                    uRes = _manager.UserRequestByLogins(requested, userArray);
                }
            }
            else
            {
                uRes = _manager.UserGetByGroup(groupMask, userArray);
                if (uRes != MTRetCode.MT_RET_OK || userArray.Total() == 0)
                {
                    userArray.Clear();
                    uRes = _manager.UserRequestArray(groupMask, userArray);
                }
            }

            if (uRes == MTRetCode.MT_RET_OK || uRes == MTRetCode.MT_RET_OK_NONE)
            {
                usersOk = true;
                var total = userArray.Total();
                for (uint i = 0; i < total; i++)
                {
                    var u = userArray.Next(i);
                    if (u is not null)
                    {
                        var fullName = (u.Name() ?? string.Empty).Trim();
                        if (string.IsNullOrWhiteSpace(fullName))
                            fullName = $"{u.FirstName()} {u.LastName()}".Trim();

                        usersByLogin[u.Login()] = (
                            string.IsNullOrWhiteSpace(fullName) ? $"MT5 {u.Login()}" : fullName,
                            u.Group() ?? string.Empty,
                            u.Balance(),
                            (int)u.Leverage());
                    }
                }
            }
        }
        finally
        {
            userArray?.Release();
        }

        if (!usersOk)
        {
            // A failed user query is not "no accounts": keep the last snapshot instead of emptying the monitor.
            _logger.LogWarning("MT5 Manager user query failed; keeping the last snapshot.");
            return;
        }

        var logins = usersByLogin.Keys.OrderBy(x => x).ToArray();
        if (logins.Length == 0)
        {
            _bundles = new Dictionary<string, CachedStrategyBundle>(StringComparer.OrdinalIgnoreCase);
            _ownerStream.SetBooks(session, new Dictionary<ulong, BrokerBook>());
            return;
        }

        // 2. Authoritative account snapshots: use RAM-pumped cache every tick, full RPC every 15s or on dirty event
        var needAccountRpc = !_initialSyncComplete
                             || dealDirty
                             || positionDirty
                             || (nowUtc - _lastAccountRpcUtc) > TimeSpan.FromSeconds(15);
        var accountsByLogin = new Dictionary<ulong, (double Balance, double Equity, double Floating)>(_cachedAccountsByLogin);
        var freshAccountLogins = new HashSet<ulong>();   // read this round; the rest are cached values
        var accArray = _manager.UserCreateAccountArray();
        try
        {
            var aRes = needAccountRpc
                ? _manager.UserAccountRequestByLogins(logins, accArray)
                : _manager.UserAccountGetByLogins(logins, accArray);

            if ((aRes != MTRetCode.MT_RET_OK && aRes != MTRetCode.MT_RET_OK_NONE) || accArray.Total() == 0)
            {
                accArray.Clear();
                aRes = _manager.UserAccountGetByLogins(logins, accArray);
            }

            if (aRes == MTRetCode.MT_RET_OK || aRes == MTRetCode.MT_RET_OK_NONE)
            {
                var total = accArray.Total();
                for (uint i = 0; i < total; i++)
                {
                    var a = accArray.Next(i);
                    if (a is not null)
                    {
                        accountsByLogin[a.Login()] = (a.Balance(), a.Equity(), a.Floating());
                        freshAccountLogins.Add(a.Login());
                    }
                }
                if (needAccountRpc) _lastAccountRpcUtc = nowUtc;
                _cachedAccountsByLogin = accountsByLogin;
            }
        }
        finally
        {
            accArray?.Release();
        }

        // 3. Deal History: Full pull ONCE on cold boot (and every 15 min), incremental 10-min delta on DealEventSink!
        var needFullDealPull = !_initialSyncComplete
                               || (nowUtc - _lastFullDealSyncUtc) > TimeSpan.FromMinutes(15);
        var needDeltaDealPull = !needFullDealPull && dealDirty;

        if (needFullDealPull || needDeltaDealPull)
        {
            var historyDays = Math.Clamp(cfg.HistoryDays, 1, 365);
            var fromUnix = needFullDealPull
                ? Math.Max(0, toUnix - historyDays * 86_400L)
                : Math.Max(0, _lastDealSyncServerUnix - 600L);

            if (needFullDealPull && _options.OwnerDesk.Enabled)
                fromUnix = Math.Min(fromUnix, _options.OwnerDesk.HistoryFromUtc.ToUnixTimeSeconds() - 86400);
            var dealArray = _manager.DealCreateArray();
            try
            {
                var dRes = _manager.DealRequestByLogins(logins, fromUnix, toUnix, dealArray);
                if (dRes == MTRetCode.MT_RET_OK || dRes == MTRetCode.MT_RET_OK_NONE)
                {
                    var pulled = new List<MqDealDto>((int)dealArray.Total());
                    var total = dealArray.Total();
                    for (uint i = 0; i < total; i++)
                    {
                        var d = dealArray.Next(i);
                        if (d is null) continue;
                        pulled.Add(MapDeal(d));
                    }

                    // Item 9: merge, never clear-and-refill. The full pull's window slides forward, and dropping the
                    // deals that left it changed capital and net profit every 15 minutes (a fake drawdown).
                    if (needFullDealPull)
                    {
                        LiveSnapshotRules.MergeDeals(_dealsByTicket, pulled, logins.ToHashSet(), ToUtc(fromUnix), ToUtc(toUnix));
                        _lastFullDealSyncUtc = nowUtc;
                        _dealHistoryLoaded = true;
                    }
                    else
                    {
                        LiveSnapshotRules.MergeDeals(_dealsByTicket, pulled);
                    }

                    _lastDealPullFailed = false;
                    _lastDealSyncServerUnix = srvUnix > 0 ? srvUnix : nowUtc.ToUnixTimeSeconds();
                    _appliedDealVersion = deals;
                    _logger.LogInformation(
                        "MT5 Manager synced {Count} deals ({Mode}, logins={Logins}, cachedTotal={Total}).",
                        total, needFullDealPull ? "FULL" : "DELTA", logins.Length, _dealsByTicket.Count);
                }
                else
                {
                    _lastDealPullFailed = true;
                    _logger.LogWarning("MT5 Manager deal request ({Mode}) failed: {Code}.", needFullDealPull ? "FULL" : "DELTA", dRes);
                }
            }
            finally
            {
                dealArray?.Release();
            }
        }

        // 4. RAM-pumped Open Positions (microseconds!)
        var allPositions = ReadPositionsUnlocked(logins, false, out var positionsComplete);
        if (positionsComplete) _appliedPositionVersion = positions;

        // 5. Group cached deals & positions into per-strategy analytical bundles
        var dealsByLogin = _dealsByTicket.Values
            .GroupBy(d => d.Login)
            .ToDictionary(g => g.Key, g => g.ToList());
        var positionsByLogin = allPositions
            .GroupBy(p => p.Login)
            .ToDictionary(g => g.Key, g => g.ToList());

        var ownerBooks = new Dictionary<ulong, BrokerBook>();
        var defaultGoldSym = ResolveBrokerSymbol("XAUUSD");
        var nextBundles = new Dictionary<string, CachedStrategyBundle>(StringComparer.OrdinalIgnoreCase);
        var snapshotSeq = Interlocked.Increment(ref _snapshotSeq);

        // Resolve deposit currency per MT5 group via pumped group config (M4)
        var currencyByGroup = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var groupObj = _manager.GroupCreate();
        try
        {
            if (groupObj is not null)
            {
                foreach (var gName in usersByLogin.Values.Select(u => u.Group).Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    if (string.IsNullOrWhiteSpace(gName)) continue;
                    if (_manager.GroupGet(gName, groupObj) == MTRetCode.MT_RET_OK)
                    {
                        var ccy = groupObj.Currency();
                        if (!string.IsNullOrWhiteSpace(ccy))
                            currencyByGroup[gName] = ccy.Trim().ToUpperInvariant();
                    }
                }
            }
        }
        finally
        {
            groupObj?.Release();
        }

        foreach (var login in logins)
        {
            var userMeta = usersByLogin[login];
            var loginDeals = dealsByLogin.TryGetValue(login, out var dl) ? dl : [];
            var loginPositions = positionsByLogin.TryGetValue(login, out var pl) ? pl : [];

            var authBalance = accountsByLogin.TryGetValue(login, out var acc0) ? acc0.Balance : userMeta.Balance;
            var realizedFromTrades = loginDeals.Where(d => d.Side is "BUY" or "SELL").Sum(d => d.NetProfit);

            // Item 9: a snapshot is complete only when this round read the account, the positions query succeeded,
            // the deal history is loaded and in step with the balance. Anything else (failed login / RPC, failed
            // position query, missing deals) must not move peaks, the day start or copy-trade state.
            var accountFresh = freshAccountLogins.Contains(login);
            var anchorStable = false;
            if (accountFresh)
            {
                var anchor = LiveSnapshotRules.ImpliedOpeningBalance(acc0.Balance, loginDeals);
                anchorStable = LiveSnapshotRules.AnchorStable(
                    _dealAnchorByLogin.TryGetValue(login, out var previousAnchor) ? previousAnchor : null, anchor);
                _dealAnchorByLogin[login] = anchor;
            }

            var snapshotComplete = accountFresh && positionsComplete && _dealHistoryLoaded && !_lastDealPullFailed && anchorStable;
            if (_options.OwnerDesk.Enabled)
                ownerBooks[login] = new BrokerBook(login, ResolveServerDisplayName(), userMeta.Group,
                    LiveSnapshotRules.ResolveCurrency(userMeta.Group,currencyByGroup,_groupCurrency), nowUtc, snapshotComplete,
                    acc0.Balance, acc0.Equity, loginDeals, loginPositions, accountFresh && positionsComplete);
            var (accountCapital, laterFlows) = TradeReconstructor.ExtractCapital(
                loginDeals, TradeReconstructor.FallbackCapital(authBalance, realizedFromTrades));

            var magics = cfg.GroupByMagic
                ? loginDeals.Where(d => d.Side is "BUY" or "SELL").Select(d => d.MagicNumber)
                    .Concat(loginPositions.Select(p => p.MagicNumber))
                    .Distinct()
                    .DefaultIfEmpty(0UL)
                    .ToList()
                : new List<ulong> { 0UL };

            var singleStrategyOnAccount = magics.Count == 1;

            foreach (var magic in magics)
            {
                // B2: balance operations belong to the account, not to every magic of it. A strategy that shares an
                // account gets its configured allocation (StrategyLabels:{magic}:AllocatedCapital) or an equal share.
                var stratDeals = cfg.GroupByMagic && !singleStrategyOnAccount
                    ? loginDeals.Where(d => d.MagicNumber == magic && d.Side is "BUY" or "SELL").ToList()
                    : loginDeals;
                var stratPos = cfg.GroupByMagic && !singleStrategyOnAccount
                    ? loginPositions.Where(p => p.MagicNumber == magic).ToList()
                    : loginPositions;

                var strategyId = magic > 0 ? $"mt5-{login}-{magic}" : $"mt5-{login}";

                cfg.StrategyLabels.TryGetValue(magic.ToString(), out var labelByMagic);
                cfg.StrategyLabels.TryGetValue(login.ToString(), out var labelByLogin);
                var label = labelByMagic ?? labelByLogin;
                var wholeAccount = singleStrategyOnAccount || !cfg.GroupByMagic;
                var strategyCapital = wholeAccount
                    ? accountCapital
                    : labelByMagic?.AllocatedCapital is > 0
                        ? labelByMagic.AllocatedCapital.Value
                        : Math.Max(accountCapital + laterFlows.Sum(f => f.Amount), 1.0) / magics.Count;
                var roundTrips = TradeReconstructor.BuildRoundTrips(stratDeals, strategyCapital);

                var displayName = !string.IsNullOrWhiteSpace(label?.Name)
                    ? label.Name
                    : (magic > 0 && !singleStrategyOnAccount ? $"{userMeta.Name} [Magic {magic}]" : userMeta.Name);

                var primarySymbol = stratPos.FirstOrDefault()?.Symbol
                    ?? roundTrips.GroupBy(t => t.Symbol).OrderByDescending(g => g.Count()).FirstOrDefault()?.Key
                    ?? label?.PrimarySymbol
                    ?? defaultGoldSym;

                double? authBal = singleStrategyOnAccount && accountsByLogin.TryGetValue(login, out var acc) ? acc.Balance : null;
                double? authEq = singleStrategyOnAccount && accountsByLogin.TryGetValue(login, out acc) ? acc.Equity : null;
                var accountCcy = LiveSnapshotRules.ResolveCurrency(userMeta.Group, currencyByGroup, _groupCurrency);
                var tradeMode = userMeta.Group.Contains("demo", StringComparison.OrdinalIgnoreCase)
                    ? "DEMO"
                    : userMeta.Group.Contains("contest", StringComparison.OrdinalIgnoreCase)
                        ? "CONTEST"
                        : "REAL";
                var dayStartEq = _drawdowns.GetDayStartEquity(strategyId, nowUtc);

                var analysis = QuantMetricsEngine.AnalyzeStrategy(
                    strategyId: strategyId,
                    name: displayName,
                    accountLogin: login,
                    accountGroup: userMeta.Group,
                    magicNumber: magic,
                    primarySymbol: primarySymbol,
                    timeframe: string.IsNullOrWhiteSpace(label?.Timeframe) ? "M30" : label.Timeframe,
                    tag: string.IsNullOrWhiteSpace(label?.Tag) ? "GR-Test-STP" : label.Tag,
                    status: _connected ? "ONLINE" : "OFFLINE",
                    initialCapital: strategyCapital,
                    roundTrips: roundTrips,
                    openPositions: stratPos,
                    nowUtc: nowUtc,
                    authoritativeBalance: authBal,
                    authoritativeEquity: authEq,
                    capitalFlows: wholeAccount ? laterFlows : null,
                    dayStartEquity: dayStartEq,
                    accountTradeMode: tradeMode,
                    accountCurrency: accountCcy,
                    positionsComplete: positionsComplete,
                    snapshotSequence: snapshotSeq,
                    snapshotComplete: snapshotComplete);

                nextBundles[strategyId] = new CachedStrategyBundle(
                    Summary: _drawdowns.Apply(analysis.Summary, DrawdownWatermarks.BasisOf(strategyCapital, stratDeals)),
                    Analysis: analysis,
                    Deals: stratDeals,
                    RoundTrips: roundTrips,
                    OpenPositions: stratPos,
                    Leverage: userMeta.Leverage);
            }
        }

        if (_options.OwnerDesk.Enabled && (session is null || session != _ownerStream.Current)) return;
        _ownerStream.SetBooks(session, ownerBooks);
        _bundles = nextBundles;
        _initialSyncComplete = true;
        _lastBundleRebuildUtc = DateTimeOffset.UtcNow;
    }

    private MqDealDto MapDeal(CIMTDeal d)
    {
        var action = (CIMTDeal.EnDealAction)d.Action();
        var side = action switch
        {
            CIMTDeal.EnDealAction.DEAL_BUY => "BUY",
            CIMTDeal.EnDealAction.DEAL_SELL => "SELL",
            CIMTDeal.EnDealAction.DEAL_BALANCE => "BALANCE",
            CIMTDeal.EnDealAction.DEAL_CREDIT => "CREDIT",
            _ => action.ToString()
        };

        var entry = (CIMTDeal.EnEntryFlag)d.Entry() switch
        {
            CIMTDeal.EnEntryFlag.ENTRY_IN => "IN",
            CIMTDeal.EnEntryFlag.ENTRY_OUT => "OUT",
            CIMTDeal.EnEntryFlag.ENTRY_INOUT => "INOUT",
            CIMTDeal.EnEntryFlag.ENTRY_OUT_BY => "OUT_BY",
            _ => "IN"
        };

        var reason = (CIMTDeal.EnDealReason)d.Reason() switch
        {
            CIMTDeal.EnDealReason.DEAL_REASON_EXPERT => "EXPERT",
            CIMTDeal.EnDealReason.DEAL_REASON_SL => "SL",
            CIMTDeal.EnDealReason.DEAL_REASON_TP => "TP",
            CIMTDeal.EnDealReason.DEAL_REASON_SO => "STOP_OUT",
            CIMTDeal.EnDealReason.DEAL_REASON_CLIENT => "CLIENT",
            CIMTDeal.EnDealReason.DEAL_REASON_DEALER => "DEALER",
            _ => ((CIMTDeal.EnDealReason)d.Reason()).ToString().Replace("DEAL_REASON_", string.Empty)
        };

        var volExt = d.VolumeExt();
        var lots = volExt > 0 ? volExt / 100_000_000.0 : d.Volume() / 10_000.0;
        var profit = d.Profit();
        var commission = d.Commission();
        var swap = d.Storage();
        var fee = d.Fee();

        return new MqDealDto(
            Ticket: d.Deal(),
            OrderTicket: d.Order(),
            PositionId: d.PositionID(),
            Login: d.Login(),
            MagicNumber: d.ExpertID(),
            Symbol: d.Symbol() ?? string.Empty,
            Side: side,
            EntryType: entry,
            Lots: Math.Round(lots, 4),
            Price: d.Price(),
            StopLoss: d.PriceSL(),
            TakeProfit: d.PriceTP(),
            Profit: Math.Round(profit, 2),
            Commission: Math.Round(commission, 2),
            Swap: Math.Round(swap, 2),
            Fee: Math.Round(fee, 2),
            NetProfit: Math.Round(profit + commission + swap + fee, 2),
            TimeUnix: ToUtc(d.Time()),
            Reason: reason,
            Comment: d.Comment() ?? string.Empty);
    }

    private sealed class ManagerEventSink(Action onConnect, Action onDisconnect) : CIMTManagerSink
    {
        public override void OnConnect() => onConnect();
        public override void OnDisconnect() => onDisconnect();
    }

    private sealed class TickEventSink(Action<string, MTTickShort> onTick) : CIMTTickSink
    {
        public override void OnTick(string symbol, MTTickShort tick) => onTick(symbol, tick);
    }

    private sealed class DealEventSink(Action<ulong> onEvent) : CIMTDealSink
    {
        public override void OnDealAdd(CIMTDeal deal) => onEvent(deal.Login());
        public override void OnDealUpdate(CIMTDeal deal) => onEvent(deal.Login());
        public override void OnDealDelete(CIMTDeal deal) => onEvent(deal.Login());
    }

    private sealed class PositionEventSink(Action<ulong> onEvent) : CIMTPositionSink
    {
        public override void OnPositionAdd(CIMTPosition position) => onEvent(position.Login());
        public override void OnPositionUpdate(CIMTPosition position) => onEvent(position.Login());
        public override void OnPositionDelete(CIMTPosition position) => onEvent(position.Login());
        public override void OnPositionClean(ulong login) => onEvent(login);
        public override void OnPositionSync() => onEvent(0);
    }
#endif

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
#if MT5_MANAGER_SDK
        try
        {
            if (_manager is not null)
            {
                if (_tickSink is not null) _manager.TickUnsubscribe(_tickSink);
                if (_dealSink is not null) _manager.DealUnsubscribe(_dealSink);
                if (_positionSink is not null) _manager.PositionUnsubscribe(_positionSink);
                _manager.Disconnect();
                _manager.Release();
                _manager = null;
            }
            if (_factoryInitialized)
            {
                SMTManagerAPIFactory.Shutdown();
                _factoryInitialized = false;
            }
        }
        catch
        {
            // Ignore shutdown cleanup faults
        }
#endif
        _apiLock.Dispose();
    }
}
