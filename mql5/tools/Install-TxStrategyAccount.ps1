<#
.SYNOPSIS
  Install one approved EA on its dedicated MT5 account and portable terminal, as bound in deploy\accounts.json.
  SHADOW by default; LIVE only with explicit human switches.

.DESCRIPTION
  One account = one terminal = one EA instance. The binding (login, server, group, terminal, start config,
  profile, task) comes from accounts.json; the EA's symbol, timeframe, magic and inputs from the instance
  manifest it names (forward-candidates.json, gold-strategies.json). Steps:

    1. checks: runs as SYSTEM; every deploy manifest valid; approved EX5 hash; the broker start config exists,
       only SYSTEM and Administrators can read it, and its login and server equal the binding (its password is
       read by Start-TxHost.ps1 into a restricted launch file, never printed); terminal present; no other
       terminal reports this magic; a mode change requires a fresh matching EA ledger with both risk locks clear,
       an empty SHADOW/EA book, and a connected account-wide broker query with zero positions and pending orders;
    2. stops the terminal with a watchdog hold, copies the EX5 into MQL5\Experts\TradingX-Approved (a plain
       folder, so a library rebuild through the TradingX junction cannot swap the running binary), writes a
       one-chart profile and starts the terminal;
    3. waits for the EA's own heartbeat: login, server, magic, strategy id, symbol, timeframe, run mode, live
       unlock and algo-trading flags must match the requested mode;
    4. registers the per-account watchdog task (Watch-TxHost.ps1 with login, server, magic and strategy id) and
       records the binding in <terminal>\tx_binding.json (no secrets);
    5. leaves preflight refusals running; on a shutdown-state conflict restores the source profile. Failures
       after the target installation starts leave the terminal stopped with a hold.

  SHADOW (default): InpRunMode=1, InpAllowLiveTrading=false, InpAllowedAccount=<login>, EA algo trading off,
  terminal algo trading off: no order can leave the terminal.

  LIVE needs every one of: -Live and -AllowLiveTrading; -ConfirmTestGroup typed equal to the binding's MT5 group
  (as checked in the Manager), which must be listed in test_groups; -ApprovedBy (who approved it); and a verified
  SHADOW install of the same build on this binding (tx_binding.json). Then InpRunMode=2, InpAllowLiveTrading=true,
  InpAllowedAccount=<login>, algo trading on for the EA, the terminal and the watchdog's restarts.

  Every run (requested / verified / failed) is appended to %ProgramData%\TradingX\tx_account_audit.jsonl with
  who and when, and verified or failed installs go to the Application event log (source TradingX).
  -WhatIf runs every check it can and prints the plan without touching the terminal, files or tasks.

.EXAMPLE
  .\Install-TxStrategyAccount.ps1 -Login 500090 -ExpectedHash <sha256> -WhatIf
.EXAMPLE
  .\Install-TxStrategyAccount.ps1 -Login 500090 -ExpectedHash <sha256> -Live -AllowLiveTrading -ConfirmTestGroup 'GR\Test\STP_TEST' -ApprovedBy 'name' -Reason 'ticket'
