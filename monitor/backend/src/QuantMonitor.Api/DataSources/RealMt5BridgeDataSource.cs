using System.Globalization;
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
/// `Monitor:Mode = "RealMt5"`: reads what the MQL5 exporter (mql5/TradingX_RealMt5Exporter.mq5 or
/// TradingX_RealMt5Service.mq5 over TradingX_RealMt5Bridge.mqh) writes into MT5 Common\Files, one file per logged-in
/// terminal: <c>tradingx_account_&lt;login&gt;.json</c> with the account, its open positions, its last 1,000 deals and
/// M15 bars of the chart symbol. <c>updatedUtc</c> is TimeGMT (unix seconds); deal, position and bar times are broker
/// server time. No Python process and no simulated data.
/// <para>
/// A file whose <c>updatedUtc</c> is older than Monitor:RealMt5:StaleThresholdSeconds is offline. A summary is
/// complete (may move drawdown peaks, the day start and copy-trade state) only when its file was read and parsed this
/// time, is fresh, reports no incomplete part (optional <c>connected</c> / <c>positionsComplete</c> /
/// <c>dealsComplete</c>), and the balance agrees with the deals already seen (<see cref="LiveSnapshotRules"/>). Deals
/// are merged across reads because the exporter only writes the newest 1,000.
/// </para>
/// </summary>
public sealed class RealMt5BridgeDataSource : IMt5MonitorDataSource, IBrokerClock
{
    public const string AccountFilePrefix = "tradingx_account_";

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
        NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.AllowReadingFromString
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

    private sealed class AccountState(ulong login, string path)
    {
        public ulong Login { get; } = login;
        public string Path { get; } = path;
        public DateTime LastWriteUtc { get; set; } = DateTime.MinValue;   // change detection only, never a data time
        public ExporterAccountFile? File { get; set; }                    // last file that parsed
        public DateTimeOffset UpdatedUtc { get; set; } = DateTimeOffset.MinValue;
        public bool LastReadOk { get; set; }
        public Dictionary<ulong, MqDealDto> Deals { get; } = [];
        public double? Anchor { get; set; }
        public bool AnchorStable { get; set; }
    }

    private readonly Dictionary<ulong, AccountState> _accounts = [];
    private volatile Dictionary<string, CachedBundle> _bundles = new(StringComparer.OrdinalIgnoreCase);
    private string? _lastError;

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
    /// Broker server time minus UTC. EA-provided values take priority: an offset in the exporter's account files
    /// (serverGmtOffsetSec), else the MarketFeed EA's server_gmt_offset_sec (tx_market_symbols.json, follows DST).
    /// Monitor:RealMt5:ServerUtcOffsetSeconds is only the fallback; null = unknown.
    /// </summary>
    public int? ServerUtcOffsetSeconds
    {
        get
        {
            lock (_accounts)
            {
                var fromFiles = _accounts.Values.Select(a => a.File?.ServerOffsetSeconds).FirstOrDefault(o => o.HasValue);
                return fromFiles ?? _broker.ServerUtcOffsetSeconds ?? _options.RealMt5.ServerUtcOffsetSeconds;
            }
        }
    }

    private int OffsetFor(ExporterAccountFile file) =>
        file.ServerOffsetSeconds ?? _broker.ServerUtcOffsetSeconds ?? _options.RealMt5.ServerUtcOffsetSeconds ?? 0;

    private TimeSpan StaleAfter => TimeSpan.FromSeconds(Math.Max(15, _options.RealMt5.StaleThresholdSeconds));

    private bool IsFresh(DateTimeOffset updatedUtc) =>
        updatedUtc > DateTimeOffset.MinValue && DateTimeOffset.UtcNow - updatedUtc <= StaleAfter;

    private bool IsFresh(ulong login)
    {
        lock (_accounts)
        {
            return _accounts.TryGetValue(login, out var a) && a.LastReadOk && IsFresh(a.UpdatedUtc);
        }
    }

