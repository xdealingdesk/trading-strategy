using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Library;

namespace QuantMonitor.Api.Operator;

internal sealed class OwnerDeskReader(IOptions<MonitorOptions> settings, StrategyLibraryReader telemetry,
    LiveMt5ManagerDataSource manager)
{
    internal IReadOnlyList<OwnerRow> Read(DateTimeOffset now, IReadOnlyDictionary<string, ReviewNote>? reviews = null)
    {
        var desk = settings.Value.OwnerDesk;
        var books = manager.OwnerBooks;
        var views = telemetry.Instances;
        return desk.Strategies.Select(binding =>
            OwnerPortfolio.Evaluate(desk, binding, views.FirstOrDefault(v => v.Magic == binding.Magic)?.Snapshot,
                books.GetValueOrDefault(binding.Login), now,
                reviews?.GetValueOrDefault(binding.ReviewKey(desk.Server)) ?? ReviewNote.Empty)).ToArray();
    }
}

// Log state transitions so a stopped EA or a failed reconciliation is visible to the operator in Windows Event Log.
internal sealed class OwnerDeskHealthService(OwnerDeskReader reader, TimeProvider clock,
    ILogger<OwnerDeskHealthService> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var states = new Dictionary<long, string>();
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15));
        while (await timer.WaitForNextTickAsync(ct))
        {
            foreach (var row in reader.Read(clock.GetUtcNow()))
            {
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
