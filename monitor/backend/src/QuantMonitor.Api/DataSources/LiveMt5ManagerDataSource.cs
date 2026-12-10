using System.Runtime.InteropServices;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;

#if MT5_MANAGER_SDK
using MetaQuotes.MT5CommonAPI;
using MetaQuotes.MT5ManagerAPI;
#endif

namespace QuantMonitor.Api.DataSources;

/// <summary>
/// Strictly READ-ONLY native MetaQuotes MT5 Manager API (.NET 10 x64) adapter.
/// Automatically discovers 10-100+ strategies across broker group masks (e.g. demo\GR*)
/// grouped by (AccountLogin, ExpertID/MagicNumber), pulls authoritative MQ Deals,
/// Open Positions, Account Equity, and OHLCV K-lines directly from the MT5 server.
/// </summary>
public sealed class LiveMt5ManagerDataSource : IMt5MonitorDataSource, IDisposable
{
    private readonly MonitorOptions _options;
    private readonly ILogger<LiveMt5ManagerDataSource> _logger;
    private readonly SemaphoreSlim _apiLock = new(1, 1);
    private string? _lastError;
    private bool _connected;
    private bool _disposed;

    // Cached strategy snapshots refreshed on demand / broadcast cycle
    private sealed record CachedStrategyBundle(
        StrategySummaryDto Summary,
        QuantAnalysisResult Analysis,
        IReadOnlyList<MqDealDto> Deals,
        IReadOnlyList<MqTradeRoundTripDto> RoundTrips,
        IReadOnlyList<OpenPositionDto> OpenPositions);

    private Dictionary<string, CachedStrategyBundle> _bundles = new(StringComparer.OrdinalIgnoreCase);
    private DateTimeOffset _lastFullRefreshUtc = DateTimeOffset.MinValue;

#if MT5_MANAGER_SDK
    private CIMTManagerAPI? _manager;
    private bool _factoryInitialized;
    private DealEventSink? _dealSink;
    private PositionEventSink? _positionSink;
    private volatile bool _dirtyFlag = true;
#endif

    public string Mode => "Live";

    public LiveMt5ManagerDataSource(
        IOptions<MonitorOptions> options,
        ILogger<LiveMt5ManagerDataSource> logger)
    {
        _options = options.Value;
        _logger = logger;
    }

    public async Task<MonitorHealthDto> GetHealthAsync(CancellationToken ct = default)
    {
#if MT5_MANAGER_SDK
        const bool sdkCompiled = true;
#else
        const bool sdkCompiled = false;
#endif
        await EnsureRefreshedAsync(force: false, ct);
        var bundles = _bundles;
        return new MonitorHealthDto(
            Status: _connected ? "OK" : "DEGRADED",
            Mode: Mode,
            Mt5SdkCompiled: sdkCompiled,
            Mt5Connected: _connected,
            Mt5Server: _options.Mt5Manager.Server,
            StrategyCount: bundles.Count,
            ActivePositionsCount: bundles.Values.Sum(b => b.OpenPositions.Count),
            DotNetRuntime: RuntimeInformation.FrameworkDescription,
            ServerTimeUtc: DateTimeOffset.UtcNow,
            LastError: _lastError);
    }

    public async Task<PortfolioOverviewDto> GetPortfolioOverviewAsync(CancellationToken ct = default)
    {
        await EnsureRefreshedAsync(force: false, ct);
        var summaries = _bundles.Values.Select(b => b.Summary).ToList();
        return QuantMetricsEngine.BuildPortfolioOverview(summaries, DateTimeOffset.UtcNow);
    }

    public async Task<IReadOnlyList<StrategySummaryDto>> GetStrategiesAsync(CancellationToken ct = default)
    {
        await EnsureRefreshedAsync(force: false, ct);
        return _bundles.Values
            .Select(b => b.Summary)
            .OrderByDescending(s => s.ReturnPct)
            .ToList();
    }

    public async Task<StrategyDetailDto?> GetStrategyDetailAsync(string strategyId, CancellationToken ct = default)
    {
        await EnsureRefreshedAsync(force: false, ct);
        if (!_bundles.TryGetValue(strategyId, out var b))
        {
            return null;
        }

        return new StrategyDetailDto(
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
            GrossLossUsd: b.Analysis.GrossLossUsd);
    }

