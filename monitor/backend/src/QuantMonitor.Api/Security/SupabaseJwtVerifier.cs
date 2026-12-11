using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;

namespace QuantMonitor.Api.Security;

/// <param name="Role">Top-level Postgres role claim ("authenticated"). Never used for authorization.</param>
/// <param name="AppRole"><c>app_metadata.role</c> – only writable with the service key, so it can be trusted.</param>
public sealed record SupabasePrincipal(string UserId, string? Email, string Role, long ExpiresAtUnix, string? AppRole = null);

/// <summary>
/// Zero-dependency .NET 10 Supabase JWT verifier using the project's public JWKS endpoint
/// (`{SupabaseProjectUrl}/auth/v1/.well-known/jwks.json`, ES256 P-256 / RS256).
/// Never relies on user_metadata for authorization.
/// </summary>
public sealed class SupabaseJwtVerifier : IDisposable
{
    private const int ClockSkewSeconds = 30;
    private static readonly TimeSpan MinFetchInterval = TimeSpan.FromSeconds(20);

    private readonly IOptionsMonitor<MonitorOptions> _options;
    private readonly ILogger<SupabaseJwtVerifier> _logger;
    private readonly HttpClient _http;
    private readonly SemaphoreSlim _jwksLock = new(1, 1);
    private readonly Func<DateTimeOffset> _clock;

    private Dictionary<string, JwkKeyRecord> _keysByKid = new(StringComparer.Ordinal);
    private DateTimeOffset _jwksFetchedAt = DateTimeOffset.MinValue;
    private DateTimeOffset _lastFetchAttemptAt = DateTimeOffset.MinValue;
    private DateTimeOffset _lastUnknownKidRefreshAt = DateTimeOffset.MinValue;
    private string _cachedUrl = string.Empty;
    private int _fetchCount;

    private sealed record JwkKeyRecord(string Kid, string Kty, string? Crv, string? Alg, string? X, string? Y, string? N, string? E);

    public SupabaseJwtVerifier(IOptionsMonitor<MonitorOptions> options, ILogger<SupabaseJwtVerifier> logger)
        : this(options, logger, new HttpClient { Timeout = TimeSpan.FromSeconds(8) }, () => DateTimeOffset.UtcNow)
    {
    }

    /// <summary>Test seam: custom transport and clock.</summary>
    internal SupabaseJwtVerifier(
        IOptionsMonitor<MonitorOptions> options,
        ILogger<SupabaseJwtVerifier> logger,
        HttpClient http,
        Func<DateTimeOffset> clock)
    {
        _options = options;
        _logger = logger;
        _http = http;
        _clock = clock;
    }

    /// <summary>Number of JWKS HTTP requests issued so far (diagnostics and tests).</summary>
    internal int JwksFetchCount => Volatile.Read(ref _fetchCount);

    public async Task<(bool Valid, SupabasePrincipal? Principal, string? Error)> ValidateAsync(
        string token,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(token))
            return (false, null, "Missing bearer token.");

        var auth = _options.CurrentValue.Auth;
        var projectUrl = auth.SupabaseProjectUrl?.Trim().TrimEnd('/') ?? string.Empty;
        if (string.IsNullOrWhiteSpace(projectUrl))
            return (false, null, "SupabaseProjectUrl is not configured.");

        var parts = token.Split('.');
        if (parts.Length != 3)
            return (false, null, "Malformed JWT.");

