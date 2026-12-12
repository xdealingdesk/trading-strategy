#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TerminalDir,
    [Parameter(Mandatory)][string]$BaseConfig,
    [Parameter(Mandatory)][ValidateSet('Control','Risk','Budget','Aligned','Trend','Compact','AlignedLow')][string]$Profile,
    [Parameter(Mandatory)][ValidateSet('First','Second','JanNov','Fall','Dec','Full','Late','Spring','Summer')][string[]]$Windows,
    [ValidateRange(1,65535)][int]$Port = 3350
)
$ErrorActionPreference = 'Stop'
$lab = (Resolve-Path -LiteralPath $TerminalDir).ProviderPath
if ([IO.File]::ReadAllText((Join-Path $lab 'tx_tester_lab')) -cne 'MT5 Strategy Tester') {
    throw 'Only an isolated tester created by New-TxTesterLab is supported.'
}
$windowsByName = @{
    First = @('2026.01.02','2026.07.01')
    Second = @('2026.07.01','2026.12.01')
    Spring = @('2026.01.02','2026.04.01')
    Summer = @('2026.04.01','2026.07.01')
    JanNov = @('2026.01.02','2026.12.01')
    Fall = @('2026.10.01','2026.12.01')
    Dec  = @('2026.12.01','2026.12.11')
    Full = @('2026.01.02','2026.12.12')
    Late = @('2026.12.11','2026.12.12')
}
$extra=@{}
if ($Profile -eq 'Control') {
    $extra=@{ InpSizingMode=0; InpFixedLots=0.1; InpMaxLots=0.25; InpDailyLossPct=3;
              InpMaxDrawdownPct=30; InpSlippagePoints=30; InpMaxSpreadPoints=0; InpGoldSessionGuard=$false }
}
if ($Profile -in 'Budget','Aligned','Trend') {
    $filters = @{ Budget=1; Aligned=2; Trend=3 }
    $extra = @{ InpS2Filter=$filters[$Profile]; InpRiskPct=0.75 }
} elseif ($Profile -eq 'Compact') {
    $extra = @{ InpS2Filter=2; InpAtrStopMult=1.0; InpTpRMult=3.0 }
} elseif ($Profile -eq 'AlignedLow') {
    $extra = @{ InpS2Filter=2 }
}
if ($Profile -notin 'Control','Risk') {
    $source = Join-Path $lab 'MQL5\Experts\TradingX\TX_GoldS2_EA.mq5'
    $binary = [IO.Path]::ChangeExtension($source,'ex5')
    if ((Get-FileHash $source).Hash -ne (Get-FileHash (Join-Path $PSScriptRoot 'TX_GoldS2_EA.mq5')).Hash -or
        (Get-Item $binary).LastWriteTimeUtc -lt (Get-Item $source).LastWriteTimeUtc) {
        throw 'Rebuild the S2 research binary first.'
    }
}
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
foreach ($w in $Windows) {
    $window = $windowsByName[$w]
    $tag = "S2Tick-$Profile-$w"
    $params = @{
        TerminalDir=$lab; Manifest=(Join-Path $PSScriptRoot 'gold-strategies.json'); Filter='20262102'
        BaseConfig=$BaseConfig; SymbolSuffix='.'; From=$window[0]; To=$window[1]; Leverage=500
        ExtraInputs=$extra; Port=$Port; Tag=$tag; Model=4; RequireFullRealTicks=$true; TimeoutSeconds=1500
        Deposit=10000
    }
    & (Join-Path $root 'tools\Invoke-TxBacktest.ps1') @params
    $result = @(Import-Csv (Join-Path $root "build\backtests_$tag.csv"))
    if ($result.Count -ne 1 -or $result[0].Status -ne 'OK' -or $result[0].Mode -ne 'TESTER' -or
        $result[0].Magic -ne '20262102' -or [double]$result[0].Floating -ne 0 -or
        $result[0].Deposit -ne '10000' -or $result[0].Model -ne '4') {
        throw "Check MT5 report for $tag before publication."
    }
}
