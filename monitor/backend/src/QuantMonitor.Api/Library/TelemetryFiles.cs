using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Library;

// Formats: mql5/README.md "Telemetry contract" and mql5/Include/TradingX/TxCore.mqh (read-only for this API).
// Login is used privately to classify designated test accounts and is never included in response DTOs.

public sealed class TxStrategyFile
{
    public string? CoreVersion { get; set; }
    public bool? QuotesFresh { get; set; }
    public bool? TerminalAlgoAllowed { get; set; }
    public bool? EaAlgoAllowed { get; set; }
    public bool? DayBlocked { get; set; }
    public bool? EntryWindowOpen { get; set; }
    public long Magic { get; set; }
    public string? StrategyId { get; set; }
    public string? StrategyName { get; set; }
    public string? Family { get; set; }
    public string? RiskClass { get; set; }
    public string? RunMode { get; set; }
    public long Login { get; set; }
    public string? Server { get; set; }
    public bool? RealAccountUnlocked { get; set; }
    /// <summary>MT5 trade mode of the account: "DEMO" | "CONTEST" | "REAL" (not an identifier).</summary>
    public string? AccountMode { get; set; }
    public string? Symbol { get; set; }
    public string? Timeframe { get; set; }
    public string? UpdatedUtc { get; set; }
    public string? Stage { get; set; }
    public double Score { get; set; }
    public string? Bias { get; set; }
    public double TriggerPrice { get; set; }
    public string? Note { get; set; }
    public bool Halted { get; set; }
    public string? HaltReason { get; set; }
    public TxPositionSummary? Position { get; set; }
    public List<TxOpenPosition>? Positions { get; set; }
    public double AllocatedCapital { get; set; }
    public double Equity { get; set; }
    public double RealizedPnl { get; set; }
    public double ReturnPct { get; set; }
    public double TodayPnl { get; set; }
    public int TodayTrades { get; set; }
    public int TotalTrades { get; set; }
    public double WinRatePct { get; set; }
    public double ProfitFactor { get; set; }
    public double? GrossLoss { get; set; }
    public double? GrossProfit { get; set; }
    public double? PeakEquity { get; set; }
    internal bool HasDrawdown { get; private set; }
    internal bool HasMaxDrawdown { get; private set; }
    public double DrawdownPct { get; set { field = value; HasDrawdown = true; } }
    public double MaxDrawdownPct { get; set { field = value; HasMaxDrawdown = true; } }
    public TxLastSignal? LastSignal { get; set; }
}

public sealed class TxPositionSummary
{
    public string? Side { get; set; }
    public int Layers { get; set; }
    public double Lots { get; set; }
    public double AvgPrice { get; set; }
    public double FloatingPnl { get; set; }
}

public sealed class TxOpenPosition
{
    public long Ticket { get; set; }
    public string? Side { get; set; }
    public double Lots { get; set; }
    public double Price { get; set; }
    public double Sl { get; set; }
    public double Tp { get; set; }
    public string? OpenedUtc { get; set; }
    public double Pnl { get; set; }
}

public sealed class TxLastSignal
{
    public long Seq { get; set; }
    public string? Action { get; set; }
    public string? Utc { get; set; }
    public double Price { get; set; }
    public string? Reason { get; set; }
}

public sealed class TxMarketSymbolsFile
{
    public string? AccountCurrency { get; set; }
    public int? ServerGmtOffsetSec { get; set; }
    public List<TxMarketSymbol>? Symbols { get; set; }
}

public sealed class TxMarketSymbol
{
    public string? Name { get; set; }
    public string? Canonical { get; set; }
    public int Digits { get; set; }
    public double ContractSize { get; set; }
    public double VolumeMin { get; set; }
    public double VolumeStep { get; set; }
    public double VolumeMax { get; set; }

    /// <summary>Account currency per 1.0 price move for one lot (measured with OrderCalcProfit). Never use tick_value.</summary>
    public double ValuePerUnit { get; set; }

    public double MarginPerLot { get; set; }
    public bool? SessionOpen { get; set; }
}

public sealed record TxBacktestResult(
    long Magic, string Label, string From, string To, string Engine,
    int Trades, int Wins, double NetPnl, double ProfitFactor, double MaxDrawdownPct, bool Halted,
    string Model, double Deposit, double? EndFloatingPnl, string Symbol, string Timeframe,
    string? ExpertSha256, string? InputsSha256, int? Leverage, string Ea, string StrategyId,
    double? HistoryQualityPct = null, string? HtmlSha256 = null);

public sealed record TxBacktestsFile(string Model, double Deposit, IReadOnlyList<TxBacktestResult> Results, int RejectedRows = 0);

