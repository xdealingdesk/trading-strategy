using Microsoft.Extensions.Options;

namespace QuantMonitor.Api.Arena;

public enum CalendarEventKind
{
    /// <summary>Positions flagged zero-overnight are closed (New York 16:55 by default).</summary>
    ZeroOvernightCutoff,

    /// <summary>Unflagged positions are charged swap (New York 17:00 by default).</summary>
    SwapRollover
}

public sealed record CalendarEvent(CalendarEventKind Kind, DateTimeOffset AtUtc, DateOnly LocalDate, int SwapMultiplier);

/// <summary>
/// Trading sessions and end-of-day events in New York local time (DST-aware through the system time zone).
///   FOREX                      Sunday 17:00 → Friday 17:00, continuous
///   METALS / INDICES / ENERGY  Sunday 18:00 → Friday 17:00, daily break 17:00–18:00
/// Broker holidays are not modelled: on a holiday the feed simply goes STALE.
/// </summary>
public sealed class TradingCalendar
{
    private readonly TimeOnly _cutoff;
    private readonly TimeOnly _rollover;
    private readonly DayOfWeek _tripleDay;

    public TradingCalendar(IOptions<ArenaOptions> options) : this(options.Value)
    {
    }

    public TradingCalendar(ArenaOptions options)
    {
        Zone = TimeZoneInfo.FindSystemTimeZoneById(options.ZeroOvernightCutoff.TimeZone);
        _cutoff = TimeOnly.Parse(options.ZeroOvernightCutoff.LocalTime);
        _rollover = TimeOnly.Parse(options.RolloverLocalTime);
        _tripleDay = (DayOfWeek)Math.Clamp(options.TripleSwapDayOfWeek, 0, 6);
    }

    public TimeZoneInfo Zone { get; }

    public DateTime ToLocal(DateTimeOffset utc) => TimeZoneInfo.ConvertTime(utc, Zone).DateTime;

    public bool IsMarketOpen(string category, DateTimeOffset utcNow)
    {
        var local = ToLocal(utcNow);
        var time = TimeOnly.FromDateTime(local);
        var isForex = string.Equals(category, "FOREX", StringComparison.OrdinalIgnoreCase);
        var weekOpen = isForex ? new TimeOnly(17, 0) : new TimeOnly(18, 0);
        var dayClose = new TimeOnly(17, 0);

        return local.DayOfWeek switch
        {
            DayOfWeek.Saturday => false,
            DayOfWeek.Sunday => time >= weekOpen,
            DayOfWeek.Friday => time < dayClose,
            _ => isForex || time < dayClose || time >= new TimeOnly(18, 0)
        };
    }

    /// <summary>Trading session derived from the clock only (no judgement about liquidity quality).</summary>
    public string SessionLabel(string category, DateTimeOffset utcNow)
    {
        if (!IsMarketOpen(category, utcNow)) return "休市 · Closed";

        var london = TimeOnly.FromDateTime(TimeZoneInfo.ConvertTime(utcNow, LondonZone.Value).DateTime);
        var newYork = TimeOnly.FromDateTime(ToLocal(utcNow));
        var londonOpen = london >= new TimeOnly(8, 0) && london < new TimeOnly(16, 30);
        var newYorkOpen = newYork >= new TimeOnly(8, 0) && newYork < new TimeOnly(17, 0);

        if (londonOpen && newYorkOpen) return "伦敦+纽约重叠 · London/NY overlap";
        if (londonOpen) return "伦敦时段 · London";
        if (newYorkOpen) return "纽约时段 · New York";
        return "亚洲时段 · Asia";
    }

    private static readonly Lazy<TimeZoneInfo> LondonZone = new(() =>
        TimeZoneInfo.TryFindSystemTimeZoneById("Europe/London", out var tz) ? tz : TimeZoneInfo.Utc);

    /// <summary>
    /// True between the zero-overnight cutoff and the rollover of a day that has a cutoff. A position opened in
    /// this window could not be closed before the rollover any more.
    /// </summary>
    public bool IsBetweenCutoffAndRollover(DateTimeOffset utcNow, bool alwaysOpenMarket = false)
    {
        var local = ToLocal(utcNow);
        if (!alwaysOpenMarket && local.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) return false;
        var time = TimeOnly.FromDateTime(local);
        return _cutoff < _rollover && time >= _cutoff && time < _rollover;
    }

    /// <summary>Start of the current trading day: the most recent rollover instant at or before <paramref name="utcNow"/>.</summary>
    public DateTimeOffset TradingDayStartUtc(DateTimeOffset utcNow)
    {
        var localDate = DateOnly.FromDateTime(ToLocal(utcNow));
        var today = ToUtc(localDate, _rollover);
        return today <= utcNow ? today : ToUtc(localDate.AddDays(-1), _rollover);
    }

    /// <summary>
    /// End-of-day events in (afterUtc, untilUtc], oldest first. Cutoff and rollover happen Monday–Friday;
    /// the configured weekday (Wednesday) carries triple swap, weekends carry none.
    /// <paramref name="alwaysOpenMarket"/> (simulated 24/7 quotes) adds the cutoff on weekends as well.
    /// </summary>
    public IReadOnlyList<CalendarEvent> EventsBetween(DateTimeOffset afterUtc, DateTimeOffset untilUtc, bool alwaysOpenMarket = false)
    {
        var events = new List<CalendarEvent>();
        if (untilUtc <= afterUtc) return events;

        var first = DateOnly.FromDateTime(ToLocal(afterUtc)).AddDays(-1);
        var last = DateOnly.FromDateTime(ToLocal(untilUtc)).AddDays(1);
        for (var date = first; date <= last; date = date.AddDays(1))
        {
            var weekend = date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday;
            if (!weekend || alwaysOpenMarket)
            {
                Add(CalendarEventKind.ZeroOvernightCutoff, date, _cutoff, 0);
            }

            if (!weekend)
            {
                Add(CalendarEventKind.SwapRollover, date, _rollover, date.DayOfWeek == _tripleDay ? 3 : 1);
            }
        }

        events.Sort((a, b) => a.AtUtc.CompareTo(b.AtUtc));
        return events;

        void Add(CalendarEventKind kind, DateOnly date, TimeOnly time, int multiplier)
        {
            var at = ToUtc(date, time);
            if (at > afterUtc && at <= untilUtc) events.Add(new CalendarEvent(kind, at, date, multiplier));
        }
    }

    private DateTimeOffset ToUtc(DateOnly date, TimeOnly time)
    {
        var local = date.ToDateTime(time, DateTimeKind.Unspecified);
        return new DateTimeOffset(TimeZoneInfo.ConvertTimeToUtc(local, Zone), TimeSpan.Zero);
    }
}
