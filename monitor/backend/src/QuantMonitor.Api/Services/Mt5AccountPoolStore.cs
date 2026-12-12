using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using QuantMonitor.Api.Configuration;
using QuantMonitor.Api.Models;

namespace QuantMonitor.Api.Services;

/// <summary>
/// The account pool file exists but could not be read, parsed or decrypted. The store then refuses every read and
/// write: the file is left exactly as it is until an operator repairs or restores it.
/// </summary>
public sealed class Mt5AccountPoolUnavailableException(string message, Exception inner) : Exception(message, inner);

/// <summary>
/// Thread-safe storage for the real MT5 strategy account pool (`real_mt5_accounts.json`): the read-only investor
/// logins of the RealMt5 mode's accounts. It NEVER exposes passwords over any REST or SignalR response. On Windows,
/// investor passwords are protected at rest with Windows DPAPI (CurrentUser scope, prefix `enc:dpapi:`) so the
/// running service account can decrypt them while casual disk reads cannot recover plaintext credentials.
/// Fail closed (review item 12): a file that cannot be read or decrypted throws
/// <see cref="Mt5AccountPoolUnavailableException"/> and is never rewritten, so a transient read failure, a
/// corrupted file or a DPAPI key change cannot empty the pool or blank its passwords.
/// </summary>
public sealed class Mt5AccountPoolStore
{
    private const string DpapiPrefix = "enc:dpapi:";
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
    /// Trade servers an account may point at. Without this allowlist the pool could be used to point whatever
    /// consumes it at any server with any login/password (a credential-stuffing relay).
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

    /// <summary>
    /// Reads the pool. Only a file that does not exist is an empty pool; one that cannot be read, parsed or decrypted
    /// throws <see cref="Mt5AccountPoolUnavailableException"/>, before any caller could write a list built from it.
    /// </summary>
    private List<StoredMt5Account> ReadUnlocked()
    {
        if (string.IsNullOrWhiteSpace(_accountsPath) || !File.Exists(_accountsPath))
        {
            return [];
        }

        try
        {
            var raw = File.ReadAllText(_accountsPath, Encoding.UTF8);
            var parsed = JsonSerializer.Deserialize<List<StoredMt5Account>>(raw, JsonOpts) ?? [];
            foreach (var acc in parsed)
            {
                if (acc is null) throw new JsonException("null account entry");
                if (!string.IsNullOrEmpty(acc.Password))
                {
                    acc.Password = UnprotectSecret(acc.Password);
                }
            }
            return parsed;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException
                                       or NotSupportedException or FormatException or CryptographicException)
        {
            // The message names the failure, never the file's contents.
            throw new Mt5AccountPoolUnavailableException(
                $"MT5 账户池文件 {Path.GetFileName(_accountsPath)} 无法读取或解密（{ex.GetType().Name}）。"
                + "为防止清空账户池或丢失密码，已停止读写，文件保持原样；请修复或恢复该文件后再操作账户池。",
                ex);
        }
    }

