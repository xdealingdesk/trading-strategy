<#
.SYNOPSIS
  Watchdog for the EA host: start it when it is down, restart it when every strategy stopped reporting.

.DESCRIPTION
  Meant to run every few minutes from the scheduled task that Install-TxHostTask.ps1 registers.
  Library EAs rewrite tx_strategy_<magic>.json about every 15 seconds even when the market is closed,
  so telemetry older than -StaleMinutes means the terminal hangs or lost its experts.
  A hold file left by "Stop-TxHost.ps1 -Hold" pauses the watchdog for planned maintenance.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TerminalDir,
    [Parameter(Mandatory = $true)][string]$BaseConfig,
    [string]$ProfileName = 'TradingX',
    [int]$StaleMinutes = 10,
    [int]$RestartCooldownMinutes = 30,
    [string]$TelemetryDir = (Join-Path $env:APPDATA 'MetaQuotes\Terminal\Common\Files'),
    [string]$LogFile = ''   # default <TradingX>\logs\tx_host.log
)

$ErrorActionPreference = 'Stop'
# Path defaults are resolved here, not in param(): Windows PowerShell 5.1 leaves $PSScriptRoot empty in
# parameter defaults of an advanced script started with "powershell.exe -File" (how the scheduled task runs it).
if (-not $LogFile) { $LogFile = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'logs\tx_host.log' }
. (Join-Path $PSScriptRoot 'TxDesktop.ps1')

$logDir = Split-Path -Parent $LogFile
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
function Write-TxLog([string]$text) {
    if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 1MB) { Move-Item $LogFile ($LogFile + '.1') -Force }
    Add-Content -Path $LogFile -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $text) -Encoding UTF8
}
$stateFile = Join-Path $logDir 'tx_host.lastrestart'
$start = Join-Path $PSScriptRoot 'Start-TxHost.ps1'

try {
    # maintenance hold (Stop-TxHost.ps1 -Hold): leave the host alone, say so once
    $hold = Join-Path $TerminalDir 'tx_host.hold'
    if (Test-Path $hold) {
        $stamp = (Get-Item $hold).LastWriteTimeUtc.Ticks.ToString()
        $seen = Join-Path $logDir 'tx_host.holdseen'
        if (-not (Test-Path $seen) -or ((Get-Content $seen -Raw).Trim() -ne $stamp)) {
            Write-TxLog 'hold file present: watchdog is standing by until Start-TxHost.ps1 is run'
            $stamp | Set-Content $seen -Encoding ASCII
        }
        exit 0
    }

    $procs = @(Get-TxTerminalProcess -TerminalDir $TerminalDir)
    if ($procs.Count -eq 0) {
        Write-TxLog 'host is down -> starting'
        $out = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $start -TerminalDir $TerminalDir -BaseConfig $BaseConfig -ProfileName $ProfileName 2>&1
        Write-TxLog ("start exit=$LASTEXITCODE :: " + (($out | ForEach-Object { "$_" }) -join ' | '))
        (Get-Date).ToUniversalTime().ToString('o') | Set-Content $stateFile -Encoding ASCII
        exit 0
    }

    $uptimeMin = ((Get-Date) - $procs[0].CreationDate).TotalMinutes
    $newest = Get-ChildItem $TelemetryDir -Filter 'tx_strategy_*.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    $ageMin = if ($newest) { ((Get-Date).ToUniversalTime() - $newest.LastWriteTimeUtc).TotalMinutes } else { [double]::PositiveInfinity }
    if ($uptimeMin -lt $StaleMinutes -or $ageMin -lt $StaleMinutes) { exit 0 }

    $last = if (Test-Path $stateFile) { [datetime]::Parse((Get-Content $stateFile -Raw).Trim()).ToUniversalTime() } else { [datetime]::MinValue }
    if (((Get-Date).ToUniversalTime() - $last).TotalMinutes -lt $RestartCooldownMinutes) {
        Write-TxLog ("telemetry stale ({0:N0} min) but the last restart is inside the cooldown: leaving it" -f $ageMin)
        exit 0
    }
    Write-TxLog ("telemetry stale ({0:N0} min, uptime {1:N0} min) -> restarting host" -f $ageMin, $uptimeMin)
    $out = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $start -TerminalDir $TerminalDir -BaseConfig $BaseConfig -ProfileName $ProfileName -Restart 2>&1
    Write-TxLog ("restart exit=$LASTEXITCODE :: " + (($out | ForEach-Object { "$_" }) -join ' | '))
    (Get-Date).ToUniversalTime().ToString('o') | Set-Content $stateFile -Encoding ASCII
}
catch {
    Write-TxLog ("watchdog error: " + $_.Exception.Message)
    exit 1
}
