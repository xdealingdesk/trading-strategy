using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;
using QuantMonitor.Api.Services;
using Xunit;

namespace QuantMonitor.Tests;

/// <summary>Review item 12: a pool file that cannot be read or decrypted is reported and never rewritten.</summary>
public sealed class Mt5AccountPoolStoreTests : IDisposable
{
    private const string Server = "Allowed-Server-1";
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "tx-pool-failclosed", Guid.NewGuid().ToString("N"));

    public Mt5AccountPoolStoreTests() => Directory.CreateDirectory(_dir);

    public void Dispose()
    {
        try { Directory.Delete(_dir, recursive: true); } catch { /* temp cleanup */ }
    }

    // Fixture files only: dummy logins, no real passwords.
    private const string TornWrite = "[{\"login\":500090,\"name\":\"S1\",\"server\":\"Allowed-Server-1\",\"password\":\"enc:dpa";

    public static TheoryData<string, string> BrokenFiles => new()
    {
        { "torn write", TornWrite },
        { "not a list", "{\"login\":500090}" },
        { "undecryptable DPAPI value", "[{\"login\":500090,\"name\":\"S1\",\"server\":\"Allowed-Server-1\",\"password\":\"enc:dpapi:AQIDBAUGBwgJCgsMDQ4PEA==\"}]" },
        { "DPAPI value that is not base64", "[{\"login\":500090,\"name\":\"S1\",\"server\":\"Allowed-Server-1\",\"password\":\"enc:dpapi:%%%\"}]" }
    };

    private string WriteBroken(string content)
    {
        var path = Path.Combine(_dir, "real_mt5_accounts.json");
        File.WriteAllText(path, content);
        return path;
    }

    private static AddMt5PoolAccountRequest Req(ulong login) => new(login, "DUMMY_TEST_INVESTOR_PW", Server, $"Acct {login}", null, "M30", null);

    [Theory]
    [MemberData(nameof(BrokenFiles))]
    public async Task A_file_that_cannot_be_read_or_decrypted_is_never_rewritten(string _, string content)
    {
        var path = WriteBroken(content);
        var before = File.ReadAllBytes(path);
        var store = new Mt5AccountPoolStore(Options.Create(new MonitorOptions
        {
            AllowedMt5Servers = [Server],
            RealMt5 = new RealMt5BridgeOptions { AccountsPath = path }
        }));

        // Before the fix: an empty pool, then a write that kept only the new account (or blanked the passwords).
        await Assert.ThrowsAsync<Mt5AccountPoolUnavailableException>(() => store.LoadRawAsync());
        await Assert.ThrowsAsync<Mt5AccountPoolUnavailableException>(() => store.UpsertAccountAsync(Req(500092)));
        await Assert.ThrowsAsync<Mt5AccountPoolUnavailableException>(() => store.RemoveAccountAsync(500090));

        Assert.Equal(before, File.ReadAllBytes(path));
        Assert.False(File.Exists(path + ".tmp"));
    }

    [Fact]
    public async Task The_admin_api_reports_an_unreadable_pool_and_leaves_the_file_untouched()
    {
        var path = WriteBroken(TornWrite);
        var before = File.ReadAllBytes(path);
        using var factory = TestApp.Create(new Dictionary<string, string?>
        {
            ["Monitor:RealMt5:AccountsPath"] = path,
            ["Monitor:AllowedMt5Servers:0"] = Server
        });
        using var client = factory.CreateClient(); // Development without auth: local caller is the admin

        var list = await client.GetAsync("/api/mt5/pool");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, list.StatusCode);
        var error = (await list.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString();
        Assert.Contains("real_mt5_accounts.json", error);
        Assert.DoesNotContain("enc:dpa", error);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.PostAsJsonAsync("/api/mt5/pool", Req(500092))).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.DeleteAsync("/api/mt5/pool/500090")).StatusCode);

        var diag = await client.GetFromJsonAsync<JsonElement>("/api/admin/diagnostics");
        var pool = diag.GetProperty("pool");
        Assert.Equal(JsonValueKind.Null, pool.GetProperty("accounts").ValueKind);
        Assert.False(string.IsNullOrEmpty(pool.GetProperty("error").GetString()));

        Assert.Equal(before, File.ReadAllBytes(path));
    }

    [Fact]
    public async Task A_missing_file_is_still_an_empty_pool()
    {
        var path = Path.Combine(_dir, "absent.json");
        var store = new Mt5AccountPoolStore(Options.Create(new MonitorOptions
        {
            AllowedMt5Servers = [Server],
            RealMt5 = new RealMt5BridgeOptions { AccountsPath = path }
        }));

        Assert.Empty(await store.LoadRawAsync());
        var (ok, err, _) = await store.UpsertAccountAsync(Req(500092));
        Assert.True(ok, err);
        Assert.Equal(500092UL, Assert.Single(await store.LoadRawAsync()).Login);
    }
}