    public async Task<IReadOnlyList<MqDealDto>> GetDealsAsync(string strategyId, int limit = 500, CancellationToken ct = default)
    {
        await EnsureRefreshedAsync(force: false, ct);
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
        await EnsureRefreshedAsync(force: false, ct);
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
        await EnsureRefreshedAsync(force: false, ct);
        if (!_bundles.TryGetValue(strategyId, out var b))
        {
            return null;
        }

        var targetSymbol = string.IsNullOrWhiteSpace(symbol) ? b.Summary.PrimarySymbol : symbol.Trim();
        var normTf = BarAggregator.NormalizeTimeframe(timeframe);
        var tfSeconds = BarAggregator.ParseTimeframeSeconds(normTf);
        var clampedBars = Math.Clamp(bars, 50, 1500);
        var toUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var lookbackSeconds = (long)tfSeconds * clampedBars + 86400 * 3;
        var fromUnix = Math.Max(0, toUnix - lookbackSeconds);

        var aggregatedBars = await FetchChartBarsAsync(targetSymbol, normTf, fromUnix, toUnix, clampedBars, ct);
        var minTime = aggregatedBars.Count > 0 ? aggregatedBars[0].Time : fromUnix;
        var maxTime = aggregatedBars.Count > 0 ? aggregatedBars[^1].Time + tfSeconds : toUnix;

        var tradesInRange = b.RoundTrips
            .Where(t => string.Equals(t.Symbol, targetSymbol, StringComparison.OrdinalIgnoreCase)
                        && (t.ExitTimeUnix >= minTime || t.EntryTimeUnix >= minTime)
                        && t.EntryTimeUnix <= maxTime)
            .OrderBy(t => t.EntryTimeUnix)
            .ToList();

        var openPos = b.OpenPositions
            .Where(p => string.Equals(p.Symbol, targetSymbol, StringComparison.OrdinalIgnoreCase))
            .ToList();

        return new StrategyCandlesResponseDto(
            StrategyId: strategyId,
            Symbol: targetSymbol,
            Timeframe: normTf,
            Bars: aggregatedBars,
            TradesInRange: tradesInRange,
            OpenPositions: openPos);
    }

    public async Task<StrategyComparisonResponseDto> CompareStrategiesAsync(
        IReadOnlyList<string> strategyIds,
        CancellationToken ct = default)
    {
        await EnsureRefreshedAsync(force: false, ct);
        var bundles = _bundles;
        var selected = strategyIds.Count > 0
            ? strategyIds.Where(bundles.ContainsKey).Distinct(StringComparer.OrdinalIgnoreCase).Take(20).ToList()
            : bundles.Keys.Take(5).ToList();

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
        await EnsureRefreshedAsync(force: true, ct);
        var now = DateTimeOffset.UtcNow;
        var summaries = _bundles.Values.Select(b => b.Summary).OrderByDescending(s => s.ReturnPct).ToList();
        var overview = QuantMetricsEngine.BuildPortfolioOverview(summaries, now);
        return new LiveSnapshotBroadcastDto(overview, summaries, now);
    }

