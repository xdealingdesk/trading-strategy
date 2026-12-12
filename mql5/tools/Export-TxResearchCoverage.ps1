<# Publish a full research-catalog coverage snapshot from the native tester CSVs.
   Supply every window in the snapshot, including successful controls. #>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string[]]$Csv,
    [Parameter(Mandatory)][string]$TelemetryDir,
    [string]$Manifest,
    [string]$SymbolSuffix = '.'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TxBacktestCatalog.ps1')
if (!$Manifest) { $Manifest = Join-Path (Split-Path $PSScriptRoot) 'deploy\benchmark.json' }
$catalog = @{}
foreach ($i in Get-TxBacktestInstances -Manifest $Manifest) { $catalog[[string]$i.magic] = $i }
$seen = @{}
$windows = @{}
$gaps = @()
$culture = [Globalization.CultureInfo]::InvariantCulture
foreach ($file in $Csv) {
    foreach ($r in Import-Csv -LiteralPath $file) {
        $instance = $catalog[$r.Magic]
        if (!$instance -or $r.EA -cne $instance.ea -or $r.TF -cne $instance.tf -or
            $r.Symbol -cne ($instance.symbol + $SymbolSuffix)) { throw "Unknown research identity in $file" }
        if ($r.Status -notin 'OK','MISSING_DATA') { throw "Unresolved run in ${file}: $($r.Status)" }
        $from = [datetime]::ParseExact($r.From, 'yyyy.MM.dd', $culture)
        $to = [datetime]::ParseExact($r.To, 'yyyy.MM.dd', $culture)
        $key = "$($r.Magic)|$from|$to|$($r.Model)|$($r.ExpertSha256)|$($r.InputsSha256)"
        if ($from -ge $to -or $windows.ContainsKey($key)) { throw "Duplicate or invalid period in $file" }
        $windows[$key] = $true
        $seen[$r.Magic] = $true
        if ($r.Status -eq 'OK') { continue }
        if ($r.Note -notmatch '\[TX_DATA_UNAVAILABLE\]\s*(.+)') { throw "Missing native data diagnostic in $file" }
        $reason = $Matches[1].Trim()
        if ($reason -match 'distinct dollar-index and 10-year Treasury yield feeds required') {
            $reason = '缺少可配对的美元指数与美国十年期国债收益率序列。'
        } elseif ($reason -match 'source=COPY_TICKS_TRADE qualified_bars=0 qualified_trades=0') {
            $reason = '报价历史有数据，未找到带买卖方向及成交量的合格 Last 成交。'
        }
        $gaps += [pscustomobject]@{ instance=$instance; from=$from; to=$to; reason=$reason
            sourceKey="$($r.Magic)|$($r.Model)|$($r.ExpertSha256)|$($r.InputsSha256)|$reason" }
    }
}
if ($seen.Count -ne $catalog.Count) { throw 'Coverage snapshot is missing a research strategy.' }
$items = [Collections.Generic.List[object]]::new()
foreach ($group in ($gaps | Group-Object sourceKey)) {
    $last = $null
    foreach ($w in ($group.Group | Sort-Object from)) {
        $from = $w.from.ToString('yyyy-MM-dd')
        $to = $w.to.ToString('yyyy-MM-dd')
        if ($last -and $last.to -eq $from) { $last.to = $to; continue }
        $i = $w.instance
        $last = [ordered]@{ magic=$i.magic; strategyId=$i.id; ea=$i.ea; symbol=$i.symbol; timeframe=$i.tf
            status='MISSING_DATA'; reason=$w.reason; from=$from; to=$to }
        $items.Add($last)
    }
}
New-Item -ItemType Directory -Force -Path $TelemetryDir | Out-Null
$path = Join-Path $TelemetryDir 'tx_research_coverage.json'
$tmp = "$path.$([guid]::NewGuid().ToString('N')).tmp"
$lock = [IO.File]::Open("$path.lock", 'OpenOrCreate', 'ReadWrite', 'None')
try {
    if ([IO.File]::Exists($path)) {
        $previous = [IO.File]::ReadAllText($path) | ConvertFrom-Json
        if ($previous.schema -ne 1 -or $null -eq $previous.items) { throw 'Invalid existing research coverage archive.' }
        foreach ($item in @($previous.items)) {
            if (!$catalog.ContainsKey([string]$item.magic)) { $items.Add($item) }
        }
    }
    $json = ConvertTo-Json -InputObject ([ordered]@{schema=1; items=$items.ToArray()}) -Depth 5
    [IO.File]::WriteAllText($tmp, $json, [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($path)) { [IO.File]::Replace($tmp, $path, [System.Management.Automation.Language.NullString]::Value) }
    else { [IO.File]::Move($tmp, $path) }
} finally {
    if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    $lock.Dispose()
}
Write-Output "$($items.Count) research data gaps -> $path"
