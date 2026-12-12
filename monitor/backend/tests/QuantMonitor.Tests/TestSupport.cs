using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Security;

namespace QuantMonitor.Tests;

/// <summary>Builds isolated API hosts: in-memory arena database, no outbound network, explicit configuration.</summary>
internal static class TestApp
{
    public const string ApiKey = "unit-test-api-key-0123456789";

    public static WebApplicationFactory<Program> Create(
        IDictionary<string, string?>? config = null,
        string environment = "Development",
        Action<IServiceCollection>? configureServices = null)
    {
        var settings = new Dictionary<string, string?>
        {
            ["Monitor:Mode"] = "Demo",
            // Never read the developer machine's real MT5 exporter files in tests.
            ["Monitor:RealMt5:ExportDir"] = Path.Combine(Path.GetTempPath(), "tx-tests-no-exporter"),
            ["Arena:DbPath"] = ":memory:",
            ["Arena:AllowProxyQuotes"] = "false",
            // Never read the developer machine's real MT5 telemetry / quote files in tests.
            ["Arena:QuoteFiles:0"] = Path.Combine(Path.GetTempPath(), "tx-tests-no-quotes", "none.json"),
            ["StrategyLibrary:Enabled"] = "false",
            ["StrategyLibrary:TelemetryDir"] = Path.Combine(Path.GetTempPath(), "tx-tests-no-library")
        };
        if (config is not null)
        {
            foreach (var (key, value) in config) settings[key] = value;
        }

        return new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment(environment);
            builder.ConfigureAppConfiguration((_, cfg) => cfg.AddInMemoryCollection(settings));
            if (configureServices is not null) builder.ConfigureServices(configureServices);
        });
    }

    /// <summary>Host with Supabase auth backed by a local test issuer (no network).</summary>
    public static WebApplicationFactory<Program> CreateWithSupabase(
        TestJwtIssuer issuer,
        IDictionary<string, string?>? config = null,
        string environment = "Production")
    {
        var settings = new Dictionary<string, string?>
        {
            ["Monitor:Auth:RequireSupabaseAuth"] = "true",
            ["Monitor:Auth:SupabaseProjectUrl"] = TestJwtIssuer.ProjectUrl
        };
        if (config is not null)
        {
            foreach (var (key, value) in config) settings[key] = value;
        }

        return Create(settings, environment, services =>
        {
            services.RemoveAll<SupabaseJwtVerifier>();
            services.AddSingleton(sp => new SupabaseJwtVerifier(
                sp.GetRequiredService<IOptionsMonitor<MonitorOptions>>(),
                sp.GetRequiredService<ILogger<SupabaseJwtVerifier>>(),
                new HttpClient(issuer.Handler),
                () => DateTimeOffset.UtcNow));
        });
    }

    public static HttpClient WithBearer(this HttpClient client, string token)
    {
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }
}

/// <summary>Local ES256 issuer that mimics Supabase Auth: signs tokens and serves the JWKS document in-process.</summary>
internal sealed class TestJwtIssuer : IDisposable
{
    public const string ProjectUrl = "https://unit-test-project.supabase.co";

    private readonly ECDsa _key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
    private int _jwksRequests;

    public TestJwtIssuer()
    {
        Handler = new StubHandler(_ =>
        {
            Interlocked.Increment(ref _jwksRequests);
            if (FailJwks) return new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(JwksJson(), Encoding.UTF8, "application/json")
            };
        });
    }

    public string Kid { get; } = "unit-test-kid-1";
    public bool FailJwks { get; set; }
    public int JwksRequests => Volatile.Read(ref _jwksRequests);
    public HttpMessageHandler Handler { get; }

    public string JwksJson()
    {
        var p = _key.ExportParameters(false);
        return JsonSerializer.Serialize(new
        {
            keys = new[]
            {
                new { kty = "EC", crv = "P-256", alg = "ES256", use = "sig", kid = Kid, x = B64(p.Q.X!), y = B64(p.Q.Y!) }
            }
        });
    }

    public string CreateToken(
        string sub,
        string? email = null,
        string? appRole = null,
        string? userMetadataRole = null,
        long? nbfOffsetSeconds = null,
        long expOffsetSeconds = 3600,
        string? kid = null,
        DateTimeOffset? now = null)
    {
        var t = (now ?? DateTimeOffset.UtcNow).ToUnixTimeSeconds();
        var payload = new Dictionary<string, object?>
        {
            ["iss"] = $"{ProjectUrl}/auth/v1",
            ["aud"] = "authenticated",
            ["sub"] = sub,
            ["role"] = "authenticated",
            ["iat"] = t,
            ["exp"] = t + expOffsetSeconds
        };
        if (email is not null) payload["email"] = email;
        if (nbfOffsetSeconds is not null) payload["nbf"] = t + nbfOffsetSeconds.Value;
        if (appRole is not null) payload["app_metadata"] = new Dictionary<string, object?> { ["role"] = appRole };
        if (userMetadataRole is not null) payload["user_metadata"] = new Dictionary<string, object?> { ["role"] = userMetadataRole };

        var header = B64(JsonSerializer.SerializeToUtf8Bytes(new { alg = "ES256", typ = "JWT", kid = kid ?? Kid }));
        var body = B64(JsonSerializer.SerializeToUtf8Bytes(payload));
        var signature = _key.SignData(
            Encoding.ASCII.GetBytes($"{header}.{body}"),
            HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        return $"{header}.{body}.{B64(signature)}";
    }

    private static string B64(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public void Dispose() => _key.Dispose();

    private sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(respond(request));
    }
}

internal sealed class StaticOptionsMonitor<T>(T value) : IOptionsMonitor<T>
{
    public T CurrentValue => value;
    public T Get(string? name) => value;
    public IDisposable? OnChange(Action<T, string?> listener) => null;
}
