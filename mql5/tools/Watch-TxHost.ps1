<#
.SYNOPSIS
  Watchdog for one EA terminal: start it when it is down, restart it when its own strategies stopped reporting,
  pause it when the account it reports is not the account it is bound to.

.DESCRIPTION
  Runs every few minutes as SYSTEM from the scheduled task that Install-TxHostTask.ps1 registers.

  Liveness comes only from this terminal's own telemetry. TxCore rewrites tx_strategy_<magic>.json about every
  15 seconds, even when the market is closed, but every terminal writes into the same Common\Files, so other
  terminals' files must not count:
    - dedicated terminal (-Magic/-Login): tx_strategy_<Magic>.json only;
    - host (no -Magic): the strategy instances listed in -Manifest (default deploy\library.json).
  A file counts only when its login and server equal the binding (-Login/-Server; the host and a binding without
  -Server take them from the start config). Telemetry older than -StaleMinutes means the terminal hangs or lost
  its experts: restart, at most once per -RestartCooldownMinutes.

  Identity mismatch: a file written since the terminal started reports another login, server, magic or strategy,
  a SHADOW binding (no -AllowAlgoTrading) reports LIVE, or the start config of a dedicated terminal names another
  account. Then the watchdog neither starts nor restarts anything: it sets the hold file, closes the terminal if it
  could trade (LIVE binding, or LIVE reported), writes tx_watchdog.alert.json next to its log and logs event 4101
  (Application log, source TradingX). It stays paused (task result 3) until a human runs Start-TxHost.ps1.

  A hold file left by "Stop-TxHost.ps1 -Hold" pauses the watchdog for planned maintenance (task result 0).
  tx_watchdog_status.json next to the log holds the latest verdict. -WhatIf prints the decision and changes nothing.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)][string]$TerminalDir,
    [Parameter(Mandatory = $true)][string]$BaseConfig,
    [string]$ProfileName = 'TradingX',
    [int]$StaleMinutes = 10,
    [int]$RestartCooldownMinutes = 30,
    [long]$Magic = 0,
    [long]$Login = 0,
    [string]$Server = '',
    [string]$StrategyId = '',
    [switch]$AllowAlgoTrading,
    [string]$Manifest = '',   # host only; default <mql5>\deploy\library.json
    [string]$TelemetryDir = (Join-Path $env:APPDATA 'MetaQuotes\Terminal\Common\Files'),
    [string]$LogFile = ''     # default <TradingX>\logs\tx_host.log, dedicated: <terminal>\Logs-Watchdog\tx_host.log
)

$ErrorActionPreference = 'Stop'
# Path defaults are resolved here, not in param(): Windows PowerShell 5.1 leaves $PSScriptRoot empty in
# parameter defaults of an advanced script started with "powershell.exe -File" (how the scheduled task runs it).
if (($Magic -gt 0) -ne ($Login -gt 0)) { throw 'Specify both Magic and Login for a dedicated terminal.' }
$dedicated = ($Magic -gt 0)
if (-not $LogFile) {
    if ($dedicated) { $LogFile = Join-Path $TerminalDir 'Logs-Watchdog\tx_host.log' }
    else { $LogFile = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'logs\tx_host.log' }
}
if (-not $Manifest) { $Manifest = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\library.json' }
. (Join-Path $PSScriptRoot 'TxSafety.ps1')   # also loads TxDesktop.ps1
$dryRun = [bool]$WhatIfPreference
Assert-TxRunAs -Require System -Tool 'Watch-TxHost.ps1' -DryRun:$dryRun

$logDir = Split-Path -Parent $LogFile
if (-not $dryRun) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
function Write-TxLog([string]$text) {
    if ($dryRun) { Write-Output "[dry-run] $text"; return }
    if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 1MB) { Move-Item $LogFile ($LogFile + '.1') -Force }
    Add-Content -Path $LogFile -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $text) -Encoding UTF8
}
$stateFile = Join-Path $logDir 'tx_host.lastrestart'
$statusFile = Join-Path $logDir 'tx_watchdog_status.json'
$alertFile = Join-Path $logDir 'tx_watchdog.alert.json'
$errorFile = Join-Path $logDir 'tx_host.lasterror'
$hold = Join-Path $TerminalDir 'tx_host.hold'
$start = Join-Path $PSScriptRoot 'Start-TxHost.ps1'
$startArgs = @('-TerminalDir', $TerminalDir, '-BaseConfig', $BaseConfig, '-ProfileName', $ProfileName)
if ($AllowAlgoTrading) { $startArgs += '-AllowAlgoTrading' }
$role = if ($dedicated) { 'dedicated' } else { 'host' }
$expLogin = $Login
$expServer = $Server