    /// <summary>F2: a stale account file means its exporter or terminal is gone: OFFLINE and not complete.</summary>
    private StrategySummaryDto Current(CachedBundle b) =>
        IsFresh(b.Summary.AccountLogin)
            ? b.Summary
            : b.Summary with { Status = "OFFLINE", SnapshotComplete = false, TodayPnlAvailable = false };

    public IReadOnlyList<EquityPointDto>? GetEquityCurve(string strategyId) =>
        _bundles.TryGetValue(strategyId, out var b) ? b.Analysis.EquityCurve : null;

    public async Task<IReadOnlyList<Mt5PoolAccountDto>> GetPoolAccountsAsync(CancellationToken ct = default)
    {
        await EnsureLoadedAsync(ct);
        var configured = await _poolStore.LoadRawAsync(ct);
        Dictionary<ulong, (ExporterAccountFile File, bool Fresh, int Deals)> live;
        lock (_accounts)
        {
            live = _accounts.Values
                .Where(a => a.File is not null)
                .ToDictionary(a => a.Login, a => (a.File!, a.LastReadOk && IsFresh(a.UpdatedUtc), a.Deals.Count));
        }

        var result = new List<Mt5PoolAccountDto>();
        foreach (var cfg in configured)
        {
            if (live.TryGetValue(cfg.Login, out var acc))
            {
                result.Add(PoolRow(acc.File, acc.Fresh, acc.Deals, cfg.Name, cfg.Group, cfg.Server, cfg.Timeframe, cfg.Tag));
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
                    Error: $"No exporter file {AccountFilePrefix}{cfg.Login}.json yet (run the MQL5 exporter in this account's terminal)."));
            }
        }

        // Accounts the exporter writes that are not in the configured pool.
        foreach (var (login, acc) in live)
        {
            if (configured.Any(c => c.Login == login)) continue;
            result.Add(PoolRow(acc.File, acc.Fresh, acc.Deals, null, null, null, null, null));
        }

        return result.OrderBy(a => a.Login).ToList();
    }

    private Mt5PoolAccountDto PoolRow(
        ExporterAccountFile f, bool fresh, int deals, string? name, string? group, string? server, string? timeframe, string? tag) =>
        new(
            Login: f.Login,
            Name: FirstNonEmpty(name, f.StrategyName, f.AccountName) ?? $"MT5 {f.Login}",
            Group: group ?? string.Empty,
            Server: FirstNonEmpty(f.Server, server) ?? string.Empty,
            Timeframe: FirstNonEmpty(f.Timeframe, timeframe) ?? "M30",
            Tag: FirstNonEmpty(f.StrategyTag, tag) ?? string.Empty,
            Connected: fresh,
            TradeMode: f.TradeMode ?? "UNKNOWN",
            Leverage: f.Leverage,
            Balance: f.Balance,
            Equity: f.Equity,
            DealsCount: deals,
            OpenPositionsCount: f.Positions?.Count ?? 0,
            Error: fresh ? null : "Exporter file is stale: the terminal or its exporter stopped.");

    public async Task<MonitorHealthDto> GetHealthAsync(CancellationToken ct = default)
    {
#if MT5_MANAGER_SDK
        const bool sdkCompiled = true;
#else
        const bool sdkCompiled = false;
#endif
        await EnsureLoadedAsync(ct);

        int freshCount, knownCount;
        DateTimeOffset newest;
        string? server;
        lock (_accounts)
        {
            freshCount = _accounts.Values.Count(a => a.LastReadOk && IsFresh(a.UpdatedUtc));
            knownCount = _accounts.Values.Count(a => a.File is not null);
            newest = _accounts.Values.Select(a => a.UpdatedUtc).DefaultIfEmpty(DateTimeOffset.MinValue).Max();
            server = _accounts.Values.Select(a => a.File?.Server).FirstOrDefault(s => !string.IsNullOrWhiteSpace(s));
        }

        var mt5Connected = freshCount > 0;
        var err = _lastError;
        if (!mt5Connected && err is null)
        {
            err = knownCount == 0
                ? $"Waiting for MT5 exporter files ({AccountFilePrefix}<login>.json) in '{ResolveExportDir()}'."
                : $"MT5 exporter files are stale (newest update {newest:O}).";
        }

        var bundles = _bundles;
        return new MonitorHealthDto(
            Status: mt5Connected ? "OK" : "DEGRADED",
            Mode: Mode,
            Mt5SdkCompiled: sdkCompiled,
            Mt5Connected: mt5Connected,
            Mt5Server: server,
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

        var sourceBars = ResolveRealBars(targetSymbol);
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

    private string ResolveExportDir() => _options.RealMt5.ResolveExportDir();

    /// <summary>Re-reads the account files whose write time changed and rebuilds the bundles when any did.</summary>
    private async Task EnsureLoadedAsync(CancellationToken ct)
    {
        var dir = ResolveExportDir();
        if (string.IsNullOrWhiteSpace(dir) || !Directory.Exists(dir))
        {
            _lastError = $"MT5 exporter folder '{dir}' not found.";
            return;
        }

        await _reloadLock.WaitAsync(ct);
        try
        {
            var changed = false;
            var present = new HashSet<ulong>();
            foreach (var path in Directory.EnumerateFiles(dir, AccountFilePrefix + "*.json"))
            {
                var name = Path.GetFileNameWithoutExtension(path);
                if (!ulong.TryParse(name.AsSpan(AccountFilePrefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out var login)
                    || login == 0)
                {
                    continue;
                }

                present.Add(login);
                AccountState? state;
                lock (_accounts)
                {
                    if (!_accounts.TryGetValue(login, out state))
                    {
                        state = new AccountState(login, path);
                        _accounts[login] = state;
                    }
                }

                var writeUtc = File.GetLastWriteTimeUtc(path);
                if (writeUtc == state.LastWriteUtc && state.File is not null) continue;

                changed = true;
                state.LastWriteUtc = writeUtc;
                var parsed = await ReadAccountFileAsync(path, ct);
                lock (_accounts)
                {
                    if (parsed is null || parsed.Login != login)
                    {
                        // A torn write (the exporter rewrites in place) or a foreign file: keep the last good read,
                        // but nothing built from it may count as complete until a good read arrives.
                        state.LastReadOk = false;
                        continue;
                    }

                    var offset = OffsetFor(parsed);
                    var pulled = (parsed.Deals ?? []).Select(d => ToDeal(d, login, offset)).ToList();
                    LiveSnapshotRules.MergeDeals(state.Deals, pulled);
                    var anchor = LiveSnapshotRules.ImpliedOpeningBalance(parsed.Balance, state.Deals.Values);
                    state.AnchorStable = LiveSnapshotRules.AnchorStable(state.Anchor, anchor);
                    state.Anchor = anchor;
                    state.File = parsed;
                    state.UpdatedUtc = parsed.UpdatedAt() ?? DateTimeOffset.MinValue;
                    state.LastReadOk = true;
                }
            }

            lock (_accounts)
            {
                foreach (var gone in _accounts.Keys.Where(k => !present.Contains(k)).ToList())
                {
                    _accounts.Remove(gone);
                    changed = true;
                }
            }

            if (changed || _bundles.Count == 0)
            {
                RebuildBundles();
            }

            _lastError = null;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _lastError = ex.Message;
            _logger.LogWarning(ex, "Failed to reload MT5 exporter files from {Dir}", dir);
        }
        finally
        {
            _reloadLock.Release();
        }
    }

    private static async Task<ExporterAccountFile?> ReadAccountFileAsync(string path, CancellationToken ct)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                await using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var sr = new StreamReader(fs, Encoding.UTF8);
                var raw = await sr.ReadToEndAsync(ct);
                return string.IsNullOrWhiteSpace(raw) ? null : JsonSerializer.Deserialize<ExporterAccountFile>(raw, JsonOpts);
            }
            catch (IOException) when (attempt < 2)
            {
                await Task.Delay(40, ct);
            }
            catch (JsonException) when (attempt < 2)
            {
                await Task.Delay(40, ct);   // most likely read while the exporter was rewriting it
            }
            catch (JsonException)
            {
                return null;
            }
        }

        return null;
    }

    private static MqDealDto ToDeal(ExporterDeal d, ulong login, int offset)
    {
        var side = string.IsNullOrWhiteSpace(d.Side) ? "OTHER" : d.Side.Trim().ToUpperInvariant();
        return new MqDealDto(
            Ticket: d.Ticket,
            OrderTicket: d.Order,
            PositionId: d.PositionId,
            Login: login,
            MagicNumber: d.Magic,
            Symbol: d.Symbol ?? string.Empty,
            Side: side,
            EntryType: string.IsNullOrWhiteSpace(d.Entry) ? "IN" : d.Entry.Trim().ToUpperInvariant(),
            Lots: d.Lots,
            Price: d.Price,
            StopLoss: d.Sl,
            TakeProfit: d.Tp,
            Profit: d.Profit,
            Commission: d.Commission,
            Swap: d.Swap,
            Fee: d.Fee,
            NetProfit: Math.Round(d.Profit + d.Commission + d.Swap + d.Fee, 2),
            TimeUnix: d.Time > 0 ? d.Time - offset : d.Time,
            Reason: d.Reason ?? "BROKER",
            Comment: d.Comment ?? string.Empty);
    }

    private void RebuildBundles()
    {
        var groupByMagic = _options.RealMt5.GroupByMagic;
        var next = new Dictionary<string, CachedBundle>(StringComparer.OrdinalIgnoreCase);

        List<(AccountState State, ExporterAccountFile File, List<MqDealDto> Deals, bool Complete)> accounts;
        lock (_accounts)
        {
            accounts = _accounts.Values
                .Where(a => a.File is not null)
                .Select(a => (a, a.File!, a.Deals.Values.ToList(),
                    a.LastReadOk
                    && IsFresh(a.UpdatedUtc)
                    && a.AnchorStable
                    && (a.File!.Connected ?? true)
                    && (a.File.PositionsComplete ?? true)
                    && (a.File.DealsComplete ?? true)))
                .ToList();
        }

        foreach (var (state, acc, deals, complete) in accounts)
        {
            var login = state.Login;
            var offset = OffsetFor(acc);
            var fresh = IsFresh(state.UpdatedUtc);
            var nowUtc = state.UpdatedUtc > DateTimeOffset.MinValue ? state.UpdatedUtc : DateTimeOffset.UtcNow;

            var positions = (acc.Positions ?? [])
                .Select(p => new OpenPositionDto(
                    PositionId: p.PositionId,
                    Login: login,
                    MagicNumber: p.Magic,
                    Symbol: p.Symbol ?? string.Empty,
                    Side: string.IsNullOrWhiteSpace(p.Side) ? "LONG" : p.Side.Trim().ToUpperInvariant(),
                    Lots: p.Lots,
                    PriceOpen: p.PriceOpen,
                    PriceCurrent: p.PriceCurrent,
                    StopLoss: p.StopLoss,
                    TakeProfit: p.TakeProfit,
                    FloatingProfit: p.Profit,
                    Swap: p.Swap,
                    OpenTimeUnix: p.OpenTime > 0 ? p.OpenTime - offset : p.OpenTime,
                    Comment: p.Comment ?? string.Empty))
                .ToList();

            var realizedFromTrades = deals.Where(d => d.Side is "BUY" or "SELL").Sum(d => d.NetProfit);
            var (initialCapital, laterFlows) = TradeReconstructor.ExtractCapital(
                deals, TradeReconstructor.FallbackCapital(acc.Balance, realizedFromTrades));

            var magics = groupByMagic
                ? deals.Where(d => d.Side is "BUY" or "SELL").Select(d => d.MagicNumber)
                    .Concat(positions.Select(p => p.MagicNumber))
                    .Distinct()
                    .DefaultIfEmpty(acc.Magic)
                    .ToList()
                : new List<ulong> { 0UL };

            var singleStrategyOnAccount = magics.Count == 1;
            var accountBaseName = FirstNonEmpty(acc.StrategyName, acc.AccountName) ?? $"MT5 {login}";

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
                _options.Mt5Manager.StrategyLabels.TryGetValue(magic.ToString(CultureInfo.InvariantCulture), out var labelByMagic);
                _options.Mt5Manager.StrategyLabels.TryGetValue(login.ToString(CultureInfo.InvariantCulture), out var labelByLogin);
                var label = labelByMagic ?? labelByLogin;
                var strategyCapital = wholeAccount
                    ? initialCapital
                    : labelByMagic?.AllocatedCapital is > 0
                        ? labelByMagic.AllocatedCapital.Value
                        : Math.Max(initialCapital + laterFlows.Sum(f => f.Amount), 1.0) / magics.Count;

                var roundTrips = TradeReconstructor.BuildRoundTrips(stratDeals, strategyCapital);
                var strategyId = magic > 0 ? $"mt5-{login}-{magic}" : $"mt5-{login}";
                var displayName = !string.IsNullOrWhiteSpace(label?.Name)
                    ? label.Name
                    : singleStrategyOnAccount ? accountBaseName : $"{accountBaseName} [Magic {magic}]";

                var primarySymbol = stratPos.FirstOrDefault()?.Symbol
                    ?? roundTrips.GroupBy(t => t.Symbol).OrderByDescending(g => g.Count()).FirstOrDefault()?.Key
                    ?? FirstNonEmpty(acc.PrimarySymbol, label?.PrimarySymbol)
                    ?? "XAUUSD";

                double? authBal = singleStrategyOnAccount ? acc.Balance : null;
                double? authEq = singleStrategyOnAccount ? acc.Equity : null;
                var dayStartEq = _drawdowns.GetDayStartEquity(strategyId, nowUtc);

                var analysis = QuantMetricsEngine.AnalyzeStrategy(
                    strategyId: strategyId,
                    name: displayName,
                    accountLogin: login,
                    // The exporter does not write the account group; unknown stays unknown (never a guessed test group).
                    accountGroup: string.Empty,
                    magicNumber: magic,
                    primarySymbol: primarySymbol,
                    timeframe: FirstNonEmpty(label?.Timeframe, acc.Timeframe) ?? "M30",
                    tag: FirstNonEmpty(label?.Tag, acc.StrategyTag) ?? string.Empty,
                    status: fresh ? "ONLINE" : "OFFLINE",
                    initialCapital: strategyCapital,
                    roundTrips: roundTrips,
                    openPositions: stratPos,
                    nowUtc: nowUtc,
                    authoritativeBalance: authBal,
                    authoritativeEquity: authEq,
                    capitalFlows: wholeAccount ? laterFlows : null,
                    dayStartEquity: dayStartEq,
                    accountTradeMode: string.IsNullOrWhiteSpace(acc.TradeMode) ? "UNKNOWN" : acc.TradeMode,
                    accountCurrency: acc.Currency ?? string.Empty,
                    positionsComplete: complete,
                    snapshotSequence: nowUtc.ToUnixTimeSeconds(),
                    snapshotComplete: complete);

                next[strategyId] = new CachedBundle(
                    Summary: _drawdowns.Apply(analysis.Summary, DrawdownWatermarks.BasisOf(strategyCapital, stratDeals)),
                    Analysis: analysis,
                    Deals: stratDeals,
                    RoundTrips: roundTrips,
                    OpenPositions: stratPos);
            }
        }

        _bundles = next;
    }

    /// <summary>The exporter writes M15 bars of each terminal's chart symbol (barsM15, broker server time).</summary>
    private IReadOnlyList<OhlcBarDto> ResolveRealBars(string symbol)
    {
        List<(ExporterAccountFile File, int Offset)> files;
        lock (_accounts)
        {
            files = _accounts.Values.Where(a => a.File is not null).Select(a => (a.File!, OffsetFor(a.File!))).ToList();
        }

        foreach (var exact in new[] { true, false })
        {
            foreach (var (file, offset) in files)
            {
                var sym = file.PrimarySymbol ?? string.Empty;
                var match = exact ? string.Equals(sym, symbol, StringComparison.OrdinalIgnoreCase) : SymbolsMatch(sym, symbol);
                if (!match || file.BarsM15 is not { Count: > 0 } bars) continue;
                return bars.Select(b => new OhlcBarDto(b.T - offset, b.O, b.H, b.L, b.C, b.V)).ToList();
            }
        }

        return Array.Empty<OhlcBarDto>();
    }

    private static string? FirstNonEmpty(params string?[] values) =>
        values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v))?.Trim();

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

    // ================= Exporter file contract (TradingX_RealMt5Bridge.mqh) =================

    internal sealed class ExporterAccountFile
    {
        public JsonElement UpdatedUtc { get; set; }
        public ulong Login { get; set; }
        public string? AccountName { get; set; }
        public string? Company { get; set; }
        public string? Server { get; set; }
        public string? Currency { get; set; }
        public string? TradeMode { get; set; }
        public int Leverage { get; set; }
        public string? StrategyName { get; set; }
        public string? StrategyTag { get; set; }
        public string? Timeframe { get; set; }
        public ulong Magic { get; set; }
        public string? PrimarySymbol { get; set; }
        public double Balance { get; set; }
        public double Equity { get; set; }
        public double FloatingPnl { get; set; }
        public double Margin { get; set; }
        public double MarginFree { get; set; }
        public double MarginLevel { get; set; }

        // Optional, not written by the current exporter: honoured when a newer exporter adds them.
        public int? ServerGmtOffsetSec { get; set; }
        public int? ServerUtcOffsetSec { get; set; }
        public bool? Connected { get; set; }
        public bool? PositionsComplete { get; set; }
        public bool? DealsComplete { get; set; }

        public List<ExporterPosition>? Positions { get; set; }
        public List<ExporterDeal>? Deals { get; set; }
        public List<ExporterBar>? BarsM15 { get; set; }

        public int? ServerOffsetSeconds => ServerGmtOffsetSec ?? ServerUtcOffsetSec;

        /// <summary>updatedUtc as unix seconds (current exporter) or an ISO-8601 string.</summary>
        public DateTimeOffset? UpdatedAt() =>
            UpdatedUtc.ValueKind switch
            {
                JsonValueKind.Number when UpdatedUtc.TryGetInt64(out var unix) && unix > 0 => DateTimeOffset.FromUnixTimeSeconds(unix),
                JsonValueKind.String when DateTimeOffset.TryParse(UpdatedUtc.GetString(), CultureInfo.InvariantCulture,
                    DateTimeStyles.AssumeUniversal, out var ts) => ts,
                _ => null
            };
    }

    internal sealed class ExporterPosition
    {
        public ulong PositionId { get; set; }
        public ulong Magic { get; set; }
        public string? Symbol { get; set; }
        public string? Side { get; set; }
        public double Lots { get; set; }
        public double PriceOpen { get; set; }
        public double PriceCurrent { get; set; }
        public double StopLoss { get; set; }
        public double TakeProfit { get; set; }
        public double Profit { get; set; }
        public double Swap { get; set; }
        public long OpenTime { get; set; }
        public string? Comment { get; set; }
    }

    internal sealed class ExporterDeal
    {
        public ulong Ticket { get; set; }
        public ulong Order { get; set; }
        public ulong PositionId { get; set; }
        public ulong Magic { get; set; }
        public string? Symbol { get; set; }
        public string? Side { get; set; }
        public string? Entry { get; set; }
        public double Lots { get; set; }
        public double Price { get; set; }
        public double Sl { get; set; }
        public double Tp { get; set; }
        public double Profit { get; set; }
        public double Commission { get; set; }
        public double Swap { get; set; }
        public double Fee { get; set; }
        public long Time { get; set; }
        public string? Reason { get; set; }
        public string? Comment { get; set; }
    }

    internal sealed class ExporterBar
    {
        public long T { get; set; }
        public double O { get; set; }
        public double H { get; set; }
        public double L { get; set; }
        public double C { get; set; }
        public double V { get; set; }
    }
}
