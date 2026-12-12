using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;

namespace QuantMonitor.Api.Security;

public static class TxAuth
{
    public const string Scheme = "TradingX";

    /// <summary>Administrators only: MT5 account pool and diagnostics.</summary>
    public const string AdminPolicy = "Admin";

    /// <summary>Read-only arena pages that signed-out visitors may see when Monitor:Auth:AllowPublicArenaRead is true.</summary>
    public const string PublicArenaReadPolicy = "PublicArenaRead";

    public const string ClaimAdmin = "tx:admin";
    public const string ClaimMode = "tx:mode";
    public const string ClaimEmail = "tx:email";
    public const string ClaimCredential = "tx:cred";

    public const string ModeSupabase = "supabase";
    public const string ModeApiKey = "apikey";
    public const string ModeAnonymous = "anonymous";

    /// <summary>Account key of static API-key callers.</summary>
    public const string ServiceUserKey = "service";

    /// <summary>Account key used when the API runs without authentication in Development.</summary>
    public const string DevUserKey = "dev-local";

    /// <summary>Shared account key when Monitor:AllowAnonymous=true outside Development.</summary>
    public const string AnonymousUserKey = "anonymous";
}

/// <summary>What the API knows about the caller. <see cref="UserKey"/> is the paper-account key.</summary>
public sealed record CallerIdentity(
    string? UserKey,
    string? Email,
    bool IsAdmin,
    string AuthMode,
    bool PresentedCredentials)
{
    public static readonly CallerIdentity None = new(null, null, false, TxAuth.ModeAnonymous, false);

    /// <summary>True when the caller owns an account key (signed in, API key, or permitted anonymous mode).</summary>
    public bool HasAccount => !string.IsNullOrEmpty(UserKey);

    public static CallerIdentity From(ClaimsPrincipal? user)
    {
        if (user?.Identity?.IsAuthenticated != true) return None;
        var key = user.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrEmpty(key)) return None;
        return new CallerIdentity(
            UserKey: key,
            Email: user.FindFirstValue(TxAuth.ClaimEmail),
            IsAdmin: user.HasClaim(TxAuth.ClaimAdmin, "1"),
            AuthMode: user.FindFirstValue(TxAuth.ClaimMode) ?? TxAuth.ModeAnonymous,
            PresentedCredentials: user.HasClaim(TxAuth.ClaimCredential, "1"));
    }
}

public static class CallerIdentityExtensions
{
    public static CallerIdentity Caller(this HttpContext context) => CallerIdentity.From(context.User);
}