function Set-TxStatus([string]$state, [string]$detail, [double]$ageMin = -1, [double]$uptimeMin = -1) {
    $age = $null; $up = $null
    if ($ageMin -ge 0 -and -not [double]::IsInfinity($ageMin)) { $age = [math]::Round($ageMin, 1) }
    if ($uptimeMin -ge 0) { $up = [math]::Round($uptimeMin, 1) }
    if ($dryRun) { Write-Output "[dry-run] status: $state - $detail"; return }
    $obj = [ordered]@{
        utc = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'); terminal = $TerminalDir; role = $role
        login = $expLogin; server = $expServer; magic = $Magic; allow_algo_trading = [bool]$AllowAlgoTrading
        state = $state; detail = $detail; telemetry_age_min = $age; uptime_min = $up
    }
    try { Write-TxJsonFile -Path $statusFile -Object $obj } catch { Write-TxLog "status file not written: $($_.Exception.Message)" }
}

# The pause: no start, no restart. Hold file, terminal closed when it could trade, alert file, event 4101.
function Suspend-TxWatch([string]$reason, [bool]$closeTerminal, [object[]]$procs) {
    $what = 'hold'
    if ($closeTerminal) { $what = 'hold + close terminal' }
    if ($dryRun) {
        Write-Output "What if: pause the watchdog ($what), write $alertFile and event 4101: $reason"
        return
    }
    "$([datetime]::UtcNow.ToString('o')) paused by watchdog: $reason" | Set-Content -LiteralPath $hold -Encoding ASCII
    $closed = ''
    if ($closeTerminal) { foreach ($p in $procs) { $closed += "PID $($p.ProcessId): $(Stop-TxTerminal -ProcessId $p.ProcessId); " } }
    Write-TxJsonFile -Path $alertFile -Object ([ordered]@{
            utc = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'); terminal = $TerminalDir; role = $role
            login = $expLogin; server = $expServer; magic = $Magic; allow_algo_trading = [bool]$AllowAlgoTrading
            reason = $reason; terminal_closed = $closeTerminal; detail = $closed.Trim()
            resume = 'Find and fix the cause, then run Start-TxHost.ps1 (it lifts the hold) or reinstall the account.'
        })
    $msg = "Trading X watchdog paused $TerminalDir ($role, login $expLogin, server '$expServer', magic $Magic): $reason. " +
        "Terminal closed: $closeTerminal. No start or restart until a human runs Start-TxHost.ps1."
    $logged = Write-TxEvent -EntryType Error -EventId 4101 -Message $msg
    $note = ''
    if (-not $logged) { $note = ' (event log write failed)' }
    Write-TxLog ("PAUSED ($what): $reason $closed$note".Trim())
    Set-TxStatus 'PAUSED_IDENTITY' $reason
}

