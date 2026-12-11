using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Analytics;

/// <summary>
/// Reconstructs authoritative Open -> Close trade round-trips from raw MetaQuotes MT5 deals
/// grouped by PositionId, preserving native server-calculated Profit, Commission, Swap, and Fee.
/// </summary>
public static class TradeReconstructor
{
    /// <summary>
    /// B1: the account's funding split into the initial capital (deposits within 24 h of the first deposit) and every
    /// later balance operation (deposits +, withdrawals −). Balance operations are capital, never P&amp;L. Without a
    /// deposit in the history window the fallback is the capital and no flows are returned (they are part of it).
    /// </summary>
    public static (double Initial, IReadOnlyList<CapitalFlow> LaterFlows) ExtractCapital(
        IReadOnlyList<MqDealDto> deals, double fallbackCapital)
    {
        var balanceOps = deals
            .Where(d => string.Equals(d.Side, "BALANCE", StringComparison.OrdinalIgnoreCase) && d.Profit != 0)
            .OrderBy(d => d.TimeUnix)
            .ThenBy(d => d.Ticket)
            .ToList();
        var firstDeposit = balanceOps.FirstOrDefault(d => d.Profit > 0);
        if (firstDeposit is null)
        {
            return (fallbackCapital, Array.Empty<CapitalFlow>());
        }

        var initial = balanceOps.Where(d => d.Profit > 0 && d.TimeUnix <= firstDeposit.TimeUnix + 86_400).ToList();
        var later = balanceOps.Except(initial).Select(d => new CapitalFlow(d.TimeUnix, d.Profit)).ToList();
        return (Math.Round(initial.Sum(d => d.Profit), 2), later);
    }

    /// <summary>
    /// Capital before the realized P&amp;L of the history window when it holds no deposit: balance minus that P&amp;L
    /// (B1: previously the larger of that and the balance, which turned realized profit into capital).
    /// </summary>
    public static double FallbackCapital(double balance, double realizedInWindow) =>
        balance - realizedInWindow > 0 ? balance - realizedInWindow : Math.Max(balance, 1.0);

    public static double ExtractInitialCapital(IReadOnlyList<MqDealDto> deals, double fallbackCapital = 100_000.0)
    {
        var deposits = deals
            .Where(d => string.Equals(d.Side, "BALANCE", StringComparison.OrdinalIgnoreCase) && d.Profit > 0)
            .OrderBy(d => d.TimeUnix)
            .ToList();

        if (deposits.Count == 0)
        {
            return fallbackCapital;
        }

        // Sum initial funding deposits (within first 24h of first deposit) or total net positive funding
        var firstTime = deposits[0].TimeUnix;
        var initialFunding = deposits
            .Where(d => d.TimeUnix <= firstTime + 86_400)
            .Sum(d => d.Profit);

        return initialFunding > 0 ? Math.Round(initialFunding, 2) : fallbackCapital;
    }