/// <summary>
/// Single authentication scheme of the API: static API key (constant-time) or Supabase JWT (JWKS).
/// Tokens are read from <c>Authorization: Bearer</c>, <c>X-API-Key</c>, and – for the SignalR hub only –
/// the <c>access_token</c> query parameter.
/// </summary>
public sealed class TradingXAuthHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder,
    IOptionsMonitor<MonitorOptions> monitorOptions,
    SupabaseJwtVerifier verifier,
    IHostEnvironment environment)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var monitor = monitorOptions.CurrentValue;
        var auth = monitor.Auth;

        if (!auth.AnyAuthEnabled)
        {
            // Startup validation guarantees this only happens in Development or with Monitor:AllowAnonymous=true.
            if (environment.IsDevelopment())
            {
                // The local developer is an administrator; other machines on the network are not.
                return Success(TxAuth.DevUserKey, null, IsLocalRequest(), TxAuth.ModeAnonymous, presentedCredentials: false);
            }

            return monitor.AllowAnonymous
                ? Success(TxAuth.AnonymousUserKey, null, false, TxAuth.ModeAnonymous, presentedCredentials: false)
                : AuthenticateResult.NoResult();
        }

        var token = ExtractToken();
        if (string.IsNullOrEmpty(token))
        {
            return AuthenticateResult.NoResult();
        }

        if (auth.RequireApiKey && !string.IsNullOrWhiteSpace(auth.ApiKey) && FixedTimeEquals(token, auth.ApiKey))
        {
            return Success(TxAuth.ServiceUserKey, null, true, TxAuth.ModeApiKey, presentedCredentials: true);
        }

        if (auth.RequireSupabaseAuth && !string.IsNullOrWhiteSpace(auth.SupabaseProjectUrl))
        {
            var (valid, principal, error) = await verifier.ValidateAsync(token, Context.RequestAborted);
            if (valid && principal is not null)
            {
                return Success(
                    principal.UserId,
                    principal.Email,
                    IsAdministrator(monitor, principal),
                    TxAuth.ModeSupabase,
                    presentedCredentials: true);
            }

            return AuthenticateResult.Fail(error ?? "Invalid token.");
        }

        return AuthenticateResult.Fail("Invalid credentials.");
    }

    /// <summary>
    /// Admin = user id or e-mail on the config allowlist, or <c>app_metadata.role == "admin"</c>.
    /// <c>user_metadata</c> is user-editable and is never consulted.
    /// </summary>
    internal static bool IsAdministrator(MonitorOptions monitor, SupabasePrincipal principal)
    {
        if (!monitor.OwnerDesk.Enabled && string.Equals(principal.AppRole, "admin", StringComparison.OrdinalIgnoreCase)) return true;

        if (monitor.AdminUserIds.Any(id => string.Equals(id?.Trim(), principal.UserId, StringComparison.OrdinalIgnoreCase)))
            return true;

        return !string.IsNullOrWhiteSpace(principal.Email)
               && monitor.AdminEmails.Any(e => string.Equals(e?.Trim(), principal.Email.Trim(), StringComparison.OrdinalIgnoreCase));
    }

    private string ExtractToken()
    {
        if (Request.Headers.TryGetValue("Authorization", out var authHeader))
        {
            var raw = authHeader.ToString();
            if (raw.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            {
                var bearer = raw["Bearer ".Length..].Trim();
                if (bearer.Length > 0) return bearer;
            }
        }

        if (Request.Headers.TryGetValue("X-API-Key", out var apiKeyHeader))
        {
            var key = apiKeyHeader.ToString().Trim();
            if (key.Length > 0) return key;
        }

        // Browsers cannot set headers on WebSocket upgrades, so SignalR passes the token in the query string.
        // It is accepted for the hub only, so tokens never end up in ordinary API URLs and logs.
        if (Request.Path.StartsWithSegments("/hub", StringComparison.OrdinalIgnoreCase)
            && Request.Query.TryGetValue("access_token", out var queryToken))
        {
            return queryToken.ToString().Trim();
        }

        return string.Empty;
    }

    private bool IsLocalRequest()
    {
        var remote = Context.Connection.RemoteIpAddress;
        if (remote is null) return true; // in-memory test server / non-TCP transport
        if (IPAddress.IsLoopback(remote)) return true;
        var local = Context.Connection.LocalIpAddress;
        return local is not null && remote.Equals(local);
    }

    private static bool FixedTimeEquals(string provided, string expected)
    {
        var a = Encoding.UTF8.GetBytes(provided);
        var b = Encoding.UTF8.GetBytes(expected);
        return a.Length == b.Length && CryptographicOperations.FixedTimeEquals(a, b);
    }

    private static AuthenticateResult Success(string userKey, string? email, bool isAdmin, string mode, bool presentedCredentials)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, userKey),
            new(TxAuth.ClaimMode, mode)
        };
        if (!string.IsNullOrWhiteSpace(email)) claims.Add(new Claim(TxAuth.ClaimEmail, email));
        if (isAdmin) claims.Add(new Claim(TxAuth.ClaimAdmin, "1"));
        if (presentedCredentials) claims.Add(new Claim(TxAuth.ClaimCredential, "1"));

        var identity = new ClaimsIdentity(claims, TxAuth.Scheme);
        return AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), TxAuth.Scheme));
    }

    protected override Task HandleChallengeAsync(AuthenticationProperties properties)
    {
        Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Response.WriteAsJsonAsync(new { error = "Unauthorized. Please sign in." });
    }

    protected override Task HandleForbiddenAsync(AuthenticationProperties properties)
    {
        Response.StatusCode = StatusCodes.Status403Forbidden;
        return Response.WriteAsJsonAsync(new { error = "Forbidden. Administrator access is required." });
    }
}

public sealed class PublicArenaReadRequirement : IAuthorizationRequirement;

/// <summary>Signed-in callers always pass; signed-out visitors pass only while public arena reads are enabled.</summary>
public sealed class PublicArenaReadHandler(IOptionsMonitor<MonitorOptions> monitorOptions)
    : AuthorizationHandler<PublicArenaReadRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, PublicArenaReadRequirement requirement)
    {
        if (context.User.Identity?.IsAuthenticated == true || monitorOptions.CurrentValue.Auth.AllowPublicArenaRead)
        {
            context.Succeed(requirement);
        }

        return Task.CompletedTask;
    }
}
