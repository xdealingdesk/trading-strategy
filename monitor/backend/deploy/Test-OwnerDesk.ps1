#Requires -Version 7.0
# Read-only checks. Pass -Preflight before an API release to check proposed studies against the existing archive.
param(
    [Parameter(Mandatory)][uri] $Api,
    [switch] $Preflight
)
$ErrorActionPreference = 'Stop'
if ($Api.Scheme -ne 'https' -and !$Api.IsLoopback) { throw 'HTTPS is required for a remote API.' }
$base = $Api.AbsoluteUri.TrimEnd('/')
$desk = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'appsettings.Operator.json') -Raw | ConvertFrom-Json).Monitor.OwnerDesk
$response = Invoke-WebRequest "$base/api/operator/portfolio" -SkipHttpErrorCheck -TimeoutSec 20
if ($response.StatusCode -ne 401) { throw 'Anonymous portfolio request did not return 401.' }
$archive = Invoke-RestMethod "$base/api/library/backtests" -TimeoutSec 20
if ($archive.rejectedRows -ne 0) { throw 'The research archive contains rejected rows.' }
if (!$Preflight -and @($archive.studies).Count -ne $desk.Studies.Count) { throw 'Study count mismatch.' }
foreach ($study in $desk.Studies) {
    if (!$Preflight) {
        $published = @($archive.studies | Where-Object magic -EQ $study.Magic)
        if ($published.Count -ne 1) { throw "Missing or duplicated study $($study.Magic)" }
        foreach ($field in 'id','title','symbol','timeframe','expert','inputs','deposit','leverage','benchmark') {
            if ($published[0].$field -cne $study.$field) { throw "Published $field mismatch for $($study.Magic)" }
        }
    }
    $groups = $archive.groups | Where-Object {
        $_.magic -eq $study.Magic -and $_.strategyId -ceq $study.Id -and
        $_.symbol.TrimEnd('.') -eq $study.Symbol.TrimEnd('.') -and $_.timeframe -ceq $study.Timeframe
    }
    $runs = @($groups | ForEach-Object { $_.runs } | Where-Object {
        $_.strategyId -ceq $study.Id -and $_.engine -ceq 'TESTER' -and $_.expertSha256 -eq $study.Expert -and $_.inputsSha256 -eq $study.Inputs -and
        $_.deposit -eq $study.Deposit -and $_.leverage -eq $study.Leverage
    })
    if (!$runs.Count) { throw "No matching native EA reports for $($study.Magic)" }
    if ($runs | Group-Object fromUtc,toUtc,model | Where-Object Count -GT 1) { throw "Ambiguous reports for $($study.Magic)" }
    if ($runs | Where-Object { $null -eq $_.equityReturnPct -or $null -eq $_.maxDrawdownPct }) {
        throw "Missing return or drawdown in a selected report for $($study.Magic)"
    }
    [PSCustomObject]@{Magic = $study.Magic; Symbol = $study.Symbol; Timeframe = $study.Timeframe; Reports = $runs.Count}
}

if ($desk.Correlation) {
    $evidence = Join-Path $PSScriptRoot '../../../docs/review/evidence'
    $pooled = Import-Csv (Join-Path $evidence '2026-12-12-diversified-correlation.csv') | Where-Object period -EQ 'pooled'
    foreach ($raw in (Import-Csv (Join-Path $evidence '2026-12-12-diversified-tester.csv'))) {
        $model = switch ($raw.Model) { '4' { 'Every tick based on real ticks' } '1' { '1-minute OHLC' } default { throw 'Unknown testing model.' } }
        $group = $archive.groups | Where-Object { $_.magic -eq [long]$raw.Magic -and $_.symbol.TrimEnd('.') -eq $raw.Symbol.TrimEnd('.') -and $_.timeframe -eq $raw.TF }
        $matching = @($group | ForEach-Object { $_.runs } | Where-Object {
            $_.model -ceq $model -and $_.expertSha256 -eq $raw.ExpertSha256 -and $_.inputsSha256 -eq $raw.InputsSha256 -and
            ([datetime]$_.fromUtc).ToString('yyyy.MM.dd') -eq $raw.From -and ([datetime]$_.toUtc).ToString('yyyy.MM.dd') -eq $raw.To
        })
        if ($matching.Count -ne 1) { throw "Missing tester report $($raw.html)" }
        $run = $matching[0]
        if ($run.netPnl -ne [decimal]$raw.Net -or $run.endFloatingPnl -ne [decimal]$raw.Floating -or
            $run.profitFactor -ne [decimal]$raw.PF -or $run.maxDrawdownPct -ne [decimal]$raw.MaxDD -or
            $run.trades -ne [int]$raw.Trades) { throw "Reported results differ from $($raw.html)" }
        if (!$Preflight -and ($run.htmlSha256 -ne $raw.htmlSha256 -or
            ($raw.quality -match '^[0-9.]+%$' -and $run.historyQualityPct -ne [decimal]$raw.quality.TrimEnd('%')))) {
            throw "Missing provenance for $($raw.html)"
        }
    }
    $ledger = foreach ($name in 'owner-cash','diversified') {
        Import-Csv (Join-Path $evidence "2026-12-12-$name-tester.csv") | Where-Object { $_.Model -eq 1 -and $_.From -in '2025.01.01','2026.01.01' }
    }
    if ($desk.Correlation.FromDate -ne '2025-01-01' -or $desk.Correlation.ThroughDate -ne '2026-11-30') { throw 'Unexpected MTM sample period.' }
    if (!$Preflight -and ($archive.correlation.pairs.Count -ne $desk.Correlation.Pairs.Count -or
        $archive.correlation.fromDate -ne $desk.Correlation.FromDate -or $archive.correlation.throughDate -ne $desk.Correlation.ThroughDate -or
        $archive.correlation.note -cne $desk.Correlation.Note)) { throw 'Published sample mismatch.' }
    foreach ($pair in $desk.Correlation.Pairs) {
        $rows = @($pooled | Where-Object { [long]$_.left -eq $pair.Left -and [long]$_.right -eq $pair.Right })
        if (!$Preflight) {
            $rows += @($archive.correlation.pairs | Where-Object { $_.left -eq $pair.Left -and $_.right -eq $pair.Right })
        }
        if ($rows.Count -ne (2 - [int]$Preflight.IsPresent)) { throw 'Missing or duplicated correlation evidence.' }
        foreach ($row in $rows) {
            if ([int]$row.activeDays -ne $pair.ActiveDays -or [double]$row.mtmRho -ne $pair.MtmRho -or
                [double]$row.overlapPctUnion -ne $pair.OverlapPctUnion) { throw 'Pair differs from the MTM evidence.' }
        }
        foreach ($magic in $pair.Left,$pair.Right) {
            $study = $desk.Studies | Where-Object Magic -EQ $magic
            $sources = @($ledger | Where-Object { [long]$_.Magic -eq $magic -and $_.ExpertSha256 -eq $study.Expert -and
                $_.InputsSha256 -eq $study.Inputs -and [int]$_.Deposit -eq $study.Deposit -and [int]$_.Leverage -eq $study.Leverage })
            if ($sources.Count -ne 2) { throw "MTM inputs do not match the published research for $magic." }
        }
    }
}