    public static IReadOnlyList<MqTradeRoundTripDto> BuildRoundTrips(
        IReadOnlyList<MqDealDto> deals,
        double initialCapital = 100_000.0)
    {
        if (deals.Count == 0)
        {
            return Array.Empty<MqTradeRoundTripDto>();
        }

        var tradeDeals = deals
            .Where(d => !string.Equals(d.Side, "BALANCE", StringComparison.OrdinalIgnoreCase)
                        && !string.Equals(d.Side, "CREDIT", StringComparison.OrdinalIgnoreCase)
                        && d.PositionId > 0)
            .OrderBy(d => d.TimeUnix)
            .ThenBy(d => d.Ticket)
            .ToList();

        var roundTrips = new List<MqTradeRoundTripDto>();
        var runningEquity = Math.Max(initialCapital, 1.0);

        foreach (var group in tradeDeals.GroupBy(d => d.PositionId))
        {
            var ordered = group.OrderBy(d => d.TimeUnix).ThenBy(d => d.Ticket).ToList();
            var entries = ordered
                .Where(d => string.Equals(d.EntryType, "IN", StringComparison.OrdinalIgnoreCase)
                            || string.Equals(d.EntryType, "INOUT", StringComparison.OrdinalIgnoreCase))
                .ToList();
            var exits = ordered
                .Where(d => string.Equals(d.EntryType, "OUT", StringComparison.OrdinalIgnoreCase)
                            || string.Equals(d.EntryType, "INOUT", StringComparison.OrdinalIgnoreCase)
                            || string.Equals(d.EntryType, "OUT_BY", StringComparison.OrdinalIgnoreCase))
                .ToList();

            if (exits.Count == 0)
            {
                continue;
            }

            // If entry deal was outside requested history window, synthesize reference from first exit
            var primaryEntry = entries.FirstOrDefault();
            var totalEntryLots = entries.Sum(e => e.Lots);
            var weightedEntryPrice = totalEntryLots > 0
                ? entries.Sum(e => e.Price * e.Lots) / totalEntryLots
                : (primaryEntry?.Price ?? exits[0].Price);
            var totalEntryCommission = entries.Sum(e => e.Commission);
            var totalEntryFee = entries.Sum(e => e.Fee);

            foreach (var exit in exits)
            {
                // For INOUT flip deals, skip if it is the very first deal with zero profit and no prior entry
                if (primaryEntry is not null && exit.Ticket == primaryEntry.Ticket && entries.Count == 1)
                {
                    continue;
                }

                var side = primaryEntry is not null
                    ? (string.Equals(primaryEntry.Side, "BUY", StringComparison.OrdinalIgnoreCase) ? "LONG" : "SHORT")
                    : (string.Equals(exit.Side, "SELL", StringComparison.OrdinalIgnoreCase) ? "LONG" : "SHORT");

                var lotRatio = totalEntryLots > 0 ? Math.Clamp(exit.Lots / totalEntryLots, 0.0, 1.0) : 1.0;
                var allocatedCommission = Math.Round(totalEntryCommission * lotRatio + exit.Commission, 2);
                var allocatedFee = Math.Round(totalEntryFee * lotRatio + exit.Fee, 2);
                var grossProfit = Math.Round(exit.Profit, 2);
                var swap = Math.Round(exit.Swap, 2);
                var netProfit = Math.Round(grossProfit + allocatedCommission + swap + allocatedFee, 2);

                var entryTime = primaryEntry?.TimeUnix ?? exit.TimeUnix;
                var holdMinutes = Math.Max(0.0, Math.Round((exit.TimeUnix - entryTime) / 60.0, 1));
                var returnPct = Math.Round((netProfit / Math.Max(runningEquity, 1.0)) * 100.0, 4);
                runningEquity = Math.Max(1.0, runningEquity + netProfit);

                var sl = exit.StopLoss > 0 ? exit.StopLoss : (primaryEntry?.StopLoss ?? 0);
                var tp = exit.TakeProfit > 0 ? exit.TakeProfit : (primaryEntry?.TakeProfit ?? 0);
                var magic = primaryEntry?.MagicNumber > 0 ? primaryEntry.MagicNumber : exit.MagicNumber;
                var comment = !string.IsNullOrWhiteSpace(exit.Comment)
                    ? exit.Comment
                    : (primaryEntry?.Comment ?? string.Empty);

                roundTrips.Add(new MqTradeRoundTripDto(
                    PositionId: group.Key,
                    EntryDealTicket: primaryEntry?.Ticket ?? exit.Ticket,
                    ExitDealTicket: exit.Ticket,
                    Login: exit.Login,
                    MagicNumber: magic,
                    Symbol: exit.Symbol,
                    Side: side,
                    Lots: Math.Round(exit.Lots, 4),
                    EntryTimeUnix: entryTime,
                    ExitTimeUnix: exit.TimeUnix,
                    EntryPrice: Math.Round(weightedEntryPrice, 5),
                    ExitPrice: Math.Round(exit.Price, 5),
                    StopLoss: Math.Round(sl, 5),
                    TakeProfit: Math.Round(tp, 5),
                    GrossProfit: grossProfit,
                    Commission: allocatedCommission,
                    Swap: swap,
                    Fee: allocatedFee,
                    NetProfit: netProfit,
                    ReturnOnEquityPct: returnPct,
                    HoldMinutes: holdMinutes,
                    ExitReason: exit.Reason,
                    Comment: comment));
            }
        }

        return roundTrips
            .OrderBy(t => t.ExitTimeUnix)
            .ThenBy(t => t.ExitDealTicket)
            .ToList();
    }
}
