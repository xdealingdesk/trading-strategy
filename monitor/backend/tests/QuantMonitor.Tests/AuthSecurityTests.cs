using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using QuantMonitor.Api.Arena;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Security;
using Xunit;

namespace QuantMonitor.Tests;

public sealed class AuthSecurityTests
{
    private const string AdminSub = "11111111-1111-4111-8111-111111111111";
    private const string UserSub = "22222222-2222-4222-8222-222222222222";

    // ---------------- fail-closed startup (A3 / A4) ----------------

    [Fact]
    public void Validator_RejectsHalfConfiguredAuthUnknownModeAndUnauthenticatedProduction()
    {
        static IReadOnlyList<string> Errors(Action<MonitorOptions> mutate, bool isDevelopment = false)
        {
            var monitor = new MonitorOptions { Mode = "Demo" };
            monitor.Auth.RequireApiKey = true;
            monitor.Auth.ApiKey = TestApp.ApiKey;
            mutate(monitor);
            return MonitorStartupValidator.Validate(monitor, new ArenaOptions(), isDevelopment);
        }

        Assert.Empty(Errors(_ => { }));
        Assert.Contains(Errors(m => m.Auth.ApiKey = " "), e => e.Contains("ApiKey is empty"));
        Assert.Contains(
            Errors(m => { m.Auth.RequireSupabaseAuth = true; m.Auth.SupabaseProjectUrl = ""; }),
            e => e.Contains("SupabaseProjectUrl is empty"));
        Assert.Contains(Errors(m => m.Mode = "Livee"), e => e.Contains("not a known mode"));
        Assert.Contains(Errors(m => m.Mode = ""), e => e.Contains("Monitor:Mode is not set"));
        Assert.Contains(Errors(m => m.Auth.RequireApiKey = false), e => e.Contains("No authentication is configured"));
        Assert.Empty(Errors(m => m.Auth.RequireApiKey = false, isDevelopment: true));
        Assert.Empty(Errors(m => { m.Auth.RequireApiKey = false; m.AllowAnonymous = true; }));
        Assert.Contains(Errors(m => m.AllowedOrigins.Add("https://*.netlify.app")), e => e.Contains("not an exact origin"));
    }

    [Theory]
    [InlineData("Monitor:Auth:RequireApiKey", "true", "Monitor:Auth:ApiKey", "", "ApiKey is empty")]
    [InlineData("Monitor:Auth:RequireSupabaseAuth", "true", "Monitor:Auth:SupabaseProjectUrl", "", "SupabaseProjectUrl is empty")]
    [InlineData("Monitor:Mode", "Demoo", "Monitor:AllowAnonymous", "true", "not a known mode")]
    [InlineData("Monitor:Mode", "", "Monitor:AllowAnonymous", "true", "Monitor:Mode is not set")]
    [InlineData("Monitor:Mode", "Demo", "Monitor:AllowAnonymous", "false", "No authentication is configured")]
    public void Startup_FailsClosed_WithClearMessage(string k1, string v1, string k2, string v2, string expected)
    {
        using var factory = TestApp.Create(
            new Dictionary<string, string?> { [k1] = v1, [k2] = v2 },
            environment: "Production");

        var ex = Assert.ThrowsAny<Exception>(() => factory.CreateClient());
        Assert.Contains(expected, ex.ToString());
    }

    [Fact]
    public async Task ExplicitAllowAnonymousInProduction_StartsButNeverGrantsAdmin()
    {
        using var factory = TestApp.Create(
            new Dictionary<string, string?> { ["Monitor:AllowAnonymous"] = "true" }, environment: "Production");
        using var client = factory.CreateClient();

        var me = await client.GetFromJsonAsync<JsonElement>("/api/auth/me");
        Assert.False(me.GetProperty("authenticated").GetBoolean());
        Assert.False(me.GetProperty("isAdmin").GetBoolean());
        Assert.Equal("anonymous", me.GetProperty("authMode").GetString());
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/mt5/pool")).StatusCode);

        var cfg = await client.GetFromJsonAsync<JsonElement>("/api/auth/config");
        Assert.False(cfg.GetProperty("requireAuth").GetBoolean());
    }

