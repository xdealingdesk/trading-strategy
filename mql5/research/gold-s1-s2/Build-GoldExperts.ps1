#Requires -Version 7.0
# Compile only the two research EAs inside a New-TxTesterLab portable installation.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$TerminalDir)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'MetaEditor64 requires Windows.' }
$lab = Get-Item -LiteralPath $TerminalDir -Force
if (-not ($lab -is [IO.DirectoryInfo]) -or -not $lab.Parent) { throw 'Expected a portable tester directory.' }
$root = $lab.FullName.TrimEnd('\')
$mql5 = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
for ($parent = $lab; $parent; $parent = $parent.Parent) {
    if ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked tester path: $($parent.FullName)" }
}
if (Get-ChildItem -LiteralPath $root -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1) {
    throw 'Portable tester must not contain junctions or symbolic links.'
}
$marker = Join-Path $root 'tx_tester_lab'
if (!(Test-Path -LiteralPath $marker -PathType Leaf) -or
    [IO.File]::ReadAllText($marker).Trim() -cne 'MT5 Strategy Tester' -or
    (Test-Path -LiteralPath (Join-Path $root 'tx_binding.json')) -or
    (Test-Path -LiteralPath (Join-Path $root 'tx_host.hold'))) {
    throw 'Use an unbound tester created by New-TxTesterLab.ps1.'
}
$bindings = Get-Content -LiteralPath (Join-Path $mql5 'deploy\accounts.json') -Raw | ConvertFrom-Json
foreach ($account in $bindings.accounts) {
    $bound = [IO.Path]::GetFullPath($account.terminal).TrimEnd('\')
    if ($root -ieq $bound -or $root.StartsWith("$bound\", [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Forward terminals cannot be used for research builds.'
    }
}
foreach ($required in 'MetaEditor64.exe', 'terminal64.exe', 'metatester64.exe', 'MQL5\Include\Trade\Trade.mqh') {
    if (!(Test-Path -LiteralPath (Join-Path $root $required) -PathType Leaf)) { throw "Missing tester file: $required" }
}
function Assert-GoldTesterIdle {
    $filter = "Name='terminal64.exe' OR Name='MetaEditor64.exe' OR Name='metatester64.exe'"
    foreach ($p in Get-CimInstance Win32_Process -Filter $filter) {
        if ($p.ExecutablePath -and $p.ExecutablePath.StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase)) {
            throw "Tester is running: $($p.Name) PID $($p.ProcessId)"
        }
    }
}

$experts = Join-Path $root 'MQL5\Experts\TradingX'
$include = Join-Path $root 'MQL5\Include\TradingX'
$editor = Join-Path $root 'MetaEditor64.exe'
$names = 'TX_GoldS1_EA', 'TX_GoldS2_EA'
$sources = [ordered]@{}
foreach ($file in 'TX_GoldS1_EA.mq5', 'TX_GoldS2_EA.mq5', 'TxBarEntry.mqh', 'TxPineSeries.mqh') {
    $sources[(Join-Path $experts $file)] = Join-Path $PSScriptRoot $file
}
$sources[(Join-Path $include 'TxCore.mqh')] = Join-Path $mql5 'Include\TradingX\TxCore.mqh'
foreach ($source in $sources.Values) {
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing research source: $source" }
}

# Take the same exclusive lock as Invoke-TxBacktest and avoid writing through existing hard links.
Assert-GoldTesterIdle
$lock = [IO.File]::Open((Join-Path $root 'tx_tester.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    Assert-GoldTesterIdle
    foreach ($folder in $experts, $include) {
        [IO.Directory]::CreateDirectory($folder) | Out-Null
        if (Get-ChildItem -LiteralPath $folder -File -Force | Where-Object LinkType -EQ 'HardLink') {
            throw "Linked file under $folder"
        }
    }
    foreach ($destination in $sources.Keys) {
        [IO.File]::Copy($sources[$destination], $destination, $true)
        if ((Get-FileHash -LiteralPath $destination).Hash -ne (Get-FileHash -LiteralPath $sources[$destination]).Hash) {
            throw "Copy mismatch: $destination"
        }
    }
    $results = foreach ($name in $names) {
        Assert-GoldTesterIdle
        $source = Join-Path $experts "$name.mq5"
        $binary = Join-Path $experts "$name.ex5"
        $log = Join-Path $root "$name-$([guid]::NewGuid().ToString('N')).log"
        $before = [IO.File]::GetLastWriteTimeUtc($binary)
        $started = [datetime]::UtcNow
        $process = Start-Process -FilePath $editor -WorkingDirectory $root -WindowStyle Hidden -PassThru `
            -ArgumentList @('/portable', "/compile:`"$source`"", "/log:`"$log`"")
        if (!$process.WaitForExit(180000)) {
            $process.Kill()
            throw "Timed out compiling $name. Inspect $log"
        }
        # MetaEditor exit codes vary. Verify the unique log and newly emitted EX5 together.
        $stamp = [IO.File]::GetLastWriteTimeUtc($binary)
        if (!(Test-Path -LiteralPath $log -PathType Leaf) -or
            [IO.File]::ReadAllText($log, [Text.Encoding]::Unicode) -notmatch '\b0 errors?,\s*0 warnings?\b' -or
            $stamp -lt $started -or $stamp -le $before -or (Get-Item -LiteralPath $binary).Length -eq 0) {
            throw "Missing fresh EX5 or non-clean compile for $name. Inspect $log"
        }
        [pscustomobject]@{
            EA = $name
            SourceSha256 = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
            ExpertSha256 = (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash
            Log = $log
        }
    }
    $results
}
finally { $lock.Dispose() }
