using Microsoft.Extensions.Options;
using QuantMonitor.Api.Arena;

namespace QuantMonitor.Api.Configuration;

/// <summary>
/// Fail-closed startup validation. A misconfigured deployment must refuse to start instead of silently
/// opening the API or silently serving simulated data.
/// </summary>
public static class MonitorStartupValidator
{
    public static readonly string[] DevelopmentOrigins =
    [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173"
    ];

    /// <summary>Returns every configuration error (empty = valid).</summary>
    public static IReadOnlyList<string> Validate(MonitorOptions monitor, ArenaOptions arena, bool isDevelopment)
    {
        var errors = new List<string>();

        if (string.IsNullOrWhiteSpace(monitor.Mode))
        {
            errors.Add("Monitor:Mode is not set. Set it explicitly to one of: Demo, Live, RealMt5 (there is no default).");
        }
        else if (!monitor.IsKnownMode())
        {
            errors.Add($"Monitor:Mode '{monitor.Mode}' is not a known mode. Use one of: Demo, Live, RealMt5.");
        }

        var auth = monitor.Auth;
        if (auth.RequireApiKey && string.IsNullOrWhiteSpace(auth.ApiKey))
        {
            errors.Add("Monitor:Auth:RequireApiKey is true but Monitor:Auth:ApiKey is empty. Set a key or disable RequireApiKey.");
        }

        if (auth.RequireSupabaseAuth)
        {
            if (string.IsNullOrWhiteSpace(auth.SupabaseProjectUrl))
            {
                errors.Add("Monitor:Auth:RequireSupabaseAuth is true but Monitor:Auth:SupabaseProjectUrl is empty.");
            }
            else if (!Uri.TryCreate(auth.SupabaseProjectUrl.Trim(), UriKind.Absolute, out var supabaseUri)
                     || supabaseUri.Scheme != Uri.UriSchemeHttps)
            {
                errors.Add("Monitor:Auth:SupabaseProjectUrl must be an absolute https:// URL.");
            }
        }

        if (!auth.AnyAuthEnabled && !isDevelopment && !monitor.AllowAnonymous)
        {
            errors.Add(
                "No authentication is configured (Monitor:Auth:RequireSupabaseAuth and Monitor:Auth:RequireApiKey are both false). "
                + "This is only allowed in the Development environment or with an explicit Monitor:AllowAnonymous=true.");
        }

        foreach (var origin in ResolveAllowedOrigins(monitor, isDevelopment))
        {
            if (origin.Contains('*')
                || !Uri.TryCreate(origin, UriKind.Absolute, out var uri)
                || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
                || uri.AbsolutePath.Length > 1)
            {
                errors.Add($"Monitor:AllowedOrigins entry '{origin}' is not an exact origin (scheme://host[:port], no wildcard, no path).");
            }
        }

        if (monitor.MaxPoolAccounts < 1) errors.Add("Monitor:MaxPoolAccounts must be at least 1.");

        if (arena.QuoteStaleSeconds < 1) errors.Add("Arena:QuoteStaleSeconds must be at least 1.");
        if (arena.CommissionPerLotPerSideUsd < 0) errors.Add("Arena:CommissionPerLotPerSideUsd must not be negative.");
        if (arena.StopOutMarginLevelPct is <= 0 or >= 100) errors.Add("Arena:StopOutMarginLevelPct must be between 0 and 100 (exclusive).");
        if (arena.MaxOpenPositions < 1) errors.Add("Arena:MaxOpenPositions must be at least 1.");
        if (!TimeOnly.TryParse(arena.ZeroOvernightCutoff.LocalTime, out _)) errors.Add("Arena:ZeroOvernightCutoff:LocalTime must be HH:mm.");
        if (!TimeOnly.TryParse(arena.RolloverLocalTime, out _)) errors.Add("Arena:RolloverLocalTime must be HH:mm.");
        if (!TimeZoneInfo.TryFindSystemTimeZoneById(arena.ZeroOvernightCutoff.TimeZone, out _))
        {
            errors.Add($"Arena:ZeroOvernightCutoff:TimeZone '{arena.ZeroOvernightCutoff.TimeZone}' is not a known time zone.");
        }

        if (monitor.OwnerDesk.Enabled)
        {
            var desk = monitor.OwnerDesk;
            if (!monitor.Auth.RequireApiKey && monitor.AdminUserIds.Count == 0 && monitor.AdminEmails.Count == 0)
                errors.Add("OwnerDesk needs an explicitly authorized operator identity.");
            if (!monitor.IsLiveMode || !monitor.Auth.AnyAuthEnabled || string.IsNullOrWhiteSpace(desk.Group) ||
                string.IsNullOrWhiteSpace(desk.Server) || desk.Currency != "USD" || desk.HistoryFromUtc == default)
                errors.Add("OwnerDesk requires authenticated Live Manager data, an exact server and group, USD and a history origin.");
            if (desk.Strategies.Count == 0 || desk.Strategies.Select(b=>b.Login).Distinct().Count() != desk.Strategies.Count ||
                desk.Strategies.Select(b=>b.Magic).Distinct().Count() != desk.Strategies.Count ||
                desk.Strategies.Select(b=>b.StrategyId).Distinct(StringComparer.OrdinalIgnoreCase).Count() != desk.Strategies.Count ||
                desk.Strategies.Any(b=> b.Login == 0 || b.Magic <= 0 || b.FundingDealTicket == 0 ||
                    string.IsNullOrWhiteSpace(b.Symbol) || string.IsNullOrWhiteSpace(b.Timeframe) || string.IsNullOrWhiteSpace(b.Name) ||
                    string.IsNullOrWhiteSpace(b.StrategyId) || b.EffectiveFromUtc <= desk.HistoryFromUtc))
                errors.Add("OwnerDesk requires unique funded strategy accounts, distinct magics and complete binding identities.");
            static bool Hash(string? value) => value?.Length == 64 && value.All(char.IsAsciiHexDigit);
            if (desk.Studies.Any(s => s.Magic <= 0 || s.Deposit <= 0 || s.Leverage <= 0 ||
                    string.IsNullOrWhiteSpace(s.Id) || string.IsNullOrWhiteSpace(s.Title) || string.IsNullOrWhiteSpace(s.Symbol) ||
                    string.IsNullOrWhiteSpace(s.Timeframe) || !Hash(s.Expert) || !Hash(s.Inputs)) ||
                desk.Studies.Select(s => s.Magic).Distinct().Count() != desk.Studies.Count)
                errors.Add("Published studies require distinct magics, identities, capital and both SHA-256 fingerprints.");
            if (desk.Correlation is { } sample)
            {
                var ids = desk.Studies.Select(s => s.Magic).ToHashSet();
                if (!DateOnly.TryParseExact(sample.FromDate, "yyyy-MM-dd", out var start) ||
                    !DateOnly.TryParseExact(sample.ThroughDate, "yyyy-MM-dd", out var end) || end <= start ||
                    sample.Pairs.Count == 0 || sample.Pairs.DistinctBy(p => (p.Left, p.Right)).Count() != sample.Pairs.Count ||
                    sample.Pairs.Any(p => !ids.Contains(p.Left) || !ids.Contains(p.Right) || p.Left >= p.Right ||
                        p.ActiveDays < 2 || p.ActiveDays > end.DayNumber - start.DayNumber + 1 ||
                        !(p.MtmRho is >= -1 and <= 1) || !(p.OverlapPctUnion is >= 0 and <= 100)))
                    errors.Add("Research correlations require a dated sample and unique, ordered pairs of registered studies.");
            }
        }

        return errors;
    }

