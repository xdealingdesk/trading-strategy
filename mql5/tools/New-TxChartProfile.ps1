<#
.SYNOPSIS
  Generate an MT5 chart profile that attaches every Trading X library EA to its own chart.

.DESCRIPTION
  MT5 only restores Expert Advisors that are stored in the active chart profile
  (<data>\MQL5\Profiles\Charts\<profile>\chartNN.chr). This script writes one chart file per
  manifest instance, with the EA and its inputs embedded, so a headless terminal started with
  "[Charts] ProfileLast=<profile>" comes up with the whole library attached.

  The existing profile directory is replaced. Run it while the terminal is stopped (the terminal
  rewrites the profile when it exits).

  -ExpertMode 0 (default) leaves the per-EA "Allow Algo Trading" permission off: the EA runs,
  computes signals and writes telemetry, but the terminal itself refuses any order it would send.
  -ExpertMode 1 grants the permission. Library EAs additionally refuse real orders on REAL
  accounts unless InpAllowLiveTrading=true, so two independent switches guard real money.

.EXAMPLE
  .\New-TxChartProfile.ps1 -TerminalDir C:\MT5-Quant\S2-XHS -SymbolSuffix '.'
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TerminalDir,
    [string]$Manifest = '',   # default <mql5>\deploy\library.json
    [object[]]$Instances,
    [string]$ProfileName = 'TradingX',
    [string]$SymbolSuffix = '',
    [ValidateSet(0, 1)][int]$ExpertMode = 0,
    [hashtable]$ExtraInputs = @{},
    [string]$Filter = '*',
    [string]$ExpertFolder = 'TradingX'
)

