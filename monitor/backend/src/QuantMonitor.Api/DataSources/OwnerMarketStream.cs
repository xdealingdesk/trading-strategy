using System.Collections.Concurrent;
using System.Threading.Channels;
using QuantMonitor.Api.Operator;

namespace QuantMonitor.Api.DataSources;

internal sealed record OwnerQuote(long Magic, string Symbol, double Bid, double Ask,
    DateTimeOffset TimeUtc, bool Fresh, int? Digits = null);

// Manager callbacks must never wait on a socket, a database, or the Manager API itself.
// Each session owns its own cache. A late read from a disconnected session cannot repopulate it.
internal sealed class OwnerMarketStream
{
    internal sealed record Tick(double Bid, double Ask, DateTimeOffset TimeUtc);
    internal sealed class Session
    {
        internal readonly ConcurrentDictionary<string, Tick> Ticks = new(StringComparer.Ordinal);
        // Only the Manager reader under _apiLock claims a first quote for the server log.
        internal readonly HashSet<string> Logged = new(StringComparer.Ordinal);
        internal volatile IReadOnlyDictionary<ulong, BrokerBook> Books = Empty;
        internal volatile bool HasPositions;
    }

    private static readonly IReadOnlyDictionary<ulong, BrokerBook> Empty =
        System.Collections.Immutable.ImmutableDictionary<ulong, BrokerBook>.Empty;
    private readonly OwnerBinding[] _bindings;
    private readonly HashSet<string> _symbols;
    private readonly HashSet<ulong> _logins;
    private readonly ConcurrentDictionary<string, int> _digits = new(StringComparer.Ordinal);
    private volatile Session? _session;
    private TaskCompletionSource? _changed;
    private readonly Channel<byte> _refresh = Channel.CreateBounded<byte>(new BoundedChannelOptions(1)
    {
        SingleReader = true, FullMode = BoundedChannelFullMode.DropWrite, AllowSynchronousContinuations = false
    });

    internal OwnerMarketStream(OwnerDeskOptions desk)
    {
        _bindings = desk.Enabled ? desk.Strategies.ToArray() : [];
        _symbols = _bindings.Select(b => b.Symbol).ToHashSet(StringComparer.Ordinal);
        _logins = _bindings.Select(b => b.Login).ToHashSet();
    }

    internal IEnumerable<string> Symbols => _symbols;
    internal bool Owns(ulong login) => _logins.Contains(login);
    internal Session? Current => _session;
    internal IReadOnlyDictionary<ulong, BrokerBook> Books => _session?.Books ?? Empty;

    // All sockets capture this before taking their snapshot. One wake-up fans out to all
    // waiting readers, without retaining references to sockets or queueing past ticks.
    internal Task Changed
    {
        get
        {
            var current = Volatile.Read(ref _changed);
            if (current is not null) return current.Task;
            var next = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            return (Interlocked.CompareExchange(ref _changed, next, null) ?? next).Task;
        }
    }
    private void Publish() => Interlocked.Exchange(ref _changed, null)?.TrySetResult();

    internal void Connect()
    {
        _session = new Session();
        Publish();
    }

    internal void Disconnect()
    {
        _session = null;
        Publish();
    }

    internal void SetDigits(string symbol, uint digits)
    {
        if (_symbols.Contains(symbol) && digits <= 15) _digits[symbol] = (int)digits;
    }

    internal void SetBooks(Session? session, IReadOnlyDictionary<ulong, BrokerBook> books)
    {
        if (session is null || session != _session) return;
        session.Books = books;
        session.HasPositions = books.Values.Any(b => b.Positions.Count != 0);
        Publish();
    }

    internal void RequestRefresh() => _refresh.Writer.TryWrite(0);
    internal void TickChanged(string symbol)
    {
        if (_session is not null && _symbols.Contains(symbol)) RequestRefresh();
    }
    internal ValueTask<byte> WaitForRefreshAsync(CancellationToken ct) => _refresh.Reader.ReadAsync(ct);

    internal void Accept(Session? session, string symbol, double bid, double ask, long seconds, long milliseconds,
        int? offsetSeconds, DateTimeOffset receivedUtc, bool polled)
    {
        if (session is null || session != _session || !_symbols.Contains(symbol)
            || !double.IsFinite(bid) || !double.IsFinite(ask) || bid <= 0 || ask < bid
            || offsetSeconds is not (>= -50400 and <= 50400) || seconds < 0 || milliseconds < 0
            || seconds > 253402300799 || milliseconds > 253402300799999
            || (seconds != 0 && milliseconds != 0 && seconds != milliseconds / 1000)) return;

        var brokerMs = milliseconds != 0 ? milliseconds : seconds * 1000;
        var utcMs = brokerMs - offsetSeconds.Value * 1000L;
        if (brokerMs == 0 || utcMs <= 0 || utcMs > receivedUtc.ToUnixTimeMilliseconds() + 2000) return;
        var stamp = DateTimeOffset.FromUnixTimeMilliseconds(utcMs);
        var next = new Tick(bid, ask, stamp);
        while (true)
        {
            if (session.Ticks.TryGetValue(symbol, out var prior))
            {
                // An older TickLast result must not roll back a newer native callback.
                if (prior.TimeUtc > stamp || prior.TimeUtc == stamp && (polled || prior == next)) return;
                if (session.Ticks.TryUpdate(symbol, next, prior)) break;
            }
            else if (session.Ticks.TryAdd(symbol, next)) break;
        }
        Publish();
    }

    internal OwnerQuote? FirstQuoteForLog(Session session, string symbol, DateTimeOffset now)
    {
        if (session != _session || !session.Ticks.TryGetValue(symbol, out var tick) || !session.Logged.Add(symbol))
            return null;
        return Quote(_bindings.First(b => b.Symbol == symbol), tick, now);
    }

    private OwnerQuote Quote(OwnerBinding b, Tick tick, DateTimeOffset now)
    {
        var age = now - tick.TimeUtc;
        return new OwnerQuote(b.Magic, b.Symbol, tick.Bid, tick.Ask, tick.TimeUtc,
            age >= TimeSpan.Zero && age <= TimeSpan.FromSeconds(5),
            _digits.TryGetValue(b.Symbol, out var digits) ? digits : null);
    }

    internal IReadOnlyList<OwnerQuote> Read(DateTimeOffset now)
    {
        var session = _session;
        if (session is null) return [];
        var result = new List<OwnerQuote>(_bindings.Length);
        foreach (var b in _bindings)
        {
            if (!session.Ticks.TryGetValue(b.Symbol, out var tick)) continue;
            result.Add(Quote(b, tick, now));
        }
        return session == _session ? result : [];
    }
}

internal sealed class OwnerManagerWakeService(LiveMt5ManagerDataSource manager) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) => manager.RunOwnerUpdatesAsync(stoppingToken);
}