#>
[CmdletBinding(SupportsShouldProcess = $true, PositionalBinding = $false)]
param(
    [Parameter(Mandatory = $true)][ValidateRange(1, 9223372036854775807)][long]$Login,
    [Parameter(Mandatory = $true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedHash,
    [string]$Manifest = '',      # default <mql5>\deploy\accounts.json
    [string]$BaseConfig = '',    # server-side broker start config; default: the binding's 'config'
    [string]$Binary = '',        # approved EX5; default: the binding's 'binary', else <mql5>\Experts\TradingX\<ea>.ex5
    [string]$ExpertName = '',    # optional cross-check: the EA the caller expects on this login
    [switch]$Live,
    [switch]$AllowLiveTrading,
    [string]$ConfirmTestGroup = '',
    [string]$ApprovedBy = '',
    [string]$Reason = '',
    [int]$HeartbeatSeconds = 100,
    [string]$TelemetryDir = (Join-Path $env:APPDATA 'MetaQuotes\Terminal\Common\Files'),
    [string]$AuditLog = ''       # default %ProgramData%\TradingX\tx_account_audit.jsonl
)

$ErrorActionPreference = 'Stop'
# resolved here: $PSScriptRoot is empty in param() defaults under "powershell.exe -File" (Windows PowerShell 5.1)
if (-not $Manifest) { $Manifest = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\accounts.json' }
. (Join-Path $PSScriptRoot 'TxSafety.ps1')
. (Join-Path $PSScriptRoot 'TxModeSwitch.ps1')
. (Join-Path $PSScriptRoot 'Assert-TxBrokerFlat.ps1')
$dryRun = [bool]$WhatIfPreference
$ExpectedHash = $ExpectedHash.ToUpperInvariant()
$problems = New-Object System.Collections.Generic.List[string]
# a failed check stops a real run at once; a dry run collects it and goes on, to show the whole picture
function Assert-TxCheck([bool]$ok, [string]$message) {
    if ($ok) { return }
    if (-not $dryRun) { throw $message }
    $problems.Add($message)
    Write-Warning "check failed: $message"
}

#--- 1. who, what mode -------------------------------------------------------------------------------------------
Assert-TxRunAs -Require System -Tool 'Install-TxStrategyAccount.ps1' -DryRun:$dryRun
if ($dryRun -and -not (Test-TxIsSystem)) { $problems.Add('not running as SYSTEM') }
foreach ($t in @($ApprovedBy, $Reason, $ConfirmTestGroup)) {
    if ($t -match "[`r`n]" -or $t.Length -gt 200) { throw '-ApprovedBy, -Reason and -ConfirmTestGroup are single lines of at most 200 characters.' }
}
if ($AllowLiveTrading -and -not $Live) { throw '-AllowLiveTrading works only together with -Live.' }
if ($Live -and -not $AllowLiveTrading) { throw 'LIVE needs two explicit switches: -Live and -AllowLiveTrading.' }
if ($Live -and -not $ConfirmTestGroup.Trim()) { throw "LIVE needs -ConfirmTestGroup: type the account's MT5 group as checked in the Manager." }
if ($Live -and -not $ApprovedBy.Trim()) { throw 'LIVE needs -ApprovedBy: the person who approved the switch to LIVE.' }
if (-not $Live -and $ConfirmTestGroup) { Write-Warning '-ConfirmTestGroup is only used for LIVE; ignored.' }
$mode = if ($Live) { 'LIVE' } else { 'SHADOW' }

#--- 2. manifests and binding ------------------------------------------------------------------------------------
if (-not (Test-Path -LiteralPath $Manifest -PathType Leaf)) { throw "Account manifest not found: $Manifest" }
$deployDir = Split-Path -Parent $Manifest
$mql5Dir = Split-Path -Parent $deployDir
$check = Test-TxDeployManifests -DeployDir $deployDir -ExpertsDir (Join-Path $mql5Dir 'Experts\TradingX') -AccountsFile (Split-Path -Leaf $Manifest)
foreach ($w in $check.Warnings) { Write-Warning $w }
if ($check.Errors.Count -gt 0) { throw ("Deploy manifests are invalid (run Test-TxDeployManifest.ps1):`n  " + ($check.Errors -join "`n  ")) }
$b = @($check.Bindings | Where-Object { $_.Login -eq $Login })
if ($b.Count -ne 1) { throw "$(Split-Path -Leaf $Manifest) binds no EA to login $Login." }
$b = $b[0]
if ($ExpertName -and $ExpertName -cne $b.Ea) { throw "Login $Login is bound to $($b.Ea), not $ExpertName." }
if ($Live) {
    if (@($check.TestGroups | Where-Object { "$_" -eq $b.Group }).Count -eq 0) { throw "Group '$($b.Group)' of login $Login is not listed in test_groups: LIVE refused." }
    if ($ConfirmTestGroup.Trim() -ne $b.Group) { throw "-ConfirmTestGroup '$ConfirmTestGroup' differs from the binding's group '$($b.Group)': LIVE refused." }
}
if (-not $BaseConfig) { $BaseConfig = $b.Config }
if (-not $BaseConfig) { throw "Pass -BaseConfig: the broker start config for login $Login on the server (accounts.json names none)." }
if (-not $Binary) { $Binary = if ($b.Binary) { $b.Binary } else { Join-Path $mql5Dir "Experts\TradingX\$($b.Ea).ex5" } }
$terminal = $b.Terminal
$expertDir = Join-Path $terminal "MQL5\Experts\$($b.ExpertFolder)"
$dest = Join-Path $expertDir "$($b.Ea).ex5"
$markerPath = Join-Path $terminal 'tx_binding.json'
$symbol = $b.Symbol + $b.SymbolSuffix
$hbPath = Join-Path $TelemetryDir "tx_strategy_$($b.Magic).json"
$statePath = Join-Path $TelemetryDir "tx_state_$($b.Magic).txt"
$installMutex = [Threading.Mutex]::new($false, "Global\TradingX_InstallAccount_$Login")
$ownsMutex = $false
try {
try { $ownsMutex = $installMutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
if (-not $ownsMutex) { throw "An installation for account $Login is already in progress." }

#--- 3. environment checks ---------------------------------------------------------------------------------------
$cfgFound = Test-Path -LiteralPath $BaseConfig -PathType Leaf
Assert-TxCheck $cfgFound "Broker start config not found: $BaseConfig"
if ($cfgFound) {
    $open = @(Get-TxSecretAclProblem -Path $BaseConfig)
    Assert-TxCheck ($open.Count -eq 0) ("Broker start config $BaseConfig is readable by {0}; allow only SYSTEM and Administrators (docs/operations/gold-s1-s2-ea.md)." -f ($open -join ', '))
    $id = $null
    try { $id = Get-TxBrokerIdentity -ConfigPath $BaseConfig } catch { Assert-TxCheck $false "Cannot read the broker start config: $($_.Exception.Message)" }
    if ($id) {
        Assert-TxCheck ($id.Login -eq $Login) "The broker start config logs in to $($id.Login); the binding is $Login."
        Assert-TxCheck ($id.Server -eq $b.Server) "The broker start config names server '$($id.Server)'; the binding is '$($b.Server)'."
    }
}
$binFound = Test-Path -LiteralPath $Binary -PathType Leaf
Assert-TxCheck $binFound "Approved EX5 not found: $Binary"
if ($binFound) { Assert-TxCheck ((Get-TxSha256 -Path $Binary) -eq $ExpectedHash) "EX5 hash of $Binary differs from the approved build." }
Assert-TxCheck (Test-Path -LiteralPath (Join-Path $terminal 'terminal64.exe')) "Dedicated portable terminal is missing: $terminal"
$walk = $expertDir
while ($walk -and $walk.Length -gt $terminal.Length) {
    $item = Get-Item -LiteralPath $walk -Force -ErrorAction SilentlyContinue
    Assert-TxCheck (-not ($item -and ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint))) "$walk is a junction or link: the approved EX5 needs a plain folder."
    $walk = Split-Path -Parent $walk
}
$current = $null
$currentAge = [double]::PositiveInfinity
if (Test-Path -LiteralPath $hbPath) {
    try { $current = Read-TxJson -Path $hbPath; $currentAge = ([datetime]::UtcNow - (Get-Item -LiteralPath $hbPath).LastWriteTimeUtc).TotalMinutes }
    catch { Assert-TxCheck $false 'Existing strategy heartbeat is unreadable.' }
}
if ($current) {
    $sameAccount = ([long]$current.login -eq $Login) -and ("$($current.server)" -eq $b.Server)
    Assert-TxCheck ($sameAccount -or $currentAge -gt 10) ("Magic {0} reports from login {1} on '{2}' ({3:N0} min ago): another terminal runs this magic." -f $b.Magic, $current.login, $current.server, $currentAge)
}
$marker = $null
if (Test-Path -LiteralPath $markerPath) {
    try { $marker = Read-TxJson -Path $markerPath } catch { Assert-TxCheck $false 'Existing binding marker is unreadable.' }
}
$stateLines = @()
if (Test-Path -LiteralPath $statePath) { $stateLines = [IO.File]::ReadAllLines($statePath) }
$hasInstall = (Test-Path -LiteralPath (Join-Path $terminal "MQL5\Profiles\Charts\$($b.Profile)")) -or
    (Test-Path -LiteralPath $markerPath) -or (Test-Path -LiteralPath $statePath)
$sourceMode = $null
try { $sourceMode = Get-TxInstalledMode $marker $current $stateLines $hasInstall } catch { Assert-TxCheck $false $_.Exception.Message }
$switching = $sourceMode -and $sourceMode -cne $mode
if ($switching) {
    try {
        Assert-TxSwitchLedger $b $marker $current $stateLines $sourceMode (Get-Item -LiteralPath $hbPath).LastWriteTimeUtc ([datetime]::UtcNow)
        Assert-TxBrokerFlat -TerminalDir $terminal -Login $Login -Server $b.Server
    } catch { Assert-TxCheck $false $_.Exception.Message }
}
if ($Live) {
    $shadowOk = $marker -and ([long]$marker.login -eq $Login) -and ([long]$marker.magic -eq $b.Magic) -and ("$($marker.ea)" -ceq $b.Ea) -and
        ("$($marker.hash)" -eq $ExpectedHash) -and ($marker.verified -eq $true) -and ("$($marker.mode)" -in @('SHADOW', 'LIVE'))
    Assert-TxCheck $shadowOk 'LIVE needs a verified SHADOW install of this build on this account first: install without -Live, review the shadow record, then switch.'
    if ($shadowOk) { Write-Output ("shadow   verified {0} as {1} (build {2}...)" -f $marker.verified_utc, $marker.mode, $ExpectedHash.Substring(0, 12)) }
}

#--- 4. plan -----------------------------------------------------------------------------------------------------
$overrides = @{ InpRunMode = 1; InpAllowLiveTrading = $false; InpAllowedAccount = $Login }
$expertMode = 0
if ($Live) { $overrides = @{ InpRunMode = 2; InpAllowLiveTrading = $true; InpAllowedAccount = $Login }; $expertMode = 1 }
$algo = if ($Live) { 'on' } else { 'off' }
Write-Output ("binding  login {0} on {1}, group {2}" -f $Login, $b.Server, $b.Group)
Write-Output ("ea       {0} (id {1}) on {2} {3}, magic {4}, from {5}" -f $b.Ea, $b.Id, $symbol, $b.Tf, $b.Magic, $b.InstancesFile)
Write-Output ("terminal {0}, profile {1}, task {2}" -f $terminal, $b.Profile, $b.Task)
Write-Output ("mode     {0}: InpRunMode={1} InpAllowLiveTrading={2} InpAllowedAccount={3}, EA algo trading {4} (expertmode={5}), terminal and watchdog algo trading {4}" -f `
        $mode, $overrides.InpRunMode, $overrides.InpAllowLiveTrading.ToString().ToLowerInvariant(), $Login, $algo, $expertMode)
Write-Output ("files    EX5 {0} -> {1}; start config {2}; telemetry {3}" -f $Binary, $dest, $BaseConfig, $hbPath)
if ($dryRun) {
    foreach ($step in @(
            @($terminal, 'stop the terminal and set the watchdog hold'),
            @($dest, 'copy the approved EX5 and verify its hash'),
            @($b.Profile, "write a one-chart profile ($symbol $($b.Tf), $mode inputs)"),
            @($terminal, "start with algo trading $algo and verify the heartbeat (up to $HeartbeatSeconds s)"),
            @($b.Task, "register the watchdog task (login, server, magic, strategy id$(if ($Live) { ', algo trading on' }))"),
            @($markerPath, 'record the binding; append the audit log and the event log'))) {
        [void]$PSCmdlet.ShouldProcess($step[0], $step[1])
    }
    if ($problems.Count -gt 0) {
        Write-Warning ("dry run: {0} check(s) would stop a real run: {1}" -f $problems.Count, ($problems -join ' | '))
        exit 1
    }
    Write-Output 'dry run: every check passed; nothing was changed.'
    exit 0
}

#--- 5. install ----------------------------------------------------------------------------------------------------
$audit = [ordered]@{
    event = 'install'; phase = 'requested'; login = $Login; server = $b.Server; group = $b.Group; group_confirmed = $ConfirmTestGroup
    ea = $b.Ea; magic = $b.Magic; terminal = $terminal; mode = $mode; hash = $ExpectedHash; approved_by = $ApprovedBy; reason = $Reason
}
Write-TxAudit -Record $audit -Path $AuditLog
$ps = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File')
$stop = Join-Path $PSScriptRoot 'Stop-TxHost.ps1'
$start = Join-Path $PSScriptRoot 'Start-TxHost.ps1'
$taskTool = Join-Path $PSScriptRoot 'Install-TxHostTask.ps1'
$hold = Join-Path $terminal 'tx_host.hold'
$stopAt = [datetime]::UtcNow
$stopLog = @(& powershell.exe @ps $stop -TerminalDir $terminal -Hold)
$stopCode = $LASTEXITCODE
$stopLog | ForEach-Object { Write-Output "stop: $_" }
if ($switching) {
    # Catch a fill or risk trip between preflight and exit, before touching the source chart, binary or task.
    try {
        if ($stopCode -ne 0 -or @($stopLog -match '^PID \d+: graceful ').Count -ne 1 -or @($stopLog -match '^PID ').Count -ne 1) {
            throw 'The source terminal did not close gracefully.'
        }
        $hbFile = Get-Item -LiteralPath $hbPath
        $stateFile = Get-Item -LiteralPath $statePath
        if ($hbFile.LastWriteTimeUtc -lt $stopAt -or $stateFile.LastWriteTimeUtc -lt $stopAt -or $stateFile.Length -eq 0) {
            throw 'The source EA did not flush both its final heartbeat and state during shutdown.'
        }
        Assert-TxSwitchLedger $b $marker (Read-TxJson $hbPath) ([IO.File]::ReadAllLines($statePath)) $sourceMode $hbFile.LastWriteTimeUtc ([datetime]::UtcNow)
    } catch {
        $why = $_.Exception.Message
        $restoreArgs = @('-TerminalDir', $terminal, '-BaseConfig', $BaseConfig, '-ProfileName', $b.Profile)
        if ($sourceMode -ceq 'LIVE' -and $current.terminal_algo_allowed -eq $true) { $restoreArgs += '-AllowAlgoTrading' }
        & powershell.exe @ps $start @restoreArgs | ForEach-Object { Write-Output "restore $sourceMode process: $_" }
        $restored = $LASTEXITCODE -eq 0
        $audit['phase'] = 'refused'; $audit['detail'] = "Source $sourceMode profile retained, restart request succeeded=$restored. $why"
        Write-TxAudit -Record $audit -Path $AuditLog
        throw $audit['detail']
    }
}
try {
    if ($stopCode -ne 0) { throw 'Could not stop the dedicated terminal.' }
    New-Item -ItemType Directory -Force -Path $expertDir | Out-Null
    if ([System.IO.Path]::GetFullPath($Binary) -ine [System.IO.Path]::GetFullPath($dest)) { Copy-Item -LiteralPath $Binary -Destination $dest -Force }
    if ((Get-TxSha256 -Path $dest) -ne $ExpectedHash) { throw 'Installed EX5 hash mismatch.' }
    $instance = @{ ea = $b.Ea; symbol = $b.Symbol; tf = $b.Tf; magic = $b.Magic; inputs = $b.Inputs; utility = $false }
    & (Join-Path $PSScriptRoot 'New-TxChartProfile.ps1') -TerminalDir $terminal -Instances @($instance) -ProfileName $b.Profile `
        -SymbolSuffix $b.SymbolSuffix -ExpertMode $expertMode -ExtraInputs $overrides -ExpertFolder $b.ExpertFolder
    $startedAt = [datetime]::UtcNow
    $startArgs = @('-TerminalDir', $terminal, '-BaseConfig', $BaseConfig, '-ProfileName', $b.Profile)
    if ($Live) { $startArgs += '-AllowAlgoTrading' }
    & powershell.exe @ps $start @startArgs | ForEach-Object { Write-Output "start: $_" }
    if ($LASTEXITCODE -ne 0) { throw 'Terminal failed to load the dedicated EA.' }

    $why = 'no heartbeat written since the start'
    $snapshot = $null
    $until = [datetime]::UtcNow.AddSeconds($HeartbeatSeconds)
    do {
        Start-Sleep -Seconds 3
        $snapshot = $null
        $file = Get-Item -LiteralPath $hbPath -ErrorAction SilentlyContinue
        if ($file -and $file.LastWriteTimeUtc -ge $startedAt) { try { $snapshot = Read-TxJson -Path $file.FullName } catch { } }
        if ($snapshot) {
            $p = @()
            if ([long]$snapshot.login -ne $Login) { $p += "login $($snapshot.login)" }
            if ("$($snapshot.server)" -ne $b.Server) { $p += "server '$($snapshot.server)'" }
            if ([long]$snapshot.magic -ne $b.Magic) { $p += "magic $($snapshot.magic)" }
            if ($b.Id -and "$($snapshot.strategy_id)" -cne $b.Id) { $p += "strategy_id '$($snapshot.strategy_id)'" }
            if ("$($snapshot.symbol)" -cne $symbol) { $p += "symbol '$($snapshot.symbol)'" }
            if ("$($snapshot.timeframe)" -cne $b.Tf) { $p += "timeframe '$($snapshot.timeframe)'" }
            if ("$($snapshot.run_mode)" -cne $mode) { $p += "run_mode $($snapshot.run_mode)" }
            if ($snapshot.real_account_unlocked -ne [bool]$Live) { $p += "real_account_unlocked $($snapshot.real_account_unlocked)" }
            if ($snapshot.ea_algo_allowed -ne [bool]$Live) { $p += "ea_algo_allowed $($snapshot.ea_algo_allowed)" }
            if ($Live -and $snapshot.terminal_algo_allowed -ne $true) { $p += 'terminal_algo_allowed false' }
            $why = $p -join ', '
        }
        $ready = $snapshot -and -not $why
    } until ($ready -or [datetime]::UtcNow -ge $until)
    if (-not $ready) { throw "Heartbeat verification failed: $why" }

    $taskArgs = @('-TerminalDir', $terminal, '-BaseConfig', $BaseConfig, '-ProfileName', $b.Profile, '-TaskName', $b.Task,
        '-Magic', $b.Magic, '-Login', $Login, '-Server', $b.Server)
    if ($b.Id) { $taskArgs += @('-StrategyId', $b.Id) }
    if ($Live) { $taskArgs += '-AllowAlgoTrading' }
    & powershell.exe @ps $taskTool @taskArgs | ForEach-Object { Write-Output "task: $_" }
    if ($LASTEXITCODE -ne 0) { throw 'Dedicated watchdog registration failed.' }

    $verifiedUtc = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    Write-TxJsonFile -Path $markerPath -Object ([ordered]@{
            schema = 1; role = 'dedicated'; login = $Login; server = $b.Server; group = $b.Group
            ea = $b.Ea; strategy_id = "$($snapshot.strategy_id)"; magic = $b.Magic; symbol = $symbol; timeframe = $b.Tf
            mode = $mode; verified = $true; verified_utc = $verifiedUtc; hash = $ExpectedHash; core_version = "$($snapshot.core_version)"
            expert = "Experts\$($b.ExpertFolder)\$($b.Ea).ex5"; profile = $b.Profile; task = $b.Task; manifest = $Manifest
            approved_by = $ApprovedBy; reason = $Reason; installed_by = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        })
    $audit['phase'] = 'verified'
    $audit['core_version'] = "$($snapshot.core_version)"
    Write-TxAudit -Record $audit -Path $AuditLog
    $msg = "Trading X install verified: login $Login ($($b.Server), $($b.Group)) runs $($b.Ea) magic $($b.Magic) on $symbol $($b.Tf) in $mode; " +
        "build $ExpectedHash; approved by '$ApprovedBy'; reason '$Reason'."
    if ($Live) { [void](Write-TxEvent -EntryType Warning -EventId 4110 -Message $msg) }
    else { [void](Write-TxEvent -EntryType Information -EventId 4111 -Message $msg) }
    Write-Output "Verified EA=$($b.Ea) login=$Login server=$($b.Server) magic=$($b.Magic) symbol=$symbol mode=$mode core=$($snapshot.core_version) task=$($b.Task)"
}
catch {
    $failure = $_.Exception.Message
    "$([datetime]::UtcNow.ToString('o')) install failed: $failure" | Set-Content -LiteralPath $hold -Encoding ASCII
    & powershell.exe @ps $stop -TerminalDir $terminal -Hold | Out-Null
    $audit['phase'] = 'failed'
    $audit['detail'] = $failure
    try { Write-TxAudit -Record $audit -Path $AuditLog } catch { }
    [void](Write-TxEvent -EntryType Error -EventId 4112 -Message "Trading X install failed for login $Login ($($b.Ea), $mode): $failure. Terminal left stopped with a hold.")
    throw
}
exit 0
} finally {
    if ($ownsMutex) { $installMutex.ReleaseMutex() }
    $installMutex.Dispose()
}
