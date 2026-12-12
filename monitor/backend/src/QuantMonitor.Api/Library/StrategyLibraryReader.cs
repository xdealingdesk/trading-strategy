using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Library;

/// <summary>An instance of the library as of the last poll (immutable).</summary>
public sealed record LibraryInstanceView(
    long Magic,
    string TraderId,
    TxStrategyFile Snapshot,
    string RunMode,
    AccountMoney Money,             // the account rule shared with the monitor accounts (AccountClassifier)
    bool Online,
    DateTimeOffset UpdatedUtc,
    string BrokerSymbol,
    string Symbol,                  // arena symbol when the arena lists it, otherwise the canonical broker name
    string? ArenaSymbol,
    double? ValuePerUnitUsd,
    DateTimeOffset StageSinceUtc,
    IReadOnlyList<TxSignalRow> Signals,   // oldest first, bounded
    IReadOnlyList<TxTradeRow> Trades,     // oldest first, bounded
    double RealizedNet30d)
{
    public string Name => string.IsNullOrWhiteSpace(Snapshot.StrategyName) ? Snapshot.StrategyId ?? $"Strategy {Magic}" : Snapshot.StrategyName!;

    /// <summary>
    /// Real money only when the EA sends real orders (LIVE) on a verified real-money account. SHADOW is virtual, LIVE
    /// on a demo / contest / test account trades play money, and LIVE on an unverified account is not established:
    /// all of them are simulated and must be labelled as such.
    /// </summary>
    public bool IsSimulated => !(RunMode == "LIVE" && RealAccount);

    /// <summary>The account trades verified real money (see <see cref="AccountClassifier"/>).</summary>
    public bool RealAccount => Money == AccountMoney.Real;

    public string AccountKindFor(string mode) => mode switch
    {
        "LIVE" => AccountClassifier.KindOf(Money),
        "SHADOW" => AccountKinds.ShadowStrategy,
        _ => AccountKinds.Unverified
    };
}

/// <summary>A signal row read in this poll. History = it was already in the file when the reader first saw it.</summary>
public sealed record LibraryNewSignal(LibraryInstanceView Instance, TxSignalRow Row, bool History, double? RealizedNet);

public sealed record LibraryPoll(IReadOnlyList<LibraryInstanceView> Instances, IReadOnlyList<LibraryNewSignal> Signals);

/// <summary>
/// Reads the strategy library telemetry (MetaQuotes Common\Files) every few seconds: the latest snapshot per magic,
/// a bounded tail of signals and trades per magic, contract specs and backtest summaries. Never exposes the MT5
/// login, server or the folder. Read-only: it never writes a telemetry file.
/// </summary>
public sealed partial class StrategyLibraryReader : BackgroundService, IBrokerContractSource, ILibraryInstanceDirectory
{
    private const string MarketSymbolsFile = "tx_market_symbols.json";
    private const string BacktestsFile = "tx_backtests.json";
    private const string CoverageFile = "tx_research_coverage.json";

    private sealed class Instance(long magic, string dir)
    {
        public long Magic { get; } = magic;
        public TxStrategyFile? Snapshot;
        public (long Length, DateTime Mtime) JsonStamp;
        public DateTime JsonMtimeUtc;
        public readonly CsvTail Signals = new(Path.Combine(dir, $"tx_signals_{magic}.csv"));
        public readonly CsvTail Trades = new(Path.Combine(dir, $"tx_trades_{magic}.csv"));
        public readonly List<TxSignalRow> SignalRows = [];
        public readonly List<(TxTradeRow Row, double CumulativeNet)> TradeRows = [];
        public double CumulativeNet;
        public readonly SortedDictionary<DateTimeOffset, double> WindowNetByTime = [];
        public double WindowNet;
        public bool SignalsLoaded;
        public (DateTimeOffset Utc, long Seq) SignalHighWater;
        public string? Stage;
        public DateTimeOffset StageSince;
    }

