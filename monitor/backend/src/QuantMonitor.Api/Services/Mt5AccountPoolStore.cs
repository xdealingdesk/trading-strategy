using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Services;

/// <summary>
/// Thread-safe storage for the real MT5 strategy account pool (`real_mt5_accounts.json`).
/// Stores read-only investor logins used by the London EC2 MT5 bridge poller and NEVER exposes
/// passwords over any REST or SignalR response.
/// </summary>
public sealed class Mt5AccountPoolStore
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly string _accountsPath;
    private readonly SemaphoreSlim _lock = new(1, 1);

    public sealed class StoredMt5Account
    {
        public ulong Login { get; set; }
        public string Name { get; set; } = string.Empty;
        public string Group { get; set; } = string.Empty;
        public string Server { get; set; } = string.Empty;
        public string Password { get; set; } = string.Empty;
        public string Timeframe { get; set; } = "M30";
        public string Tag { get; set; } = "GR-Test-STP";
    }

    private static readonly HashSet<string> KnownTimeframes =
        new(["M1", "M5", "M15", "M30", "H1", "H4", "D1"], StringComparer.OrdinalIgnoreCase);

    private readonly MonitorOptions _options;

    public Mt5AccountPoolStore(IOptions<MonitorOptions> options)
    {
        _options = options.Value;
        _accountsPath = options.Value.RealMt5.AccountsPath;
    }

    /// <summary>
    /// Trade servers an account may point at. Without this allowlist the pool would let a caller aim the
    /// poller at any server with any login/password (a credential-stuffing relay).
    /// Monitor:AllowedMt5Servers, or – when that is empty – only the deployment's own Mt5Manager:ServerLabel.
    /// </summary>
    public IReadOnlyList<string> ResolveAllowedServers()
    {
        var configured = _options.AllowedMt5Servers
            .Where(s => !string.IsNullOrWhiteSpace(s))
            .Select(s => s.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (configured.Count > 0) return configured;

        var label = _options.Mt5Manager.ServerLabel?.Trim();
        return string.IsNullOrEmpty(label) ? [] : [label];
    }

    private static bool HasControlChars(string value) => value.Any(char.IsControl);

    public async Task<IReadOnlyList<StoredMt5Account>> LoadRawAsync(CancellationToken ct = default)
    {
        await _lock.WaitAsync(ct);
        try
        {
            return ReadUnlocked();
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<(bool Ok, string? Error, Mt5PoolAccountDto? Account)> UpsertAccountAsync(
        AddMt5PoolAccountRequest req,
        CancellationToken ct = default)
    {
        if (req.Login == 0)
            return (false, "MT5 账号 Login 必须为正整数。", null);
        if (string.IsNullOrWhiteSpace(req.Password))
            return (false, "请填写 MT5 只读观摩密码 (Investor Password)。", null);
        if (string.IsNullOrWhiteSpace(req.Server))
            return (false, "请填写 MT5 交易服务器名称 (例如 GoldenRiverHolding-Trade)。", null);
        if (req.Login > 999_999_999_999UL)
            return (false, "MT5 账号 Login 超出有效范围。", null);
        if (req.Password.Trim().Length > 64 || HasControlChars(req.Password))
            return (false, "MT5 只读观摩密码格式无效 (最长 64 个字符)。", null);

        var name = string.IsNullOrWhiteSpace(req.Name) ? $"MT5 {req.Login}" : req.Name.Trim();
        var group = string.IsNullOrWhiteSpace(req.Group) ? @"GR\Test\STP_TEST" : req.Group.Trim();
        var server = req.Server.Trim();
        var tf = string.IsNullOrWhiteSpace(req.Timeframe) ? "M30" : req.Timeframe.Trim().ToUpperInvariant();
        var tag = string.IsNullOrWhiteSpace(req.Tag) ? "GR-Test-STP" : req.Tag.Trim();

        if (name.Length > 64 || group.Length > 64 || tag.Length > 32
            || HasControlChars(name) || HasControlChars(group) || HasControlChars(tag))
            return (false, "名称 / 分组 / 标签格式无效 (名称与分组最长 64 个字符, 标签最长 32 个字符)。", null);
        if (!KnownTimeframes.Contains(tf))
            return (false, "周期无效, 可选: M1, M5, M15, M30, H1, H4, D1。", null);

        var allowedServers = ResolveAllowedServers();
        if (allowedServers.Count == 0)
            return (false, "服务端未配置允许的 MT5 交易服务器 (Monitor:AllowedMt5Servers)。", null);
        var canonicalServer = allowedServers.FirstOrDefault(s => string.Equals(s, server, StringComparison.OrdinalIgnoreCase));
        if (canonicalServer is null)
            return (false, "该 MT5 交易服务器不在允许列表中。", null);
        server = canonicalServer;

        await _lock.WaitAsync(ct);
        try
        {
            var list = ReadUnlocked();
            var existing = list.FirstOrDefault(a => a.Login == req.Login);
            if (existing is null && list.Count >= Math.Max(1, _options.MaxPoolAccounts))
                return (false, $"账户池已达上限 ({_options.MaxPoolAccounts} 个账户)。", null);
            if (existing is not null)
            {
                existing.Name = name;
                existing.Group = group;
                existing.Server = server;
                existing.Password = req.Password.Trim();
                existing.Timeframe = tf;
                existing.Tag = tag;
            }
            else
            {
                list.Add(new StoredMt5Account
                {
                    Login = req.Login,
                    Name = name,
                    Group = group,
                    Server = server,
                    Password = req.Password.Trim(),
                    Timeframe = tf,
                    Tag = tag
                });
            }

            WriteUnlocked(list);

            return (true, null, new Mt5PoolAccountDto(
                Login: req.Login,
                Name: name,
                Group: group,
                Server: server,
                Timeframe: tf,
                Tag: tag,
                Connected: false,
                TradeMode: "SYNCING",
                Leverage: 0,
                Balance: 0,
                Equity: 0,
                DealsCount: 0,
                OpenPositionsCount: 0,
                Error: "已写入伦敦实时同步池，等待 5 秒内完成 MT5 只读校验"));
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<bool> RemoveAccountAsync(ulong login, CancellationToken ct = default)
    {
        await _lock.WaitAsync(ct);
        try
        {
            var list = ReadUnlocked();
            var removed = list.RemoveAll(a => a.Login == login) > 0;
            if (removed)
            {
                WriteUnlocked(list);
            }
            return removed;
        }
        finally
        {
            _lock.Release();
        }
    }

    private List<StoredMt5Account> ReadUnlocked()
    {
        if (string.IsNullOrWhiteSpace(_accountsPath) || !File.Exists(_accountsPath))
        {
            return [];
        }

        try
        {
            var raw = File.ReadAllText(_accountsPath, Encoding.UTF8);
            var parsed = JsonSerializer.Deserialize<List<StoredMt5Account>>(raw, JsonOpts);
            return parsed ?? [];
        }
        catch
        {
            return [];
        }
    }

    private void WriteUnlocked(List<StoredMt5Account> list)
    {
        var dir = Path.GetDirectoryName(_accountsPath);
        if (!string.IsNullOrWhiteSpace(dir))
        {
            Directory.CreateDirectory(dir);
        }

        var json = JsonSerializer.Serialize(list, JsonOpts);
        var tmp = _accountsPath + ".tmp";
        File.WriteAllText(tmp, json, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        File.Move(tmp, _accountsPath, overwrite: true);
    }
}
