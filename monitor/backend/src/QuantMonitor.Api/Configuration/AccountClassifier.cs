using System.Collections.Concurrent;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Library;

namespace QuantMonitor.Api.Configuration;

/// <summary>What kind of money an MT5 account trades, as far as the monitor can tell.</summary>
public enum AccountMoney
{
    /// <summary>Not established: never shown as real money.</summary>
    Unverified,

    /// <summary>Play money: a DEMO / CONTEST account, a designated test login, or a test group on a live server.</summary>
    Test,

    /// <summary>A REAL account an operator has verified (Monitor:AccountClassification:RealMoneyAccountLogins).</summary>
    Real
}

/// <summary>Section Monitor:AccountClassification.</summary>
public sealed class AccountClassificationOptions
{
    /// <summary>Logins that trade test money even when the broker reports a REAL account.</summary>
    public HashSet<long> TestAccountLogins { get; set; } = [];

    /// <summary>
    /// Logins verified to trade real money. The only accounts ever labelled real money, and only while the broker
    /// reports them as REAL and nothing marks them as test.
    /// </summary>
    public HashSet<long> RealMoneyAccountLogins { get; set; } = [];

    /// <summary>Account-group keywords that mark a test account (case-insensitive). Empty = test, demo, contest.</summary>
    public List<string> TestGroupKeywords { get; set; } = [];
}

/// <summary>
/// The one rule that labels strategy accounts as real or test money, for both the monitor accounts (MT5 Manager API,
/// RealMt5 exporter) and the strategy library (TxCore telemetry):
/// <list type="number">
/// <item>broker trade mode DEMO or CONTEST → test money;</item>
/// <item>a designated test login (Monitor:AccountClassification:TestAccountLogins, legacy StrategyLibrary:TestAccountLogins) → test money;</item>
/// <item>an account group containing a test keyword (TestGroupKeywords, legacy Arena:ShadowGroupKeywords; default test / demo / contest) → test money;</item>
/// <item>broker trade mode REAL and a verified login (RealMoneyAccountLogins) → real money;</item>
/// <item>anything else → unverified, shown as simulated: brokers host test groups on REAL servers, so "REAL" alone proves nothing.</item>
/// </list>
/// The group comes from the source when it has one (Manager API); otherwise the group last seen for the login by the
/// Manager API is used (TxCore telemetry and the RealMt5 exporter do not carry the group).
/// </summary>
public sealed class AccountClassifier
{
    private static readonly string[] DefaultTestGroupKeywords = ["test", "demo", "contest"];

    private readonly HashSet<long> _testLogins;
    private readonly HashSet<long> _realLogins;
    private readonly string[] _testKeywords;
    private readonly ConcurrentDictionary<long, string> _groupByLogin = new();

    public AccountClassifier(AccountClassificationOptions options, IEnumerable<long>? legacyTestLogins = null, IEnumerable<string>? legacyTestKeywords = null)
    {
        _testLogins = [.. options.TestAccountLogins.Concat(legacyTestLogins ?? []).Where(l => l > 0)];
        _realLogins = [.. options.RealMoneyAccountLogins.Where(l => l > 0)];
        var keywords = options.TestGroupKeywords.Concat(legacyTestKeywords ?? [])
            .Where(k => !string.IsNullOrWhiteSpace(k))
            .Select(k => k.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        _testKeywords = keywords.Length > 0 ? keywords : DefaultTestGroupKeywords;
    }

    /// <summary>DI constructor: merges the legacy keys into Monitor:AccountClassification.</summary>
    public AccountClassifier(IOptions<MonitorOptions> monitor, IOptions<StrategyLibraryOptions> library, IOptions<ArenaOptions> arena)
        : this(monitor.Value.AccountClassification, library.Value.TestAccountLogins, arena.Value.ShadowGroupKeywords)
    {
    }

    /// <summary>Remembers the broker group of a login (fed from the Manager API accounts).</summary>
    public void RecordGroup(long login, string? group)
    {
        if (login > 0 && !string.IsNullOrWhiteSpace(group)) _groupByLogin[login] = group.Trim();
    }

    public string? GroupOf(long login) => _groupByLogin.TryGetValue(login, out var group) ? group : null;

    public AccountMoney Classify(long login, string? brokerTradeMode, string? group = null)
    {
        var mode = (brokerTradeMode ?? string.Empty).Trim().ToUpperInvariant();
        if (mode is "DEMO" or "CONTEST") return AccountMoney.Test;
        if (login > 0 && _testLogins.Contains(login)) return AccountMoney.Test;

        var knownGroup = string.IsNullOrWhiteSpace(group) ? GroupOf(login) : group;
        if (!string.IsNullOrWhiteSpace(knownGroup)
            && _testKeywords.Any(k => knownGroup.Contains(k, StringComparison.OrdinalIgnoreCase)))
        {
            return AccountMoney.Test;
        }

        return mode == "REAL" && login > 0 && _realLogins.Contains(login) ? AccountMoney.Real : AccountMoney.Unverified;
    }

    /// <summary>The arena account kind of a strategy that sends broker orders on this account.</summary>
    public static string KindOf(AccountMoney money) => money switch
    {
        AccountMoney.Real => AccountKinds.LiveStrategy,
        AccountMoney.Test => AccountKinds.TestStrategy,
        _ => AccountKinds.Unverified
    };
}