/// <summary>One row of tx_signals_&lt;magic&gt;.csv.</summary>
public sealed record TxSignalRow(
    DateTimeOffset Utc, long Seq, string StrategyId, long Magic, string Symbol, string Mode, string Action,
    double Price, double Lots, double Sl, double Tp, string Reason, long? Ticket)
{
    public bool IsOpen => Action.StartsWith("OPEN_", StringComparison.Ordinal);
    public bool IsLong => Action.EndsWith("_LONG", StringComparison.Ordinal);
}

/// <summary>One row of tx_trades_&lt;magic&gt;.csv (a closed round trip).</summary>
public sealed record TxTradeRow(
    DateTimeOffset ExitUtc, string StrategyId, long Magic, string Symbol, string Mode, long Ticket, string Side,
    double Lots, DateTimeOffset? EntryUtc, double EntryPrice, double ExitPrice, double Sl, double Tp,
    double Gross, double Commission, double Swap, double Net, string Reason);

public static class TelemetryParser
{
    private sealed record CoverageFile(int Schema, LibraryCoverageGapDto[]? Items);
    private static readonly JsonSerializerOptions CoverageJson = new(JsonSerializerDefaults.Web);

    public static IReadOnlyList<LibraryCoverageGapDto> ParseCoverageGaps(byte[] data)
    {
        var file = JsonSerializer.Deserialize<CoverageFile>(StripBom(data), CoverageJson);
        if (file is not { Schema: 1, Items: not null }) throw new JsonException("Invalid research coverage archive.");
        return file.Items.Where(r => r is not null && r.Magic > 0 && r.Status == "MISSING_DATA" &&
            !string.IsNullOrWhiteSpace(r.StrategyId) && !string.IsNullOrWhiteSpace(r.Ea) &&
            !string.IsNullOrWhiteSpace(r.Symbol) && !string.IsNullOrWhiteSpace(r.Timeframe) && !string.IsNullOrWhiteSpace(r.Reason) &&
            DateOnly.TryParseExact(r.From, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var from) &&
            DateOnly.TryParseExact(r.To, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var to) && from < to)
            .DistinctBy(r => (r.Magic, r.StrategyId, r.Ea, r.Symbol, r.Timeframe, r.From, r.To)).OrderBy(r => r.Magic).ToList();
    }

