<#
.SYNOPSIS
  Roll the EA host over to the current build and manifest: stop it, rebuild the chart profile, start it, verify.

.DESCRIPTION
  Run on the host after Publish-TxLibrary.ps1, or after editing deploy\library.json.

  The chart profile is always rebuilt, so every input comes from the manifest and from the defaults
  compiled into the EAs (a profile the terminal saved on exit would keep the inputs of the old build).

  Safe by default: without -Live every strategy is forced into SHADOW (InpRunMode=1) and the charts are
  written with algo trading switched off per EA. With -Live the EAs follow their own locks: they trade a
  demo account, and a real account only where the manifest sets InpAllowLiveTrading=true.

  Track records survive a rollout: each EA restores its ledger from tx_state_<magic>.txt.
  -ResetLedger moves the ledgers, journals and telemetry into an archive folder first, so every
  strategy starts from zero.

  Runs as SYSTEM only (SSM): the host is a session-0 terminal whose telemetry lives in SYSTEM's profile.
  It leaves <TerminalDir>\tx_binding.json (role host, login, server, mode; no secrets), which makes
  Start-TxHost.ps1 refuse other accounts for this terminal. Before stopping anything it validates the deploy
  manifests and refuses -Live when deploy\accounts.json binds the host's login to a dedicated EA terminal.

.EXAMPLE
  .\Deploy-TxHost.ps1 -TerminalDir C:\MT5-Quant\TX-Host -BaseConfig C:\MT5-Quant\S2-XHS\config\startup_500091.ini -SymbolSuffix '.'
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TerminalDir,
    [Parameter(Mandatory = $true)][string]$BaseConfig,
    [string]$ProfileName = 'TradingX',
    [string]$Manifest = '',   # default <mql5>\deploy\library.json
    [string]$SymbolSuffix = '',
    [switch]$Live,
    [switch]$ResetLedger,
    [string]$TelemetryDir = (Join-Path $env:APPDATA 'MetaQuotes\Terminal\Common\Files'),
    [int]$VerifySeconds = 180
)

$ErrorActionPreference = 'Stop'
# resolved here: $PSScriptRoot is empty in param() defaults under "powershell.exe -File" (Windows PowerShell 5.1)
if (-not $Manifest) { $Manifest = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\library.json' }
. (Join-Path $PSScriptRoot 'TxSafety.ps1')
Assert-TxRunAs -Require System -Tool 'Deploy-TxHost.ps1'
$ps = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File')

# 0. checks before anything stops: valid manifests (none may unlock live trading), and no LIVE host on an account
#    that accounts.json gives to a dedicated EA (one account, one trading EA)
$deployDir = Split-Path -Parent $Manifest
$check = Test-TxDeployManifests -DeployDir $deployDir
if ($check.Errors.Count -gt 0) { throw ("Deploy manifests are invalid (run Test-TxDeployManifest.ps1):`n  " + ($check.Errors -join "`n  ")) }
$hostId = Get-TxBrokerIdentity -ConfigPath $BaseConfig
$shared = @($check.Bindings | Where-Object { $_.Login -eq $hostId.Login })
if ($shared.Count -gt 0) {
    $msg = "login $($hostId.Login) is also bound to $($shared[0].Ea) in $($shared[0].Terminal) (accounts.json)"
    if ($Live) { throw "Deploy-TxHost -Live refused: $msg. Give the host its own login first." }
    Write-Warning "$msg; the host stays SHADOW and sends no orders on that account."
}

# 1. stop, and keep the watchdog away until the new profile is in place
& powershell.exe @ps (Join-Path $PSScriptRoot 'Stop-TxHost.ps1') -TerminalDir $TerminalDir -Hold | ForEach-Object { Write-Output "stop: $_" }

# 2. optional fresh start for every track record
if ($ResetLedger) {
    $files = @(Get-ChildItem $TelemetryDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^tx_(state|signals|trades|strategy)_\d+\.(txt|csv|json)$' })
    if ($files.Count -gt 0) {
        $archive = Join-Path $TelemetryDir ('archive\' + (Get-Date).ToUniversalTime().ToString('yyyyMMdd_HHmmss'))
        New-Item -ItemType Directory -Force -Path $archive | Out-Null
        $files | Move-Item -Destination $archive -Force
        Write-Output "ledgers: $($files.Count) file(s) archived to $archive"
    }
}

# 3. chart profile from the manifest
$extra = @{}
if (-not $Live) { $extra['InpRunMode'] = 1 }
$expertMode = $(if ($Live) { 1 } else { 0 })
& (Join-Path $PSScriptRoot 'New-TxChartProfile.ps1') -TerminalDir $TerminalDir -Manifest $Manifest -ProfileName $ProfileName `
    -SymbolSuffix $SymbolSuffix -ExpertMode $expertMode -ExtraInputs $extra 6>&1 | ForEach-Object { "$_" } | Where-Object { $_ -match "^Profile " } | ForEach-Object { Write-Output $_ }
Write-Output ("mode: {0}" -f $(if ($Live) { 'LIVE where the EA locks allow it' } else { 'SHADOW (no orders)' }))
Write-TxJsonFile -Path (Join-Path $TerminalDir 'tx_binding.json') -Object ([ordered]@{
        schema = 1; role = 'host'; login = $hostId.Login; server = $hostId.Server; manifest = $Manifest
        mode = $(if ($Live) { 'LIVE_WHERE_UNLOCKED' } else { 'SHADOW' }); deployed_utc = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        deployed_by = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    })

# 4. start (lifts the hold) and verify
$out = & powershell.exe @ps (Join-Path $PSScriptRoot 'Start-TxHost.ps1') -TerminalDir $TerminalDir -BaseConfig $BaseConfig -ProfileName $ProfileName -VerifySeconds $VerifySeconds 2>&1
$code = $LASTEXITCODE
$out | ForEach-Object { Write-Output "start: $_" }
exit $code
