<#
.SYNOPSIS
  Register (or remove) the scheduled task that keeps an EA terminal running across reboots.

.DESCRIPTION
  Task "TradingX-EA-Host" (or -TaskName) runs Watch-TxHost.ps1 as SYSTEM at startup and every few minutes.
  Run as SYSTEM (SSM) or from an elevated prompt. -Remove unregisters the task; it does not stop the terminal.
  A dedicated terminal passes -Magic and -Login (and -Server / -StrategyId, so the watchdog compares the full
  identity); -AllowAlgoTrading lets the watchdog start the terminal with algo trading on (LIVE bindings only:
  Install-TxStrategyAccount.ps1 decides). -WhatIf prints the task command without registering it.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)][string]$TerminalDir,
    [Parameter(Mandatory = $true)][string]$BaseConfig,
    [string]$ProfileName = 'TradingX',
    [string]$TaskName = 'TradingX-EA-Host',
    [int]$EveryMinutes = 5,
    [long]$Magic = 0,
    [long]$Login = 0,
    [string]$Server = '',
    [string]$StrategyId = '',
    [switch]$AllowAlgoTrading,
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TxSafety.ps1')
$dryRun = [bool]$WhatIfPreference
Assert-TxRunAs -Require SystemOrAdmin -Tool 'Install-TxHostTask.ps1' -DryRun:$dryRun
if ($Remove) {
    if ($PSCmdlet.ShouldProcess($TaskName, 'unregister scheduled task')) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
        Write-Output "task '$TaskName' removed"
    }
    exit 0
}
foreach ($v in @($TerminalDir, $BaseConfig, $ProfileName, $Server, $StrategyId)) {
    if ($v -match '"') { throw "Task arguments must not contain double quotes: $v" }
}
$watch = Join-Path $PSScriptRoot 'Watch-TxHost.ps1'
$arg = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TerminalDir "{1}" -BaseConfig "{2}" -ProfileName "{3}"' -f $watch, $TerminalDir, $BaseConfig, $ProfileName
if (($Magic -gt 0) -ne ($Login -gt 0)) { throw 'Specify both Magic and Login for a dedicated terminal.' }
if ($Magic -gt 0) { $arg += " -Magic $Magic -Login $Login" }
elseif ($Server -or $StrategyId) { throw '-Server and -StrategyId belong to a dedicated terminal (-Magic/-Login).' }
if ($Server) { $arg += " -Server `"$Server`"" }
if ($StrategyId) { $arg += " -StrategyId `"$StrategyId`"" }
if ($AllowAlgoTrading) { $arg += ' -AllowAlgoTrading' }
if (-not $PSCmdlet.ShouldProcess($TaskName, "register scheduled task (SYSTEM, at startup and every $EveryMinutes min): powershell.exe $arg")) { exit 0 }
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
$atBoot = New-ScheduledTaskTrigger -AtStartup
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -StartWhenAvailable
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atBoot, $every) -Principal $principal -Settings $settings -Force | Out-Null
Write-Output "task '$TaskName' registered: at startup and every $EveryMinutes minute(s)"