    private static readonly JsonSerializerOptions SnakeCase = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        PropertyNameCaseInsensitive = true,
        NumberHandling = JsonNumberHandling.AllowReadingFromString,
        AllowTrailingCommas = true,
        ReadCommentHandling = JsonCommentHandling.Skip
    };

    public const string SignalsHeader = "utc,seq,strategy_id,magic,symbol,mode,action,price,lots,sl,tp,reason,ticket";
    public const string TradesHeader = "exit_utc,strategy_id,magic,symbol,mode,ticket,side,lots,entry_utc,entry_price,exit_price,sl,tp,gross,commission,swap,net,reason";

    public static TxStrategyFile? ParseStrategy(byte[] utf8) => JsonSerializer.Deserialize<TxStrategyFile>(StripBom(utf8), SnakeCase);

    public static TxMarketSymbolsFile? ParseMarketSymbols(byte[] utf8) => JsonSerializer.Deserialize<TxMarketSymbolsFile>(StripBom(utf8), SnakeCase);

    /// <summary>tx_backtests.json (camelCase, written by Export-TxBacktestSummary.ps1). A single result object is accepted too.</summary>
    public static TxBacktestsFile ParseBacktests(byte[] utf8)
    {
        using var doc = JsonDocument.Parse(StripBom(utf8).ToArray());
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("results", out var rows) ||
            rows.ValueKind is not (JsonValueKind.Array or JsonValueKind.Object)) throw new JsonException("Invalid backtest archive.");
        var model = Str(root, "model");
        var deposit = Num(root, "deposit");
        var results = new List<TxBacktestResult>();
        var items = rows.ValueKind == JsonValueKind.Array ? rows.EnumerateArray().ToList() : [rows];
        foreach (var r in items)
        {
            if (r.ValueKind != JsonValueKind.Object) continue;
            var engine = Str(r, "engine");
            var from = ParseUtc(Str(r, "from"));
            var to = ParseUtc(Str(r, "to"));
            if (!long.TryParse(Str(r, "magic"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var magic) || magic <= 0
                || engine is not ("TESTER" or "TESTER_SHADOW") || from is null || to is null || from >= to
                || !int.TryParse(Str(r, "trades"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var trades) || trades < 0
                || !int.TryParse(Str(r, "wins"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var wins) || wins < 0 || wins > trades
                || OptionalNum(r, "netPnl") is not double net || OptionalNum(r, "profitFactor") is not double pf || pf < 0
                || OptionalNum(r, "maxDrawdownPct") is not double drawdown) continue;
            results.Add(new TxBacktestResult(
                magic, Str(r, "label"), Str(r, "from"), Str(r, "to"), engine, trades, wins, net, pf,
                drawdown, r.TryGetProperty("halted", out var h) && h.ValueKind == JsonValueKind.True,
                r.TryGetProperty("model", out _) ? Str(r, "model") : model,
                OptionalNum(r, "deposit") ?? deposit, OptionalNum(r, "endFloatingPnl"), Str(r, "symbol"), Str(r, "timeframe"),
                Hash(r, "expertSha256"), Hash(r, "inputsSha256"), int.TryParse(Str(r, "leverage"), out var lev) && lev > 0 ? lev : null,
                Str(r, "ea"), Str(r, "strategyId"), Quality(Str(r, "quality")), Hash(r, "htmlSha256")));
        }

        return new TxBacktestsFile(model, deposit, results, items.Count - results.Count);

        static string Str(JsonElement e, string name) =>
            e.TryGetProperty(name, out var v) ? v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : v.ToString() : "";

        static double Num(JsonElement e, string name) => OptionalNum(e, name) ?? 0;

        static double? Quality(string text) =>
            text.EndsWith('%') && double.TryParse(text[..^1], NumberStyles.AllowDecimalPoint,
                CultureInfo.InvariantCulture, out var pct) && pct is >= 0 and <= 100 ? pct : null;

        static string? Hash(JsonElement e, string name)
        {
            var value = Str(e, name);
            return value.Length == 64 && value.All(char.IsAsciiHexDigit) ? value : null;
        }

        static double? OptionalNum(JsonElement e, string name)
        {
            if (!e.TryGetProperty(name, out var v)) return null;
            if (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) && double.IsFinite(d)) return d;
            return v.ValueKind == JsonValueKind.String && double.TryParse(v.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out d) && double.IsFinite(d) ? d : null;
        }
    }

    /// <summary>"2026-12-11T14:12:27Z" (and other ISO-8601 forms) as UTC; null when empty or invalid.</summary>
    public static DateTimeOffset? ParseUtc(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        return DateTimeOffset.TryParse(text.Trim(), CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var t)
            ? t
            : null;
    }

    public static string FormatUtc(DateTimeOffset t) => t.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

    /// <summary>Column index by header name (case-insensitive).</summary>
    public static Dictionary<string, int> HeaderIndex(string headerLine)
    {
        var map = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var cols = headerLine.Split(',');
        for (var i = 0; i < cols.Length; i++) map.TryAdd(cols[i].Trim(), i);
        return map;
    }

    /// <summary>
    /// A signals row by header. Files written by cores before 1.3.0 have no ticket column; when such a file kept
    /// growing after an upgrade, its rows carry one extra trailing field: that is the ticket.
    /// </summary>
    public static TxSignalRow? ParseSignal(Dictionary<string, int> header, string line)
    {
        var f = line.Split(',');
        long? ticket = null;
        if (!header.ContainsKey("ticket") && f.Length == header.Count + 1 && long.TryParse(f[^1], NumberStyles.Integer, CultureInfo.InvariantCulture, out var extra))
        {
            ticket = extra;
            f = f[..^1];
        }
        else if (header.TryGetValue("ticket", out _))
        {
            f = MergeFreeText(f, header, "reason");
            if (f.Length != header.Count) return null;
            ticket = Long(f, header, "ticket");
        }
        else
        {
            f = MergeFreeText(f, header, "reason");
            if (f.Length != header.Count) return null;
        }

        var utc = ParseUtc(Field(f, header, "utc"));
        var action = Field(f, header, "action").Trim().ToUpperInvariant();
        if (utc is null || action is not ("OPEN_LONG" or "OPEN_SHORT" or "CLOSE_LONG" or "CLOSE_SHORT")) return null;

        return new TxSignalRow(
            utc.Value, Long(f, header, "seq") ?? 0, Field(f, header, "strategy_id"), Long(f, header, "magic") ?? 0,
            Field(f, header, "symbol"), Field(f, header, "mode").ToUpperInvariant(), action,
            Dbl(f, header, "price"), Dbl(f, header, "lots"), Dbl(f, header, "sl"), Dbl(f, header, "tp"),
            Field(f, header, "reason"), ticket is > 0 ? ticket : null);
    }

    public static TxTradeRow? ParseTrade(Dictionary<string, int> header, string line)
    {
        var f = MergeFreeText(line.Split(','), header, "reason");
        if (f.Length != header.Count) return null;

        var exit = ParseUtc(Field(f, header, "exit_utc"));
        var side = Field(f, header, "side").Trim().ToUpperInvariant();
        if (exit is null || side is not ("LONG" or "SHORT")) return null;

        return new TxTradeRow(
            exit.Value, Field(f, header, "strategy_id"), Long(f, header, "magic") ?? 0, Field(f, header, "symbol"),
            Field(f, header, "mode").ToUpperInvariant(), Long(f, header, "ticket") ?? 0, side, Dbl(f, header, "lots"),
            ParseUtc(Field(f, header, "entry_utc")), Dbl(f, header, "entry_price"), Dbl(f, header, "exit_price"),
            Dbl(f, header, "sl"), Dbl(f, header, "tp"), Dbl(f, header, "gross"), Dbl(f, header, "commission"),
            Dbl(f, header, "swap"), Dbl(f, header, "net"), Field(f, header, "reason"));
    }

    /// <summary>The writer replaces commas in free text; if one slipped through, the extra fields belong to that column.</summary>
    private static string[] MergeFreeText(string[] fields, Dictionary<string, int> header, string column)
    {
        var extra = fields.Length - header.Count;
        if (extra <= 0 || !header.TryGetValue(column, out var at)) return fields;
        var merged = new List<string>(header.Count);
        merged.AddRange(fields[..at]);
        merged.Add(string.Join(",", fields[at..(at + extra + 1)]));
        merged.AddRange(fields[(at + extra + 1)..]);
        return merged.ToArray();
    }

    private static string Field(string[] f, Dictionary<string, int> header, string name) =>
        header.TryGetValue(name, out var i) && i < f.Length ? f[i].Trim() : string.Empty;

    private static long? Long(string[] f, Dictionary<string, int> header, string name) =>
        long.TryParse(Field(f, header, name), NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) ? v : null;

    private static double Dbl(string[] f, Dictionary<string, int> header, string name) =>
        double.TryParse(Field(f, header, name), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && double.IsFinite(v) ? v : 0;

    private static ReadOnlySpan<byte> StripBom(byte[] utf8) =>
        utf8.Length >= 3 && utf8[0] == 0xEF && utf8[1] == 0xBB && utf8[2] == 0xBF ? utf8.AsSpan(3) : utf8;

    /// <summary>Reads a whole file that another process may be replacing; retries once.</summary>
    public static byte[]? ReadShared(string path)
    {
        for (var attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                if (!File.Exists(path)) return null;
                using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var ms = new MemoryStream((int)Math.Min(fs.Length, 4 * 1024 * 1024));
                fs.CopyTo(ms);
                return ms.ToArray();
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                if (attempt == 0) Thread.Sleep(50);
            }
        }

        return null;
    }
}

