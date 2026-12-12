<#
.SYNOPSIS
  Run Strategy Tester smoke backtests for Trading X library EAs and collect the results.

.DESCRIPTION
  For each job it writes a tester config, starts the MT5 terminal with ShutdownTerminal=1, waits for it
  to exit and reads the "[TX <id>] tester summary" line the framework prints at the end of every test.
  HTML reports stay in <TerminalDir>\tx_reports, the table goes to <mql5>\build\backtests[_tag].csv.

  The terminal must be able to log in (the tester synchronises history through it): pass -BaseConfig,
  an existing MT5 start config whose [Common] section holds Login / Password / Server, or -Login and
  -Server when the terminal already remembers the password. The terminal in -TerminalDir must not be
  running (MT5 allows one instance per data folder).

  Jobs come from -Jobs, a specific -Manifest, or all strategy manifests in deploy/. Catalog runs
  use the MT5 Strategy Tester order engine. Shadow ledger runs are historical archive records.

.EXAMPLE
  .\Invoke-TxBacktest.ps1 -TerminalDir C:\MT5-Quant\TesterLab -Login 1234 -Server Broker-Demo -SymbolSuffix '.'
.EXAMPLE
  .\Invoke-TxBacktest.ps1 -TerminalDir D:\mt5\Portable -Login 1234 -Server Broker-Demo -Jobs @(@{ ea='TX_EmaCross_EA'; symbol='XAUUSD.'; tf='H1'; inputs=@{ InpMagicNumber=20263010 } })