    public static void ThrowIfInvalid(MonitorOptions monitor, ArenaOptions arena, bool isDevelopment)
    {
        var errors = Validate(monitor, arena, isDevelopment);
        if (errors.Count > 0)
        {
            throw new InvalidOperationException(
                "Trading X API refused to start: invalid configuration." + Environment.NewLine
                + string.Join(Environment.NewLine, errors.Select(e => " - " + e)));
        }
    }

    public static void ThrowIfInvalid(IServiceProvider services)
    {
        var monitor = services.GetRequiredService<IOptions<MonitorOptions>>().Value;
        var arena = services.GetRequiredService<IOptions<ArenaOptions>>().Value;
        var env = services.GetRequiredService<IHostEnvironment>();
        ThrowIfInvalid(monitor, arena, env.IsDevelopment());
    }

    /// <summary>
    /// Exact CORS origins: Monitor:AllowedOrigins plus the legacy Monitor:Cors:AllowedOrigins list.
    /// Development with nothing configured falls back to the local Vite ports. No wildcards, ever.
    /// </summary>
    public static IReadOnlyList<string> ResolveAllowedOrigins(MonitorOptions monitor, bool isDevelopment)
    {
        var origins = monitor.AllowedOrigins
            .Concat(monitor.Cors.AllowedOrigins)
            .Where(o => !string.IsNullOrWhiteSpace(o))
            .Select(o => o.Trim().TrimEnd('/'))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        if (origins.Count == 0 && isDevelopment)
        {
            origins.AddRange(DevelopmentOrigins);
        }

        return origins;
    }
}
