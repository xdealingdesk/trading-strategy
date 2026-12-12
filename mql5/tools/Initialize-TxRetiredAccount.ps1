<#
.SYNOPSIS
  Prepare an unused T-group login after retirement of a simulated chart. Never installs an EA.
.DESCRIPTION
  -WhatIf checks the archive and the proposed build without starting a terminal. A real invocation
  starts an EA-free session with trading disabled, checks initial funding, exposure and permissions,
  then archives the retired marker. The existing disabled watchdog and hold stay in place.
  Run Install-TxStrategyAccount.ps1 -WhatIf and the explicit LIVE installer separately.
#>
[CmdletBinding(SupportsShouldProcess = $true, PositionalBinding = $false)]
param(
    [Parameter(Mandatory)][ValidateRange(1, 9223372036854775807)][long]$Login,
    [Parameter(Mandatory)][ValidateRange(1, 9223372036854775807)][long]$InitialFundingDeal,
    [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedHash,
    [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedInputsHash,
    [Parameter(Mandatory)][string]$RetirementDir,
    [Parameter(Mandatory)][string]$ConfirmTestGroup,
    [Parameter(Mandatory)][string]$ApprovedBy
)
$ErrorActionPreference = 'Stop'
foreach ($script in 'TxSafety','TxModeSwitch','TxApprovedBuild','Assert-TxBrokerFlat') {
    . (Join-Path $PSScriptRoot "$script.ps1")
}
Assert-TxRunAs -Require System -Tool 'Initialize-TxRetiredAccount.ps1'
if (!$ApprovedBy.Trim() -or $ApprovedBy -match '[\r\n]') { throw 'Operator name required.' }
$guard = [Threading.Mutex]::new($false, "Global\TradingX_InstallAccount_$Login")
$owns = $false
try {
    $owns = $guard.WaitOne(0)
    if (!$owns) { throw 'Installer busy.' }
    $root = Split-Path -Parent $PSScriptRoot
    $check = Test-TxDeployManifests -DeployDir "$root\deploy" -ExpertsDir "$root\Experts\TradingX"
    if ($check.Errors.Count -or $check.Warnings.Count) { throw 'Check deploy manifests before activation.' }
    $target = @($check.Bindings | Where-Object Login -eq $Login)
    $retired = @((Read-TxJson "$RetirementDir\deploy\accounts.json").accounts | Where-Object login -eq $Login)
    if ($target.Count -ne 1 -or $retired.Count -ne 1) { throw 'Expected one legacy and one new binding.' }
    $b = $target[0]
    $old = $retired[0]
    $terminal = $b.Terminal
    if ($ConfirmTestGroup -cne 'GR\Test\STP_TEST' -or $b.Group -cne $ConfirmTestGroup -or
        $b.Server -cne 'GoldenRiverHolding-Trade' -or $old.server -cne $b.Server -or $old.group -cne $b.Group -or
        $old.terminal -ine $terminal -or $old.config -ine $b.Config -or $old.profile -cne $b.Profile -or
        $old.task -cne $b.Task -or $b.TesterInputsHash -ne $ExpectedInputsHash) { throw 'Binding or account changed.' }
    Assert-TxApprovedBuild $b $ExpectedHash $ExpectedInputsHash
    $id = Get-TxBrokerIdentity -ConfigPath $b.Config
    if ($id.Login -ne $Login -or $id.Server -cne $b.Server -or @(Get-TxSecretAclProblem -Path $b.Config).Count) {
        throw 'Broker identity or config ACL failure.'
    }
    $task = Get-ScheduledTask -TaskName $b.Task
    $markerPath = Join-Path $terminal 'tx_binding.json'
    $hold = Join-Path $terminal 'tx_host.hold'
    $original = Join-Path $RetirementDir $b.Task
    $charts = Join-Path $terminal 'MQL5\Profiles\Charts'
    $runs = @(Get-CimInstance Win32_Process -Filter "Name='terminal64.exe'" | Where-Object ExecutablePath -eq "$terminal\terminal64.exe")
    if ($runs.Count -or $task.Settings.Enabled -or $task.State -ne 'Disabled' -or !(Test-Path -LiteralPath $hold) -or
        (Test-Path -LiteralPath (Join-Path $charts $b.Profile)) -or !(Test-Path -LiteralPath "$original\retired-profile\chart01.chr") -or
        (Get-TxSha256 $markerPath) -ne (Get-TxSha256 "$original\tx_binding.json")) { throw 'Account is not cleanly retired.' }
    $marker = Read-TxJson $markerPath
    $previous = @((Read-TxJson "$RetirementDir\deploy\$($old.instances)").instances | Where-Object ea -ceq $old.ea)
    if ($previous.Count -ne 1 -or $previous[0].magic -eq $b.Magic -or $marker.group -cne $b.Group -or
        $marker.task -cne $b.Task -or $marker.mode -cne 'SHADOW') { throw 'Cannot recycle a live or ambiguous ledger.' }
    $prior = $previous[0]
    $priorBinding = @{ Login=$Login; Server=$old.server; Ea=$old.ea; Profile=$old.profile; Magic=$prior.magic
                       Id=$prior.id; Symbol=$prior.symbol; SymbolSuffix=$old.symbol_suffix; Tf=$prior.tf }
    $telemetry = Join-Path $env:APPDATA 'MetaQuotes\Terminal\Common\Files'
    foreach ($magic in $prior.magic,$b.Magic) {
        foreach ($name in "tx_strategy_$magic.json","tx_state_$magic.txt","tx_trades_$magic.csv","tx_signals_$magic.csv") {
            if (Test-Path -LiteralPath (Join-Path $telemetry $name)) { throw "Active or orphaned ledger: $name" }
        }
    }
    $hb = Get-Item -LiteralPath "$RetirementDir\retired-telemetry\tx_strategy_$($prior.magic).json"
    $saved = [IO.File]::ReadAllLines("$RetirementDir\retired-telemetry\tx_state_$($prior.magic).txt")
    if (!$saved.Count) { throw 'Empty archived ledger.' }
    # Evaluate the archived risk state against the final retirement snapshot, never as a live heartbeat.
    $archivedAt = (Get-Item -LiteralPath "$RetirementDir\old-ledgers-final.json").LastWriteTimeUtc
    Assert-TxSwitchLedger $priorBinding $marker (Read-TxJson $hb.FullName) $saved 'SHADOW' $hb.LastWriteTimeUtc $archivedAt
    $symbol = $b.Symbol + $b.SymbolSuffix
    if ($symbol -notmatch '^[A-Za-z0-9._-]+$') { throw 'Unexpected broker symbol.' }
    if (!$PSCmdlet.ShouldProcess("$Login / $symbol", 'Verify in a disabled session and archive the retired marker')) { return }
    $tag = [guid]::NewGuid().ToString('N')
    $archive = Join-Path $env:ProgramData "TradingX\archive\retired-$Login-$tag"
    New-TxRestrictedDirectory -Path $archive
    $audit = [ordered]@{event='prepare-retired'; phase='requested'; login=$Login; group=$b.Group; old_magic=$prior.magic
                        magic=$b.Magic; hash=$ExpectedHash; tester_inputs_sha256=$ExpectedInputsHash; funding_deal=$InitialFundingDeal
                        archive=$archive; approved_by=$ApprovedBy}
    Write-TxAudit -Record $audit
    $profile = "Probe-$($tag.Substring(0,10))"
    $dir = Join-Path $charts $profile
    New-Item -ItemType Directory -Path $dir | Out-Null
    $chart = @('<chart>', 'id=133800000000000099', "symbol=$symbol", 'period_type=1', 'period_size=1',
        'windows_total=1', '<window>', 'height=100.000000', '<indicator>', 'name=Main', '</indicator>', '</window>', '</chart>')
    [IO.File]::WriteAllLines("$dir\chart01.chr", [string[]]$chart, [Text.Encoding]::Unicode)
    $ps = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File')
    try {
        & powershell.exe @ps "$PSScriptRoot\Start-TxHost.ps1" -TerminalDir $terminal -BaseConfig $b.Config -ProfileName $profile -DisableExperts
        if ($LASTEXITCODE) { throw 'Read-only session did not start.' }
        [IO.File]::WriteAllText($hold,'Pending production installer')
        for ($retry = 0; ; $retry++) {
            try {
                Assert-TxBrokerFlat -TerminalDir $terminal -Login $Login -Server $b.Server -InitialFundingDeal $InitialFundingDeal -ExpectedSymbol $symbol
                break
            } catch {
                if ($retry -ge 3 -or $_.Exception.Message -notmatch 'IPC_UNAVAILABLE|ACCOUNT_OR_TERMINAL_MISMATCH|FUNDING_MISMATCH') { throw }
                Start-Sleep -Seconds 4
            }
        }
        if ((Get-TxSha256 $markerPath) -ne (Get-TxSha256 "$original\tx_binding.json") -or
            (Get-ScheduledTask -TaskName $b.Task).Settings.Enabled) { throw 'Retired marker or watchdog changed.' }
        Move-Item -LiteralPath $markerPath -Destination "$archive\previous-binding.json"
        $audit.phase = 'prepared'
        Write-TxAudit -Record $audit
        Write-Output "Verified flat login $Login, sole funding deal $InitialFundingDeal, $symbol. Disabled chart-only terminal pending installer."
    } catch {
        & powershell.exe @ps "$PSScriptRoot\Stop-TxHost.ps1" -TerminalDir $terminal -Hold
        $audit.phase = 'failed'
        Write-TxAudit -Record $audit
        throw
    }
} finally {
    if ($owns) { $guard.ReleaseMutex() }
    $guard.Dispose()
}