    private void WriteUnlocked(List<StoredMt5Account> list)
    {
        var dir = Path.GetDirectoryName(_accountsPath);
        if (!string.IsNullOrWhiteSpace(dir))
        {
            Directory.CreateDirectory(dir);
        }

        List<StoredMt5Account> protectedList;
        try
        {
            protectedList = list.Select(a => new StoredMt5Account
            {
                Login = a.Login,
                Name = a.Name,
                Group = a.Group,
                Server = a.Server,
                Password = ProtectSecret(a.Password),
                Timeframe = a.Timeframe,
                Tag = a.Tag
            }).ToList();
        }
        catch (CryptographicException ex)
        {
            throw new Mt5AccountPoolUnavailableException("无法加密 MT5 只读观摩密码（DPAPI），账户池文件未写入、保持原样。", ex);
        }

        var json = JsonSerializer.Serialize(protectedList, JsonOpts);
        var tmp = _accountsPath + ".tmp";
        File.WriteAllText(tmp, json, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        File.Move(tmp, _accountsPath, overwrite: true);
    }

    internal static string ProtectSecret(string plaintext)
    {
        if (string.IsNullOrEmpty(plaintext) || plaintext.StartsWith(DpapiPrefix, StringComparison.Ordinal))
            return plaintext;
        if (!OperatingSystem.IsWindows())
            return plaintext;

        var bytes = Encoding.UTF8.GetBytes(plaintext);
        // Never fall back to writing the plaintext password when DPAPI fails: the write is abandoned instead.
        var protectedBytes = WindowsDpapi.Protect(bytes)
            ?? throw new CryptographicException("DPAPI could not protect the investor password.");
        return DpapiPrefix + Convert.ToBase64String(protectedBytes);
    }

    /// <summary>
    /// Decrypts a stored password. A DPAPI value that cannot be decrypted here (corrupt, another user's or machine's
    /// key, or a host without DPAPI) throws instead of becoming an empty password that a later write would persist.
    /// </summary>
    internal static string UnprotectSecret(string stored)
    {
        if (string.IsNullOrEmpty(stored) || !stored.StartsWith(DpapiPrefix, StringComparison.Ordinal))
            return stored;
        if (!OperatingSystem.IsWindows())
            throw new CryptographicException("DPAPI-protected passwords can only be decrypted on Windows.");

        var cipher = Convert.FromBase64String(stored[DpapiPrefix.Length..]);
        var plain = WindowsDpapi.Unprotect(cipher)
            ?? throw new CryptographicException("DPAPI could not decrypt an investor password.");
        return Encoding.UTF8.GetString(plain);
    }

    private static class WindowsDpapi
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct DataBlob
        {
            public int CbData;
            public nint PbData;
        }

        [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CryptProtectData(
            ref DataBlob pDataIn,
            string? szDataDescr,
            nint pOptionalEntropy,
            nint pvReserved,
            nint pPromptStruct,
            int dwFlags,
            out DataBlob pDataOut);

        [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CryptUnprotectData(
            ref DataBlob pDataIn,
            nint ppszDataDescr,
            nint pOptionalEntropy,
            nint pvReserved,
            nint pPromptStruct,
            int dwFlags,
            out DataBlob pDataOut);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern nint LocalFree(nint hMem);

        public static byte[]? Protect(byte[] input)
        {
            var inBlob = new DataBlob { CbData = input.Length, PbData = Marshal.AllocHGlobal(input.Length) };
            DataBlob outBlob = default;
            try
            {
                Marshal.Copy(input, 0, inBlob.PbData, input.Length);
                if (!CryptProtectData(ref inBlob, null, 0, 0, 0, 0, out outBlob))
                    return null;
                var result = new byte[outBlob.CbData];
                Marshal.Copy(outBlob.PbData, result, 0, outBlob.CbData);
                return result;
            }
            finally
            {
                Marshal.FreeHGlobal(inBlob.PbData);
                if (outBlob.PbData != 0) LocalFree(outBlob.PbData);
            }
        }

        public static byte[]? Unprotect(byte[] input)
        {
            var inBlob = new DataBlob { CbData = input.Length, PbData = Marshal.AllocHGlobal(input.Length) };
            DataBlob outBlob = default;
            try
            {
                Marshal.Copy(input, 0, inBlob.PbData, input.Length);
                if (!CryptUnprotectData(ref inBlob, 0, 0, 0, 0, 0, out outBlob))
                    return null;
                var result = new byte[outBlob.CbData];
                Marshal.Copy(outBlob.PbData, result, 0, outBlob.CbData);
                return result;
            }
            finally
            {
                Marshal.FreeHGlobal(inBlob.PbData);
                if (outBlob.PbData != 0) LocalFree(outBlob.PbData);
            }
        }
    }
}
