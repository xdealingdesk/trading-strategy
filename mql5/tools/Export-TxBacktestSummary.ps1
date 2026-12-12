<#
.SYNOPSIS
  Publish Strategy Tester results as tx_backtests.json next to the live telemetry, so the product can show
  every strategy's backtest beside its broker record. Preserve native report evidence when supplied.

.DESCRIPTION
  Reads one or more CSV files written by Invoke-TxBacktest.ps1, one per test period, and writes
  <TelemetryDir>\tx_backtests.json atomically. Rows are matched to manifest instances by magic (CSV column
  Magic) or, for CSVs from older versions of the script, by EA + symbol + timeframe. Rows that did not finish
  (Status other than OK) are left out. Existing results for other runs are retained.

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
    [string]$Manifest = '',   # default: all deploy strategy manifests
    [string]$SymbolSuffix = '',
    [string]$TelemetryDir = (Join-Path $env:APPDATA 'MetaQuotes\Terminal\Common\Files')
)

$ErrorActionPreference = 'Stop'
# resolved here: $PSScriptRoot is empty in param() defaults under "powershell.exe -File" (Windows PowerShell 5.1)
. (Join-Path $PSScriptRoot 'TxBacktestCatalog.ps1')
if ($Label.Count -ne $Csv.Count -or $From.Count -ne $Csv.Count -or $To.Count -ne $Csv.Count) {
    throw 'Pass one -Label, -From and -To per -Csv file.'
}

$byKey = @{}
$byMagic = @{}
foreach ($i in (Get-TxBacktestInstances -Manifest $Manifest)) {
    $byMagic["$($i.magic)"] = $i
    $byKey[('{0}|{1}{2}|{3}' -f $i.ea, $i.symbol, $SymbolSuffix, $i.tf)] = $i
}

$inv = [System.Globalization.CultureInfo]::InvariantCulture
function ConvertTo-TxNumber([object]$v) {
    if ([string]::IsNullOrWhiteSpace("$v")) { throw 'Missing numeric result in a completed tester row' }
    $number = [double]::Parse("$v", $inv)
    if ([double]::IsNaN($number) -or [double]::IsInfinity($number)) { throw "Invalid number: $v" }
    return $number
}

$models = @{'0'='Every tick'; '1'='1-minute OHLC'; '2'='Open prices only'; '4'='Every tick based on real ticks'}
$results = New-Object System.Collections.Generic.List[object]
for ($n = 0; $n -lt $Csv.Count; $n++) {
    foreach ($r in (Import-Csv $Csv[$n])) {
        if ($r.Status -ne 'OK') { continue }
        $inst = $null
        if ($r.PSObject.Properties['Magic'] -and $r.Magic) { $inst = $byMagic["$($r.Magic)"] }
        else { $inst = $byKey[('{0}|{1}|{2}' -f $r.EA, $r.Symbol, $r.TF)] }
        if (-not $inst) { Write-Warning "no manifest instance for $($r.EA) $($r.Symbol) $($r.TF): skipped"; continue }
        if ($r.EA -cne $inst.ea -or $r.TF -cne $inst.tf -or $r.Symbol -cne ($inst.symbol + $SymbolSuffix)) {
            throw "Tester row identity mismatch: magic=$($r.Magic) EA=$($r.EA) symbol=$($r.Symbol) timeframe=$($r.TF)"
        }
        if ($r.Mode -notin 'TESTER','TESTER_SHADOW') { throw "Unexpected tester engine: $($r.Mode)" }
        if (($r.From -and $r.From.Replace('.','-') -ne $From[$n]) -or ($r.To -and $r.To.Replace('.','-') -ne $To[$n])) { throw "CSV period does not match supplied dates: $($r.From) - $($r.To)" }
        $rowModel = if ($r.Model -in $models.Keys) { $models[$r.Model] } elseif ($r.Model) { throw "Unknown tester model: $($r.Model)" } else { $Model }
        $rowDeposit = if ($r.Deposit) { ConvertTo-TxNumber $r.Deposit } else { $Deposit }
        if ($rowDeposit -le 0) { throw "Invalid tester deposit: $rowDeposit" }
        $floating = if (-not [string]::IsNullOrWhiteSpace($r.Floating)) { ConvertTo-TxNumber $r.Floating } else { $null }
        if ($r.htmlSha256 -and $r.htmlSha256 -notmatch '^[A-Fa-f0-9]{64}$') { throw 'Invalid native report SHA-256.' }
        if ($r.quality -and ($r.quality -notmatch '^(\d+(?:[.,]\d+)?)\s*%(?: real ticks)?$' -or
            (ConvertTo-TxNumber $Matches[1].Replace(',','.')) -gt 100)) { throw 'Invalid native report history quality.' }
        $results.Add([ordered]@{
            magic          = [long]$inst.magic
            strategyId     = $inst.id
            ea             = $r.EA
            expertSha256   = $r.ExpertSha256
            inputsSha256   = $r.InputsSha256
            quality        = $r.quality
            htmlSha256     = $r.htmlSha256
            leverage       = if ($r.Leverage) { [int]$r.Leverage } else { $null }
            symbol         = $inst.symbol
            timeframe      = $r.TF
            label          = $Label[$n]
            from           = $From[$n]
            to             = $To[$n]
            engine         = $r.Mode
            model          = $rowModel
            deposit        = $rowDeposit
            trades         = [int](ConvertTo-TxNumber $r.Trades)
            wins           = [int](ConvertTo-TxNumber $r.Wins)
            netPnl         = [math]::Round((ConvertTo-TxNumber $r.Net), 2)
            endFloatingPnl = $floating
            profitFactor   = [math]::Round((ConvertTo-TxNumber $r.PF), 3)
            maxDrawdownPct = [math]::Round((ConvertTo-TxNumber $r.MaxDD), 2)
            halted         = ((ConvertTo-TxNumber $r.Halted) -ne 0)
        })
    }
}

