<#
.SYNOPSIS
  Compile the Trading X strategy library (mql5\Experts\TradingX\*.mq5) with MetaEditor.

.DESCRIPTION
  Links mql5\Experts\TradingX and mql5\Include\TradingX into an MT5 terminal's MQL5 tree
  (directory junctions, so the terminal and its Strategy Tester always see the repo sources),
  compiles every EA and prints one line per EA with its error / warning count.
  Exit code is the number of EAs that failed to compile.

.PARAMETER TerminalDir
  MT5 terminal folder that contains MetaEditor64.exe and MQL5\ (a portable instance).
  Falls back to the TX_MT5_DIR environment variable.

.PARAMETER Filter
  Wildcard for EA file names, e.g. TX_Grid*.

.EXAMPLE
  .\Build-TxLibrary.ps1 -TerminalDir 'D:\mt5\MyPortableTerminal'
#>
[CmdletBinding()]
param(
    [string]$TerminalDir = $env:TX_MT5_DIR,
    [string]$Filter = '*',
    [switch]$ShowWarnings
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TxDesktop.ps1')
$serviceSession = ([System.Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0)
if (-not $TerminalDir) { throw 'Pass -TerminalDir or set TX_MT5_DIR to an MT5 terminal folder.' }
$editor = Join-Path $TerminalDir 'MetaEditor64.exe'
if (-not (Test-Path $editor)) { throw "MetaEditor64.exe not found in $TerminalDir" }

$repoMql = Split-Path -Parent $PSScriptRoot
$links = @(
    @{ Link = Join-Path $TerminalDir 'MQL5\Experts\TradingX'; Target = Join-Path $repoMql 'Experts\TradingX' },
    @{ Link = Join-Path $TerminalDir 'MQL5\Include\TradingX'; Target = Join-Path $repoMql 'Include\TradingX' }
)
foreach ($l in $links) {
    if (-not (Test-Path $l.Target)) { throw "Missing source folder $($l.Target)" }
    if (Test-Path $l.Link) {
        $item = Get-Item $l.Link -Force
        if ($item.LinkType -ne 'Junction' -or ($item.Target -notcontains $l.Target)) {
            throw "$($l.Link) already exists and is not a junction to $($l.Target). Remove it or pick another terminal."
        }
    }
    else {
        New-Item -ItemType Junction -Path $l.Link -Target $l.Target | Out-Null
        Write-Host "linked $($l.Link) -> $($l.Target)"
    }
}

$logDir = Join-Path $repoMql 'build'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$sources = Get-ChildItem (Join-Path $TerminalDir 'MQL5\Experts\TradingX') -Filter "$Filter.mq5" | Sort-Object Name
if (-not $sources) { throw "No EA matches '$Filter.mq5'" }

$failed = 0
$rows = foreach ($src in $sources) {
    $log = Join-Path $logDir ($src.BaseName + '.log')
    Remove-Item $log -Force -ErrorAction SilentlyContinue
    $ex5 = [System.IO.Path]::ChangeExtension($src.FullName, '.ex5')
    $before = if (Test-Path $ex5) { (Get-Item $ex5).LastWriteTimeUtc } else { [datetime]::MinValue }
    if ($serviceSession) {
        # no interactive desktop (SSM / scheduled task): MetaEditor needs WinSta0\Default like the terminal does
        $procId = Start-TxOnDesktop -CommandLine ('"{0}" /portable /compile:"{1}" /log:"{2}"' -f $editor, $src.FullName, $log) -WorkDir $TerminalDir
        $deadline = (Get-Date).AddSeconds(180)
        while ((Get-Process -Id $procId -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
        if (Get-Process -Id $procId -ErrorAction SilentlyContinue) { Stop-Process -Id $procId -Force; throw "MetaEditor timed out on $($src.Name)" }
    }
    else {
        $p = Start-Process -FilePath $editor -ArgumentList @('/portable', "/compile:`"$($src.FullName)`"", "/log:`"$log`"") -PassThru -WindowStyle Hidden
        if (-not $p.WaitForExit(180000)) { $p.Kill(); throw "MetaEditor timed out on $($src.Name)" }
    }

    $text = ''
    for ($try = 0; $try -lt 20 -and (Test-Path $log); $try++) {
        try { $text = [System.IO.File]::ReadAllText($log, [System.Text.Encoding]::Unicode); break } catch { Start-Sleep -Milliseconds 250 }
    }
    $errors = -1; $warnings = -1
    if ($text -match '(\d+)\s+errors?,\s*(\d+)\s+warnings?') { $errors = [int]$Matches[1]; $warnings = [int]$Matches[2] }
    $built = (Test-Path $ex5) -and ((Get-Item $ex5).LastWriteTimeUtc -gt $before)
    $ok = ($errors -eq 0) -and $built
    if (-not $ok) { $failed++ }
    if (-not $ok -or ($ShowWarnings -and $warnings -gt 0)) {
        $text -split "`r?`n" | Where-Object { $_ -match ' : (error|warning) ' } | Select-Object -First 40 | ForEach-Object { Write-Host "    $_" }
    }
    [pscustomobject]@{ EA = $src.BaseName; Errors = $errors; Warnings = $warnings; Built = $built; Status = $(if ($ok) { 'OK' } else { 'FAILED' }) }
}
$rows | Format-Table -AutoSize | Out-String | Write-Host
Write-Host ("{0} EA(s), {1} failed. Logs: {2}" -f @($rows).Count, $failed, $logDir)
exit $failed