    private readonly StrategyLibraryOptions _options;
    private readonly SymbolCatalog _catalog;
    private readonly TimeProvider _time;
    private readonly ILogger<StrategyLibraryReader> _logger;
    private readonly AccountClassifier _classifier;
    private readonly object _sync = new();
    private readonly Dictionary<long, Instance> _instances = [];
    private Dictionary<string, TxMarketSymbol> _symbolsByName = new(StringComparer.OrdinalIgnoreCase);
    private Dictionary<string, TxMarketSymbol> _symbolsByCanonical = new(StringComparer.OrdinalIgnoreCase);
    private string? _accountCurrency;
    private int? _serverGmtOffset;
    private (long, DateTime) _marketStamp;
    private (long, DateTime) _backtestStamp;
    private (long, DateTime) _coverageStamp;
    private IReadOnlyList<LibraryCoverageGapDto> _coverageGaps = [];
    private TxBacktestsFile _backtests = new("", 0, []);
    private IReadOnlyList<LibraryBacktestGroupDto> _reportGroups = [];
    private volatile IReadOnlyList<LibraryInstanceView> _views = [];

    public StrategyLibraryReader(
        IOptions<StrategyLibraryOptions> options, SymbolCatalog catalog, TimeProvider time, ILogger<StrategyLibraryReader> logger,
        AccountClassifier? classifier = null)
    {
        _options = options.Value;
        _catalog = catalog;
        _time = time;
        _logger = logger;
        _classifier = classifier ?? new AccountClassifier(new AccountClassificationOptions(), _options.TestAccountLogins);
    }

