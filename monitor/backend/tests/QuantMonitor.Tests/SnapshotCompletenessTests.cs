using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Analytics;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.DataSources;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Storage;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>
/// Review items 9 / 10: only complete snapshots move drawdown peaks and the day start, poisoned stored marks are
/// repaired, the deal cache never drops history, and the home "today" KPI uses the per-strategy caliber.
/// </summary>
public sealed class SnapshotCompletenessTests
{
    private static readonly DateTimeOffset Morning = new(2026, 12, 8, 8, 0, 0, TimeSpan.Zero);   // a Tuesday

    /// <summary>A $10,000 single-strategy account; <paramref name="floating"/> is an open position's P&amp;L.</summary>
    private static StrategySummaryDto Snap(
        DateTimeOffset now,
        double floating = 0,
        bool complete = true,
        bool positionsComplete = true,
        double? dayStart = null,
        double? equity = null,
        long positionOpenedUnix = 0,
        IReadOnlyList<MqTradeRoundTripDto>? trades = null,
        string id = "mt5-500090-20262101",
        double capital = 10_000)
    {
        var positions = floating == 0 && positionOpenedUnix == 0
            ? []
            : new List<OpenPositionDto>
            {
                new(77, 500090, 20262101, "XAUUSD", "LONG", 0.1, 2650, 2650, 0, 0, floating, 0,
                    positionOpenedUnix > 0 ? positionOpenedUnix : now.ToUnixTimeSeconds() - 600, "")
            };
        return QuantMetricsEngine.AnalyzeStrategy(
            id, "S1", 500090, @"GR\Test\STP_TEST", 20262101, "XAUUSD", "M30", "t", "ONLINE", capital,
            trades ?? [], positionsComplete ? positions : [], now,
            authoritativeEquity: equity,
            dayStartEquity: dayStart,
            positionsComplete: positionsComplete,
            snapshotComplete: complete).Summary;
    }

    private static MqTradeRoundTripDto Trade(ulong id, long entry, long exit, double net) =>
        new(id, id * 10, id * 10 + 1, 500090, 20262101, "XAUUSD", "LONG", 0.1, entry, exit, 2650, 2660, 0, 0,
            net, 0, 0, 0, net, net / 100, (exit - entry) / 60.0, "TP", "");

    [Fact]
    public void A_failed_position_query_never_records_a_drawdown_peak_or_trough()
    {
        var marks = new DrawdownWatermarks();
        marks.Apply(Snap(Morning, floating: 500));                                     // complete: peak 105

        // Position query failed: the open position (and its +500) is missing from this snapshot.
        var partial = marks.Apply(Snap(Morning.AddMinutes(1), positionsComplete: false));
        Assert.Equal(0, partial.MaxDrawdownPct);

        var after = marks.Apply(Snap(Morning.AddMinutes(2), floating: 500));
        Assert.Equal(0, after.MaxDrawdownPct);                                         // the fake 4.76 % never stuck
        Assert.Equal(0, after.MaxDrawdownUsd);
    }

    [Fact]
    public void A_failed_login_never_becomes_the_day_start()
    {
        var marks = new DrawdownWatermarks();
        var openedYesterday = Morning.AddHours(-12).ToUnixTimeSeconds();

        // 08:00 login failed: the account read returned nothing usable (equity 1.0).
        marks.Apply(Snap(Morning, complete: false, equity: 1.0, floating: 200, positionOpenedUnix: openedYesterday));
        Assert.Null(marks.GetDayStartEquity("mt5-500090-20262101", Morning.AddMinutes(1)));

        // 08:01 first complete snapshot of the day; an overnight position, so today's P&L needs a baseline.
        var first = Snap(Morning.AddMinutes(1), floating: 200, positionOpenedUnix: openedYesterday);
        Assert.False(first.TodayPnlAvailable);
        marks.Apply(first);
        Assert.Equal(10_200, marks.GetDayStartEquity("mt5-500090-20262101", Morning.AddMinutes(2)));

        // Later rounds measure today against that baseline, not against 1.0.
        var later = Snap(Morning.AddHours(2), floating: 350, positionOpenedUnix: openedYesterday,
            dayStart: marks.GetDayStartEquity("mt5-500090-20262101", Morning.AddHours(2)));
        Assert.True(later.TodayPnlAvailable);
        Assert.Equal(150, later.TodayPnl);
    }

    [Fact]
    public void An_incomplete_snapshot_reports_no_today_figure()
    {
        var s = Snap(Morning, complete: false, equity: 1.0);
        Assert.False(s.SnapshotComplete);
        Assert.False(s.TodayPnlAvailable);
        Assert.Equal(0, s.TodayPnl);
        Assert.Equal(0, s.TodayRealizedPnl);
    }

