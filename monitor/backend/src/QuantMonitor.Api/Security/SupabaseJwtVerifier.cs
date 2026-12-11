using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;

namespace QuantMonitor.Api.Security;

public sealed record SupabasePrincipal(string UserId, string? Email, string Role, long ExpiresAtUnix);

/// <summary>
/// Zero-dependency .NET 10 Supabase JWT verifier using the project's public JWKS endpoint
/// (`{SupabaseProjectUrl}/auth/v1/.well-known/jwks.json`, ES256 P-256 / RS256).
/// Never relies on user_metadata for authorization.
/// </summary>
public sealed class SupabaseJwtVerifier : IDisposable
{
    private readonly IOptionsMonitor<MonitorOptions> _options;
    private readonly ILogger<SupabaseJwtVerifier> _logger;
    private readonly HttpClient _http;
    private readonly SemaphoreSlim _jwksLock = new(1, 1);

    private Dictionary<string, JwkKeyRecord> _keysByKid = new(StringComparer.Ordinal);
    private DateTimeOffset _jwksFetchedAt = DateTimeOffset.MinValue;
    private string _cachedUrl = string.Empty;

    private sealed record JwkKeyRecord(string Kid, string Kty, string? Crv, string? Alg, string? X, string? Y, string? N, string? E);

    public SupabaseJwtVerifier(IOptionsMonitor<MonitorOptions> options, ILogger<SupabaseJwtVerifier> logger)
    {
        _options = options;
        _logger = logger;
        _http = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
    }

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

            // Check issuer & audience & expiry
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

            var nowUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if (exp + 30 < nowUnix)
                return (false, null, "JWT expired.");

            var sub = payload.TryGetProperty("sub", out var subEl) ? subEl.GetString() : null;
            if (string.IsNullOrWhiteSpace(sub))
                return (false, null, "JWT missing sub.");

            // Fetch JWKS (refresh once if kid not cached)
            var jwk = await FindKeyAsync(projectUrl, kid, forceRefresh: false, ct)
                      ?? await FindKeyAsync(projectUrl, kid, forceRefresh: true, ct);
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

            var email = payload.TryGetProperty("email", out var emEl) ? emEl.GetString() : null;
            var role = payload.TryGetProperty("role", out var roleEl) ? (roleEl.GetString() ?? "authenticated") : "authenticated";
            return (true, new SupabasePrincipal(sub, email, role, exp), null);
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

    private async Task<JwkKeyRecord?> FindKeyAsync(string projectUrl, string? kid, bool forceRefresh, CancellationToken ct)
    {
        var jwksUrl = $"{projectUrl}/auth/v1/.well-known/jwks.json";
        var cacheTtl = TimeSpan.FromMinutes(Math.Max(1, _options.CurrentValue.Auth.JwksCacheMinutes));

        if (!forceRefresh
            && string.Equals(_cachedUrl, jwksUrl, StringComparison.OrdinalIgnoreCase)
            && DateTimeOffset.UtcNow - _jwksFetchedAt < cacheTtl
            && _keysByKid.Count > 0)
        {
            return MatchKey(_keysByKid, kid);
        }

        await _jwksLock.WaitAsync(ct);
        try
        {
            if (!forceRefresh
                && string.Equals(_cachedUrl, jwksUrl, StringComparison.OrdinalIgnoreCase)
                && DateTimeOffset.UtcNow - _jwksFetchedAt < cacheTtl
                && _keysByKid.Count > 0)
            {
                return MatchKey(_keysByKid, kid);
            }

            using var resp = await _http.GetAsync(jwksUrl, ct);
            if (!resp.IsSuccessStatusCode)
            {
                _logger.LogWarning("Failed to fetch Supabase JWKS from {Url}: HTTP {Code}", jwksUrl, (int)resp.StatusCode);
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

            _keysByKid = map;
            _cachedUrl = jwksUrl;
            _jwksFetchedAt = DateTimeOffset.UtcNow;
            return MatchKey(_keysByKid, kid);
        }
        finally
        {
            _jwksLock.Release();
        }
    }

    private static JwkKeyRecord? MatchKey(Dictionary<string, JwkKeyRecord> map, string? kid)
    {
        if (!string.IsNullOrWhiteSpace(kid) && map.TryGetValue(kid, out var exact))
            return exact;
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
