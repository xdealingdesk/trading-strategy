<#
.SYNOPSIS
  Start the EA host terminal with the Trading X chart profile and verify the Expert Advisors loaded.

.DESCRIPTION
  Works from an interactive logon, from a scheduled task and from SSM (SYSTEM, session 0): the terminal
  is created on WinSta0\Default, where chart windows can be built (see TxDesktop.ps1).

  The login comes from -BaseConfig, an existing MT5 start config whose [Common] section holds
  Login / Password / Server. A temporary launch config is written to <terminal>\config (readable only by
  SYSTEM, Administrators and the caller) and removed again once the terminal is up.

  A terminal with a binding record (<terminal>\tx_binding.json, written by Install-TxStrategyAccount.ps1 and
  Deploy-TxHost.ps1) is a managed session-0 terminal and starts only as SYSTEM: from another account it would
  run in the wrong session and write its telemetry where neither the watchdog nor the backend looks.

.EXAMPLE
  .\Start-TxHost.ps1 -TerminalDir C:\MT5-Quant\S2-XHS -BaseConfig C:\MT5-Quant\S2-XHS\config\startup_500091.ini
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TerminalDir,
    [Parameter(Mandatory = $true)][string]$BaseConfig,
    [string]$ProfileName = 'TradingX',
    [int]$MaxBars = 20000,
    [int]$VerifySeconds = 120,
    [switch]$AllowAlgoTrading,
    [switch]$DisableExperts,   # chart-only broker preflight, no algorithm permitted
    [switch]$Restart
)

$ErrorActionPreference = 'Stop'
if ($DisableExperts -and $AllowAlgoTrading) { throw 'A disabled preflight cannot enable algorithmic trading.' }
. (Join-Path $PSScriptRoot 'TxDesktop.ps1')
. (Join-Path $PSScriptRoot 'TxSafety.ps1')

$exe = Join-Path $TerminalDir 'terminal64.exe'
if (-not (Test-Path $exe)) { throw "terminal64.exe not found in $TerminalDir" }
if ((Test-Path (Join-Path $TerminalDir 'tx_binding.json')) -and -not (Test-TxIsSystem)) {
    throw "$TerminalDir is a managed session-0 terminal (tx_binding.json): start it as SYSTEM (its scheduled task or AWS SSM), not as '$([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)'."
}
Remove-Item (Join-Path $TerminalDir 'tx_host.hold') -Force -ErrorAction SilentlyContinue   # an explicit start lifts a maintenance hold

$running = @(Get-TxTerminalProcess -TerminalDir $TerminalDir)
if ($running.Count -gt 0) {
    if (-not $Restart) { Write-Output "host already running (PID $($running[0].ProcessId))"; exit 0 }
    foreach ($p in $running) { Write-Output ("stopping PID {0}: {1}" -f $p.ProcessId, (Stop-TxTerminal -ProcessId $p.ProcessId)) }
}

$profileDir = Join-Path $TerminalDir "MQL5\Profiles\Charts\$ProfileName"
$charts = @(Get-ChildItem $profileDir -Filter 'chart*.chr' -ErrorAction SilentlyContinue)
if ($charts.Count -eq 0) { throw "Profile '$ProfileName' has no charts. Run New-TxChartProfile.ps1 first." }
$expected = 0
foreach ($c in $charts) { if ([System.IO.File]::ReadAllText($c.FullName, [System.Text.Encoding]::Unicode) -match '<expert>') { $expected++ } }
if ($DisableExperts -and $expected) { throw 'The broker preflight profile must contain no EA.' }

$lines = @('[Common]') + (Get-TxCommonSection -ConfigPath $BaseConfig) + @(
    '[Charts]', "ProfileLast=$ProfileName", "MaxBars=$MaxBars",
    '[Experts]', ("Enabled={0}" -f [int](!$DisableExperts)), ("AllowLiveTrading={0}" -f $(if ($AllowAlgoTrading) { 1 } else { 0 })), 'AllowDllImport=0', 'Account=0', 'Profile=0')
$ini = Join-Path $TerminalDir 'config\tx_host_launch.ini'
# it holds a copy of the password: SYSTEM, Administrators and the caller (the terminal's own account) only
Write-TxRestrictedText -Path $ini -Lines ([string[]]$lines) -Encoding ([System.Text.Encoding]::Unicode) -IncludeCurrentUser

$logFile = Join-Path $TerminalDir ("logs\{0}.log" -f (Get-Date).ToString('yyyyMMdd'))
function Read-TxLogLines([string]$path) {
    if (-not (Test-Path $path)) { return @() }
    $fs = [System.IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
    try { $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::Unicode); return @($sr.ReadToEnd() -split "`r?`n") } finally { $fs.Close() }
}
$skip = @(Read-TxLogLines $logFile).Count

try {
    $procId = Start-TxOnDesktop -CommandLine ('"{0}" /portable /config:"{1}"' -f $exe, $ini) -WorkDir $TerminalDir
    Write-Output "host started (PID $procId), waiting for $expected expert(s)"
    $deadline = (Get-Date).AddSeconds($VerifySeconds)
    $loaded = @(); $failed = @()
    do {
        Start-Sleep -Seconds 3
        $new = @(Read-TxLogLines $logFile | Select-Object -Skip $skip)
        $loaded = @($new | Where-Object { $_ -match 'expert .+ loaded successfully' })
        $failed = @($new | Where-Object { $_ -match "`tExperts`t" -and $_ -match 'fail|cannot|not found|invalid' })
    # LiveUpdate can hand off to a replacement terminal after the first PID exits.
    # Keep the launch config available until that terminal also has time to read it.
    } while ($loaded.Count -lt $expected -and (Get-Date) -lt $deadline)
}
finally {
    Start-Sleep -Seconds 2
    Remove-Item $ini -Force -ErrorAction SilentlyContinue      # it holds a copy of the login
}

if (-not (Get-TxTerminalProcess -TerminalDir $TerminalDir)) { Write-Output 'no terminal remained in the requested portable directory'; exit 3 }
Write-Output ("experts loaded: {0}/{1}" -f $loaded.Count, $expected)
foreach ($l in $failed) { Write-Output ("  problem: " + ($l -replace '^\S+\s+\d+\s+', '')) }
if ($loaded.Count -lt $expected) { exit 2 }
if ($DisableExperts -and $loaded.Count) { throw 'Unexpected EA in broker preflight.' }
exit 0
