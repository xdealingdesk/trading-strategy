# Offline Windows PowerShell 5.1 contracts for the quote-only host and retired sources.
$ErrorActionPreference = 'Stop'
$tools = Join-Path (Split-Path $PSScriptRoot) 'tools'
. (Join-Path $tools 'TxReleaseManifest.ps1')
. (Join-Path $tools 'TxSafety.ps1')
$root = Join-Path $env:TEMP ('tx-cash-contract-' + [guid]::NewGuid().ToString('N'))
$dir = Join-Path $root 'active'
$archive = Join-Path $root 'archive'
New-Item -ItemType Directory -Path $dir -Force | Out-Null
try {
    $spec = Join-Path $dir 'tx_market_symbols.json'
    $prices = Join-Path $dir 'tradingx_live_quotes.json'
    $since = [datetime]::UtcNow.AddSeconds(-4)
    [IO.File]::WriteAllText($prices,'{"updatedUtc":1,"quotes":{}}')
    [IO.File]::WriteAllText($spec,'{"login":11,"server":"trade","symbols":[{"symbol":"XAUUSD."}]}')
    $v = Get-TxFeedVerdict $dir 11 'trade' $since
    if ($v.Files -ne 2 -or $v.Mismatches.Count -ne 0 -or $v.AgeMinutes -gt 1) { throw 'Fresh quote publisher failed.' }
    $v = Get-TxFeedVerdict $dir 12 'trade' $since
    if ($v.Mismatches.Count -ne 1) { throw 'Foreign publisher accepted.' }
    [IO.File]::SetLastWriteTimeUtc($prices,$since.AddMinutes(-60))
    $v = Get-TxFeedVerdict $dir 11 'trade' $since
    if (![double]::IsInfinity($v.AgeMinutes)) { throw 'Quote file from a previous publisher session was accepted.' }
    [IO.File]::Delete($spec)
    [IO.File]::Delete($prices)
    foreach ($name in 'accounts.json','library.json','old.json') {
        [IO.File]::WriteAllText((Join-Path $dir $name),'{"schema":1,"instances":[]}')
    }
    foreach ($name in 'TX_Old_EA.mq5','TX_Old_EA.ex5','TX_MarketFeed_EA.mq5','unmanaged.ex5') {
        [IO.File]::WriteAllText((Join-Path $dir $name),$name)
    }
    Move-TxObsoleteManifests $dir @('accounts.json','library.json') $archive
    Move-TxObsoleteExperts $dir @('TX_MarketFeed_EA.mq5') $archive
    foreach ($name in 'old.json','TX_Old_EA.mq5','TX_Old_EA.ex5') {
        if ((Test-Path (Join-Path $dir $name)) -or !(Test-Path (Join-Path $archive $name))) { throw "Retirement failed: $name" }
    }
    foreach ($name in 'accounts.json','library.json','TX_MarketFeed_EA.mq5','unmanaged.ex5') {
        if (!(Test-Path (Join-Path $dir $name))) { throw "Missing retained file: $name" }
    }
    'Quote host identity, freshness and catalog retirement passed.'
}
finally {
    foreach ($sub in @($dir,$archive)) {
        if ([IO.Directory]::Exists($sub)) {
            foreach ($entry in [IO.Directory]::GetFiles($sub)) { [IO.File]::Delete($entry) }
            [IO.Directory]::Delete($sub)
        }
    }
    [IO.Directory]::Delete($root)
}
