using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.DataSources;

/// <summary>
/// Deal-cache and completeness rules of <see cref="LiveMt5ManagerDataSource"/>, kept free of the MT5 Manager SDK so
/// they can be unit tested.
/// </summary>
internal static class LiveSnapshotRules
{
    /// <summary>Largest move of the implied opening balance still treated as rounding (account currency).</summary>
    public const double AnchorTolerance = 0.5;

    /// <summary>
    /// Merges a deal pull into the cache. The periodic full pull asks for a window that slides forward
    /// (now − HistoryDays); deals that left the window (an old deposit, early trades) stay cached, because dropping
    /// them changes the capital and net profit and shows as a drawdown that the ratcheting peaks then keep. Only deals
    /// inside the pulled window (UTC, same logins) that the server no longer returns are removed: those were deleted
    /// by the broker.
    /// </summary>
    public static void MergeDeals(
        IDictionary<ulong, MqDealDto> cache,
        IReadOnlyCollection<MqDealDto> pulled,
        IReadOnlySet<ulong>? windowLogins = null,
        long? windowFromUtc = null,
        long? windowToUtc = null)
    {
        if (windowLogins is not null && windowFromUtc is { } from)
        {
            var to = windowToUtc ?? long.MaxValue;
            var returned = new HashSet<ulong>(pulled.Select(d => d.Ticket));
            var deleted = cache.Values
                .Where(d => windowLogins.Contains(d.Login) && d.TimeUnix >= from && d.TimeUnix <= to && !returned.Contains(d.Ticket))
                .Select(d => d.Ticket)
                .ToList();
            foreach (var ticket in deleted) cache.Remove(ticket);
        }

        foreach (var d in pulled) cache[d.Ticket] = d;
    }

    /// <summary>
    /// The balance before the first cached deal: balance − Σ net of the login's cached deals (credit excluded, it is
    /// not balance). The balance only moves through deals, so this stays put while the deal cache is in step with the
    /// account; a jump means the account already contains a deal the cache does not have (a just-closed position whose
    /// deal event has not arrived), and the snapshot would show its profit as vanished.
    /// </summary>
    public static double ImpliedOpeningBalance(double balance, IEnumerable<MqDealDto> loginDeals) =>
        balance - loginDeals
            .Where(d => !string.Equals(d.Side, "CREDIT", StringComparison.OrdinalIgnoreCase))
            .Sum(d => d.NetProfit);

    /// <summary>True when two consecutive fresh rounds imply the same opening balance (see <see cref="ImpliedOpeningBalance"/>).</summary>
    public static bool AnchorStable(double? previous, double current) =>
        previous is { } p && Math.Abs(current - p) <= AnchorTolerance;

    /// <summary>
    /// Deposit currency of a group: this round's group config, else the last one seen (a failed GroupGet is
    /// transient), else "" = unknown. Never assumed to be USD: an unknown currency gets no USD conversion.
    /// </summary>
    public static string ResolveCurrency(string? group, IReadOnlyDictionary<string, string> thisRound, IDictionary<string, string> remembered)
    {
        if (string.IsNullOrWhiteSpace(group)) return string.Empty;
        if (thisRound.TryGetValue(group, out var fresh) && !string.IsNullOrWhiteSpace(fresh))
        {
            remembered[group] = fresh;
            return fresh;
        }

        return remembered.TryGetValue(group, out var known) ? known : string.Empty;
    }
}
