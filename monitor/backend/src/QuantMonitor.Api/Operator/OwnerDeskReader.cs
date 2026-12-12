using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Library;
using QuantMonitor.Api.Storage;

namespace QuantMonitor.Api.Operator;

internal sealed class OwnerDeskReader(IOptions<MonitorOptions> settings, StrategyLibraryReader telemetry,
    LiveMt5ManagerDataSource manager, SnapshotRepository db, ILogger<OwnerDeskReader> logger)
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private (object Revision, DateTimeOffset At, OwnerReading Reading)? _last;

    internal async Task<OwnerReading> ReadAsync(DateTimeOffset now, CancellationToken ct, IReadOnlyDictionary<string, ReviewNote>? reviews = null)
    {
        var desk = settings.Value.OwnerDesk;
        OwnerReading reading;
        await _gate.WaitAsync(ct);
        try
        {
            var books = manager.OwnerBooks;
            // Concurrent REST/stream clients share one SQLite observation of this
            // immutable Manager batch. Never cache a caller's notes or identity.
            if (_last is { } last && ReferenceEquals(last.Revision, books) &&
                now >= last.At && now - last.At < TimeSpan.FromSeconds(1))
                reading = last.Reading;
            else
            {
                reading = await ObserveAsync(desk, books, now, ct);
                _last = (books, now, reading);
            }
        }
        finally { _gate.Release(); }
        if (reviews is null || reviews.Count == 0) return reading;
        return reading with { Rows = reading.Rows.Select(row =>
        {
            var binding = desk.Strategies.Single(x => x.Magic == row.Magic);
            var note = reviews.GetValueOrDefault(binding.ReviewKey(desk));
            return note is null ? row : row with { Review = note with { BindingId = binding.Fingerprint(desk) } };
        }).ToArray() };
    }

    private async Task<OwnerReading> ObserveAsync(OwnerDeskOptions desk, IReadOnlyDictionary<ulong, BrokerBook> books,
        DateTimeOffset now, CancellationToken ct)
    {
        var views = telemetry.Instances;
        var rows = desk.Strategies.Select(binding =>
        {
            var review = ReviewNote.Empty;
            try
            {
                return OwnerPortfolio.Evaluate(desk, binding, views.FirstOrDefault(v => v.Magic == binding.Magic)?.Snapshot,
                    books.GetValueOrDefault(binding.Login), now, review);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Could not reconcile strategy {Magic}.", binding.Magic);
                return OwnerPortfolio.Evaluate(desk, binding, null, null, now, review)
                    with { State = "UNRECONCILED", Reason = "单户柜台账本解析失败" };
            }
        }).ToArray();
        try
        {
            return await db.ObserveOwnerAsync(desk, rows, ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogError(ex, "Owner drawdown sample unavailable.");
            return new(rows, null);
        }
    }
}

// Log state transitions so a stopped EA or a failed reconciliation is visible to the operator in Windows Event Log.
internal sealed class OwnerDeskHealthService(OwnerDeskReader reader, TimeProvider clock, OwnerExecution execution,
    ILogger<OwnerDeskHealthService> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var states = new Dictionary<long, string>();
        var capabilities = new Dictionary<long, (bool Open, bool Close)>();
        bool? portfolioReady = null;
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15));
        while (await timer.WaitForNextTickAsync(ct))
        {
            var reading = await reader.ReadAsync(clock.GetUtcNow(), ct);
            var ready = reading.Drawdown?.Samples >= 2;
            if (portfolioReady != ready)
            {
                portfolioReady = ready;
                log.LogInformation(new EventId(4141, "OwnerDrawdown"),
                    "Portfolio drawdown ready {Ready}. Members {Count}, samples {Samples}, since {Since}.",
                    ready, reading.Rows.Count, reading.Drawdown?.Samples, reading.Drawdown?.SinceUtc);
            }
            foreach (var row in reading.Rows)
            {
                var current = execution.Readiness(row, clock.GetUtcNow());
                if (!capabilities.TryGetValue(row.Magic, out var previous) || current != previous)
                {
                    capabilities[row.Magic] = current;
                    log.LogInformation(new EventId(4143, "OwnerExecutionReady"),
                        "Execution channels for strategy {Magic}: open={Open} close={Close}.",
                        row.Magic, current.Open, current.Close);
                }
                if (states.GetValueOrDefault(row.Magic) == row.State) continue;
                states[row.Magic] = row.State;
                log.Log(row.State == "VERIFIED" ? LogLevel.Information : LogLevel.Warning, new EventId(4140, "OwnerReconciliation"),
                    "Broker reconciliation for strategy {Magic}: {State}. {Reason}. Account balance {Balance}, equity {Equity}, realized {Realized}, floating {Floating}, open positions {Positions}.",
                    row.Magic, row.State, row.Reason, row.AccountBalance, row.AccountEquity, row.RealizedPnl, row.FloatingPnl,
                    row.AccountVerified ? row.AccountPositions.Count : null);
            }
        }
    }
}