    [Fact]
    public void A_new_deal_history_basis_restarts_the_peaks_but_keeps_the_confirmed_worst_drawdown()
    {
        var marks = new DrawdownWatermarks();
        marks.Apply(Snap(Morning, floating: 1_000), basis: "10000|1");                // peak 110
        var dip = marks.Apply(Snap(Morning.AddMinutes(1), floating: 500), basis: "10000|1");
        Assert.Equal(4.55, dip.MaxDrawdownPct);                                        // (110 − 105) / 110

        // The capital was re-estimated (e.g. the deposit left the deal window): 102 on the new basis is not a fall
        // from 110 on the old one.
        var rebased = marks.Apply(Snap(Morning.AddMinutes(2), floating: 160, capital: 8_000), basis: "8000|5");
        Assert.Equal(4.55, rebased.MaxDrawdownPct);
        var next = marks.Apply(Snap(Morning.AddMinutes(3), floating: 160, capital: 8_000), basis: "8000|5");
        Assert.Equal(4.55, next.MaxDrawdownPct);
    }

    [Fact]
    public async Task Stored_marks_from_before_the_completeness_checks_are_ignored_and_replaced()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"tx_marks_{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        var db = Path.Combine(dir, "quant_monitor.db");
        try
        {
            // A database written by the previous version: a fake peak (150) and a 1.0 day start from a failed login.
            await using (var conn = new SqliteConnection($"Data Source={db}"))
            {
                await conn.OpenAsync();
                await using var cmd = conn.CreateCommand();
                cmd.CommandText = """
                    CREATE TABLE strategy_drawdown_marks (
                        strategy_id TEXT PRIMARY KEY, max_drawdown_pct REAL NOT NULL, max_drawdown_usd REAL NOT NULL,
                        peak_norm_equity REAL NOT NULL DEFAULT 100.0, peak_net_profit REAL NOT NULL DEFAULT 0.0,
                        day_key TEXT NULL, day_start_equity REAL NULL, updated_unix INTEGER NOT NULL);
                    INSERT INTO strategy_drawdown_marks VALUES ('mt5-500090-20262101', 33.3, 5000, 150.0, 5000, '2026-12-08', 1.0, 0);
                    """;
                await cmd.ExecuteNonQueryAsync();
            }

            SqliteConnection.ClearAllPools();
            var repo = new SnapshotRepository(
                Options.Create(new MonitorOptions { SnapshotDbPath = db }), NullLogger<SnapshotRepository>.Instance);
            Assert.Empty(await repo.LoadDrawdownMarksDetailedAsync());                 // the poisoned row does not load

            var marks = new DrawdownWatermarks();
            marks.Seed(await repo.LoadDrawdownMarksDetailedAsync());
            var s = marks.Apply(Snap(Morning, floating: 100), basis: "10000|1");
            Assert.Equal(0, s.MaxDrawdownPct);
            await repo.SaveDrawdownMarksAsync(marks.SnapshotDetailed());

            // The save replaced the unconfirmed row instead of merging MAX(150, 101) / MAX(33.3, 0).
            var stored = Assert.Single(await repo.LoadDrawdownMarksDetailedAsync());
            Assert.Equal(0, stored.MaxDrawdownPct);
            Assert.Equal(101, stored.PeakNormalizedEquity);
            Assert.Equal(10_000, stored.DayStartEquity);                               // equity 10,100 − today's +100
            Assert.Equal("10000|1", stored.Basis);

            // Confirmed rows merge on the same basis and restart on a new one.
            await repo.SaveDrawdownMarksAsync([stored with { PeakNormalizedEquity = 99, MaxDrawdownPct = 2 }]);
            var merged = Assert.Single(await repo.LoadDrawdownMarksDetailedAsync());
            Assert.Equal((101.0, 2.0), (merged.PeakNormalizedEquity, merged.MaxDrawdownPct));
            await repo.SaveDrawdownMarksAsync([merged with { PeakNormalizedEquity = 99, MaxDrawdownPct = 1, Basis = "8000|5" }]);
            var rebased = Assert.Single(await repo.LoadDrawdownMarksDetailedAsync());
            Assert.Equal((99.0, 2.0), (rebased.PeakNormalizedEquity, rebased.MaxDrawdownPct));
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, recursive: true); } catch (IOException) { }
        }
    }

    [Fact]
    public async Task Incomplete_snapshots_are_not_written_to_the_history()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"tx_hist_{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        var db = Path.Combine(dir, "quant_monitor.db");
        try
        {
            var repo = new SnapshotRepository(
                Options.Create(new MonitorOptions { SnapshotDbPath = db }), NullLogger<SnapshotRepository>.Instance);
            await repo.SaveSnapshotsAsync([
                Snap(Morning, id: "complete"),
                Snap(Morning, complete: false, equity: 1.0, id: "failed-login"),
                Snap(Morning, positionsComplete: false, id: "failed-positions")
            ]);

            await using var conn = new SqliteConnection($"Data Source={db}");
            await conn.OpenAsync();
            await using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT strategy_id FROM strategy_snapshots;";
            var ids = new List<string>();
            await using (var reader = await cmd.ExecuteReaderAsync())
            {
                while (await reader.ReadAsync()) ids.Add(reader.GetString(0));
            }

            Assert.Equal(["complete"], ids);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, recursive: true); } catch (IOException) { }
        }
    }

    [Fact]
    public void The_full_deal_pull_keeps_deals_that_left_its_window_and_drops_only_deleted_ones()
    {
        MqDealDto D(ulong ticket, ulong login, long time, double net, string side = "BUY") =>
            new(ticket, ticket, ticket, login, 1, "XAUUSD", side, "IN", 0.1, 2650, 0, 0, net, 0, 0, 0, net, time, "EXPERT", "");
        var cache = new Dictionary<ulong, MqDealDto>();
        LiveSnapshotRules.MergeDeals(cache, [D(1, 500090, 1_000, 10_000, "BALANCE"), D(2, 500090, 5_000, 50), D(3, 500090, 6_000, -20)]);

        // 15 minutes later the 180-day window starts after the deposit, and the broker deleted deal 3.
        LiveSnapshotRules.MergeDeals(cache, [D(2, 500090, 5_000, 50), D(4, 500090, 7_000, 30)], new HashSet<ulong> { 500090 }, 2_000, 9_000);
        Assert.Equal([1UL, 2UL, 4UL], cache.Keys.Order());                              // the deposit is still capital

        // Another login's deals are never touched by this login's window.
        LiveSnapshotRules.MergeDeals(cache, [D(9, 500091, 5_500, 1)]);
        LiveSnapshotRules.MergeDeals(cache, [], new HashSet<ulong> { 500090 }, 2_000, 9_000);
        Assert.Contains(9UL, cache.Keys);
        Assert.Equal([1UL, 9UL], cache.Keys.Order());
    }

    [Fact]
    public void A_balance_that_moved_without_its_deal_is_not_a_stable_snapshot()
    {
        MqDealDto D(ulong ticket, double net, string side) =>
            new(ticket, ticket, ticket, 500090, 1, "", side, "IN", 0, 0, 0, 0, net, 0, 0, 0, net, 1_000, "", "");
        var deals = new List<MqDealDto> { D(1, 10_000, "BALANCE"), D(2, 150, "SELL"), D(3, 500, "CREDIT") };

        var anchor = LiveSnapshotRules.ImpliedOpeningBalance(10_150, deals);
        Assert.Equal(0, anchor);                                                       // credit is not balance
        Assert.False(LiveSnapshotRules.AnchorStable(null, anchor));                    // nothing to confirm against yet
        Assert.True(LiveSnapshotRules.AnchorStable(anchor, LiveSnapshotRules.ImpliedOpeningBalance(10_150, deals)));

        // A position closed (+80) but its deal has not arrived: the balance already has it, the cache does not.
        Assert.False(LiveSnapshotRules.AnchorStable(anchor, LiveSnapshotRules.ImpliedOpeningBalance(10_230, deals)));
    }

    [Fact]
    public void Home_today_kpi_uses_the_per_strategy_caliber()
    {
        var now = Morning.AddHours(4);
        var dayStartUnix = new DateTimeOffset(2026, 12, 8, 0, 0, 0, TimeSpan.Zero).ToUnixTimeSeconds();

        // A: an overnight position carried +300 into today, no baseline yet: today's figure is unknown.
        var carried = Snap(now, floating: 300, positionOpenedUnix: dayStartUnix - 3_600, id: "a");
        // B: closed +100 today, nothing open.
        var closedToday = Snap(now, trades: [Trade(1, dayStartUnix + 3_600, dayStartUnix + 7_200, 100)], id: "b");
        // C: baseline 10,000 recorded this morning; closed −40 today and holds +90 floating.
        var withBaseline = Snap(now, floating: 90, dayStart: 10_000,
            trades: [Trade(2, dayStartUnix + 600, dayStartUnix + 1_200, -40)], id: "c");
        // D: the last snapshot of D failed.
        var failed = Snap(now, complete: false, equity: 1.0, id: "d");

        Assert.Equal(50, withBaseline.TodayPnl);                                       // 10,050 − 10,000

        var overview = QuantMetricsEngine.BuildPortfolioOverview([carried, closedToday, withBaseline, failed], now);
        Assert.Equal(150, overview.TodayTotalPnl);                                     // 100 + 50; A and D unknown
        Assert.Equal(60, overview.TodayRealizedPnl);                                   // 100 − 40, not "total − all floating"
        Assert.Equal(2, overview.TodayPnlUnavailableCount);
        Assert.Equal(Math.Round(150 / (10_000 + 10_000.0) * 100, 2), overview.TodayReturnPct);
    }
}