$ErrorActionPreference = 'Stop'
# resolved here: $PSScriptRoot is empty in param() defaults under "powershell.exe -File" (Windows PowerShell 5.1)
if (-not $Manifest) { $Manifest = Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\library.json' }

$periods = @{
    'M1' = @(0, 1); 'M5' = @(0, 5); 'M15' = @(0, 15); 'M30' = @(0, 30)
    'H1' = @(1, 1); 'H4' = @(1, 4); 'D1' = @(2, 1); 'W1' = @(3, 1)
}

function ConvertTo-InputText($value) {
    if ($value -is [bool]) { if ($value) { return 'true' } else { return 'false' } }
    if ($value -is [double] -or $value -is [single] -or $value -is [decimal]) {
        return ([double]$value).ToString('0.########', [System.Globalization.CultureInfo]::InvariantCulture)
    }
    return [string]$value
}

if (-not $Instances) {
    if (-not (Test-Path $Manifest)) { throw "Manifest not found: $Manifest" }
    $lib = Get-Content $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
    $defaults = @{}
    if ($lib.defaults -and $lib.defaults.inputs) { $lib.defaults.inputs.PSObject.Properties | ForEach-Object { $defaults[$_.Name] = $_.Value } }
    $Instances = foreach ($i in $lib.instances) {
        if ($i.PSObject.Properties['enabled'] -and -not $i.enabled) { continue }
        $utility = [bool]($i.PSObject.Properties['utility'] -and $i.utility)
        $inputs = @{}
        if (-not $utility) { foreach ($k in $defaults.Keys) { $inputs[$k] = $defaults[$k] } }
        if ($i.inputs) { $i.inputs.PSObject.Properties | ForEach-Object { $inputs[$_.Name] = $_.Value } }
        @{ ea = $i.ea; symbol = $i.symbol; tf = $i.tf; magic = $i.magic; inputs = $inputs; utility = $utility }
    }
}
$Instances = @($Instances | Where-Object { $_.ea -like $Filter })
if ($Instances.Count -eq 0) { throw 'Nothing to attach.' }
if ($Instances.Count -gt 99) { throw 'A profile holds at most 99 charts.' }

$magics = @{}
foreach ($i in $Instances) {
    if (-not $periods.ContainsKey([string]$i.tf)) { throw "Unsupported timeframe '$($i.tf)' for $($i.ea)" }
    if ($i.magic) {
        if ($magics.ContainsKey([string]$i.magic)) { throw "Magic $($i.magic) is used twice ($($magics[[string]$i.magic]) and $($i.ea)). Every instance needs its own magic." }
        $magics[[string]$i.magic] = $i.ea
    }
    $ex5 = Join-Path $TerminalDir "MQL5\Experts\$ExpertFolder\$($i.ea).ex5"
    if (-not (Test-Path $ex5)) { throw "Compiled EA missing: $ex5 (run Build-TxLibrary.ps1 first)" }
}

$profileDir = Join-Path $TerminalDir "MQL5\Profiles\Charts\$ProfileName"
if (Test-Path $profileDir) { Remove-Item -Path (Join-Path $profileDir '*') -Force -Recurse }
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

$n = 0
$baseId = [int64]133800000000000000
foreach ($i in $Instances) {
    $n++
    $symbol = "$($i.symbol)$SymbolSuffix"
    $p = $periods[[string]$i.tf]
    $inputs = [ordered]@{}
    if ($i.magic) { $inputs['InpMagicNumber'] = $i.magic }
    if ($i.inputs) { foreach ($k in $i.inputs.Keys) { $inputs[$k] = $i.inputs[$k] } }
    if (-not $i.utility) { foreach ($k in $ExtraInputs.Keys) { $inputs[$k] = $ExtraInputs[$k] } }   # strategy inputs only

    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add('<chart>')
    $lines.Add("id=$($baseId + $n)")
    $lines.Add("symbol=$symbol")
    $lines.Add("period_type=$($p[0])")
    $lines.Add("period_size=$($p[1])")
    foreach ($l in @('scale_fix=0', 'scale_fix11=0', 'scale_bar=0', 'scale=4', 'mode=1', 'fore=0', 'grid=0', 'volume=0',
            'scroll=1', 'shift=1', 'shift_size=20.000000', 'ticker=1', 'ohlc=0', 'one_click=0', 'bidline=1', 'askline=0',
            'lastline=0', 'days=0', 'descriptions=0', 'tradelines=1', 'tradehistory=0', 'window_type=1', 'floating=0',
            'windows_total=1', '')) { $lines.Add($l) }
    $lines.Add('<expert>')
    $lines.Add("name=$($i.ea)")
    $lines.Add("path=Experts\$ExpertFolder\$($i.ea).ex5")
    $lines.Add("expertmode=$ExpertMode")
    $lines.Add('<inputs>')
    foreach ($k in $inputs.Keys) { $lines.Add("$k=$(ConvertTo-InputText $inputs[$k])") }
    $lines.Add('</inputs>')
    $lines.Add('</expert>')
    $lines.Add('')
    foreach ($l in @('<window>', 'height=100.000000', 'objects=0', '', '<indicator>', 'name=Main', 'path=', 'apply=1',
            'show_data=1', 'scale_inherit=0', 'scale_line=0', 'scale_line_percent=50', 'scale_line_value=0.000000',
            'scale_fix_min=0', 'scale_fix_min_val=0.000000', 'scale_fix_max=0', 'scale_fix_max_val=0.000000',
            'expertmode=0', 'fixed_height=-1', '</indicator>', '</window>', '</chart>')) { $lines.Add($l) }

    $file = Join-Path $profileDir ('chart{0:D2}.chr' -f $n)
    [System.IO.File]::WriteAllText($file, (($lines -join "`r`n") + "`r`n"), [System.Text.Encoding]::Unicode)
    Write-Host ("chart{0:D2}  {1,-28} {2,-10} {3,-4} magic={4}" -f $n, $i.ea, $symbol, $i.tf, $i.magic)
}
Write-Host "Profile '$ProfileName' written: $n chart(s), expertmode=$ExpertMode -> $profileDir"