    // ---------------- admin policy (A1) ----------------

    [Fact]
    public async Task AdminPolicy_OnlyAllowlistedUsersAppMetadataAdminsAndApiKeyCallersReachAdminRoutes()
    {
        using var issuer = new TestJwtIssuer();
        using var factory = TestApp.CreateWithSupabase(issuer, new Dictionary<string, string?>
        {
            ["Monitor:Auth:RequireApiKey"] = "true",
            ["Monitor:Auth:ApiKey"] = TestApp.ApiKey,
            ["Monitor:AdminUserIds:0"] = AdminSub,
            ["Monitor:AdminEmails:0"] = "Boss@Example.com"
        });

        async Task<HttpStatusCode> Get(string path, string? token)
        {
            using var client = factory.CreateClient();
            if (token is not null) client.WithBearer(token);
            return (await client.GetAsync(path)).StatusCode;
        }

        var stranger = issuer.CreateToken(UserSub, "stranger@example.com");
        var selfPromoted = issuer.CreateToken(UserSub, "stranger@example.com", userMetadataRole: "admin");
        var adminById = issuer.CreateToken(AdminSub, "ops@example.com");
        var adminByEmail = issuer.CreateToken("33333333-3333-4333-8333-333333333333", "boss@example.com");
        var adminByAppRole = issuer.CreateToken("44444444-4444-4444-8444-444444444444", "x@example.com", appRole: "admin");

        foreach (var path in new[] { "/api/mt5/pool", "/api/admin/diagnostics" })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, await Get(path, null));
            Assert.Equal(HttpStatusCode.Unauthorized, await Get(path, "not-a-token"));
            Assert.Equal(HttpStatusCode.Forbidden, await Get(path, stranger));
            Assert.Equal(HttpStatusCode.Forbidden, await Get(path, selfPromoted));
            Assert.Equal(HttpStatusCode.OK, await Get(path, adminById));
            Assert.Equal(HttpStatusCode.OK, await Get(path, adminByEmail));
            Assert.Equal(HttpStatusCode.OK, await Get(path, adminByAppRole));
            Assert.Equal(HttpStatusCode.OK, await Get(path, TestApp.ApiKey));
        }

        // A signed-in stranger can neither add, overwrite nor delete pool accounts ...
        using var strangerClient = factory.CreateClient().WithBearer(stranger);
        var add = await strangerClient.PostAsJsonAsync("/api/mt5/pool", new AddMt5PoolAccountRequest(
            500099, "DUMMY_TEST_INVESTOR_9", "GoldenRiverHolding-Trade", "x", null, null, null));
        Assert.Equal(HttpStatusCode.Forbidden, add.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await strangerClient.DeleteAsync("/api/mt5/pool/500099")).StatusCode);

        // ... but still uses the regular product surface.
        Assert.Equal(HttpStatusCode.OK, (await strangerClient.GetAsync("/api/strategies")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await strangerClient.GetAsync("/api/paper/account")).StatusCode);

        var me = await strangerClient.GetFromJsonAsync<JsonElement>("/api/auth/me");
        Assert.True(me.GetProperty("authenticated").GetBoolean());
        Assert.Equal(UserSub, me.GetProperty("userId").GetString());
        Assert.Equal("stranger@example.com", me.GetProperty("email").GetString());
        Assert.False(me.GetProperty("isAdmin").GetBoolean());
        Assert.Equal("supabase", me.GetProperty("authMode").GetString());

        using var keyClient = factory.CreateClient().WithBearer(TestApp.ApiKey);
        var keyMe = await keyClient.GetFromJsonAsync<JsonElement>("/api/auth/me");
        Assert.True(keyMe.GetProperty("isAdmin").GetBoolean());
        Assert.Equal("apikey", keyMe.GetProperty("authMode").GetString());
        Assert.Equal("service", keyMe.GetProperty("userId").GetString());

        using var anon = factory.CreateClient();
        var anonMe = await anon.GetFromJsonAsync<JsonElement>("/api/auth/me");
        Assert.False(anonMe.GetProperty("authenticated").GetBoolean());
        Assert.Equal(JsonValueKind.Null, anonMe.GetProperty("userId").ValueKind);
        var cfg = await anon.GetFromJsonAsync<JsonElement>("/api/auth/config");
        Assert.True(cfg.GetProperty("requireAuth").GetBoolean());

        // Tokens in the query string are only honoured for the SignalR hub, never for REST routes.
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.GetAsync($"/api/strategies?access_token={adminById}")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.PostAsync("/hub/strategies/negotiate?negotiateVersion=1", null)).StatusCode);
        Assert.Equal(
            HttpStatusCode.OK,
            (await anon.PostAsync($"/hub/strategies/negotiate?negotiateVersion=1&access_token={stranger}", null)).StatusCode);
    }

    // ---------------- published strategies (A2) ----------------

    [Fact]
    public async Task PublishedStrategyIds_LimitNonAdminsOnEveryMonitorRoute_AdminsSeeAll()
    {
        using var issuer = new TestJwtIssuer();
        using var factory = TestApp.CreateWithSupabase(issuer, new Dictionary<string, string?>
        {
            ["Monitor:AdminUserIds:0"] = AdminSub,
            ["Monitor:PublishedStrategyIds:0"] = "gr-s1-supertrend-m30"
        });
        using var user = factory.CreateClient().WithBearer(issuer.CreateToken(UserSub));
        using var admin = factory.CreateClient().WithBearer(issuer.CreateToken(AdminSub));

        var visible = await user.GetFromJsonAsync<List<StrategySummaryDto>>("/api/strategies");
        Assert.Equal("gr-s1-supertrend-m30", Assert.Single(visible!).StrategyId);
        Assert.StartsWith("[DEMO] ", visible![0].Name);

        Assert.Equal(HttpStatusCode.OK, (await user.GetAsync("/api/strategies/gr-s1-supertrend-m30")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await user.GetAsync("/api/strategies/gr-s2-xhs-ai-h1")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await user.GetAsync("/api/strategies/gr-s2-xhs-ai-h1/candles")).StatusCode);
        Assert.Empty((await user.GetFromJsonAsync<List<MqDealDto>>("/api/strategies/gr-s2-xhs-ai-h1/deals"))!);
        Assert.Empty((await user.GetFromJsonAsync<List<MqTradeRoundTripDto>>("/api/strategies/gr-s2-xhs-ai-h1/trades"))!);
        Assert.NotEmpty((await user.GetFromJsonAsync<List<MqDealDto>>("/api/strategies/gr-s1-supertrend-m30/deals"))!);

        var overview = await user.GetFromJsonAsync<PortfolioOverviewDto>("/api/portfolio/overview");
        Assert.Equal(1, overview!.TotalStrategies);

        var compare = await user.GetFromJsonAsync<StrategyComparisonResponseDto>(
            "/api/portfolio/compare?ids=gr-s1-supertrend-m30,gr-s2-xhs-ai-h1");
        Assert.Equal("gr-s1-supertrend-m30", Assert.Single(compare!.Series).StrategyId);
        var defaultCompare = await user.GetFromJsonAsync<StrategyComparisonResponseDto>("/api/portfolio/compare");
        Assert.Single(defaultCompare!.Series);
        var hiddenCompare = await user.GetFromJsonAsync<StrategyComparisonResponseDto>("/api/portfolio/compare?ids=gr-s2-xhs-ai-h1");
        Assert.Empty(hiddenCompare!.Series);

        var all = await admin.GetFromJsonAsync<List<StrategySummaryDto>>("/api/strategies");
        Assert.Equal(16, all!.Count);
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/strategies/gr-s2-xhs-ai-h1")).StatusCode);
        Assert.Equal(16, (await admin.GetFromJsonAsync<PortfolioOverviewDto>("/api/portfolio/overview"))!.TotalStrategies);
    }

    [Theory]
    [InlineData("Live")]
    [InlineData("RealMt5")]
    public void PublishedStrategyIds_Empty_FailsClosedOutsideDemo(string mode)
    {
        var strategies = new List<StrategySummaryDto>
        {
            new("mt5-500090-20262101", "S1", 500090, @"GR\Test\STP_TEST", 20262101, "XAUUSD", "M30", "TREND", "ONLINE",
                10_000, 10_000, 10_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, true, [], DateTimeOffset.UtcNow)
        };
        var options = new MonitorOptions { Mode = mode };
        var visibility = new StrategyVisibility(new StaticOptionsMonitor<MonitorOptions>(options));

        Assert.True(visibility.IsRestricted(isAdmin: false));
        Assert.Empty(visibility.Filter(isAdmin: false, strategies));
        Assert.False(visibility.CanSee(isAdmin: false, strategies[0].StrategyId));
        Assert.Single(visibility.Filter(isAdmin: true, strategies));
        Assert.True(visibility.CanSee(isAdmin: true, strategies[0].StrategyId));
        Assert.Empty(visibility.FilterArenaUniverse(strategies));

        var demo = new StrategyVisibility(new StaticOptionsMonitor<MonitorOptions>(new MonitorOptions { Mode = "Demo" }));
        Assert.False(demo.IsRestricted(isAdmin: false));                   // simulated data: an empty list shows all
        Assert.Single(demo.Filter(isAdmin: false, strategies));
    }

    // ---------------- JWT hardening (A5) ----------------

    private static (SupabaseJwtVerifier Verifier, Action<TimeSpan> Advance, Func<DateTimeOffset> Now) CreateVerifier(TestJwtIssuer issuer)
    {
        var now = DateTimeOffset.UtcNow;
        var monitor = new MonitorOptions { Mode = "Demo" };
        monitor.Auth.RequireSupabaseAuth = true;
        monitor.Auth.SupabaseProjectUrl = TestJwtIssuer.ProjectUrl;
        monitor.Auth.JwksCacheMinutes = 10;
        monitor.Auth.UnknownKidRefreshMinutes = 5;
        var verifier = new SupabaseJwtVerifier(
            new StaticOptionsMonitor<MonitorOptions>(monitor),
            NullLogger<SupabaseJwtVerifier>.Instance,
            new HttpClient(issuer.Handler),
            () => now);
        return (verifier, delta => now += delta, () => now);
    }

    [Fact]
    public async Task Jwt_RejectsNotYetValidAndExpiredTokens_AndReadsOnlyAppMetadataRole()
    {
        using var issuer = new TestJwtIssuer();
        var (verifier, _, now) = CreateVerifier(issuer);
        using var _v = verifier;

        var ok = await verifier.ValidateAsync(issuer.CreateToken(UserSub, "u@example.com", appRole: "admin", now: now()));
        Assert.True(ok.Valid);
        Assert.Equal(UserSub, ok.Principal!.UserId);
        Assert.Equal("admin", ok.Principal.AppRole);

        var userMeta = await verifier.ValidateAsync(issuer.CreateToken(UserSub, userMetadataRole: "admin", now: now()));
        Assert.True(userMeta.Valid);
        Assert.Null(userMeta.Principal!.AppRole);

        var future = await verifier.ValidateAsync(issuer.CreateToken(UserSub, nbfOffsetSeconds: 300, now: now()));
        Assert.False(future.Valid);
        Assert.Contains("nbf", future.Error);

        var withinSkew = await verifier.ValidateAsync(issuer.CreateToken(UserSub, nbfOffsetSeconds: 10, now: now()));
        Assert.True(withinSkew.Valid);

        var expired = await verifier.ValidateAsync(issuer.CreateToken(UserSub, expOffsetSeconds: -120, now: now()));
        Assert.False(expired.Valid);

        var tampered = issuer.CreateToken(UserSub, now: now());
        tampered = tampered[..^3] + (tampered.EndsWith("AAA", StringComparison.Ordinal) ? "BBB" : "AAA");
        Assert.False((await verifier.ValidateAsync(tampered)).Valid);
    }

    [Fact]
    public async Task Jwt_UnknownKidTriggersAtMostOneJwksFetchPerInterval()
    {
        using var issuer = new TestJwtIssuer();
        var (verifier, advance, now) = CreateVerifier(issuer);
        using var _v = verifier;

        Assert.True((await verifier.ValidateAsync(issuer.CreateToken(UserSub, now: now()))).Valid);
        Assert.Equal(1, issuer.JwksRequests);

        for (var i = 0; i < 25; i++)
        {
            advance(TimeSpan.FromSeconds(1));
            var forged = await verifier.ValidateAsync(issuer.CreateToken(UserSub, kid: $"forged-{i}", now: now()));
            Assert.False(forged.Valid);
        }

        // 25 unknown-kid tokens within the same interval cost exactly one extra JWKS request.
        Assert.Equal(2, issuer.JwksRequests);

        advance(TimeSpan.FromMinutes(6));
        for (var i = 0; i < 5; i++)
        {
            Assert.False((await verifier.ValidateAsync(issuer.CreateToken(UserSub, kid: "forged-again", now: now()))).Valid);
        }

        Assert.Equal(3, issuer.JwksRequests);
        Assert.True((await verifier.ValidateAsync(issuer.CreateToken(UserSub, now: now()))).Valid);
    }

    [Fact]
    public async Task Jwt_FallsBackToCachedKeysWhenJwksEndpointFails()
    {
        using var issuer = new TestJwtIssuer();
        var (verifier, advance, now) = CreateVerifier(issuer);
        using var _v = verifier;

        Assert.True((await verifier.ValidateAsync(issuer.CreateToken(UserSub, now: now()))).Valid);

        issuer.FailJwks = true;
        advance(TimeSpan.FromMinutes(11)); // cache TTL elapsed, refresh fails
        Assert.True((await verifier.ValidateAsync(issuer.CreateToken(UserSub, now: now()))).Valid);
        var requestsAfterFailure = issuer.JwksRequests;
        Assert.Equal(2, requestsAfterFailure);

        // A failing endpoint is not hammered on every request.
        for (var i = 0; i < 10; i++)
        {
            Assert.True((await verifier.ValidateAsync(issuer.CreateToken(UserSub, now: now()))).Valid);
        }

        Assert.Equal(requestsAfterFailure, issuer.JwksRequests);
    }

    // ---------------- CORS (A6), health (A7), pool hardening (A8) ----------------

    [Fact]
    public async Task Cors_AllowsOnlyExactConfiguredOrigins()
    {
        using var factory = TestApp.Create(new Dictionary<string, string?>
        {
            ["Monitor:AllowedOrigins:0"] = "https://app.tradingx.example",
            ["Monitor:Cors:AllowNetlifyPreviewSubdomains"] = "true"
        });
        using var client = factory.CreateClient();

        async Task<bool> Allowed(string origin)
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, "/api/health");
            req.Headers.Add("Origin", origin);
            var resp = await client.SendAsync(req);
            return resp.Headers.TryGetValues("Access-Control-Allow-Origin", out var values) && values.Contains(origin);
        }

        Assert.True(await Allowed("https://app.tradingx.example"));
        Assert.False(await Allowed("https://evil-preview.netlify.app"));
        Assert.False(await Allowed("https://app.tradingx.example.evil.com"));
        Assert.False(await Allowed("http://localhost:5173"));
    }

    [Fact]
    public async Task Health_IsStatusFlagsOnly_DetailsNeedAdmin()
    {
        // RealMt5 mode with a missing snapshot: the data source's internal error contains a server file path.
        var marker = $"tx_missing_{Guid.NewGuid():N}";
        var missing = Path.Combine(Path.GetTempPath(), marker, "real_mt5_snapshot.json");
        using var factory = TestApp.Create(new Dictionary<string, string?>
        {
            ["Monitor:Mode"] = "RealMt5",
            ["Monitor:Auth:RequireApiKey"] = "true",
            ["Monitor:Auth:ApiKey"] = TestApp.ApiKey,
            ["Monitor:RealMt5:SnapshotPath"] = missing,
            ["Monitor:RealMt5:AccountsPath"] = missing + ".accounts.json"
        }, environment: "Production");
        using var client = factory.CreateClient();

        var raw = await client.GetStringAsync("/api/health");
        var health = JsonSerializer.Deserialize<JsonElement>(raw);
        Assert.Equal("RealMt5", health.GetProperty("mode").GetString());
        Assert.Equal("DEGRADED", health.GetProperty("status").GetString());
        Assert.False(health.GetProperty("mt5Connected").GetBoolean());
        Assert.Equal(JsonValueKind.Null, health.GetProperty("lastError").ValueKind);
        Assert.Equal(JsonValueKind.Null, health.GetProperty("mt5Server").ValueKind);
        Assert.DoesNotContain(marker, raw);

        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/admin/diagnostics")).StatusCode);
        using var admin = factory.CreateClient().WithBearer(TestApp.ApiKey);
        var diag = await admin.GetFromJsonAsync<JsonElement>("/api/admin/diagnostics");
        Assert.Equal("RealMt5", diag.GetProperty("health").GetProperty("mode").GetString());
        Assert.Contains(marker, diag.GetProperty("health").GetProperty("lastError").GetString());
        Assert.DoesNotContain(TestApp.ApiKey, diag.GetRawText());
    }

    [Fact]
    public async Task Pool_EnforcesServerAllowlistSizeCapAndRateLimit_AndNeverReturnsPasswords()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"tx_pool_test_{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            using var factory = TestApp.Create(new Dictionary<string, string?>
            {
                ["Monitor:RealMt5:AccountsPath"] = Path.Combine(dir, "accounts.json"),
                ["Monitor:AllowedMt5Servers:0"] = "Allowed-Server-1",
                ["Monitor:MaxPoolAccounts"] = "2",
                ["Monitor:PoolMutationsPerMinute"] = "5"
            });
            using var client = factory.CreateClient(); // Development without auth: local caller is the admin

            static AddMt5PoolAccountRequest Req(ulong login, string server) =>
                new(login, "DUMMY_TEST_INVESTOR_PW", server, $"Acct {login}", null, "M30", null);

            var relay = await client.PostAsJsonAsync("/api/mt5/pool", Req(700001, "Some-Other-Broker-Live"));
            Assert.Equal(HttpStatusCode.BadRequest, relay.StatusCode);

            var first = await client.PostAsJsonAsync("/api/mt5/pool", Req(700001, "allowed-server-1"));
            Assert.Equal(HttpStatusCode.OK, first.StatusCode);
            Assert.DoesNotContain("DUMMY_TEST_INVESTOR_PW", await first.Content.ReadAsStringAsync());
            Assert.Equal(HttpStatusCode.OK, (await client.PostAsJsonAsync("/api/mt5/pool", Req(700002, "Allowed-Server-1"))).StatusCode);

            var overCap = await client.PostAsJsonAsync("/api/mt5/pool", Req(700003, "Allowed-Server-1"));
            Assert.Equal(HttpStatusCode.BadRequest, overCap.StatusCode);

            var list = await client.GetStringAsync("/api/mt5/pool");
            Assert.DoesNotContain("DUMMY_TEST_INVESTOR_PW", list);
            Assert.Contains("Allowed-Server-1", list);

            // 4 mutations so far; the 5th passes the limiter and the 6th is rejected with 429.
            Assert.Equal(HttpStatusCode.OK, (await client.DeleteAsync("/api/mt5/pool/700002")).StatusCode);
            Assert.Equal(HttpStatusCode.TooManyRequests, (await client.DeleteAsync("/api/mt5/pool/700001")).StatusCode);
        }
        finally
        {
            try { Directory.Delete(dir, recursive: true); } catch { /* temp cleanup */ }
        }
    }
}