        JsonDocument? headerDoc = null;
        JsonDocument? payloadDoc = null;
        try
        {
            var headerBytes = Base64UrlDecode(parts[0]);
            var payloadBytes = Base64UrlDecode(parts[1]);
            var sigBytes = Base64UrlDecode(parts[2]);

            headerDoc = JsonDocument.Parse(headerBytes);
            payloadDoc = JsonDocument.Parse(payloadBytes);

            var header = headerDoc.RootElement;
            var payload = payloadDoc.RootElement;

            var alg = header.TryGetProperty("alg", out var algEl) ? algEl.GetString() : null;
            var kid = header.TryGetProperty("kid", out var kidEl) ? kidEl.GetString() : null;

            if (alg is not ("ES256" or "RS256"))
                return (false, null, $"Unsupported JWT algorithm '{alg}'.");

            // Check issuer, audience, expiry and not-before
            var expectedIssuer = $"{projectUrl}/auth/v1";
            var iss = payload.TryGetProperty("iss", out var issEl) ? issEl.GetString() : null;
            if (!string.Equals(iss?.TrimEnd('/'), expectedIssuer, StringComparison.OrdinalIgnoreCase))
                return (false, null, "JWT issuer mismatch.");

            var audOk = false;
            if (payload.TryGetProperty("aud", out var audEl))
            {
                if (audEl.ValueKind == JsonValueKind.String)
                    audOk = string.Equals(audEl.GetString(), "authenticated", StringComparison.Ordinal);
                else if (audEl.ValueKind == JsonValueKind.Array)
                    audOk = audEl.EnumerateArray().Any(e => e.ValueKind == JsonValueKind.String && e.GetString() == "authenticated");
            }
            if (!audOk)
                return (false, null, "JWT audience is not 'authenticated'.");

            if (!payload.TryGetProperty("exp", out var expEl) || !expEl.TryGetInt64(out var exp))
                return (false, null, "JWT missing exp.");

            var nowUnix = _clock().ToUnixTimeSeconds();
            if (exp + ClockSkewSeconds < nowUnix)
                return (false, null, "JWT expired.");

            if (payload.TryGetProperty("nbf", out var nbfEl))
            {
                if (!nbfEl.TryGetInt64(out var nbf))
                    return (false, null, "JWT nbf is malformed.");
                if (nbf - ClockSkewSeconds > nowUnix)
                    return (false, null, "JWT is not valid yet (nbf).");
            }

            var sub = payload.TryGetProperty("sub", out var subEl) ? subEl.GetString() : null;
            if (string.IsNullOrWhiteSpace(sub))
                return (false, null, "JWT missing sub.");

            var jwk = await FindKeyAsync(projectUrl, kid, ct);
            if (jwk is null)
                return (false, null, "Signing key not found in Supabase JWKS.");

            var signingInput = Encoding.ASCII.GetBytes($"{parts[0]}.{parts[1]}");
            var sigValid = alg switch
            {
                "ES256" => VerifyEs256(jwk, signingInput, sigBytes),
                "RS256" => VerifyRs256(jwk, signingInput, sigBytes),
                _ => false
            };

            if (!sigValid)
                return (false, null, "Invalid JWT cryptographic signature.");

            var email = payload.TryGetProperty("email", out var emEl) && emEl.ValueKind == JsonValueKind.String ? emEl.GetString() : null;
            var role = payload.TryGetProperty("role", out var roleEl) && roleEl.ValueKind == JsonValueKind.String
                ? (roleEl.GetString() ?? "authenticated")
                : "authenticated";

            // app_metadata can only be written with the service-role key. user_metadata is user-editable: never read it.
            string? appRole = null;
            if (payload.TryGetProperty("app_metadata", out var appMeta)
                && appMeta.ValueKind == JsonValueKind.Object
                && appMeta.TryGetProperty("role", out var appRoleEl)
                && appRoleEl.ValueKind == JsonValueKind.String)
            {
                appRole = appRoleEl.GetString();
            }

            return (true, new SupabasePrincipal(sub, email, role, exp, appRole), null);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Supabase JWT validation failed.");
            return (false, null, "JWT verification error.");
        }
        finally
        {
            headerDoc?.Dispose();
            payloadDoc?.Dispose();
        }
    }

    /// <summary>
    /// Key lookup with a bounded number of JWKS requests:
    /// - the cache is refreshed when it is older than JwksCacheMinutes;
    /// - an unknown kid triggers at most one extra refresh per UnknownKidRefreshMinutes;
    /// - no two requests are issued within MinFetchInterval;
    /// - a failed refresh keeps (and answers from) the previously cached keys.
    /// </summary>
    private async Task<JwkKeyRecord?> FindKeyAsync(string projectUrl, string? kid, CancellationToken ct)
    {
        var auth = _options.CurrentValue.Auth;
        var jwksUrl = $"{projectUrl}/auth/v1/.well-known/jwks.json";
        var cacheTtl = TimeSpan.FromMinutes(Math.Max(1, auth.JwksCacheMinutes));
        var unknownKidInterval = TimeSpan.FromMinutes(Math.Max(1, auth.UnknownKidRefreshMinutes));

        var (fresh, cached) = TryMatchCached(jwksUrl, kid, cacheTtl);
        if (fresh && cached is not null) return cached;

        await _jwksLock.WaitAsync(ct);
        try
        {
            (fresh, cached) = TryMatchCached(jwksUrl, kid, cacheTtl);
            if (fresh && cached is not null) return cached;

            var now = _clock();
            var sameUrl = string.Equals(_cachedUrl, jwksUrl, StringComparison.OrdinalIgnoreCase);
            bool mayFetch;
            if (!sameUrl || !fresh)
            {
                // Cold or expired cache: refresh, but never hammer the endpoint when it is failing.
                mayFetch = !sameUrl || now - _lastFetchAttemptAt >= MinFetchInterval;
            }
            else
            {
                // Fresh cache but the kid is unknown (key rotation or a forged token).
                mayFetch = now - _lastUnknownKidRefreshAt >= unknownKidInterval
                           && now - _lastFetchAttemptAt >= MinFetchInterval;
                if (mayFetch) _lastUnknownKidRefreshAt = now;
            }

            if (mayFetch)
            {
                _lastFetchAttemptAt = now;
                var fetched = await TryFetchKeysAsync(jwksUrl, ct);
                if (fetched is not null)
                {
                    _keysByKid = fetched;
                    _cachedUrl = jwksUrl;
                    _jwksFetchedAt = now;
                }
                else if (!sameUrl)
                {
                    // Keys of a different project must never validate tokens for this one.
                    _keysByKid = new Dictionary<string, JwkKeyRecord>(StringComparer.Ordinal);
                    _cachedUrl = jwksUrl;
                    _jwksFetchedAt = DateTimeOffset.MinValue;
                }
            }

            // Fall back to whatever is cached (possibly stale) rather than failing every request.
            return MatchKey(_keysByKid, kid);
        }
        finally
        {
            _jwksLock.Release();
        }
    }

    private (bool Fresh, JwkKeyRecord? Key) TryMatchCached(string jwksUrl, string? kid, TimeSpan cacheTtl)
    {
        var keys = _keysByKid;
        var fresh = string.Equals(_cachedUrl, jwksUrl, StringComparison.OrdinalIgnoreCase)
                    && keys.Count > 0
                    && _clock() - _jwksFetchedAt < cacheTtl;
        return (fresh, fresh ? MatchKey(keys, kid) : null);
    }

    private async Task<Dictionary<string, JwkKeyRecord>?> TryFetchKeysAsync(string jwksUrl, CancellationToken ct)
    {
        Interlocked.Increment(ref _fetchCount);
        try
        {
            using var resp = await _http.GetAsync(jwksUrl, ct);
            if (!resp.IsSuccessStatusCode)
            {
                _logger.LogWarning("Failed to fetch Supabase JWKS: HTTP {Code}. Using cached keys.", (int)resp.StatusCode);
                return null;
            }

            await using var stream = await resp.Content.ReadAsStreamAsync(ct);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
            if (!doc.RootElement.TryGetProperty("keys", out var keysEl) || keysEl.ValueKind != JsonValueKind.Array)
                return null;

            var map = new Dictionary<string, JwkKeyRecord>(StringComparer.Ordinal);
            foreach (var k in keysEl.EnumerateArray())
            {
                var kKid = k.TryGetProperty("kid", out var el) ? (el.GetString() ?? string.Empty) : string.Empty;
                var kty = k.TryGetProperty("kty", out el) ? (el.GetString() ?? string.Empty) : string.Empty;
                var crv = k.TryGetProperty("crv", out el) ? el.GetString() : null;
                var alg = k.TryGetProperty("alg", out el) ? el.GetString() : null;
                var x = k.TryGetProperty("x", out el) ? el.GetString() : null;
                var y = k.TryGetProperty("y", out el) ? el.GetString() : null;
                var n = k.TryGetProperty("n", out el) ? el.GetString() : null;
                var e = k.TryGetProperty("e", out el) ? el.GetString() : null;
                if (!string.IsNullOrEmpty(kty))
                {
                    map[string.IsNullOrEmpty(kKid) ? $"_idx_{map.Count}" : kKid] = new JwkKeyRecord(kKid, kty, crv, alg, x, y, n, e);
                }
            }

            return map.Count > 0 ? map : null;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Supabase JWKS request failed. Using cached keys.");
            return null;
        }
    }

    /// <summary>A token that names a kid must match it exactly; only kid-less tokens may use a single-key set.</summary>
    private static JwkKeyRecord? MatchKey(Dictionary<string, JwkKeyRecord> map, string? kid)
    {
        if (!string.IsNullOrWhiteSpace(kid))
            return map.TryGetValue(kid, out var exact) ? exact : null;
        return map.Count == 1 ? map.Values.First() : null;
    }

    private static bool VerifyEs256(JwkKeyRecord jwk, byte[] signingInput, byte[] sigBytes)
    {
        if (!string.Equals(jwk.Kty, "EC", StringComparison.OrdinalIgnoreCase)
            || !string.Equals(jwk.Crv, "P-256", StringComparison.OrdinalIgnoreCase)
            || string.IsNullOrEmpty(jwk.X)
            || string.IsNullOrEmpty(jwk.Y))
        {
            return false;
        }

        var ecParams = new ECParameters
        {
            Curve = ECCurve.NamedCurves.nistP256,
            Q = new ECPoint
            {
                X = Base64UrlDecode(jwk.X),
                Y = Base64UrlDecode(jwk.Y)
            }
        };

        using var ecdsa = ECDsa.Create(ecParams);
        return ecdsa.VerifyData(signingInput, sigBytes, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
    }

    private static bool VerifyRs256(JwkKeyRecord jwk, byte[] signingInput, byte[] sigBytes)
    {
        if (!string.Equals(jwk.Kty, "RSA", StringComparison.OrdinalIgnoreCase)
            || string.IsNullOrEmpty(jwk.N)
            || string.IsNullOrEmpty(jwk.E))
        {
            return false;
        }

        var rsaParams = new RSAParameters
        {
            Modulus = Base64UrlDecode(jwk.N),
            Exponent = Base64UrlDecode(jwk.E)
        };

        using var rsa = RSA.Create(rsaParams);
        return rsa.VerifyData(signingInput, sigBytes, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
    }

    private static byte[] Base64UrlDecode(string input)
    {
        var s = input.Replace('-', '+').Replace('_', '/');
        switch (s.Length % 4)
        {
            case 2: s += "=="; break;
            case 3: s += "="; break;
        }
        return Convert.FromBase64String(s);
    }

    public void Dispose()
    {
        _http.Dispose();
        _jwksLock.Dispose();
    }
}
