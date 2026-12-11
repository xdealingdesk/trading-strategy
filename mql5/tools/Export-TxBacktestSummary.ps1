<#
.SYNOPSIS
  Publish Strategy Tester results as tx_backtests.json next to the live telemetry, so the product can show
  every strategy's backtest beside its live (shadow) record.

.DESCRIPTION
  Reads one or more CSV files written by Invoke-TxBacktest.ps1, one per test period, and writes
  <TelemetryDir>\tx_backtests.json atomically. Rows are matched to manifest instances by magic (CSV column
  Magic) or, for CSVs from older versions of the script, by EA + symbol + timeframe. Rows that did not finish
  (Status other than OK) are left out.

.EXAMPLE
  .\Export-TxBacktestSummary.ps1 -Csv ..\build\backtests_v13_2025.csv, ..\build\backtests_v13_2026.csv `
      -Label '2025', '2026 (to 1 Dec)' -From 2025-01-01, 2026-01-01 -To 2026-01-01, 2026-12-01 -SymbolSuffix '.'
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string[]]$Csv,
    [Parameter(Mandatory = $true)][string[]]$Label,
    [Parameter(Mandatory = $true)][string[]]$From,
    [Parameter(Mandatory = $true)][string[]]$To,
    [string]$Model = '1-minute OHLC',
    [double]$Deposit = 10000,
    [string]$Manifest = '',   # default <mql5>\deploy\library.json
    [string]$SymbolSuffix = '',
    [string]$TelemetryDir = (Join-Path $env:APPDATA 'MetaQuotes\Terminal\Common\Files')
)

$ErrorActionPreference = 'Stop'
# resolved here: $PSScriptRoot is empty in param() defaults under "powershell.exe -File" (Windows PowerShell 5.1)
if (-not $Manifest) { $Manifest = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\library.json' }
if ($Label.Count -ne $Csv.Count -or $From.Count -ne $Csv.Count -or $To.Count -ne $Csv.Count) {
    throw 'Pass one -Label, -From and -To per -Csv file.'
}

$lib = Get-Content $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$byKey = @{}
foreach ($i in $lib.instances) {
    if ($i.PSObject.Properties['utility'] -and $i.utility) { continue }
    $byKey[('{0}|{1}{2}|{3}' -f $i.ea, $i.symbol, $SymbolSuffix, $i.tf)] = $i
}
$byMagic = @{}
foreach ($i in $byKey.Values) { $byMagic["$($i.magic)"] = $i }

$inv = [System.Globalization.CultureInfo]::InvariantCulture
function ConvertTo-TxNumber([object]$v) {
    if ($null -eq $v -or "$v" -eq '') { return 0.0 }
    return [double]::Parse("$v", $inv)
}

$results = New-Object System.Collections.Generic.List[object]
for ($n = 0; $n -lt $Csv.Count; $n++) {
    foreach ($r in (Import-Csv $Csv[$n])) {
        if ($r.Status -ne 'OK') { continue }
        $inst = $null
        if ($r.PSObject.Properties['Magic'] -and $r.Magic) { $inst = $byMagic["$($r.Magic)"] }
        if (-not $inst) { $inst = $byKey[('{0}|{1}|{2}' -f $r.EA, $r.Symbol, $r.TF)] }
        if (-not $inst) { Write-Warning "no manifest instance for $($r.EA) $($r.Symbol) $($r.TF): skipped"; continue }
        $results.Add([ordered]@{
            magic          = [long]$inst.magic
            ea             = $r.EA
            symbol         = $inst.symbol
            timeframe      = $r.TF
            label          = $Label[$n]
            from           = $From[$n]
            to             = $To[$n]
            engine         = $r.Mode
            trades         = [int](ConvertTo-TxNumber $r.Trades)
            wins           = [int](ConvertTo-TxNumber $r.Wins)
            netPnl         = [math]::Round((ConvertTo-TxNumber $r.Net), 2)
            profitFactor   = [math]::Round((ConvertTo-TxNumber $r.PF), 3)
            maxDrawdownPct = [math]::Round((ConvertTo-TxNumber $r.MaxDD), 2)
            halted         = ((ConvertTo-TxNumber $r.Halted) -ne 0)
        })
    }
}

$doc = [ordered]@{
    schema      = 1
    generatedUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    model       = $Model
    deposit     = $Deposit
    results     = $results.ToArray()
}
$json = $doc | ConvertTo-Json -Depth 5
New-Item -ItemType Directory -Force -Path $TelemetryDir | Out-Null
$out = Join-Path $TelemetryDir 'tx_backtests.json'
$tmp = "$out.tmp"
[System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
Move-Item -Path $tmp -Destination $out -Force
Write-Output ("{0} result(s) from {1} file(s) -> {2}" -f $results.Count, $Csv.Count, $out)
