<#
.SYNOPSIS
  Check the deploy manifests (library.json, the instance manifests, accounts.json) before publishing or installing.

.DESCRIPTION
  Read-only. Checks valid JSON and schema 1, EA names, symbols and timeframes; magic numbers unique across every
  manifest (each names the shared telemetry file tx_strategy_<magic>.json); no property that looks like a
  credential; no manifest that unlocks live trading by itself (InpAllowLiveTrading=true, InpRunMode=2).
  accounts.json: one binding per login and per terminal, unique task names, the bound EA exactly once in its
  instance manifest with a matching login, absolute server paths, group listed in test_groups.
  When an EA source exists, its TX_STRATEGY_ID must equal the manifest id.
  Install-TxStrategyAccount.ps1 runs the same checks and refuses to install on any error.
  Exit code = number of errors.

.EXAMPLE
  .\Test-TxDeployManifest.ps1
#>
[CmdletBinding()]
param(
    [string]$DeployDir = '',    # default <mql5>\deploy
    [string]$ExpertsDir = ''    # default <mql5>\Experts\TradingX
)
$ErrorActionPreference = 'Stop'
# resolved here: $PSScriptRoot is empty in param() defaults under "powershell.exe -File" (Windows PowerShell 5.1)
if (-not $DeployDir) { $DeployDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy' }
if (-not $ExpertsDir) { $ExpertsDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'Experts\TradingX' }
. (Join-Path $PSScriptRoot 'TxSafety.ps1')

$r = Test-TxDeployManifests -DeployDir $DeployDir -ExpertsDir $ExpertsDir
if ($r.Bindings.Count -gt 0) {
    $r.Bindings | Select-Object Login, Server, Group, Ea, Id, Symbol, Tf, Magic, Terminal, Task |
        Format-Table -AutoSize | Out-String -Width 240 | Write-Output
}
foreach ($w in $r.Warnings) { Write-Output "WARN  $w" }
foreach ($e in $r.Errors) { Write-Output "ERROR $e" }
Write-Output ("{0} instance manifest(s) [{1}], {2} account binding(s), {3} magic(s): {4} error(s), {5} warning(s)" -f `
        $r.Manifests.Count, ($r.Manifests -join ', '), $r.Bindings.Count, $r.Magics.Count, $r.Errors.Count, $r.Warnings.Count)
exit $r.Errors.Count