    bool ILibraryInstanceDirectory.Publishes(ulong login, ulong magic)
    {
        foreach (var v in _views)
        {
            var instanceLogin = v.Snapshot.Login;
            if (magic > 0)
            {
                if (v.Magic == (long)magic && (instanceLogin <= 0 || instanceLogin == (long)login)) return true;
            }
            else if (instanceLogin > 0 && instanceLogin == (long)login)
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>Raised after every poll (outside the reader's lock).</summary>
    public event Action<LibraryPoll>? Polled;

    public bool Configured => _options.IsEnabled() && Directory.Exists(_options.ResolveTelemetryDir());

    public IReadOnlyList<LibraryInstanceView> Instances => _views;

    /// <summary>Broker clock offset (server time − UTC) reported by the market feed EA, when known.</summary>
    public int? ServerGmtOffsetSeconds { get { lock (_sync) return _serverGmtOffset; } }

    int? IBrokerContractSource.ServerUtcOffsetSeconds => ServerGmtOffsetSeconds;

    [GeneratedRegex(@"^tx_strategy_(\d+)\.json$", RegexOptions.CultureInvariant)]
    private static partial Regex StrategyFileName();

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_options.IsEnabled())
        {
            _logger.LogInformation("Strategy library: disabled (StrategyLibrary:Enabled=false or no telemetry folder).");
            return;
        }

        var interval = TimeSpan.FromSeconds(Math.Clamp(_options.PollSeconds, 1, 60));
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                PollOnce();
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Strategy library poll failed.");
            }

            try
            {
                await Task.Delay(interval, _time, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    /// <summary>One read of the telemetry folder. Public for tests.</summary>
    public LibraryPoll PollOnce()
    {
        var dir = _options.ResolveTelemetryDir();
        var now = _time.GetUtcNow();
        var raw = new List<(Instance Instance, TxSignalRow Row, bool History)>();
        LibraryPoll poll;

        lock (_sync)
        {
            if (Directory.Exists(dir))
            {
                ReadMarketSymbols(Path.Combine(dir, MarketSymbolsFile));
                ReadBacktests(Path.Combine(dir, BacktestsFile));
                ReadCoverage(Path.Combine(dir, CoverageFile));

                var seen = new HashSet<long>();
                foreach (var file in Directory.EnumerateFiles(dir, "tx_strategy_*.json", SearchOption.TopDirectoryOnly))
                {
                    var match = StrategyFileName().Match(Path.GetFileName(file));
                    if (!match.Success || !long.TryParse(match.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var magic)) continue;

                    if (!_instances.TryGetValue(magic, out var instance)) _instances[magic] = instance = new Instance(magic, dir);
                    var previous = instance.Snapshot;
                    ReadSnapshot(instance, file, now);
                    if (instance.Snapshot is null) continue;
                    if (previous is not null && LedgerIdentity(previous) != LedgerIdentity(instance.Snapshot))
                    {
                        // A mode or strategy change re-reads the matching ledger as history, never as new copy events.
                        instance = new Instance(magic, dir) { Snapshot = instance.Snapshot, JsonStamp = instance.JsonStamp,
                            JsonMtimeUtc = instance.JsonMtimeUtc, Stage = instance.Stage, StageSince = instance.StageSince };
                        _instances[magic] = instance;
                    }

                    seen.Add(magic);
                    ReadTrades(instance, now);
                    ReadSignals(instance, raw, now);
                }

                // A strategy whose telemetry file is gone left the library.
                foreach (var gone in _instances.Keys.Where(m => !seen.Contains(m)).ToList()) _instances.Remove(gone);
            }
            else
            {
                _instances.Clear();
            }

            var views = _instances.Values.OrderBy(i => i.Magic).Select(i => ToView(i, now)).ToList();
            var byMagic = views.ToDictionary(v => v.Magic);
            _views = views;
            poll = new LibraryPoll(views, raw
                .Where(r => byMagic.ContainsKey(r.Instance.Magic))
                .Select(r => new LibraryNewSignal(byMagic[r.Instance.Magic], r.Row, r.History, RealizedNetOf(r.Instance, r.Row)))
                .ToList());
        }

        try
        {
            Polled?.Invoke(poll);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Strategy library subscriber failed.");
        }

        return poll;
    }

    // ======================= files =======================

    private static (long, DateTime) Stamp(string path)
    {
        var info = new FileInfo(path);
        return info.Exists ? (info.Length, info.LastWriteTimeUtc) : (-1, DateTime.MinValue);
    }

    private void ReadSnapshot(Instance instance, string path, DateTimeOffset now)
    {
        var stamp = Stamp(path);
        if (instance.Snapshot is not null && stamp == instance.JsonStamp) return;

        // Atomic replace by the EA: a read can still race with the rename. Retry once, keep the last good snapshot.
        for (var attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                var bytes = TelemetryParser.ReadShared(path);
                var parsed = bytes is null ? null : TelemetryParser.ParseStrategy(bytes);
                if (parsed is null) break;
                if (parsed.Magic == 0) parsed.Magic = instance.Magic;
                if (parsed.Magic != instance.Magic) break;

                instance.Snapshot = parsed;
                instance.JsonStamp = stamp;
                instance.JsonMtimeUtc = stamp.Item2;
                var stage = (parsed.Stage ?? string.Empty).ToUpperInvariant();
                if (stage != instance.Stage)
                {
                    instance.Stage = stage;
                    instance.StageSince = TelemetryParser.ParseUtc(parsed.UpdatedUtc) ?? now;
                }

                return;
            }
            catch (System.Text.Json.JsonException)
            {
                if (attempt == 0) Thread.Sleep(50);
            }
        }

        _logger.LogDebug("Strategy library: telemetry of {Magic} not readable right now; keeping the last good snapshot.", instance.Magic);
    }

    private void ReadTrades(Instance instance, DateTimeOffset now)
    {
        var lines = instance.Trades.ReadNewLines(out var restarted);
        if (restarted)
        {
            instance.TradeRows.Clear();
            instance.CumulativeNet = 0;
            instance.WindowNetByTime.Clear();
            instance.WindowNet = 0;
        }

        var cutoff = now.AddDays(-ArenaReturns.WindowDays);
        foreach (var expired in instance.WindowNetByTime.TakeWhile(p => p.Key < cutoff).ToArray())
        {
            instance.WindowNet -= expired.Value;
            instance.WindowNetByTime.Remove(expired.Key);
        }
        if (lines is null || lines.Count == 0 || instance.Trades.Header is null) return;
        var header = TelemetryParser.HeaderIndex(instance.Trades.Header);
        foreach (var line in lines)
        {
            if (TelemetryParser.ParseTrade(header, line) is not { } row ||
                !MatchesLedger(instance, row.Magic, row.StrategyId, row.Symbol, row.Mode)) continue;
            instance.CumulativeNet += row.Net;
            instance.TradeRows.Add((row, instance.CumulativeNet));
            if (row.ExitUtc >= cutoff)
            {
                instance.WindowNetByTime[row.ExitUtc] = instance.WindowNetByTime.GetValueOrDefault(row.ExitUtc) + row.Net;
                instance.WindowNet += row.Net;
            }
        }

        var max = Math.Max(10, _options.MaxTradesPerStrategy);
        if (instance.TradeRows.Count > max) instance.TradeRows.RemoveRange(0, instance.TradeRows.Count - max);
    }

    private void ReadSignals(Instance instance, List<(Instance, TxSignalRow, bool)> output, DateTimeOffset now)
    {
        var lines = instance.Signals.ReadNewLines(out var restarted);
        if (lines is null) return;   // not readable right now: nothing is decided until it is

        if (restarted)
        {
            instance.SignalRows.Clear();
        }

        // Rows that were in the file when the reader first saw it are history, never fresh events.
        var history = !instance.SignalsLoaded;
        instance.SignalsLoaded = true;
        if (lines.Count == 0 || instance.Signals.Header is null) return;

        var header = TelemetryParser.HeaderIndex(instance.Signals.Header);
        foreach (var line in lines)
        {
            if (TelemetryParser.ParseSignal(header, line) is not { } row ||
                !MatchesLedger(instance, row.Magic, row.StrategyId, row.Symbol, row.Mode)) continue;
            instance.SignalRows.Add(row);
            var cursor = (row.Utc, row.Seq);
            var known = cursor.CompareTo(instance.SignalHighWater) <= 0;
            if (!known) instance.SignalHighWater = cursor;
            output.Add((instance, row, history || known));
        }

        var max = Math.Max(10, _options.MaxSignalsPerStrategy);
        if (instance.SignalRows.Count > max) instance.SignalRows.RemoveRange(0, instance.SignalRows.Count - max);
    }

    private static (long Login, string? Id, string? Symbol, string? Mode) LedgerIdentity(TxStrategyFile s) =>
        (s.Login, s.StrategyId, s.Symbol, s.RunMode);

    private static bool MatchesLedger(Instance instance, long magic, string strategyId, string symbol, string mode) =>
        instance.Magic == magic && string.Equals(instance.Snapshot!.StrategyId, strategyId, StringComparison.Ordinal) &&
        string.Equals(instance.Snapshot.Symbol, symbol, StringComparison.OrdinalIgnoreCase) &&
        string.Equals(instance.Snapshot.RunMode, mode, StringComparison.OrdinalIgnoreCase);

    private void ReadMarketSymbols(string path)
    {
        var stamp = Stamp(path);
        if (stamp == _marketStamp) return;
        try
        {
            var bytes = TelemetryParser.ReadShared(path);
            if (bytes is null)
            {
                _symbolsByName.Clear();
                _symbolsByCanonical.Clear();
                _accountCurrency = null;
                _serverGmtOffset = null;
                // Retry a transient sharing failure even if the file's stamp did not change.
                _marketStamp = stamp.Item1 < 0 ? stamp : default;
                return;
            }

            var file = TelemetryParser.ParseMarketSymbols(bytes);
            if (file?.Symbols is null) return;
            var byName = new Dictionary<string, TxMarketSymbol>(StringComparer.OrdinalIgnoreCase);
            var byCanonical = new Dictionary<string, TxMarketSymbol>(StringComparer.OrdinalIgnoreCase);
            foreach (var s in file.Symbols)
            {
                if (string.IsNullOrWhiteSpace(s.Name)) continue;
                byName[s.Name.Trim()] = s;
                byCanonical.TryAdd(string.IsNullOrWhiteSpace(s.Canonical) ? StripSuffix(s.Name) : s.Canonical.Trim(), s);
            }

            _symbolsByName = byName;
            _symbolsByCanonical = byCanonical;
            _accountCurrency = file.AccountCurrency;
            _serverGmtOffset = file.ServerGmtOffsetSec;
            _marketStamp = stamp;
        }
        catch (System.Text.Json.JsonException)
        {
            // Being replaced: read again next poll, keep the last good table.
        }
    }

    private void ReadBacktests(string path)
    {
        var stamp = Stamp(path);
        if (stamp == _backtestStamp) return;
        try
        {
            var bytes = TelemetryParser.ReadShared(path);
            if (bytes is null && stamp.Item1 >= 0) return;  // Sharing violation: keep last good data and retry.
            _backtests = bytes is null ? new TxBacktestsFile("", 0, []) : TelemetryParser.ParseBacktests(bytes);
            _reportGroups = GroupBacktests(_backtests.Results);
            if (_backtests.RejectedRows > 0)
                _logger.LogWarning("Excluded {Count} invalid rows from the MT5 backtest archive.", _backtests.RejectedRows);
            _backtestStamp = stamp;
        }
        catch (System.Text.Json.JsonException)
        {
            // keep the last good file
        }
    }

    private void ReadCoverage(string path)
    {
        var stamp = Stamp(path);
        if (_coverageStamp == stamp) return;
        if (stamp.Item1 < 0) { _coverageGaps = []; _coverageStamp = stamp; return; }
        if (TelemetryParser.ReadShared(path) is not { } bytes) return;
        try
        {
            _coverageGaps = TelemetryParser.ParseCoverageGaps(bytes);
            _coverageStamp = stamp;
        }
        catch (System.Text.Json.JsonException)
        {
            // A malformed or partially replaced optional file cannot affect reports or forward instances.
        }
    }

    // ======================= symbols / contracts =======================

    private static string StripSuffix(string brokerSymbol)
    {
        var s = brokerSymbol.Trim();
        return s.EndsWith('.') ? s.TrimEnd('.') : s;
    }

    /// <summary>Canonical broker name ("AUDCAD." → "AUDCAD") from tx_market_symbols.json, falling back to trimming a trailing '.'.</summary>
    private string CanonicalOf(string brokerSymbol) =>
        _symbolsByName.TryGetValue(brokerSymbol.Trim(), out var s) && !string.IsNullOrWhiteSpace(s.Canonical)
            ? s.Canonical.Trim()
            : StripSuffix(brokerSymbol);

    private TxMarketSymbol? ContractOf(string brokerOrCanonical)
    {
        var key = brokerOrCanonical.Trim();
        if (_symbolsByName.TryGetValue(key, out var s) || _symbolsByCanonical.TryGetValue(key, out s)
            || _symbolsByCanonical.TryGetValue(StripSuffix(key), out s))
        {
            return s;
        }

        // Arena name of a broker symbol with another name (WTI ↔ USOil).
        return _symbolsByCanonical.Values.FirstOrDefault(c =>
            string.Equals(_catalog.ResolveArenaSymbol(c.Canonical ?? c.Name), key, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>USD per 1.0 price move for one lot at the broker (value_per_unit), or null when unknown / not USD.</summary>
    public double? ValuePerUnitUsd(string brokerOrCanonicalSymbol)
    {
        if (string.IsNullOrWhiteSpace(brokerOrCanonicalSymbol)) return null;
        lock (_sync)
        {
            if (!string.Equals(_accountCurrency, "USD", StringComparison.OrdinalIgnoreCase)) return null;
            return ContractOf(brokerOrCanonicalSymbol)?.ValuePerUnit is double v && v > 0 && double.IsFinite(v) ? v : null;
        }
    }

    // ======================= views and DTOs =======================

    public static string TraderIdOf(long magic) => $"lib-{magic}";

    private LibraryInstanceView ToView(Instance i, DateTimeOffset now)
    {
        var snap = i.Snapshot!;
        var broker = snap.Symbol ?? string.Empty;
        var canonical = CanonicalOf(broker);
        var arena = _catalog.ResolveArenaSymbol(canonical);
        if (arena is not null && !_catalog.TryGetListed(arena, out _)) arena = null;
        var updated = TelemetryParser.ParseUtc(snap.UpdatedUtc) ?? new DateTimeOffset(i.JsonMtimeUtc, TimeSpan.Zero);
        var age = now - updated;
        var freshnessWindow = TimeSpan.FromSeconds(Math.Max(5, _options.StaleSeconds));
        var online = age >= -freshnessWindow && age <= freshnessWindow;
        var vpu = ValuePerUnitUsd(broker);

        return new LibraryInstanceView(
            Magic: i.Magic,
            TraderId: TraderIdOf(i.Magic),
            Snapshot: snap,
            RunMode: string.Equals(snap.RunMode, "LIVE", StringComparison.OrdinalIgnoreCase) ? "LIVE" : (snap.RunMode ?? "SHADOW").ToUpperInvariant(),
            Money: _classifier.Classify(snap.Login, snap.AccountMode),
            Online: online,
            UpdatedUtc: updated,
            BrokerSymbol: broker,
            Symbol: arena ?? canonical,
            ArenaSymbol: arena,
            ValuePerUnitUsd: vpu,
            StageSinceUtc: i.StageSince == default ? updated : i.StageSince,
            Signals: i.SignalRows.ToList(),
            Trades: i.TradeRows.Select(t => t.Row).ToList(), RealizedNet30d: i.WindowNet);
    }

    private static double? RealizedNetOf(Instance instance, TxSignalRow row)
    {
        if (row.IsOpen || row.Ticket is null) return null;
        double? net = null;
        for (var k = instance.TradeRows.Count - 1; k >= 0; k--)
        {
            var close = instance.TradeRows[k].Row;
            if (close.Ticket != row.Ticket || close.ExitUtc != row.Utc || close.ExitPrice != row.Price ||
                close.Lots != row.Lots || close.Side != (row.IsLong ? "LONG" : "SHORT")) continue;
            if (net.HasValue) return null;  // Two indistinguishable partial fills need a broker deal ID.
            net = close.Net;
        }

        return net;
    }

    public LibraryStatusDto GetStatus()
    {
        var views = _views;
        var last = views.Count == 0 ? (DateTimeOffset?)null : views.Max(v => v.UpdatedUtc);
        return new LibraryStatusDto(Configured, views.Count, views.Count(v => v.Online), last is null ? null : TelemetryParser.FormatUtc(last.Value));
    }

    public IReadOnlyList<LibraryStrategyDto> GetStrategies()
    {
        lock (_sync) return _views.Select(ToDto).ToList();
    }

    public LibraryArchiveDto GetArchive()
    {
        lock (_sync) return new LibraryArchiveDto(_backtests.RejectedRows, _reportGroups, _coverageGaps);
    }

    private static List<LibraryBacktestGroupDto> GroupBacktests(IEnumerable<TxBacktestResult> reports)
    {
        var groups = new List<LibraryBacktestGroupDto>();
        foreach (var bucket in reports.GroupBy(r => (r.Magic, r.Ea, r.Symbol, r.Timeframe)))
        {
            var ids = bucket.Select(b => b.StrategyId).Where(id => id.Length > 0).Distinct().Take(2).ToArray();
            var legacyGroup = ids.Length == 1 ? ids[0] : string.Empty;
            foreach (var g in bucket.GroupBy(b => b.StrategyId.Length == 0 ? legacyGroup : b.StrategyId))
                groups.Add(new(bucket.Key.Magic, bucket.Key.Ea, g.Key, bucket.Key.Symbol, bucket.Key.Timeframe,
                    g.OrderByDescending(b => TelemetryParser.ParseUtc(b.To)).Select(BacktestDto).ToList()));
        }
        return groups.OrderBy(g => g.Magic).ThenBy(g => g.Symbol).ThenBy(g => g.Ea).ThenBy(g => g.StrategyId).ToList();
    }

    public LibraryStrategyDetailDto? GetStrategy(long magic)
    {
        lock (_sync)
        {
            var view = _views.FirstOrDefault(v => v.Magic == magic);
            if (view is null || !_instances.TryGetValue(magic, out var instance)) return null;

            var positions = (view.Snapshot.Positions ?? [])
                .Select(p => new LibraryPositionDto(
                    p.Ticket, (p.Side ?? string.Empty).ToUpperInvariant(), p.Lots, p.Price, NullIfZero(p.Sl), NullIfZero(p.Tp),
                    FormatOrEmpty(p.OpenedUtc), p.Pnl))
                .ToList();

            var signals = view.Signals.AsEnumerable().Reverse().Take(100).Select(r => ToSignalDto(view, r)).ToList();
            var trades = view.Trades.AsEnumerable().Reverse().Take(200).Select(t => ToTradeDto(view, t)).ToList();

            var allocated = view.Snapshot.AllocatedCapital;
            var curve = new List<LibraryEquityPointDto>(instance.TradeRows.Count + 1);
            if (instance.TradeRows.Count > 0)
            {
                var (first, firstCum) = instance.TradeRows[0];
                curve.Add(new LibraryEquityPointDto(
                    TelemetryParser.FormatUtc(first.EntryUtc ?? first.ExitUtc), Math.Round(allocated + firstCum - first.Net, 2)));
                curve.AddRange(instance.TradeRows.Select(t =>
                    new LibraryEquityPointDto(TelemetryParser.FormatUtc(t.Row.ExitUtc), Math.Round(allocated + t.CumulativeNet, 2))));
            }

            return new LibraryStrategyDetailDto(ToDto(view), positions, signals, trades, curve);
        }
    }

    public IReadOnlyList<LibrarySignalDto> GetSignals(int limit)
    {
        limit = Math.Clamp(limit, 1, 200);
        lock (_sync)
        {
            return _views
                .SelectMany(v => v.Signals.Select(r => (View: v, Row: r)))
                .OrderByDescending(x => x.Row.Utc).ThenByDescending(x => x.Row.Seq).ThenBy(x => x.View.Magic)
                .Take(limit)
                .Select(x => ToSignalDto(x.View, x.Row))
                .ToList();
        }
    }

    private LibraryStrategyDto ToDto(LibraryInstanceView v)
    {
        var s = v.Snapshot;
        var side = (s.Position?.Side ?? "FLAT").ToUpperInvariant();
        var last = s.LastSignal is { Action: { Length: > 0 } action }
            ? new LibraryLastSignalDto(action.ToUpperInvariant(), FormatOrEmpty(s.LastSignal.Utc), s.LastSignal.Price, s.LastSignal.Reason ?? string.Empty)
            : null;

        return new LibraryStrategyDto(
            Magic: v.Magic,
            StrategyId: s.StrategyId ?? string.Empty,
            Name: v.Name,
            Family: (s.Family ?? string.Empty).ToUpperInvariant(),
            RiskClass: (s.RiskClass ?? string.Empty).ToUpperInvariant(),
            RunMode: v.RunMode,
            IsSimulated: v.IsSimulated,
            AccountKind: v.AccountKindFor(v.RunMode),
            Symbol: v.Symbol,
            Timeframe: s.Timeframe ?? string.Empty,
            Online: v.Online,
            UpdatedUtc: TelemetryParser.FormatUtc(v.UpdatedUtc),
            Stage: (s.Stage ?? string.Empty).ToUpperInvariant(),
            Score: s.Score,
            Bias: string.IsNullOrWhiteSpace(s.Bias) ? "NEUTRAL" : s.Bias.ToUpperInvariant(),
            TriggerPrice: NullIfZero(s.TriggerPrice),
            Note: s.Note ?? string.Empty,
            Halted: s.Halted,
            HaltReason: string.IsNullOrWhiteSpace(s.HaltReason) ? null : s.HaltReason,
            Position: new LibraryPositionSummaryDto(
                side, s.Position?.Layers ?? 0, s.Position?.Lots ?? 0,
                side == "FLAT" ? null : NullIfZero(s.Position?.AvgPrice ?? 0), s.Position?.FloatingPnl ?? 0),
            AllocatedCapital: s.AllocatedCapital,
            Equity: s.Equity,
            RealizedPnl: s.RealizedPnl,
            ReturnPct: s.ReturnPct,
            TodayPnl: s.TodayPnl,
            TodayTrades: s.TodayTrades,
            TotalTrades: s.TotalTrades,
            WinRatePct: s.WinRatePct,
            ProfitFactor: s.ProfitFactor,
            DrawdownPct: s.DrawdownPct,
            MaxDrawdownPct: s.MaxDrawdownPct,
            LastSignal: last,
            TraderId: v.TraderId,
            Backtests: ForwardReports(v),
            Copyable: v.ArenaSymbol is not null,
            CopyBlockedReason: v.ArenaSymbol is null ? $"{v.Symbol} 暂未纳入模拟盘可交易品种列表。" : null,
            Execution: new LibraryExecutionDto(EntryCheck(v), s.CoreVersion, s.QuotesFresh, s.EntryWindowOpen,
                s.DayBlocked, s.TerminalAlgoAllowed, s.EaAlgoAllowed),
            HasGrossLoss: s.GrossLoss is double loss ? loss > 0 : null,
            HasGrossProfit: s.GrossProfit is double profit ? profit > 0 : null);
    }

    private IReadOnlyList<LibraryBacktestDto> ForwardReports(LibraryInstanceView v)
    {
        var candidates = _reportGroups.Where(g => g.Magic == v.Magic &&
            (g.Timeframe.Length == 0 || string.Equals(g.Timeframe, v.Snapshot.Timeframe, StringComparison.OrdinalIgnoreCase)) &&
            (g.Symbol.Length == 0 || string.Equals(g.Symbol, v.Symbol, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(CanonicalOf(g.Symbol), CanonicalOf(v.BrokerSymbol), StringComparison.OrdinalIgnoreCase))).ToList();
        return candidates.Where(g => g.StrategyId == v.Snapshot.StrategyId || (g.StrategyId.Length == 0 && candidates.Count == 1))
            .SelectMany(g => g.Runs).OrderBy(b => TelemetryParser.ParseUtc(b.ToUtc)).ToList();
    }

    private static LibraryBacktestDto BacktestDto(TxBacktestResult b) => new(
        b.Label, DateOrRaw(b.From), DateOrRaw(b.To), b.Engine, b.Model, b.Trades,
        b.Trades > 0 ? Math.Round(b.Wins * 100.0 / b.Trades, 2) : 0, b.NetPnl,
        b.Deposit > 0 ? Math.Round(b.NetPnl / b.Deposit * 100.0, 2) : null, b.ProfitFactor, b.MaxDrawdownPct,
        b.Halted, b.EndFloatingPnl, b.EndFloatingPnl is double f ? Math.Round(b.NetPnl + f, 2) : null,
        b.Deposit > 0 && b.EndFloatingPnl is double end ? Math.Round((b.NetPnl + end) / b.Deposit * 100.0, 2) : null,
        b.Deposit > 0 ? b.Deposit : null, b.ExpertSha256, b.InputsSha256, b.Leverage, b.StrategyId,
        b.HistoryQualityPct, b.HtmlSha256);

    // These are the observable TxCore gates. Strategy-specific filters and broker acceptance are evaluated later.
    private static string EntryCheck(LibraryInstanceView v)
    {
        var s = v.Snapshot;
        if (!v.Online) return "STALE";
        if (s.Halted) return "HALTED";
        if (s.DayBlocked == true) return "DAILY_LOSS";
        if (v.RunMode == "LIVE" && (s.TerminalAlgoAllowed == false || s.EaAlgoAllowed == false)) return "ALGO_DISABLED";
        if (s.EntryWindowOpen == false) return "OUTSIDE_WINDOW";
        if (s.QuotesFresh == false) return "STALE_QUOTE";
        if (v.RunMode is not ("LIVE" or "SHADOW") || s.DayBlocked is null || s.EntryWindowOpen is null || s.QuotesFresh is null ||
            (v.RunMode == "LIVE" && (s.TerminalAlgoAllowed is null || s.EaAlgoAllowed is null))) return "UNKNOWN";
        return "CHECKS_PASSED";
    }

    private LibrarySignalDto ToSignalDto(LibraryInstanceView v, TxSignalRow r) =>
        new(TelemetryParser.FormatUtc(r.Utc), r.Seq, v.Magic, string.IsNullOrEmpty(r.StrategyId) ? v.Snapshot.StrategyId ?? string.Empty : r.StrategyId,
            v.Name, DisplaySymbol(r.Symbol, v), r.Action, r.Price, r.Lots, NullIfZero(r.Sl), NullIfZero(r.Tp), r.Reason, r.Ticket,
            r.Mode != "LIVE" || !v.RealAccount, v.AccountKindFor(r.Mode));

    private LibraryTradeDto ToTradeDto(LibraryInstanceView v, TxTradeRow t) =>
        new(TelemetryParser.FormatUtc(t.ExitUtc), v.Magic, string.IsNullOrEmpty(t.StrategyId) ? v.Snapshot.StrategyId ?? string.Empty : t.StrategyId,
            DisplaySymbol(t.Symbol, v), t.Ticket, t.Side, t.Lots, t.EntryUtc is null ? string.Empty : TelemetryParser.FormatUtc(t.EntryUtc.Value),
            t.EntryPrice, t.ExitPrice, NullIfZero(t.Sl), NullIfZero(t.Tp), t.Gross, t.Commission, t.Swap, t.Net, t.Reason,
            t.Mode != "LIVE" || !v.RealAccount, v.AccountKindFor(t.Mode));

    private string DisplaySymbol(string brokerSymbol, LibraryInstanceView v)
    {
        if (string.IsNullOrWhiteSpace(brokerSymbol) || string.Equals(brokerSymbol, v.BrokerSymbol, StringComparison.OrdinalIgnoreCase)) return v.Symbol;
        var canonical = CanonicalOf(brokerSymbol);
        return _catalog.ResolveArenaSymbol(canonical) ?? canonical;
    }

    private static double? NullIfZero(double value) => value == 0 || !double.IsFinite(value) ? null : value;

    private static string FormatOrEmpty(string? utc) =>
        TelemetryParser.ParseUtc(utc) is { } t ? TelemetryParser.FormatUtc(t) : string.Empty;

    private static string DateOrRaw(string text) =>
        TelemetryParser.ParseUtc(text) is { } t ? TelemetryParser.FormatUtc(t) : text;
}