    private async Task EnsureRefreshedAsync(bool force, CancellationToken ct)
    {
#if !MT5_MANAGER_SDK
        _connected = false;
        _lastError = "MetaQuotes MT5 Manager SDK DLLs not present at build time. Place MetaQuotes.MT5ManagerAPI64.dll, MetaQuotes.MT5CommonAPI64.dll, and MT5APIManager64.dll in monitor/backend/libs/mt5/ and rebuild, or set Monitor:Mode = Demo.";
        await Task.CompletedTask;
        return;
#else
        var age = DateTimeOffset.UtcNow - _lastFullRefreshUtc;
        if (!force && !_dirtyFlag && age < TimeSpan.FromSeconds(5) && _bundles.Count > 0)
        {
            return;
        }

        await _apiLock.WaitAsync(ct);
        try
        {
            if (!EnsureConnectedUnlocked())
            {
                return;
            }

            PullSnapshotUnlocked();
            _dirtyFlag = false;
            _lastFullRefreshUtc = DateTimeOffset.UtcNow;
        }
        catch (Exception ex)
        {
            _lastError = ex.Message;
            _connected = false;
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
                    Time: b.datetime,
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
    private bool EnsureConnectedUnlocked()
    {
        if (_connected && _manager is not null)
        {
            return true;
        }

        var cfg = _options.Mt5Manager;
        if (string.IsNullOrWhiteSpace(cfg.Server) || cfg.Login == 0 || string.IsNullOrWhiteSpace(cfg.Password))
        {
            _lastError = "MT5 Manager credentials (Monitor:Mt5Manager:Server/Login/Password) are not configured.";
            _connected = false;
            return false;
        }

        if (!_factoryInitialized)
        {
            var dllDir = Path.IsPathRooted(cfg.SdkDllDirectory)
                ? cfg.SdkDllDirectory
                : Path.Combine(AppContext.BaseDirectory, cfg.SdkDllDirectory);

            // Fall back to AppContext.BaseDirectory where MT5APIManager64.dll is copied on build/publish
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

        _manager ??= SMTManagerAPIFactory.CreateManager(SMTManagerAPIFactory.ManagerAPIVersion, out var createRes);
        if (_manager is null)
        {
            _lastError = "SMTManagerAPIFactory.CreateManager returned null.";
            return false;
        }

        var pumpMode = CIMTManagerAPI.EnPumpModes.PUMP_MODE_USERS
                       | CIMTManagerAPI.EnPumpModes.PUMP_MODE_POSITIONS
                       | CIMTManagerAPI.EnPumpModes.PUMP_MODE_GROUPS
                       | CIMTManagerAPI.EnPumpModes.PUMP_MODE_SYMBOLS;

        var connRes = _manager.Connect(
            cfg.Server,
            cfg.Login,
            cfg.Password,
            string.Empty,
            pumpMode,
            cfg.ConnectTimeoutMs);

        if (connRes != MTRetCode.MT_RET_OK)
        {
            _lastError = $"MT5 Manager Connect({cfg.Server}, login={cfg.Login}) failed: {connRes}";
            _connected = false;
            return false;
        }

        // Register strictly read-only real-time deal & position sinks
        _dealSink ??= new DealEventSink(() => _dirtyFlag = true);
        _positionSink ??= new PositionEventSink(() => _dirtyFlag = true);
        _dealSink.RegisterSink();
        _positionSink.RegisterSink();
        _manager.DealSubscribe(_dealSink);
        _manager.PositionSubscribe(_positionSink);

        _connected = true;
        _lastError = null;
        _logger.LogInformation("Connected read-only to MT5 Manager {Server} as login {Login}.", cfg.Server, cfg.Login);
        return true;
    }

    private void PullSnapshotUnlocked()
    {
        if (_manager is null) return;

        var cfg = _options.Mt5Manager;
        var nowUtc = DateTimeOffset.UtcNow;
        var toUnix = _manager.TimeServer();
        if (toUnix <= 0) toUnix = nowUtc.ToUnixTimeSeconds();
        var fromUnix = toUnix - Math.Max(1, cfg.HistoryDays) * 86_400L;

        // 1. Resolve target logins (explicit list or group mask scan)
        var usersByLogin = new Dictionary<ulong, (string Name, string Group, double Balance)>();
        var userArray = _manager.UserCreateArray();
        try
        {
            MTRetCode uRes;
            if (cfg.ExplicitLogins.Count > 0)
            {
                uRes = _manager.UserRequestByLogins(cfg.ExplicitLogins.ToArray(), userArray);
            }
            else
            {
                uRes = _manager.UserRequestArray(cfg.GroupMask, userArray);
            }

            if (uRes == MTRetCode.MT_RET_OK || uRes == MTRetCode.MT_RET_OK_NONE)
            {
                var total = userArray.Total();
                for (uint i = 0; i < total; i++)
                {
                    var u = userArray.Next(i);
                    if (u is not null)
                    {
                        usersByLogin[u.Login()] = (u.Name() ?? $"Login-{u.Login()}", u.Group() ?? string.Empty, u.Balance());
                    }
                }
            }
        }
        finally
        {
            userArray?.Release();
        }

        var logins = usersByLogin.Keys.ToArray();
        if (logins.Length == 0)
        {
            _bundles = new Dictionary<string, CachedStrategyBundle>(StringComparer.OrdinalIgnoreCase);
            return;
        }

        // 2. Pull authoritative account snapshots (Balance, Equity, Floating)
        var accountsByLogin = new Dictionary<ulong, (double Balance, double Equity, double Floating)>();
        var accArray = _manager.UserCreateAccountArray();
        try
        {
            var aRes = _manager.UserAccountRequestByLogins(logins, accArray);
            if (aRes == MTRetCode.MT_RET_OK || aRes == MTRetCode.MT_RET_OK_NONE)
            {
                var total = accArray.Total();
                for (uint i = 0; i < total; i++)
                {
                    var a = accArray.Next(i);
                    if (a is not null)
                    {
                        accountsByLogin[a.Login()] = (a.Balance(), a.Equity(), a.Floating());
                    }
                }
            }
        }
        finally
        {
            accArray?.Release();
        }

        // 3. Pull authoritative MQ Deals in history window
        var allDeals = new List<MqDealDto>();
        var dealArray = _manager.DealCreateArray();
        try
        {
            var dRes = _manager.DealRequestByLogins(logins, fromUnix, toUnix, dealArray);
            if (dRes == MTRetCode.MT_RET_OK || dRes == MTRetCode.MT_RET_OK_NONE)
            {
                var total = dealArray.Total();
                for (uint i = 0; i < total; i++)
                {
                    var d = dealArray.Next(i);
                    if (d is null) continue;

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

                    var profit = d.Profit();
                    var commission = d.Commission();
                    var swap = d.Storage();
                    var fee = d.Fee();
                    allDeals.Add(new MqDealDto(
                        Ticket: d.Deal(),
                        OrderTicket: d.Order(),
                        PositionId: d.PositionID(),
                        Login: d.Login(),
                        MagicNumber: d.ExpertID(),
                        Symbol: d.Symbol() ?? string.Empty,
                        Side: side,
                        EntryType: entry,
                        Lots: d.Volume() / 10_000.0,
                        Price: d.Price(),
                        StopLoss: d.PriceSL(),
                        TakeProfit: d.PriceTP(),
                        Profit: profit,
                        Commission: commission,
                        Swap: swap,
                        Fee: fee,
                        NetProfit: Math.Round(profit + commission + swap + fee, 2),
                        TimeUnix: d.Time(),
                        Reason: reason,
                        Comment: d.Comment() ?? string.Empty));
                }
            }
        }
        finally
        {
            dealArray?.Release();
        }

        // 4. Pull Open Positions
        var allPositions = new List<OpenPositionDto>();
        var posArray = _manager.PositionCreateArray();
        try
        {
            var pRes = _manager.PositionRequestByLogins(logins, posArray);
            if (pRes == MTRetCode.MT_RET_OK || pRes == MTRetCode.MT_RET_OK_NONE)
            {
                var total = posArray.Total();
                for (uint i = 0; i < total; i++)
                {
                    var p = posArray.Next(i);
                    if (p is null) continue;

                    var side = (CIMTPosition.EnPositionAction)p.Action() == CIMTPosition.EnPositionAction.POSITION_BUY
                        ? "LONG"
                        : "SHORT";

                    allPositions.Add(new OpenPositionDto(
                        PositionId: p.Position(),
                        Login: p.Login(),
                        MagicNumber: p.ExpertID(),
                        Symbol: p.Symbol() ?? string.Empty,
                        Side: side,
                        Lots: p.Volume() / 10_000.0,
                        PriceOpen: p.PriceOpen(),
                        PriceCurrent: p.PriceCurrent(),
                        StopLoss: p.PriceSL(),
                        TakeProfit: p.PriceTP(),
                        FloatingProfit: p.Profit(),
                        Swap: p.Storage(),
                        OpenTimeUnix: p.TimeCreate(),
                        Comment: p.Comment() ?? string.Empty));
                }
            }
        }
        finally
        {
            posArray?.Release();
        }

        // 5. Auto-group into strategies by (Login, Magic) or Login
        var nextBundles = new Dictionary<string, CachedStrategyBundle>(StringComparer.OrdinalIgnoreCase);

        foreach (var login in logins)
        {
            var userMeta = usersByLogin[login];
            var loginDeals = allDeals.Where(d => d.Login == login).ToList();
            var loginPositions = allPositions.Where(p => p.Login == login).ToList();
            var accountCapital = TradeReconstructor.ExtractInitialCapital(
                loginDeals,
                accountsByLogin.TryGetValue(login, out var acc0) ? acc0.Balance : Math.Max(userMeta.Balance, 10_000));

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
                var stratDeals = cfg.GroupByMagic && !singleStrategyOnAccount
                    ? loginDeals.Where(d => d.MagicNumber == magic || d.Side == "BALANCE").ToList()
                    : loginDeals;
                var stratPos = cfg.GroupByMagic && !singleStrategyOnAccount
                    ? loginPositions.Where(p => p.MagicNumber == magic).ToList()
                    : loginPositions;

                var roundTrips = TradeReconstructor.BuildRoundTrips(stratDeals, accountCapital);
                var strategyId = magic > 0 ? $"mt5-{login}-{magic}" : $"mt5-{login}";

                cfg.StrategyLabels.TryGetValue(magic.ToString(), out var labelByMagic);
                cfg.StrategyLabels.TryGetValue(login.ToString(), out var labelByLogin);
                var label = labelByMagic ?? labelByLogin;

                var displayName = !string.IsNullOrWhiteSpace(label?.Name)
                    ? label.Name
                    : (magic > 0 ? $"{userMeta.Name} [Magic {magic}]" : userMeta.Name);

                var primarySymbol = stratPos.FirstOrDefault()?.Symbol
                    ?? roundTrips.GroupBy(t => t.Symbol).OrderByDescending(g => g.Count()).FirstOrDefault()?.Key
                    ?? "XAUUSD";

                double? authBal = singleStrategyOnAccount && accountsByLogin.TryGetValue(login, out var acc) ? acc.Balance : null;
                double? authEq = singleStrategyOnAccount && accountsByLogin.TryGetValue(login, out acc) ? acc.Equity : null;

                var analysis = QuantMetricsEngine.AnalyzeStrategy(
                    strategyId: strategyId,
                    name: displayName,
                    accountLogin: login,
                    accountGroup: userMeta.Group,
                    magicNumber: magic,
                    primarySymbol: primarySymbol,
                    timeframe: string.IsNullOrWhiteSpace(label?.Timeframe) ? "M30" : label.Timeframe,
                    tag: string.IsNullOrWhiteSpace(label?.Tag) ? "MT5-Live" : label.Tag,
                    status: "ONLINE",
                    initialCapital: accountCapital,
                    roundTrips: roundTrips,
                    openPositions: stratPos,
                    nowUtc: nowUtc,
                    authoritativeBalance: authBal,
                    authoritativeEquity: authEq);

                nextBundles[strategyId] = new CachedStrategyBundle(
                    Summary: analysis.Summary,
                    Analysis: analysis,
                    Deals: stratDeals,
                    RoundTrips: roundTrips,
                    OpenPositions: stratPos);
            }
        }

        _bundles = nextBundles;
    }

    private sealed class DealEventSink(Action onEvent) : CIMTDealSink
    {
        public override void OnDealAdd(CIMTDeal deal) => onEvent();
        public override void OnDealUpdate(CIMTDeal deal) => onEvent();
        public override void OnDealDelete(CIMTDeal deal) => onEvent();
    }

    private sealed class PositionEventSink(Action onEvent) : CIMTPositionSink
    {
        public override void OnPositionAdd(CIMTPosition position) => onEvent();
        public override void OnPositionUpdate(CIMTPosition position) => onEvent();
        public override void OnPositionDelete(CIMTPosition position) => onEvent();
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
