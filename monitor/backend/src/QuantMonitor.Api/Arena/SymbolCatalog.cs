using Microsoft.Extensions.Options;

namespace QuantMonitor.Api.Arena;

/// <summary>Contract specification of one tradable CFD.</summary>
/// <param name="PipSize">Price move that "pip value" refers to (FX: 1 pip, metals/oil: 1 tick, indices: see table).</param>
/// <param name="BaseCurrency">ISO currency for FX pairs (margin converts base → USD); null for metals, indices, oil.</param>
/// <param name="QuoteCurrency">Currency the price and raw PnL are expressed in.</param>
/// <param name="SwapLongUsdPerLot">USD per lot per night for LONG positions (negative = charged).</param>
/// <param name="TypicalSpreadPoints">Reference spread used for the "spread healthy" flag and the proxy feed.</param>
public sealed record ArenaSymbolSpec(
    string Symbol,
    string DisplayName,
    string Category,
    double ContractSize,
    string ContractUnitLabel,
    double TickSize,
    int Digits,
    double PipSize,
    string? BaseCurrency,
    string QuoteCurrency,
    double MinLot,
    double LotStep,
    double MaxLot,
    double SwapLongUsdPerLot,
    double SwapShortUsdPerLot,
    double MinStopDistancePoints,
    double TypicalSpreadPoints,
    string[] BrokerAliases,
    bool Enabled = true)
{
    public double MinStopDistance => MinStopDistancePoints * TickSize;

    public double RoundPrice(double price) => Math.Round(price, Digits);
}

/// <summary>The arena's instrument universe. Per-symbol settings can be overridden under Arena:Symbols.</summary>
public sealed class SymbolCatalog
{
    private static readonly ArenaSymbolSpec[] Defaults =
    [
        new("XAUUSD", "现货黄金 Spot Gold", "METALS", 100, "100 oz / Lot", 0.01, 2, 0.01, null, "USD",
            0.01, 0.01, 50, -18.5, 4.2, 30, 16, ["XAUUSD", "GOLD", "XAUUSDM"]),
        new("XAGUSD", "现货白银 Spot Silver", "METALS", 5000, "5,000 oz / Lot", 0.001, 3, 0.001, null, "USD",
            0.01, 0.01, 50, -11.2, 2.6, 30, 18, ["XAGUSD", "SILVER"]),
        new("NAS100", "纳斯达克100 US Tech", "INDICES", 20, "20 USD/点 · Lot", 0.25, 2, 0.25, null, "USD",
            0.01, 0.01, 50, -24.0, 5.5, 12, 6, ["NAS100", "USTEC", "US100", "NDX100"]),
        new("US30", "道琼斯30 Wall St", "INDICES", 5, "5 USD/点 · Lot", 1.0, 1, 1.0, null, "USD",
            0.01, 0.01, 50, -19.0, 3.0, 5, 2, ["US30", "DJ30", "WS30"]),
        new("GER40", "德国DAX40 Frankfurt", "INDICES", 25, "25 欧元/点 · Lot", 0.5, 1, 1.0, null, "EUR",
            0.01, 0.01, 50, -16.0, 2.8, 6, 3, ["GER40", "DE40", "DAX40", "GER30", "DE30", "DAX30", "DAX", "GDAXI", "GER40CASH"]),
        new("EURUSD", "欧元/美元 Euro", "FOREX", 100_000, "100,000 EUR / Lot", 0.00001, 5, 0.0001, "EUR", "USD",
            0.01, 0.01, 50, -9.2, 3.1, 20, 8, ["EURUSD"]),
        new("GBPUSD", "英镑/美元 Cable", "FOREX", 100_000, "100,000 GBP / Lot", 0.00001, 5, 0.0001, "GBP", "USD",
            0.01, 0.01, 50, -7.8, 2.4, 25, 11, ["GBPUSD"]),
        new("USDJPY", "美元/日元 Yen", "FOREX", 100_000, "100,000 USD / Lot", 0.001, 3, 0.01, "USD", "JPY",
            0.01, 0.01, 50, 11.4, -22.5, 20, 9, ["USDJPY"]),
        new("WTI", "美国原油 Crude Oil", "ENERGY", 1000, "1,000 桶 / Lot", 0.01, 2, 0.01, null, "USD",
            0.01, 0.01, 50, -8.5, 1.2, 6, 3, ["WTI", "USOIL", "XTIUSD", "USOUSD"])
    ];

    private readonly Dictionary<string, ArenaSymbolSpec> _bySymbol = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, string> _aliasToSymbol = new(StringComparer.OrdinalIgnoreCase);

    public SymbolCatalog(IOptions<ArenaOptions> options) : this(options.Value)
    {
    }

    public SymbolCatalog(ArenaOptions options)
    {
        var list = new List<ArenaSymbolSpec>();
        foreach (var def in Defaults)
        {
            var spec = def;
            if (options.Symbols.TryGetValue(def.Symbol, out var o))
            {
                spec = def with
                {
                    SwapLongUsdPerLot = o.SwapLongUsdPerLot ?? def.SwapLongUsdPerLot,
                    SwapShortUsdPerLot = o.SwapShortUsdPerLot ?? def.SwapShortUsdPerLot,
                    MinStopDistancePoints = o.MinStopDistancePoints is >= 0 ? o.MinStopDistancePoints.Value : def.MinStopDistancePoints,
                    MaxLot = o.MaxLot is > 0 ? Math.Max(def.MinLot, o.MaxLot.Value) : def.MaxLot,
                    Enabled = o.Enabled ?? true
                };
            }

            list.Add(spec);
            _bySymbol[spec.Symbol] = spec;
            foreach (var alias in spec.BrokerAliases) _aliasToSymbol[alias] = spec.Symbol;
        }

        All = list;
        Listed = list.Where(s => s.Enabled).ToList();
    }

    /// <summary>Every symbol the arena knows. Quotes are kept for all of them (cross rates, open positions).</summary>
    public IReadOnlyList<ArenaSymbolSpec> All { get; }

    /// <summary>
    /// Symbols offered for trading. A symbol disabled with Arena:Symbols:{SYM}:Enabled=false is not listed and
    /// accepts no new orders, but positions that are already open stay fully managed.
    /// </summary>
    public IReadOnlyList<ArenaSymbolSpec> Listed { get; }

    public bool TryGetListed(string? symbol, out ArenaSymbolSpec spec) => TryGet(symbol, out spec) && spec.Enabled;

    public bool TryGet(string? symbol, out ArenaSymbolSpec spec)
    {
        if (!string.IsNullOrWhiteSpace(symbol) && _bySymbol.TryGetValue(symbol.Trim(), out var found))
        {
            spec = found;
            return true;
        }

        spec = null!;
        return false;
    }

    /// <summary>Maps a broker symbol ("XAUUSD.", "USOil.stp", "GOLD") to the arena symbol, or null.</summary>
    public string? ResolveArenaSymbol(string? brokerSymbol)
    {
        if (string.IsNullOrWhiteSpace(brokerSymbol)) return null;
        var raw = brokerSymbol.Trim();
        if (_bySymbol.TryGetValue(raw, out var exact)) return exact.Symbol;

        var dot = raw.IndexOf('.');
        var clean = dot > 0 ? raw[..dot] : raw;
        return _aliasToSymbol.TryGetValue(clean, out var mapped) ? mapped : null;
    }
}
