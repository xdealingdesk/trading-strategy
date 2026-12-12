#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TerminalDir,
    [Parameter(Mandatory)][string]$BaseConfig,
    [Parameter(Mandatory)][ValidateSet('S1','S2')][string]$Strategy,
    [Parameter(Mandatory)][ValidateSet('Risk','Control','Capacity')][string]$Profile,
    [ValidateSet('2024','2025','2026','December','Autumn')][string[]]$Windows = @('2025','2026','December'),
    [ValidateRange(1,65535)][int]$Port = 3340
)
$ErrorActionPreference='Stop'
$lab = (Resolve-Path -LiteralPath $TerminalDir).ProviderPath
if ([IO.File]::ReadAllText((Join-Path $lab 'tx_tester_lab')) -cne 'MT5 Strategy Tester') {
    throw 'Use a dedicated lab created by New-TxTesterLab.ps1.'
}
$magic = if ($Strategy -eq 'S1') { 20262101 } else { 20262102 }
$extra = @{}
if ($Profile -eq 'Capacity') {
    # Sensitivity only. Scale the simulated equity and cash risk, keeping the percentage fixed.
    $extra.InpAllocatedCapital = 50000
}
if ($Profile -eq 'Control') {
    # Legacy fixed base size, original risk stops, spread and slippage settings.
    $extra = @{ InpSizingMode=0; InpFixedLots=0.1; InpMaxLots=0.25; InpDailyLossPct=3;
                InpMaxDrawdownPct=30; InpSlippagePoints=30; InpMaxSpreadPoints=0; InpGoldSessionGuard=$false }
}
$jobs = @{
    '2024'     = @('2024.01.01','2025.01.01',1)
    '2025'     = @('2025.01.01','2026.01.01',1)
    '2026'     = @('2026.01.01','2026.12.01',1)
    'December' = @('2026.12.01','2026.12.11',4)
    'Autumn'   = @('2026.10.01','2026.12.11',4)
}
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
foreach ($w in $Windows) {
    $window = $jobs[$w]
    $tag = "GoldEA-$Strategy-$Profile-$w"
    $params = @{
        TerminalDir=$lab; Manifest=(Join-Path $PSScriptRoot 'gold-strategies.json'); Filter=[string]$magic
        BaseConfig=$BaseConfig; SymbolSuffix='.'; From=$window[0]; To=$window[1]; Leverage=500
        ExtraInputs=$extra; Port=$Port; Tag=$tag; Model=$window[2]; TimeoutSeconds=900
    }
    & (Join-Path $root 'tools\Invoke-TxBacktest.ps1') @params
    $result = @(Import-Csv (Join-Path $root "build\backtests_$tag.csv"))
    if ($result.Count -ne 1 -or $result[0].Status -ne 'OK' -or $result[0].Mode -ne 'TESTER' -or
        $result[0].Magic -ne [string]$magic -or [double]$result[0].Floating -ne 0) {
        throw "Check MT5 report for $tag before publication."
    }
}
