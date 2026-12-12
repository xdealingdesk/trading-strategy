# Regression checks for the offline publisher. No terminal, credentials or network required.
$ErrorActionPreference = 'Stop'
$tools = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools'
$root = Join-Path ([IO.Path]::GetTempPath()) ('tx-bt-contract-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($root)
$csv = Join-Path $root 'period.csv'
$output = Join-Path $root 'tx_backtests.json'
$argsForExport = @{
    Csv=$csv; From='2025-01-01'; To='2026-01-01'; Label='2025'
    SymbolSuffix='.'; TelemetryDir=$root
}
$row = [ordered]@{
    Status='OK'; Magic='20263230'; EA='TX_TrendPullback_EA'; Symbol='XAUUSD.'; TF='H1'; Mode='TESTER'
    From='2025.01.01'; To='2026.01.01'; Trades=1; Wins=0; Net=-5; Floating=0; PF=0; MaxDD=0.1
    Halted=0; Model=1; Deposit=10000; InputsSha256=''; ExpertSha256=''; Leverage=''
}
function Publish-Row {
    [pscustomobject]$row | Export-Csv -Path $csv -NoTypeInformation
    & (Join-Path $tools 'Export-TxBacktestSummary.ps1') @argsForExport | Out-Null
}
try {
    Publish-Row
    $row.ExpertSha256 = 'a' * 64; $row.InputsSha256 = 'b' * 64; $row.Leverage = 500
    Publish-Row
    Publish-Row
    $row.InputsSha256 = 'c' * 64
    $row.quality = '97%'
    $row.htmlSha256 = 'd' * 64
    Publish-Row
    $results = (Get-Content -LiteralPath $output -Raw | ConvertFrom-Json).results
    if ($results.Count -ne 3) { throw 'Legacy and versioned backtests must survive without duplicating reruns' }
    if ($results[-1].strategyId -ne 'tx-trend-pullback') { throw 'EA identity lost' }
    if ($results[-1].quality -ne '97%' -or $results[-1].htmlSha256 -ne $row.htmlSha256) { throw 'Native evidence lost.' }
    foreach ($invalid in '101%', 'not reported', '') {
        $row.quality = $invalid
        $failed = $false
        try { Publish-Row } catch { $failed = $true }
        if (!$failed) { throw "Unsafe quality update: $invalid" }
    }
    $row.quality = '97%'

    . (Join-Path $tools 'TxTesterReport.ps1')
    $native = Join-Path $root 'terminal.htm'
    $row.Model = 4
    $table = '<tr><td>Expert:</td><td>TX_TrendPullback_EA</td></tr><tr><td>Symbol:</td><td>XAUUSD.</td></tr>
        <tr><td>Period:</td><td>H1 (2025.01.01 - 2026.01.01)</td></tr><tr><td>Leverage:</td><td>1:500</td></tr>
        <tr><td></td><td>InpMagicNumber=20263230</td></tr><tr><td>Currency:</td><td>USD</td></tr>
        <tr><td>Initial Deposit:</td><td>10 000.00</td></tr><tr><td>Total Net Profit:</td><td>-5.00</td></tr>
        <tr><td>History Quality:</td><td>QUALITY</td></tr>'
    foreach ($case in @(@('100%', $false, $false), @('0% real ticks', $false, $false),
                       @('83% real ticks',$false,$true), @('83% real ticks',$true,$false),
                       @('100% real ticks',$true,$true))) {
        [IO.File]::WriteAllText($native, $table.Replace('QUALITY', $case[0]))
        $fullCoverage = $case[1]
        $errorText = Test-TxTesterReport -Path $native -Row $row -RequireFullRealTicks:$fullCoverage
        if ([string]::IsNullOrEmpty($errorText) -ne $case[2]) { throw "Unexpected real-tick verdict for $($case[0]): $errorText" }
    }
    $row.Model = 1
    $before = (Get-FileHash -LiteralPath $output).Hash
    $row.Symbol = 'EURUSD.'
    $failed = $false
    try { Publish-Row } catch { $failed = $_.Exception.Message -match 'identity mismatch' }
    if (-not $failed) { throw 'An unrelated symbol was accepted under the same magic' }
    $row.Status = 'MISSING_DATA'
    $failed = $false
    try { Publish-Row } catch { $failed = $_.Exception.Message -match 'No complete tester results' }
    if (-not $failed -or (Get-FileHash -LiteralPath $output).Hash -ne $before) {
        throw 'A rejected job changed the archive'
    }
    Write-Output 'Passed archive identity, version retention, rerun and incomplete history checks.'
}
finally {
    foreach ($file in @($csv,$output,"$output.lock",(Join-Path $root 'terminal.htm'))) {
        if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
    }
    [IO.Directory]::Delete($root, $false)
}
