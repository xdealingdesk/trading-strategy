<# Create an isolated portable MT5 tester from a broker terminal distribution.
   The caller supplies investor credentials separately to Invoke-TxBacktest.
   No account database, chart profile, scheduled task or Expert Advisor is cloned. #>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SourceTerminal,
    [Parameter(Mandatory)][string]$Destination,
    [string]$StandardInclude
)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $SourceTerminal).ProviderPath
$dest = [IO.Path]::GetFullPath($Destination)
if (Test-Path -LiteralPath $dest) { throw "Choose a new, unused portable directory: $dest" }
if ($dest.StartsWith(($source.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The tester must be outside the source terminal.'
}
if (!$StandardInclude) { $StandardInclude = Join-Path $source 'MQL5\Include' }
$required = @('terminal64.exe','metatester64.exe','MetaEditor64.exe','config\servers.dat')
foreach ($file in $required) {
    if (!(Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) { throw "Distribution is missing $file" }
}
if (!(Test-Path -LiteralPath (Join-Path $StandardInclude 'Trade\Trade.mqh'))) {
    throw 'Pass -StandardInclude pointing to the installed MT5 MQL5\Include directory.'
}
New-Item -ItemType Directory -Path $dest | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls $dest /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Failed to restrict permissions on the tester directory.' }
foreach ($dir in 'config','MQL5\Experts','MQL5\Include') {
    New-Item -ItemType Directory -Path (Join-Path $dest $dir) | Out-Null
}
foreach ($file in $required) { Copy-Item -LiteralPath (Join-Path $source $file) -Destination (Join-Path $dest $file) }
Get-ChildItem -LiteralPath $StandardInclude -Exclude 'TradingX' |
    Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
    Copy-Item -Destination (Join-Path $dest 'MQL5\Include') -Recurse
[IO.File]::WriteAllText((Join-Path $dest 'tx_tester_lab'), 'MT5 Strategy Tester')
Write-Output "Tester created at $dest. Compile the current library with Build-TxLibrary.ps1 -TerminalDir first."
