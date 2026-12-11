<#
  Shared helpers for running MT5 without an interactive logon. Dot-source this file.

  A terminal started from a Windows service (SYSTEM, session 0) lands on the service window station,
  whose tiny desktop heap makes MT5 fail to create chart windows ("MDI create failed"), so no Expert
  Advisor ever loads. Starting it on WinSta0\Default fixes that, and closing it with WM_CLOSE (instead
  of killing the process) lets it save its chart profile.
#>
if (-not ('TxDesktop' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TxDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct STARTUPINFO { public int cb; public string lpReserved; public string lpDesktop; public string lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr OpenWindowStationW(string n, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError=true)] static extern bool SetProcessWindowStation(IntPtr h);
  [DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr OpenDesktopW(string n, uint flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError=true)] static extern bool SetThreadDesktop(IntPtr h);

  // Returns the new process id, or minus the Win32 error code.
  public static int Launch(string cmdLine, string cwd, string desktop, uint flags) {
    var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO)); si.lpDesktop = desktop;
    PROCESS_INFORMATION pi; var sb = new StringBuilder(cmdLine);
    if (!CreateProcessW(null, sb, IntPtr.Zero, IntPtr.Zero, false, flags, IntPtr.Zero, cwd, ref si, out pi)) return -Marshal.GetLastWin32Error();
    CloseHandle(pi.hThread); CloseHandle(pi.hProcess); return pi.dwProcessId;
  }

  // Posts WM_CLOSE to the MetaTrader top-level windows of a process living on WinSta0\Default.
  public static string CloseMainWindows(uint targetPid) {
    var log = new StringBuilder();
    IntPtr ws = OpenWindowStationW("WinSta0", false, 0x37F);
    if (ws == IntPtr.Zero) return "OpenWindowStation failed " + Marshal.GetLastWin32Error();
    if (!SetProcessWindowStation(ws)) return "SetProcessWindowStation failed " + Marshal.GetLastWin32Error();
    IntPtr desk = OpenDesktopW("Default", 0, false, 0x01FF);
    if (desk == IntPtr.Zero) return "OpenDesktop failed " + Marshal.GetLastWin32Error();
    var t = new System.Threading.Thread(() => {
      if (!SetThreadDesktop(desk)) { log.Append("SetThreadDesktop failed " + Marshal.GetLastWin32Error()); return; }
      int n = 0;
      EnumWindows((h, l) => {
        uint pid; GetWindowThreadProcessId(h, out pid);
        if (pid == targetPid) {
          var cn = new StringBuilder(128); GetClassNameW(h, cn, 128);
          if (cn.ToString().StartsWith("MetaQuotes::MetaTrader")) { PostMessageW(h, 0x0010, IntPtr.Zero, IntPtr.Zero); n++; }
        }
        return true; }, IntPtr.Zero);
      log.Append("windows_closed=" + n);
    });
    t.Start(); t.Join();
    return log.ToString();
  }
}
"@
}

function Get-TxTerminalProcess {
    param([Parameter(Mandatory = $true)][string]$TerminalDir)
    $exe = (Join-Path $TerminalDir 'terminal64.exe')
    Get-CimInstance Win32_Process -Filter "Name='terminal64.exe'" | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $exe) }
}

function Start-TxOnDesktop {
    param([Parameter(Mandatory = $true)][string]$CommandLine, [Parameter(Mandatory = $true)][string]$WorkDir, [string]$Desktop = 'WinSta0\Default')
    # CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_CONSOLE first, so the terminal outlives the launching job; plain new console otherwise
    $procId = [TxDesktop]::Launch($CommandLine, $WorkDir, $Desktop, 0x01000010)
    if ($procId -lt 0) { $procId = [TxDesktop]::Launch($CommandLine, $WorkDir, $Desktop, 0x00000010) }
    if ($procId -lt 0) { throw "CreateProcess failed (Win32 error $(-$procId)): $CommandLine" }
    return $procId
}

function Stop-TxTerminal {
    param([Parameter(Mandatory = $true)][int]$ProcessId, [int]$WaitSeconds = 40)
    if (-not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) { return 'not running' }
    $note = [TxDesktop]::CloseMainWindows([uint32]$ProcessId)
    $deadline = (Get-Date).AddSeconds($WaitSeconds)
    while ((Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
    if (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) {
        Get-CimInstance Win32_Process -Filter "ParentProcessId=$ProcessId" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
        return "forced ($note)"
    }
    return "graceful ($note)"
}

# Reads the [Common] section (login, password, server ...) of an existing MT5 start config, any encoding MT5 writes.
function Get-TxCommonSection {
    param([Parameter(Mandatory = $true)][string]$ConfigPath)
    $bytes = [System.IO.File]::ReadAllBytes($ConfigPath)
    $enc = if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) { [System.Text.Encoding]::Unicode } else { [System.Text.Encoding]::UTF8 }
    $text = $enc.GetString($bytes).TrimStart([char]0xFEFF)
    $out = New-Object System.Collections.Generic.List[string]
    $inCommon = $false
    foreach ($line in ($text -split "`r?`n")) {
        $t = $line.Trim()
        if ($t -match '^\[(.+)\]$') { $inCommon = ($Matches[1] -ieq 'Common'); continue }
        if ($inCommon -and $t -ne '') { $out.Add($t) }
    }
    if ($out.Count -eq 0) { throw "No [Common] section in $ConfigPath" }
    return $out
}