#>
[CmdletBinding()]
param(
    [string]$TerminalDir = $env:TX_MT5_DIR,
    [string]$BaseConfig,
    [string]$Login,
    [string]$Server,
    [string]$Manifest = '',
    [object[]]$Jobs,
    [string]$Filter = '*',
    [string]$SymbolSuffix = '',
    [string]$From = '2026.01.01',
    [string]$To = '2026.12.01',
    [ValidateSet(0,1,2,4)][int]$Model = 1,
    [switch]$RequireFullRealTicks,
    [double]$Deposit = 10000,
    [int]$Leverage = 100,
    [ValidateRange(1,65535)][int]$Port,
    [int]$TimeoutSeconds = 900,
    [hashtable]$ExtraInputs = @{},
    [ValidatePattern('^[a-zA-Z0-9_-]*$')][string]$Tag = ''
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TxBacktestCatalog.ps1')
. (Join-Path $PSScriptRoot 'TxTesterReport.ps1')
. (Join-Path $PSScriptRoot 'TxDesktop.ps1')
$format = [Globalization.CultureInfo]::InvariantCulture
if ([datetime]::ParseExact($From, 'yyyy.MM.dd', $format) -ge [datetime]::ParseExact($To, 'yyyy.MM.dd', $format)) { throw 'Expected From before To.' }
if ($Deposit -le 0 -or $Leverage -lt 1) { throw 'Deposit and leverage must be positive.' }
$depositSpecified = $PSBoundParameters.ContainsKey('Deposit')
if (-not $TerminalDir) { throw 'Pass -TerminalDir or set TX_MT5_DIR.' }
$TerminalDir = (Resolve-Path -LiteralPath $TerminalDir).ProviderPath
$terminal = Join-Path $TerminalDir 'terminal64.exe'
if (-not (Test-Path $terminal)) { throw "terminal64.exe not found in $TerminalDir" }
if ((Test-Path -LiteralPath (Join-Path $TerminalDir 'tx_binding.json')) -or
    (Test-Path -LiteralPath (Join-Path $TerminalDir 'tx_host.hold'))) { throw 'This terminal belongs to a forward host. Choose a dedicated tester installation.' }
$accounts = Get-Content (Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\accounts.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($bound in $accounts.accounts) {
    if ([IO.Path]::GetFullPath($TerminalDir).TrimEnd('\') -eq [IO.Path]::GetFullPath($bound.terminal).TrimEnd('\')) { throw 'A forward account uses this terminal. Choose a dedicated tester installation.' }
}

# Each portable terminal has one active profile, input cache, report directory and tester journal.
$labLock = [IO.File]::Open((Join-Path $TerminalDir 'tx_tester.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
if (@(Get-TxTerminalProcess -TerminalDir $TerminalDir).Count -gt 0) { throw 'Terminal is running. Choose a separate, idle tester installation.' }

$common = @()
if ($BaseConfig) { $common = @(Get-TxCommonSection -ConfigPath $BaseConfig) }
elseif ($Login -and $Server) { $common = @("Login=$Login", "Server=$Server") }
else { throw 'Pass -BaseConfig, or -Login and -Server: the tester does not start without an account.' }
$loginLine = @($common | Where-Object { $_ -match '^Login\s*=' } | Select-Object -First 1)

if (-not $Jobs) {
    $Jobs = foreach ($i in (Get-TxBacktestInstances -Manifest $Manifest)) {
        $i.inputs['InpRunMode'] = 2
        @{ ea = $i.ea; id = $i.id; symbol = "$($i.symbol)$SymbolSuffix"; tf = $i.tf; magic = $i.magic; inputs = $i.inputs }
    }
}
$Jobs = @($Jobs | Where-Object { $_.ea -like $Filter -or "$($_.magic)" -like $Filter })
if ($Jobs.Count -eq 0) { throw "No job matches '$Filter'" }

$reportDir = Join-Path $TerminalDir 'tx_reports'
New-Item -ItemType Directory -Force -Path $reportDir | Out-Null
$outDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'build'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$testerDir = Join-Path $TerminalDir 'Tester'

# Only read bytes written during this job. The lab shares RAM with forward terminals.
function Get-TxJournalOffsets {
    $map = @{}
    Get-ChildItem $testerDir -Recurse -Filter *.log -ErrorAction SilentlyContinue | ForEach-Object {
        $map[$_.FullName] = [long]$_.Length
    }
    return $map
}

function Read-TxJobJournal([hashtable]$Offsets) {
    foreach ($file in (Get-ChildItem $testerDir -Recurse -Filter *.log -ErrorAction SilentlyContinue)) {
        $offset = [long]$Offsets[$file.FullName]
        if ($file.Length -eq $offset) { continue }
        if ($file.Length -lt $offset) { $offset = 0 }
        $stream = [System.IO.File]::Open($file.FullName, 'Open', 'Read', 'ReadWrite')
        try {
            $null = $stream.Seek($offset, [System.IO.SeekOrigin]::Begin)
            $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::Unicode)
            try {
                while ($null -ne ($line = $reader.ReadLine())) {
                    if ($line -match '\[TX_DATA_UNAVAILABLE\]|tester summary|not started|cannot|failed|no history|not synchronized|history downloading stopped due to timeout|no data synchronized|error') { $line }
                }
            } finally { $reader.Dispose() }
        } finally { $stream.Dispose() }
    }
}

$rows = foreach ($job in $Jobs) {
    $inputs = @{}
    if ($job.magic) { $inputs['InpMagicNumber'] = $job.magic }
    if ($job.inputs) { foreach ($k in $job.inputs.Keys) { $inputs[$k] = $job.inputs[$k] } }
    foreach ($k in $ExtraInputs.Keys) { $inputs[$k] = $ExtraInputs[$k] }
    if ($inputs.ContainsKey('InpRunMode') -and [int]$inputs['InpRunMode'] -ne 2) {
        throw 'This runner requires native tester orders (InpRunMode=2).'
    }
    $inputs['InpRunMode'] = 2
    $jobDeposit = $Deposit
    if (-not $depositSpecified -and $inputs.ContainsKey('InpAllocatedCapital')) { $jobDeposit = [double]$inputs['InpAllocatedCapital'] }
    if ($jobDeposit -le 0 -or ($ExtraInputs.ContainsKey('InpAllocatedCapital') -and [double]$ExtraInputs['InpAllocatedCapital'] -ne $jobDeposit)) {
        throw "Allocated capital must match the positive tester deposit for $($job.ea)"
    }
    $inputs['InpAllocatedCapital'] = $jobDeposit
    $name = ('{0}_{1}_{2}{3}' -f $job.ea, ($job.symbol -replace '[^\w]', ''), $job.tf, $(if ($Tag) { "_$Tag" } else { '' }))
    $ex5 = Join-Path $TerminalDir "MQL5\Experts\TradingX\$($job.ea).ex5"
    $binaryHash = (Get-FileHash -LiteralPath $ex5 -Algorithm SHA256).Hash
    $ini = Join-Path $TerminalDir "config\tx_tester_$name.ini"
    $reportPath = Join-Path $reportDir "$name.htm"
    # The tester remembers the inputs of an EA's last run and falls back to them for everything the
    # config does not set (a shadow run would turn the next "live" run into a shadow run too):
    # drop that memory, so every job starts from the defaults compiled into the EA.
    Remove-Item (Join-Path $TerminalDir "MQL5\Profiles\Tester\$($job.ea).set") -Force -ErrorAction SilentlyContinue
    $lines = @('[Common]') + $common + @(
        '[Tester]', "Expert=TradingX\$($job.ea)", "Symbol=$($job.symbol)", "Period=$($job.tf)")
    if ($loginLine.Count -gt 0) { $lines += $loginLine[0] }
    if ($PSBoundParameters.ContainsKey('Port')) { $lines += "Port=$Port" }
    $lines += @('Optimization=0', "Model=$Model", "FromDate=$From", "ToDate=$To", 'ForwardMode=0', "Deposit=$jobDeposit",
        'Currency=USD', 'ProfitInPips=0', "Leverage=1:$Leverage", 'ExecutionMode=0', 'Visual=0',
        "Report=tx_reports\$name", 'ReplaceReport=1', 'ShutdownTerminal=1', 'UseLocal=1', 'UseRemote=0', 'UseCloud=0',
        '[TesterInputs]')
    if ($job.magic -and ([long]$inputs['InpMagicNumber'] -ne [long]$job.magic)) { throw 'Magic override disagrees with tester job identity.' }
    $inputLines = foreach ($k in ($inputs.Keys | Sort-Object)) {
        $v = $inputs[$k]
        if ($v -is [bool]) { $v = $(if ($v) { 'true' } else { 'false' }) }
        "$k=$v"
    }
    $lines += @($inputLines)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $inputHash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($inputLines -join "`n")))).Replace('-','') }
    finally { $sha.Dispose() }
    [System.IO.File]::WriteAllLines($ini, [string[]]$lines, [System.Text.Encoding]::Unicode)

    $before = Get-TxJournalOffsets
    $startedUtc = [datetime]::UtcNow
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $finished = $true
    try {
        $procId = Start-TxOnDesktop -CommandLine ('"{0}" /portable /config:"{1}"' -f $terminal, $ini) -WorkDir $TerminalDir
        $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
        while ((Get-Process -Id $procId -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
        if (Get-Process -Id $procId -ErrorAction SilentlyContinue) {
            $finished = $false
            Get-CimInstance Win32_Process -Filter "ParentProcessId=$procId" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 2
        }
    }
    finally {
        Remove-Item $ini -Force -ErrorAction SilentlyContinue      # it holds a copy of the login
    }
    $sw.Stop()

    $fresh = @(Read-TxJobJournal $before)
    $summaryPattern = if ($job.id) { '\[TX ' + [regex]::Escape($job.id) + '\] tester summary ' } else { '\[TX [^\]]+\] tester summary ' }
    $summary = @($fresh | Where-Object { $_ -match $summaryPattern } | Select-Object -Last 1)
    $problem = @($fresh | Where-Object { $_ -match 'not started|cannot|failed|no history|not synchronized|error' } | Select-Object -Last 1)
    $row = [ordered]@{
        Magic = $job.magic; From = $From; To = $To; Model = $Model; Deposit = $jobDeposit
        ExpertSha256 = $binaryHash; InputsSha256 = $inputHash; Leverage = $Leverage
        EA = $job.ea; Symbol = $job.symbol; TF = $job.tf; Mode = ''; Trades = $null; Wins = $null; WinPct = $null; Net = $null
        Floating = $null; PF = $null; MaxDD = $null; WorstFloat = $null; Layers = $null; Halted = $null; Sec = [int]$sw.Elapsed.TotalSeconds
        Status = $(if (-not $finished) { 'TIMEOUT' } elseif ($summary.Count -gt 0) { 'INVALID_SUMMARY' } else { 'NO_SUMMARY' }); Note = ''
    }
    if ($summary.Count -gt 0 -and $summary[0] -match 'mode=(\S+) trades=(-?\d+) wins=(-?\d+) net=(-?[\d\.]+) floating=(-?[\d\.]+) pf=(-?[\d\.]+) maxdd=(-?[\d\.]+)% worst_floating=(-?[\d\.]+) max_layers=(\d+) halted=(\d)') {
        $row.Mode = $Matches[1]; $row.Trades = [int]$Matches[2]; $row.Wins = [int]$Matches[3]; $row.Net = [double]$Matches[4]
        $row.Floating = [double]$Matches[5]; $row.PF = [double]$Matches[6]; $row.MaxDD = [double]$Matches[7]; $row.WorstFloat = [double]$Matches[8]
        $row.Layers = [int]$Matches[9]; $row.Halted = [int]$Matches[10]
        if ($row.Trades -gt 0) { $row.WinPct = [math]::Round(100.0 * $row.Wins / $row.Trades, 1) }
        if ($finished) { $row.Status = 'OK' }
    }
    elseif ($problem.Count -gt 0) { $row.Note = ($problem[0] -replace '^\S+\s+\d+\s+[\d:\.]+\s+', '') }
    $missingData = $fresh | Where-Object { $_ -match '\[TX_DATA_UNAVAILABLE\]' } | Select-Object -First 1
    if ($missingData) { $row.Status = 'MISSING_DATA'; $row.Note = $missingData }
    if ($row.Status -eq 'NO_SUMMARY') {
        $syncFailure = $fresh | Where-Object { $_ -match 'history downloading stopped due to timeout|no data synchronized' } | Select-Object -First 1
        if ($syncFailure) { $row.Status = 'HISTORY_SYNC_FAILED'; $row.Note = $syncFailure }
    }
    if ($row.Status -eq 'OK') {
        $report = Get-Item -LiteralPath $reportPath -ErrorAction SilentlyContinue
        $problem = if ($report -and $report.LastWriteTimeUtc -lt $startedUtc) { 'MT5 HTML report predates this run' }
                   else { Test-TxTesterReport -Path $reportPath -Row $row -RequireFullRealTicks:$RequireFullRealTicks }
        if ($problem) { $row.Status = 'REPORT_MISMATCH'; $row.Note = $problem }
    }
    $obj = [pscustomobject]$row
    Write-Host ("{0,-26} {1,-9} {2,-4} {3,-10} trades={4,-5} win%={5,-5} net={6,-10} pf={7,-6} maxdd={8,-6} layers={9,-3} halted={10} {11}s {12}" -f $obj.EA, $obj.Symbol, $obj.TF, $obj.Status, $obj.Trades, $obj.WinPct, $obj.Net, $obj.PF, $obj.MaxDD, $obj.Layers, $obj.Halted, $obj.Sec, $obj.Note)
    $obj
}

$csv = Join-Path $outDir ("backtests{0}.csv" -f $(if ($Tag) { "_$Tag" } else { '' }))
$rows | Export-Csv -Path $csv -NoTypeInformation -Encoding UTF8
Write-Host "saved $csv"
} finally { $labLock.Dispose() }
