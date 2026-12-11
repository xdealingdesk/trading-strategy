namespace QuantMonitor.Api.Arena;

/// <summary>
/// The one place where prices become US dollars. Every USD figure of the arena (PnL, notional, margin,
/// pip value, spread cost) goes through this class.
///
///   pnlUsd       = (exit - entry) * direction * contractSize * lots * QuoteToUsd
///   notionalUsd  = lots * contractSize * BaseToUsd            (FX pair: base currency → USD)
///                = lots * contractSize * price * QuoteToUsd   (metals, indices, oil)
///   marginUsd    = notionalUsd / leverage
///   pipValueUsd  = pipSize * contractSize * QuoteToUsd        (per lot)
///
/// Cross rates are the live mids of EURUSD, GBPUSD and USDJPY. A missing rate returns null: callers must
/// reject the trade or report 0 instead of guessing.
/// </summary>
public sealed class CurrencyConverter(IMidPriceSource quotes)
{
    /// <summary>USD value of one unit of <paramref name="currency"/>, or null when the cross rate is unknown.</summary>
    public double? ToUsd(string? currency)
    {
        switch (currency?.Trim().ToUpperInvariant())
        {
            case "USD":
                return 1.0;
            case "EUR":
                return Positive(quotes.GetMid("EURUSD"));
            case "GBP":
                return Positive(quotes.GetMid("GBPUSD"));
            case "JPY":
                var usdJpy = Positive(quotes.GetMid("USDJPY"));
                return usdJpy is null ? null : 1.0 / usdJpy.Value;
            default:
                return null;
        }
    }

    public double? QuoteToUsd(ArenaSymbolSpec spec) => ToUsd(spec.QuoteCurrency);

    /// <summary>Gross PnL in USD of <paramref name="lots"/> moved from entry to exit.</summary>
    public double? PnlUsd(ArenaSymbolSpec spec, bool isLong, double entryPrice, double exitPrice, double lots)
    {
        var rate = QuoteToUsd(spec);
        if (rate is null) return null;
        var direction = isLong ? 1.0 : -1.0;
        return (exitPrice - entryPrice) * direction * spec.ContractSize * lots * rate.Value;
    }

    public double? NotionalUsd(ArenaSymbolSpec spec, double price, double lots)
    {
        if (spec.BaseCurrency is not null)
        {
            var baseRate = ToUsd(spec.BaseCurrency);
            return baseRate is null ? null : lots * spec.ContractSize * baseRate.Value;
        }

        var quoteRate = QuoteToUsd(spec);
        return quoteRate is null ? null : lots * spec.ContractSize * price * quoteRate.Value;
    }

    public double? MarginUsd(ArenaSymbolSpec spec, double price, double lots, int leverage)
    {
        var notional = NotionalUsd(spec, price, lots);
        return notional is null || leverage <= 0 ? null : notional.Value / leverage;
    }

    public double? PipValuePerLotUsd(ArenaSymbolSpec spec)
    {
        var rate = QuoteToUsd(spec);
        return rate is null ? null : spec.PipSize * spec.ContractSize * rate.Value;
    }

    /// <summary>Cost of crossing the spread once, in USD.</summary>
    public double? SpreadCostUsd(ArenaSymbolSpec spec, double bid, double ask, double lots)
    {
        var rate = QuoteToUsd(spec);
        return rate is null ? null : Math.Max(0, ask - bid) * spec.ContractSize * lots * rate.Value;
    }

    private static double? Positive(double? value) =>
        value is > 0 && double.IsFinite(value.Value) ? value : null;
}