try {
    # maintenance hold (Stop-TxHost.ps1 -Hold) or an earlier pause: leave the terminal alone, say so once
    if (Test-Path $hold) {
        $holdText = "$(Get-Content -LiteralPath $hold -Raw -ErrorAction SilentlyContinue)".Trim()
        $paused = ($holdText -match 'paused by watchdog')
        $stamp = (Get-Item $hold).LastWriteTimeUtc.Ticks.ToString()
        $seen = Join-Path $logDir 'tx_host.holdseen'
        if (-not (Test-Path $seen) -or ("$(Get-Content $seen -Raw)".Trim() -ne $stamp)) {
            if ($paused) { Write-TxLog 'paused after an identity mismatch: standing by until Start-TxHost.ps1 is run' }
            else { Write-TxLog 'hold file present: watchdog is standing by until Start-TxHost.ps1 is run' }
            if (-not $dryRun) { $stamp | Set-Content $seen -Encoding ASCII }
        }
        if ($paused) { Set-TxStatus 'PAUSED_IDENTITY' $holdText; exit 3 }
        Set-TxStatus 'HOLD' $holdText
        exit 0
    }

    # the identity this terminal must report, cross-checked with the start config it logs in with
    $cfg = $null
    $cfgError = ''
    try { $cfg = Get-TxBrokerIdentity -ConfigPath $BaseConfig } catch { $cfgError = $_.Exception.Message }
    $procs = @(Get-TxTerminalProcess -TerminalDir $TerminalDir)
    if ($dedicated) {
        if (-not $cfg) { throw "cannot read the start config ($cfgError): nothing is started without a verified identity" }
        if (-not $expServer -and -not $cfg.ServerIsAddress) { $expServer = $cfg.Server }
        $cfgProblem = @()
        if ($cfg.Login -ne $Login) { $cfgProblem += "the start config logs in to $($cfg.Login)" }
        if ($Server -and -not $cfg.ServerIsAddress -and $cfg.Server -ne $Server) { $cfgProblem += "the start config names server '$($cfg.Server)'" }
        if ($cfgProblem.Count -gt 0) {
            Suspend-TxWatch ("bound to login $Login on '$expServer', but " + ($cfgProblem -join ' and ')) ([bool]$AllowAlgoTrading -and $procs.Count -gt 0) $procs
            exit 3
        }
        $magics = @($Magic)
    }
    else {
        if ($cfg) {
            $expLogin = $cfg.Login
            if (-not $expServer -and -not $cfg.ServerIsAddress) { $expServer = $cfg.Server }
        }
        else { throw "Cannot verify the quote host login: $cfgError" }
        $lib = Read-TxJson -Path $Manifest
        $magics = @($lib.instances | Where-Object { $_.magic -and -not ($_.PSObject.Properties['enabled'] -and -not $_.enabled) } | ForEach-Object { [long]$_.magic })
        if ($magics.Count -or @($lib.instances).Count -ne 1 -or $lib.instances[0].ea -cne 'TX_MarketFeed_EA' -or $lib.instances[0].utility -ne $true) {
            throw 'The quote host must contain exactly the MarketFeed utility.'
        }
        if (!$cfg -or $AllowAlgoTrading) { throw 'Quote host requires a verified login and disabled trading.' }
    }

    if ($procs.Count -eq 0) {
        Write-TxLog 'host is down -> starting'
        if ($dryRun) { Write-Output "What if: start $TerminalDir (profile $ProfileName, algo trading $(if ($AllowAlgoTrading) { 'on' } else { 'off' }))"; exit 0 }
        $out = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $start @startArgs 2>&1
        $code = $LASTEXITCODE
        Write-TxLog ("start exit=$code :: " + (($out | ForEach-Object { "$_" }) -join ' | '))
        (Get-Date).ToUniversalTime().ToString('o') | Set-Content $stateFile -Encoding ASCII
        [void](Write-TxEvent -EntryType Information -EventId 4100 -Message "Trading X watchdog started $TerminalDir ($role, login $expLogin): exit $code")
        Set-TxStatus 'STARTED' "start exit=$code"
        exit 0
    }

    $startedUtc = $procs[0].CreationDate.ToUniversalTime()
    foreach ($p in $procs) { if ($p.CreationDate.ToUniversalTime() -lt $startedUtc) { $startedUtc = $p.CreationDate.ToUniversalTime() } }
    $uptimeMin = ([datetime]::UtcNow - $startedUtc).TotalMinutes
    if ($dedicated) {
        $v = Get-TxTelemetryVerdict -TelemetryDir $TelemetryDir -Magics $magics -ExpectedLogin $expLogin -ExpectedServer $expServer `
            -ExpectedStrategyId $StrategyId -EvidenceSinceUtc $startedUtc -RequireLive:$AllowAlgoTrading -ForbidLive:(-not $AllowAlgoTrading)
    } else {
        $v = Get-TxFeedVerdict $TelemetryDir $expLogin $expServer $startedUtc
    }
    if ($v.Mismatches.Count -gt 0) {
        $close = $dedicated -and ([bool]$AllowAlgoTrading -or $v.ReportsLive)
        Suspend-TxWatch ("telemetry does not match the binding: " + ($v.Mismatches -join '; ')) $close $procs
        exit 3
    }
    $ageMin = $v.AgeMinutes
    $ageText = if ([double]::IsInfinity($ageMin)) { 'none since the start' } else { '{0:N0} min old' -f $ageMin }
    if ($ageMin -lt $StaleMinutes -or $uptimeMin -lt $StaleMinutes) {
        if ($ageMin -lt $StaleMinutes -and -not $dryRun -and (Test-Path $alertFile)) {
            $resolved = $alertFile -replace '\.json$', (".resolved-{0}.json" -f [datetime]::UtcNow.ToString('yyyyMMddTHHmmssZ'))
            Move-Item -LiteralPath $alertFile -Destination $resolved -Force
            Write-TxLog "terminal healthy again: alert moved to $resolved"
        }
        if ($ageMin -lt $StaleMinutes) { Set-TxStatus 'OK' ("{0} own telemetry file(s), newest {1:N1} min old" -f $v.Files, $ageMin) $ageMin $uptimeMin }
        else { Set-TxStatus 'STARTING' 'terminal started recently; waiting for its telemetry' $ageMin $uptimeMin }
        exit 0
    }

    $last = if (Test-Path $stateFile) { [datetime]::Parse((Get-Content $stateFile -Raw).Trim()).ToUniversalTime() } else { [datetime]::MinValue }
    if (((Get-Date).ToUniversalTime() - $last).TotalMinutes -lt $RestartCooldownMinutes) {
        Write-TxLog "own telemetry stale ($ageText) but the last restart is inside the cooldown: leaving it"
        Set-TxStatus 'STALE_COOLDOWN' 'own telemetry stale; last restart inside the cooldown' $ageMin $uptimeMin
        exit 0
    }
    Write-TxLog ("own telemetry stale ({0}, uptime {1:N0} min) -> restarting host" -f $ageText, $uptimeMin)
    if ($dryRun) { Write-Output "What if: restart $TerminalDir (algo trading $(if ($AllowAlgoTrading) { 'on' } else { 'off' }))"; exit 0 }
    $out = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $start @startArgs -Restart 2>&1
    $code = $LASTEXITCODE
    Write-TxLog ("restart exit=$code :: " + (($out | ForEach-Object { "$_" }) -join ' | '))
    (Get-Date).ToUniversalTime().ToString('o') | Set-Content $stateFile -Encoding ASCII
    [void](Write-TxEvent -EntryType Warning -EventId 4102 -Message "Trading X watchdog restarted $TerminalDir ($role, login $expLogin): own telemetry $ageText, exit $code")
    Set-TxStatus 'RESTARTED' "own telemetry stale; restart exit=$code" $ageMin $uptimeMin
}
catch {
    $err = $_.Exception.Message
    Write-TxLog ("watchdog error: " + $err)
    if (-not $dryRun) {
        # one event per distinct error, not one every five minutes
        $prev = if (Test-Path $errorFile) { "$(Get-Content $errorFile -Raw)".Trim() } else { '' }
        if ($prev -ne $err) {
            [void](Write-TxEvent -EntryType Error -EventId 4103 -Message "Trading X watchdog error on ${TerminalDir}: $err")
            $err | Set-Content $errorFile -Encoding UTF8
        }
    }
    Set-TxStatus 'ERROR' $err
    exit 1
}