if ($results.Count -eq 0) { throw 'No complete tester results matched the manifest; existing file was left intact.' }
New-Item -ItemType Directory -Force -Path $TelemetryDir | Out-Null
$out = Join-Path $TelemetryDir 'tx_backtests.json'
$tmp = "$out.$([guid]::NewGuid().ToString('N')).tmp"
$lock = [System.IO.File]::Open("$out.lock", 'OpenOrCreate', 'ReadWrite', 'None')
try {
    $rows = [ordered]@{}
    function Get-ResultKey($row, $modelName, $startingDeposit) {
        return '{0}|{1}|{2}|{3}|{4}|{5}|{6}|{7}|{8}' -f $row.magic,$row.from,$row.to,$row.engine,
            $modelName,$startingDeposit,$row.expertSha256,$row.inputsSha256,$row.leverage
    }
    if (Test-Path -LiteralPath $out) {
        $doc = Get-Content -LiteralPath $out -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($doc.schema -notin 1,2 -or $null -eq $doc.results) { throw 'Unrecognized existing backtest document' }
        foreach ($row in @($doc.results)) {
            $rowModel = if ($row.model) { $row.model } else { $doc.model }
            $rowDeposit = if ($row.deposit) { $row.deposit } else { $doc.deposit }
            $rows[(Get-ResultKey $row $rowModel $rowDeposit)] = $row
        }
    } else {
        $doc = [pscustomobject]@{schema=2; generatedUtc=''; model=$Model; deposit=$Deposit; results=@()}
    }
    foreach ($row in $results) {
        $key = Get-ResultKey $row $row.model $row.deposit
        if ($rows.Contains($key) -and $null -ne $rows[$key].endFloatingPnl -and $null -eq $row.endFloatingPnl) {
            throw "Cannot replace a marked-to-market result with incomplete legacy data: $key"
        }
        if ($rows.Contains($key) -and (($rows[$key].htmlSha256 -and !$row.htmlSha256) -or
            ($rows[$key].quality -and !$row.quality))) { throw "Cannot discard native report evidence: $key" }
        $rows[$key] = $row
    }
    $doc.schema = 2
    $doc.generatedUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    $doc.results = @($rows.Values)
    [System.IO.File]::WriteAllText($tmp, ($doc | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
    if ([System.IO.File]::Exists($out)) { [System.IO.File]::Replace($tmp, $out, [System.Management.Automation.Language.NullString]::Value) }
    else { [System.IO.File]::Move($tmp, $out) }
    Write-Output ("{0} supplied, {1} total result(s) -> {2}" -f $results.Count,$rows.Count,$out)
}
finally {
    if ([System.IO.File]::Exists($tmp)) { [System.IO.File]::Delete($tmp) }
    $lock.Dispose()
}