/// <summary>
/// Incremental reader of an append-only CSV that is written while it is read: remembers the byte offset, consumes
/// only complete lines, starts again when the file was truncated or replaced (detected by its first bytes).
/// </summary>
public sealed class CsvTail(string path)
{
    private const int PrefixBytes = 256;
    private long _offset;
    private byte[] _prefix = [];

    public string Path { get; } = path;
    public string? Header { get; private set; }

    /// <summary>
    /// Lines (without the header) appended since the last call; null when the file could not be read right now (try
    /// again at the next poll). A missing file is an empty file. <paramref name="restarted"/>: the file was replaced.
    /// </summary>
    public List<string>? ReadNewLines(out bool restarted)
    {
        restarted = false;
        var lines = new List<string>();
        FileStream fs;
        try
        {
            if (!File.Exists(Path))
            {
                if (_offset > 0 || Header is not null) Reset(out restarted);
                return lines;
            }

            fs = new FileStream(Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }

        using (fs)
        {
            var length = fs.Length;
            var prefix = new byte[(int)Math.Min(PrefixBytes, length)];
            fs.ReadExactly(prefix);
            var common = Math.Min(prefix.Length, _prefix.Length);
            if (_offset > length || !prefix.AsSpan(0, common).SequenceEqual(_prefix.AsSpan(0, common)))
            {
                Reset(out restarted);
            }

            if (prefix.Length > _prefix.Length) _prefix = prefix;
            if (length <= _offset) return lines;

            fs.Seek(_offset, SeekOrigin.Begin);
            var buffer = new byte[length - _offset];
            fs.ReadExactly(buffer);

            var start = 0;
            for (var i = 0; i < buffer.Length; i++)
            {
                if (buffer[i] != (byte)'\n') continue;
                var line = Encoding.UTF8.GetString(buffer, start, i - start).TrimEnd('\r');
                start = i + 1;
                if (line.Length == 0) continue;
                if (Header is null)
                {
                    Header = line.TrimStart('﻿');
                    continue;
                }

                lines.Add(line);
            }

            _offset += start;   // a partial last line stays unread until it is complete
        }

        return lines;
    }

    private void Reset(out bool restarted)
    {
        restarted = _offset > 0;
        _offset = 0;
        _prefix = [];
        Header = null;
    }
}
