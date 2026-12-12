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

            // M2: Walk deals chronologically per PositionId, maintaining signed open quantity,
            // weighted average entry price, and pro-rata entry commission/fee pools.
            // Netting INOUT flips split cleanly into close(old) + open(reversed) with exact fee conservation.
            int openDir = 0; // +1 LONG, -1 SHORT, 0 flat
            double openLots = 0.0;
            double avgEntryPrice = 0.0;
            double entryCommPool = 0.0;
            double entryFeePool = 0.0;
            long entryTimeUnix = 0;
            ulong entryTicket = 0;
            double entrySl = 0.0;
            double entryTp = 0.0;
            ulong entryMagic = 0;
            string entryComment = string.Empty;

            foreach (var deal in ordered)
            {
                if (deal.Lots <= 0) continue;
                var entryType = (deal.EntryType ?? string.Empty).Trim().ToUpperInvariant();
                var isBuy = string.Equals(deal.Side, "BUY", StringComparison.OrdinalIgnoreCase);
                var dealDir = isBuy ? 1 : -1;

                if (entryType == "IN")
                {
                    if (openLots <= 1e-9)
                    {
                        openDir = dealDir;
                        openLots = deal.Lots;
                        avgEntryPrice = deal.Price;
                        entryCommPool = deal.Commission;
                        entryFeePool = deal.Fee;
                        entryTimeUnix = deal.TimeUnix;
                        entryTicket = deal.Ticket;
                        entrySl = deal.StopLoss;
                        entryTp = deal.TakeProfit;
                        entryMagic = deal.MagicNumber;
                        entryComment = deal.Comment;
                    }
                    else
                    {
                        avgEntryPrice = (avgEntryPrice * openLots + deal.Price * deal.Lots) / (openLots + deal.Lots);
                        openLots += deal.Lots;
                        entryCommPool += deal.Commission;
                        entryFeePool += deal.Fee;
                        if (entryMagic == 0 && deal.MagicNumber > 0) entryMagic = deal.MagicNumber;
                    }
                    continue;
                }

                var isInOut = entryType == "INOUT";
                var isOut = entryType is "OUT" or "OUT_BY" || isInOut;
                if (!isOut) continue;

                double closeLots = 0.0;
                double allocExitComm = 0.0;
                double allocExitFee = 0.0;

                // Determine how much volume closes the existing position leg.
                if (openLots > 1e-9)
                {
                    closeLots = isInOut ? Math.Min(deal.Lots, openLots) : deal.Lots;
                }
                else if (!isInOut || deal.Profit != 0)
                {
                    // Exit-only window (opening deal predates history window)
                    closeLots = deal.Lots;
                }

                if (closeLots > 1e-9)
                {
                    var costBasisComplete = openLots >= closeLots - 1e-6;
                    var poolConsumeFrac = openLots > 1e-9 ? Math.Min(1.0, closeLots / openLots) : 0.0;
                    var dealCloseFrac = Math.Clamp(closeLots / deal.Lots, 0.0, 1.0);

                    var allocEntryComm = entryCommPool * poolConsumeFrac;
                    var allocEntryFee = entryFeePool * poolConsumeFrac;
                    allocExitComm = deal.Commission * dealCloseFrac;
                    allocExitFee = deal.Fee * dealCloseFrac;

                    var allocatedCommission = Math.Round(allocEntryComm + allocExitComm, 2);
                    var allocatedFee = Math.Round(allocEntryFee + allocExitFee, 2);
                    var grossProfit = Math.Round(deal.Profit, 2);
                    var swap = Math.Round(deal.Swap, 2);
                    var netProfit = Math.Round(grossProfit + allocatedCommission + swap + allocatedFee, 2);

                    var closedSide = openDir != 0
                        ? (openDir > 0 ? "LONG" : "SHORT")
                        : (dealDir < 0 ? "LONG" : "SHORT");
                    var legEntryPrice = openLots > 1e-9 ? avgEntryPrice : deal.Price;
                    var legEntryTime = openLots > 1e-9 ? entryTimeUnix : deal.TimeUnix;
                    var legEntryTicket = openLots > 1e-9 ? entryTicket : deal.Ticket;

                    var holdMinutes = Math.Max(0.0, Math.Round((deal.TimeUnix - legEntryTime) / 60.0, 1));
                    var returnPct = Math.Round((netProfit / Math.Max(runningEquity, 1.0)) * 100.0, 4);
                    runningEquity = Math.Max(1.0, runningEquity + netProfit);

                    var sl = deal.StopLoss > 0 ? deal.StopLoss : entrySl;
                    var tp = deal.TakeProfit > 0 ? deal.TakeProfit : entryTp;
                    var magic = entryMagic > 0 ? entryMagic : deal.MagicNumber;
                    var comment = !string.IsNullOrWhiteSpace(deal.Comment) ? deal.Comment : entryComment;

                    roundTrips.Add(new MqTradeRoundTripDto(
                        PositionId: group.Key,
                        EntryDealTicket: legEntryTicket,
                        ExitDealTicket: deal.Ticket,
                        Login: deal.Login,
                        MagicNumber: magic,
                        Symbol: deal.Symbol,
                        Side: closedSide,
                        Lots: Math.Round(closeLots, 4),
                        EntryTimeUnix: legEntryTime,
                        ExitTimeUnix: deal.TimeUnix,
                        EntryPrice: Math.Round(legEntryPrice, 5),
                        ExitPrice: Math.Round(deal.Price, 5),
                        StopLoss: Math.Round(sl, 5),
                        TakeProfit: Math.Round(tp, 5),
                        GrossProfit: grossProfit,
                        Commission: allocatedCommission,
                        Swap: swap,
                        Fee: allocatedFee,
                        NetProfit: netProfit,
                        ReturnOnEquityPct: returnPct,
                        HoldMinutes: holdMinutes,
                        ExitReason: deal.Reason,
                        Comment: comment,
                        CostBasisComplete: costBasisComplete));

                    entryCommPool -= allocEntryComm;
                    entryFeePool -= allocEntryFee;
                    openLots = Math.Max(0.0, openLots - closeLots);
                    if (openLots <= 1e-9)
                    {
                        openDir = 0;
                        openLots = 0.0;
                        avgEntryPrice = 0.0;
                        entryCommPool = 0.0;
                        entryFeePool = 0.0;
                        entryTimeUnix = 0;
                        entryTicket = 0;
                        entrySl = 0.0;
                        entryTp = 0.0;
                        entryMagic = 0;
                        entryComment = string.Empty;
                    }
                }

                // For INOUT reversals, open the new reversed leg with the remaining volume and remaining fee share
                if (isInOut)
                {
                    var addedLots = deal.Lots - closeLots;
                    if (addedLots > 1e-9)
                    {
                        openDir = dealDir;
                        openLots = addedLots;
                        avgEntryPrice = deal.Price;
                        entryCommPool = deal.Commission - allocExitComm;
                        entryFeePool = deal.Fee - allocExitFee;
                        entryTimeUnix = deal.TimeUnix;
                        entryTicket = deal.Ticket;
                        entrySl = deal.StopLoss;
                        entryTp = deal.TakeProfit;
                        entryMagic = deal.MagicNumber;
                        entryComment = deal.Comment;
                    }
                }
            }
        }

        return roundTrips
            .OrderBy(t => t.ExitTimeUnix)
            .ThenBy(t => t.ExitDealTicket)
            .ToList();
    }
}
