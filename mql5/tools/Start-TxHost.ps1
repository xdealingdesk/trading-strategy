<#
.SYNOPSIS
  Start the EA host terminal with the Trading X chart profile and verify the Expert Advisors loaded.

.DESCRIPTION
  Works from an interactive logon, from a scheduled task and from SSM (SYSTEM, session 0): the terminal
  is created on WinSta0\Default, where chart windows can be built (see TxDesktop.ps1).

  The login comes from -BaseConfig, an existing MT5 start config whose [Common] section holds
  Login / Password / Server. A temporary launch config is written next to it and removed again once
  the terminal is up.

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
    [switch]$Restart
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TxDesktop.ps1')

$exe = Join-Path $TerminalDir 'terminal64.exe'
if (-not (Test-Path $exe)) { throw "terminal64.exe not found in $TerminalDir" }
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

$lines = @('[Common]') + (Get-TxCommonSection -ConfigPath $BaseConfig) + @(
    '[Charts]', "ProfileLast=$ProfileName", "MaxBars=$MaxBars",
    '[Experts]', 'Enabled=1', ("AllowLiveTrading={0}" -f $(if ($AllowAlgoTrading) { 1 } else { 0 })), 'AllowDllImport=0', 'Account=0', 'Profile=0')
$ini = Join-Path $TerminalDir 'config\tx_host_launch.ini'
[System.IO.File]::WriteAllLines($ini, [string[]]$lines, [System.Text.Encoding]::Unicode)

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
    } while ($loaded.Count -lt $expected -and (Get-Date) -lt $deadline -and (Get-Process -Id $procId -ErrorAction SilentlyContinue))
}
finally {
    Start-Sleep -Seconds 2
    Remove-Item $ini -Force -ErrorAction SilentlyContinue      # it holds a copy of the login
}

if (-not (Get-Process -Id $procId -ErrorAction SilentlyContinue)) { Write-Output 'host exited right after start'; exit 3 }
Write-Output ("experts loaded: {0}/{1}" -f $loaded.Count, $expected)
foreach ($l in $failed) { Write-Output ("  problem: " + ($l -replace '^\S+\s+\d+\s+', '')) }
if ($loaded.Count -lt $expected) { exit 2 }
exit 0
