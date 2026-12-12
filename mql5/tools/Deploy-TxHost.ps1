<# Deploy the read-only MarketFeed chart. Execution EAs are installed on their bound accounts. #>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TerminalDir,
    [Parameter(Mandatory)][string]$BaseConfig,
    [string]$ProfileName = 'TradingX',
    [string]$Manifest = '',
    [string]$SymbolSuffix = '',
    [int]$VerifySeconds = 180
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TxSafety.ps1')
Assert-TxRunAs -Require System -Tool 'Deploy-TxHost.ps1'
if (!$Manifest) { $Manifest = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\library.json' }
$deployDir = Split-Path -Parent $Manifest
$checks = Test-TxDeployManifests -DeployDir $deployDir
if ($checks.Errors.Count) { throw ($checks.Errors -join [Environment]::NewLine) }
$spec = Read-TxJson $Manifest
if (@($spec.instances).Count -ne 1 -or $spec.instances[0].ea -cne 'TX_MarketFeed_EA' -or $spec.instances[0].utility -ne $true) {
    throw 'Only the MarketFeed utility may run on the quote host.'
}
if (@($checks.Bindings | Where-Object { $_.Terminal.TrimEnd('\') -ieq $TerminalDir.TrimEnd('\') }).Count) {
    throw 'A dedicated execution account owns this terminal directory.'
}
$identity = Get-TxBrokerIdentity -ConfigPath $BaseConfig
$ps = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File')
& powershell.exe @ps (Join-Path $PSScriptRoot 'Stop-TxHost.ps1') -TerminalDir $TerminalDir -Hold
if ($LASTEXITCODE) { throw 'Feed shutdown failed.' }
& (Join-Path $PSScriptRoot 'New-TxChartProfile.ps1') -TerminalDir $TerminalDir -Manifest $Manifest -ProfileName $ProfileName -SymbolSuffix $SymbolSuffix -ExpertMode 0
Write-TxJsonFile -Path (Join-Path $TerminalDir 'tx_binding.json') -Object ([ordered]@{
    schema=1; role='market-feed'; login=$identity.Login; server=$identity.Server; manifest=$Manifest
    mode='MARKET_DATA'; deployed_utc=[datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
})
& powershell.exe @ps (Join-Path $PSScriptRoot 'Start-TxHost.ps1') -TerminalDir $TerminalDir -BaseConfig $BaseConfig -ProfileName $ProfileName -VerifySeconds $VerifySeconds
exit $LASTEXITCODE
