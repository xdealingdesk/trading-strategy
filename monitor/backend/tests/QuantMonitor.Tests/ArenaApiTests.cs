using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using QuantMonitor.Api.Models;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>The arena / paper routes end to end: Demo mode (SIMULATED quotes), Supabase auth with a local issuer.</summary>
public sealed class ArenaApiTests
{
    private const string AliceSub = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    private const string BobSub = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    [Fact]
    public async Task PaperAccounts_ArePerUser_AndSignedOutVisitorsCanOnlyRead()
    {
        using var issuer = new TestJwtIssuer();
        using var factory = TestApp.CreateWithSupabase(issuer, new Dictionary<string, string?>
        {
            ["Monitor:Auth:AllowPublicArenaRead"] = "true"
        });
        using var anon = factory.CreateClient();
        using var alice = factory.CreateClient().WithBearer(issuer.CreateToken(AliceSub, "alice@example.com"));
        using var bob = factory.CreateClient().WithBearer(issuer.CreateToken(BobSub, "bob@example.com"));

        // Public read: config and markets (Demo: every quote is SIMULATED).
        var cfg = await anon.GetFromJsonAsync<JsonElement>("/api/arena/config");
        Assert.Equal("DEMO", cfg.GetProperty("environment").GetString());
        Assert.Equal(3.5, cfg.GetProperty("commissionPerLotPerSideUsd").GetDouble());
        Assert.False(cfg.GetProperty("features").GetProperty("flashPredict").GetBoolean());
        Assert.Equal("America/New_York", cfg.GetProperty("zeroOvernightCutoff").GetProperty("timeZone").GetString());

        var markets = await anon.GetFromJsonAsync<JsonElement>("/api/arena/markets");
        var gold = markets.EnumerateArray().Single(m => m.GetProperty("symbol").GetString() == "XAUUSD");
        Assert.Equal("SIMULATED", gold.GetProperty("quoteSource").GetString());
        Assert.True(gold.GetProperty("tradable").GetBoolean());
        Assert.Equal("OPEN", gold.GetProperty("marketStatus").GetString());
        Assert.Equal(0, gold.GetProperty("onlineViewers").GetInt32());              // nobody is watching: no invented viewers
        Assert.True(gold.GetProperty("pipValuePerLotUsd").GetDouble() > 0);
        Assert.False(gold.GetProperty("audit").TryGetProperty("macroSafe", out _));

        // Feature-gated routes are 404 when the feature is off.
        Assert.Equal(HttpStatusCode.NotFound, (await anon.GetAsync("/api/arena/flash")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await alice.PostAsJsonAsync("/api/arena/flash/bet", new { symbol = "XAUUSD", direction = "UP", stake = 10 })).StatusCode);

        // Signed-out visitors cannot reach any account.
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.GetAsync("/api/paper/account")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.PostAsJsonAsync("/api/paper/orders", new PlacePaperOrderRequest("XAUUSD", "LONG", 0.1))).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.GetAsync("/api/arena/copy-tasks")).StatusCode);

        // Alice trades in her own account ...
        var placed = await alice.PostAsJsonAsync("/api/paper/orders", new PlacePaperOrderRequest("XAUUSD", "LONG", 0.1));
        Assert.Equal(HttpStatusCode.OK, placed.StatusCode);
        var placedBody = await placed.Content.ReadFromJsonAsync<JsonElement>();
        var positionId = placedBody.GetProperty("position").GetProperty("positionId").GetString()!;
        Assert.Equal(1, placedBody.GetProperty("account").GetProperty("openPositionsCount").GetInt32());

        // ... which Bob can neither see nor close.
        Assert.Single((await alice.GetFromJsonAsync<JsonElement>("/api/paper/positions")).EnumerateArray());
        Assert.Empty((await bob.GetFromJsonAsync<JsonElement>("/api/paper/positions")).EnumerateArray());
        var bobAccount = await bob.GetFromJsonAsync<JsonElement>("/api/paper/account");
        Assert.Equal(0, bobAccount.GetProperty("openPositionsCount").GetInt32());
        Assert.Equal(bobAccount.GetProperty("initialCapital").GetDouble(), bobAccount.GetProperty("balance").GetDouble());
        Assert.Equal(HttpStatusCode.BadRequest, (await bob.PostAsJsonAsync($"/api/paper/positions/{positionId}/close", new ClosePaperPositionRequest())).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await bob.PostAsJsonAsync($"/api/paper/positions/{positionId}/modify", new ModifyPaperPositionRequest(null, null, false))).StatusCode);

        // Invalid orders are rejected with a reason and the unchanged account.
        var bad = await alice.PostAsJsonAsync("/api/paper/orders", new PlacePaperOrderRequest("XAUUSD", "LONG", 0.015));
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
        var badBody = await bad.Content.ReadFromJsonAsync<JsonElement>();
        Assert.False(string.IsNullOrWhiteSpace(badBody.GetProperty("error").GetString()));
        Assert.Equal(1, badBody.GetProperty("account").GetProperty("openPositionsCount").GetInt32());

        var closed = await alice.PostAsJsonAsync($"/api/paper/positions/{positionId}/close", new ClosePaperPositionRequest());
        Assert.Equal(HttpStatusCode.OK, closed.StatusCode);
        Assert.Equal("MANUAL", (await closed.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("closedTrade").GetProperty("exitReason").GetString());
        Assert.Single((await alice.GetFromJsonAsync<JsonElement>("/api/paper/trades")).EnumerateArray());
        Assert.Empty((await bob.GetFromJsonAsync<JsonElement>("/api/paper/trades")).EnumerateArray());

        // Reset is sandbox-only.
        var reset = await alice.PostAsJsonAsync("/api/paper/account/mode", new SwitchAccountModeRequest("RANKED_100X", ResetBalance: true));
        Assert.Equal(HttpStatusCode.BadRequest, reset.StatusCode);
    }

    [Fact]
    public async Task Profile_Leaderboard_AndCallouts_UseOnlyRealState()
    {
        using var issuer = new TestJwtIssuer();
        using var factory = TestApp.CreateWithSupabase(issuer);
        using var alice = factory.CreateClient().WithBearer(issuer.CreateToken(AliceSub, "alice@example.com"));
        using var bob = factory.CreateClient().WithBearer(issuer.CreateToken(BobSub, "bob@example.com"));

        // A public profile needs a handle; e-mail is never shown.
        Assert.Equal(HttpStatusCode.BadRequest, (await alice.PutAsJsonAsync("/api/arena/profile", new UpdateArenaProfileRequest(PublicProfile: true))).StatusCode);
        var profile = await alice.PutAsJsonAsync("/api/arena/profile", new UpdateArenaProfileRequest("alice_fx", true));
        Assert.Equal(HttpStatusCode.OK, profile.StatusCode);
        Assert.Equal("alice_fx", (await profile.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("handle").GetString());
        Assert.Equal(HttpStatusCode.BadRequest, (await bob.PutAsJsonAsync("/api/arena/profile", new UpdateArenaProfileRequest("ALICE_FX"))).StatusCode);

        // Nobody has closed a trade: the ranking is empty, not invented.
        var board = await alice.GetAsync("/api/arena/leaderboard?mode=RANKED_100X");
        Assert.Equal(HttpStatusCode.OK, board.StatusCode);
        Assert.Empty((await board.Content.ReadFromJsonAsync<JsonElement>()).EnumerateArray());
        Assert.Equal(HttpStatusCode.BadRequest, (await alice.GetAsync("/api/arena/leaderboard?mode=SANDBOX")).StatusCode);

        // Callouts: only what users wrote; likes are real and toggle; only the author deletes.
        Assert.Empty((await alice.GetFromJsonAsync<JsonElement>("/api/arena/callouts")).EnumerateArray());
        Assert.Equal(HttpStatusCode.BadRequest, (await alice.PostAsJsonAsync("/api/arena/callouts", new CreateCalloutRequest("XAUUSD", "LONG", new string('x', 1000)))).StatusCode);
        var post = await alice.PostAsJsonAsync("/api/arena/callouts", new CreateCalloutRequest("XAUUSD", "LONG", "  Gold‮ breakout\u0007\n\n watch​ "));
        Assert.Equal(HttpStatusCode.OK, post.StatusCode);
        var callout = await post.Content.ReadFromJsonAsync<JsonElement>();
        var calloutId = callout.GetProperty("calloutId").GetString()!;
        Assert.Equal("Gold breakout watch", callout.GetProperty("content").GetString());   // plain text: control / bidi characters removed
        Assert.Equal(0, callout.GetProperty("likes").GetInt32());
        Assert.False(callout.GetProperty("verifiedPosition").GetBoolean());

        var like = await (await bob.PostAsync($"/api/arena/callouts/{calloutId}/like", null)).Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(like.GetProperty("liked").GetBoolean());
        Assert.Equal(1, like.GetProperty("likes").GetInt32());
        Assert.Equal(HttpStatusCode.NotFound, (await bob.DeleteAsync($"/api/arena/callouts/{calloutId}")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await alice.DeleteAsync($"/api/arena/callouts/{calloutId}")).StatusCode);
        Assert.Empty((await bob.GetFromJsonAsync<JsonElement>("/api/arena/callouts")).EnumerateArray());
    }
}
