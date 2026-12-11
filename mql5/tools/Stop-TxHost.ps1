<#
.SYNOPSIS
  Close the EA host terminal gracefully (it saves its chart profile and every EA writes its state),
  falling back to a forced stop after the timeout. Only the terminal in -TerminalDir is touched.

  -Hold also leaves <TerminalDir>\tx_host.hold behind, which tells the watchdog (Watch-TxHost.ps1) not to
  bring the host back. Start-TxHost.ps1 lifts the hold.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TerminalDir,
    [int]$WaitSeconds = 40,
    [switch]$Hold
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TxDesktop.ps1')
if ($Hold) {
    (Get-Date).ToUniversalTime().ToString('o') | Set-Content (Join-Path $TerminalDir 'tx_host.hold') -Encoding ASCII
    Write-Output 'hold set: the watchdog will not restart the host until Start-TxHost.ps1 is run'
}
$running = @(Get-TxTerminalProcess -TerminalDir $TerminalDir)
if ($running.Count -eq 0) { Write-Output 'host is not running'; exit 0 }
foreach ($p in $running) { Write-Output ("PID {0}: {1}" -f $p.ProcessId, (Stop-TxTerminal -ProcessId $p.ProcessId -WaitSeconds $WaitSeconds)) }
