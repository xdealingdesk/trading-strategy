<#
.SYNOPSIS
  Register (or remove) the scheduled task that keeps the EA host terminal running across reboots.

.DESCRIPTION
  Task "TradingX-EA-Host" runs Watch-TxHost.ps1 as SYSTEM at startup and every few minutes.
  Run from an elevated prompt (or through SSM). -Remove unregisters the task; it does not stop the host.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TerminalDir,
    [Parameter(Mandatory = $true)][string]$BaseConfig,
    [string]$ProfileName = 'TradingX',
    [string]$TaskName = 'TradingX-EA-Host',
    [int]$EveryMinutes = 5,
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Output "task '$TaskName' removed"
    exit 0
}
$watch = Join-Path $PSScriptRoot 'Watch-TxHost.ps1'
$arg = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TerminalDir "{1}" -BaseConfig "{2}" -ProfileName "{3}"' -f $watch, $TerminalDir, $BaseConfig, $ProfileName
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
$atBoot = New-ScheduledTaskTrigger -AtStartup
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes)
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -StartWhenAvailable
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atBoot, $every) -Principal $principal -Settings $settings -Force | Out-Null
Write-Output "task '$TaskName' registered: at startup and every $EveryMinutes minute(s)"
