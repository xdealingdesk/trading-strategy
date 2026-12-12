<#
.SYNOPSIS
  Attach one approved candidate to its dedicated forward account (988812497/8/9). Thin wrapper around
  Install-TxStrategyAccount.ps1, kept so the documented forward commands keep working.

.DESCRIPTION
  SHADOW by default (it used to unlock live trading unconditionally). The binding (terminal, start config,
  profile, task, server, symbol suffix) comes from deploy\accounts.json and the EA's inputs from
  forward-candidates.json. The approved EX5 is the binding's 'binary' (the main library build); -Binary, or
  -Root for a research tree that holds <Root>\mql5\Experts\TradingX\<ea>.ex5, picks another one. -Server and
  -SymbolSuffix are checked against the binding. LIVE needs the same explicit human switches as
  Install-TxStrategyAccount.ps1 (-Live -AllowLiveTrading -ConfirmTestGroup -ApprovedBy, after a verified
  SHADOW install of the same build). -WhatIf prints the plan only.

.EXAMPLE
  .\Install-TxForwardAccount.ps1 -Login 988812497 -ExpertName TX_TrendPullback_EA -ExpectedHash <sha256> -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true, PositionalBinding = $false)]
param(
    [Parameter(Mandatory)][ValidateRange(1, 9223372036854775807)][long]$Login,
    [Parameter(Mandatory)][string]$ExpertName,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedHash,
    [string]$Binary,
    [string]$Root = '',         # research tree holding the EX5; default: the binding's 'binary' in accounts.json
    [string]$Server = 'GoldenRiverHolding-Trade',
    [string]$SymbolSuffix = '.',
    [string]$Manifest = '',     # default <mql5>\deploy\accounts.json next to this script
    [string]$BaseConfig = '',
    [switch]$Live,
    [switch]$AllowLiveTrading,
    [string]$ConfirmTestGroup = '',
    [string]$ApprovedBy = '',
    [string]$Reason = ''
)
$ErrorActionPreference = 'Stop'
if (-not $Manifest) { $Manifest = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\accounts.json' }
if (-not $Binary -and $Root) { $Binary = Join-Path $Root "mql5\Experts\TradingX\$ExpertName.ex5" }
. (Join-Path $PSScriptRoot 'TxSafety.ps1')
if (-not (Test-Path -LiteralPath $Manifest -PathType Leaf)) { throw "Account manifest not found: $Manifest" }
$entry = @((Read-TxJson -Path $Manifest).accounts | Where-Object { [long]$_.login -eq $Login })
if ($entry.Count -ne 1) { throw "$Manifest binds no EA to login $Login." }
$entry = $entry[0]
if ("$($entry.instances)" -ne 'forward-candidates.json') { throw "Login $Login is not a forward account; use Install-TxStrategyAccount.ps1." }
if ("$($entry.server)" -ne $Server) { throw "Login $Login is bound to server '$($entry.server)', not '$Server'." }
if ("$($entry.symbol_suffix)" -cne $SymbolSuffix) { throw "Login $Login is bound with symbol suffix '$($entry.symbol_suffix)', not '$SymbolSuffix'." }

$params = @{
    Login = $Login; ExpectedHash = $ExpectedHash; Manifest = $Manifest; ExpertName = $ExpertName
    Live = $Live; AllowLiveTrading = $AllowLiveTrading; ConfirmTestGroup = $ConfirmTestGroup; ApprovedBy = $ApprovedBy; Reason = $Reason
}
if ($Binary) { $params['Binary'] = $Binary }
if ($BaseConfig) { $params['BaseConfig'] = $BaseConfig }
& (Join-Path $PSScriptRoot 'Install-TxStrategyAccount.ps1') @params -WhatIf:$WhatIfPreference
exit $LASTEXITCODE
