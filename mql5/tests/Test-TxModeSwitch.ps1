# Synthetic ledger cases for the production PowerShell 5.1 install path. No terminal, credentials or orders.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\tools\TxModeSwitch.ps1')
$now = [datetime]::UtcNow
$binding = [pscustomobject]@{ Login=11; Magic=91; Id='tx-test'; Ea='TX_Test_EA'; Server='test'; Symbol='XAUUSD'; SymbolSuffix='.'; Tf='H1'; Profile='Forward-11' }
$marker = [pscustomobject]@{ verified=$true; login=11; magic=91; strategy_id='tx-test'; ea='TX_Test_EA'; server='test'; symbol='XAUUSD.'; timeframe='H1'; profile='Forward-11'; mode='LIVE' }
$count = 0
function Denied([scriptblock]$Action, [string]$Name) {
    $failed = $false
    try { & $Action | Out-Null } catch { $failed = $true }
    if (-not $failed) { throw "Unexpectedly allowed $Name." }
    $script:count++
}
function Ledger([string]$Mode) {
    return [pscustomobject]@{ login=11; magic=91; strategy_id='tx-test'; server='test'; symbol='XAUUSD.'; timeframe='H1'; run_mode=$Mode;
        updated_utc=$now.ToString('yyyy-MM-ddTHH:mm:ssZ'); halted=$false; day_blocked=$false; quotes_fresh=$false; entry_window_open=$false;
        positions=@(); position=[pscustomobject]@{ layers=0; lots=0.0 } }
}
if ($null -ne (Get-TxInstalledMode $null $null @() $false)) { throw 'Clean first install unexpectedly has a source mode.' }
Denied { Get-TxInstalledMode $null $null @() $true } 'missing evidence for existing installation'
Denied { Get-TxInstalledMode $marker (Ledger 'SHADOW') @('mode=LIVE') $true } 'conflicting mode'
foreach ($source in @('LIVE', 'SHADOW')) {
    $marker.mode = $source
    $hb = Ledger $source
    $state = @("mode=$source", 'halted=0', 'day_blocked=0')
    if ((Get-TxInstalledMode $marker $hb $state $true) -cne $source) { throw 'Source mode missing.' }
    function Check { Assert-TxSwitchLedger $binding $marker $hb $state $source $now $now }
    Check # Market closed, no fresh quote, fresh heartbeat and both ledgers flat.
    foreach ($field in @('halted', 'day_blocked')) {
        $hb = Ledger $source; $hb.$field = $true
        Denied { Check } "active $field"
        $hb.$field = 'false'
        Denied { Check } "untyped $field"
        $hb.PSObject.Properties.Remove($field)
        Denied { Check } "missing $field"
    }
    foreach ($field in @('server','login','magic','strategy_id','symbol','timeframe','run_mode')) {
        $hb = Ledger $source; $hb.$field = '999'; Denied { Check } "foreign $field"
    }
    $hb = Ledger $source; $hb.positions = @([pscustomobject]@{ticket=1}); Denied { Check } 'position'
    $hb = Ledger $source; $hb.positions = $null; Denied { Check } 'incomplete position collection'
    $hb = Ledger $source; $hb.position.layers = 1; Denied { Check } 'inconsistent position layers'
    $hb = Ledger $source; $hb.position.lots = ''; Denied { Check } 'empty size'
    $hb = Ledger $source; $hb.updated_utc = $now.AddMinutes(-3).ToString('yyyy-MM-ddTHH:mm:ssZ'); Denied { Check } 'stale source time re-touched today'
    $hb = Ledger $source
    Denied { Assert-TxSwitchLedger $binding $marker $hb $state $source $now.AddMinutes(-3) $now } 'stale file'
    Denied { Assert-TxSwitchLedger $binding $marker $hb $state $source $now.AddMinutes(1) $now } 'future file'
    Denied { Assert-TxSwitchLedger $binding $null $hb $state $source $now $now } 'missing verified marker'
    foreach ($override in @('halted=1','day_blocked=1','pos=1|1|0.1')) {
        Denied { Assert-TxSwitchLedger $binding $marker $hb ($state + $override) $source $now $now } "persisted $override"
    }
}
Write-Output "Mode-switch regression cases passed: $count refused, both flat modes accepted on a quote holiday, clean first SHADOW install retained."
