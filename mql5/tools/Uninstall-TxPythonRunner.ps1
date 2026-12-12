<#
.SYNOPSIS
  Retire the Python live runner of S1/S2 once TX_GoldS1_EA / TX_GoldS2_EA have replaced it: archive
  C:\MT5-Quant\Strategies (zip backup plus the moved folder, SYSTEM and Administrators only) and delete the
  TradingXStrategyRunner service registration.

.DESCRIPTION
  Run as SYSTEM (SSM) after Install-TxStrategyAccount.ps1 verified both EAs. It changes nothing unless all hold:
    1. the service is stopped and no tradingx_live_strategy_runner process is alive;
    2. both EAs are running: tx_strategy_20262101.json / tx_strategy_20262102.json are fresh (-FreshMinutes) and
       report login 500090 / 500091 on the expected server;
    3. neither account holds a position or a pending order with magic 20262101 or 20262102.

  How 3 is checked, per terminal (S1-Trad -> 500090, S2-XHS -> 500091):
    - the terminal must already run (the check never starts a terminal);
    - a read-only MetaTrader5 query runs in the Python interpreter the runner used (python -I, so no module can be
      planted next to the script): it attaches to that terminal, compares account login and server, then lists
      positions_get() and orders_get() and keeps those with the two magics; it never sends a request;
    - any hit, a different account, or a failed query (no package, no connection, timeout) refuses the run;
    - the EA telemetry is checked too: an EA in LIVE with open positions refuses the run.

  The service runs QuantMonitor.Api.exe --strategy-runner-service, the same executable as the QuantMonitorApi web
  service: only the registration is deleted, the executable is left alone. Its configuration is exported first
  (reg export + sc qc) so it can be re-created. A JSON record goes to the archive, the audit log
  (%ProgramData%\TradingX\tx_account_audit.jsonl) and the Application event log (TradingX, 4120).

  -WhatIf runs every check and prints the plan. The real run asks for confirmation; under SSM pass -Confirm:$false.
  Exit codes: 0 done (or dry run), 2 refused (nothing changed).
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High', PositionalBinding = $false)]
param(
    [ValidatePattern('^[A-Za-z0-9_\-]+$')][string]$ServiceName = 'TradingXStrategyRunner',
    [string]$RunnerDir = 'C:\MT5-Quant\Strategies',
    [string]$ArchiveRoot = 'C:\MT5-Quant\Archive',
    [string]$PythonExe = 'C:\MT5-Quant\Monitor\python312\python.exe',
    [string[]]$TerminalDir = @('C:\MT5-Quant\S1-Trad', 'C:\MT5-Quant\S2-XHS'),
    [long[]]$AccountLogin = @(500090, 500091),
    [long[]]$Magic = @(20262101, 20262102),
    [string]$Server = 'GoldenRiverHolding-Trade',
    [int]$FreshMinutes = 10,
    [int]$QueryTimeoutSeconds = 120,
    [string]$TelemetryDir = (Join-Path $env:APPDATA 'MetaQuotes\Terminal\Common\Files'),
    [string]$AuditLog = ''
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'TxSafety.ps1')
$dryRun = [bool]$WhatIfPreference
Assert-TxRunAs -Require System -Tool 'Uninstall-TxPythonRunner.ps1' -DryRun:$dryRun
if ($TerminalDir.Count -ne $AccountLogin.Count -or $Magic.Count -ne $AccountLogin.Count) { throw 'Pass one -TerminalDir and one -Magic per -AccountLogin, in the same order.' }
$refusals = New-Object System.Collections.Generic.List[string]
function Add-TxRefusal([string]$why) { $refusals.Add($why); Write-Warning "refuse: $why" }

#--- 1. service and runner process -------------------------------------------------------------------------------
$svc = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
if ($svc) {
    Write-Output ("service  {0}: state {1}, start {2}, account {3}, path {4}" -f $svc.Name, $svc.State, $svc.StartMode, $svc.StartName, $svc.PathName)
    if ($svc.State -ne 'Stopped') { Add-TxRefusal "service $ServiceName is $($svc.State): stop and disable it first" }
    if ($svc.StartMode -ne 'Disabled') { Write-Warning "service $ServiceName start mode is $($svc.StartMode), expected Disabled" }
}
else { Write-Output "service  ${ServiceName}: not registered (nothing to delete)" }
$alive = @(Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" | Where-Object { "$($_.CommandLine)" -like '*tradingx_live_strategy_runner*' })
if ($alive.Count -gt 0) { Add-TxRefusal ("runner process alive: PID " + (($alive | ForEach-Object { $_.ProcessId }) -join ', ')) }

#--- 2. the EAs that replace it ------------------------------------------------------------------------------------
for ($i = 0; $i -lt $Magic.Count; $i++) {
    $f = Join-Path $TelemetryDir "tx_strategy_$($Magic[$i]).json"
    $item = Get-Item -LiteralPath $f -ErrorAction SilentlyContinue
    if (-not $item) { Add-TxRefusal "no telemetry for magic $($Magic[$i]) ($f): the EA replacement is not confirmed"; continue }
    $j = $null
    try { $j = Read-TxJson -Path $item.FullName } catch { }
    if (-not $j) { Add-TxRefusal "telemetry $f is unreadable"; continue }
    $age = ([datetime]::UtcNow - $item.LastWriteTimeUtc).TotalMinutes
    $positions = 0
    if ($j.positions) { $positions = @($j.positions).Count }
    Write-Output ("ea       magic {0}: {1} login {2} on {3}, {4}, {5} position(s), {6:N1} min old" -f $Magic[$i], $j.strategy_id, $j.login, $j.server, $j.run_mode, $positions, $age)
    if ($age -gt $FreshMinutes) { Add-TxRefusal ("telemetry for magic {0} is {1:N0} min old: the EA is not running" -f $Magic[$i], $age) }
    if ([long]$j.login -ne $AccountLogin[$i] -or "$($j.server)" -ne $Server) { Add-TxRefusal "magic $($Magic[$i]) reports login $($j.login) on '$($j.server)', expected $($AccountLogin[$i]) on '$Server'" }
    if ("$($j.run_mode)" -eq 'LIVE' -and $positions -gt 0) { Add-TxRefusal "the EA with magic $($Magic[$i]) is LIVE with $positions open position(s)" }
}

#--- 3. broker positions and orders with the runner's magics -----------------------------------------------------
$query = @'
import json, sys
def answer(d):
    print(json.dumps(d))
    sys.exit(0)
try:
    import MetaTrader5 as mt5
except Exception as e:
    answer({"ok": False, "error": "import MetaTrader5 failed: %s" % e})
path, magics = sys.argv[1], set(int(x) for x in sys.argv[2].split(","))
if not mt5.initialize(path=path, portable=True, timeout=60000):
    answer({"ok": False, "error": "initialize failed: %s" % (mt5.last_error(),)})
try:
    acc, pos, ords = mt5.account_info(), mt5.positions_get(), mt5.orders_get()
    if acc is None or pos is None or ords is None:
        answer({"ok": False, "error": "query failed: %s" % (mt5.last_error(),)})
    hits = [{"kind": "position", "ticket": int(p.ticket), "magic": int(p.magic), "symbol": p.symbol, "volume": float(p.volume)} for p in pos if int(p.magic) in magics]
    hits += [{"kind": "order", "ticket": int(o.ticket), "magic": int(o.magic), "symbol": o.symbol, "volume": float(o.volume_current)} for o in ords if int(o.magic) in magics]
    answer({"ok": True, "login": int(acc.login), "server": acc.server, "positions": len(pos), "orders": len(ords), "hits": hits})
finally:
    mt5.shutdown()
'@
function Invoke-TxBrokerQuery([string]$terminalExe) {
    $script = Join-Path ([System.IO.Path]::GetTempPath()) ("tx_flat_check_{0}.py" -f [guid]::NewGuid().ToString('N'))
    [System.IO.File]::WriteAllText($script, $query, (New-Object System.Text.UTF8Encoding($false)))
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $PythonExe
        $psi.Arguments = '-I "{0}" "{1}" "{2}"' -f $script, $terminalExe, ($Magic -join ',')
        $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
        $proc = [System.Diagnostics.Process]::Start($psi)
        $out = $proc.StandardOutput.ReadToEndAsync()
        $err = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($QueryTimeoutSeconds * 1000)) {
            try { $proc.Kill() } catch { }
            return [pscustomobject]@{ ok = $false; error = "no answer within $QueryTimeoutSeconds s" }
        }
        $line = @($out.Result -split "`r?`n" | Where-Object { $_.TrimStart().StartsWith('{') }) | Select-Object -Last 1
        if (-not $line) {
            $e = "$($err.Result)".Trim()
            if ($e.Length -gt 300) { $e = $e.Substring($e.Length - 300) }
            return [pscustomobject]@{ ok = $false; error = "python exit $($proc.ExitCode) without an answer: $e" }
        }
        return ($line | ConvertFrom-Json)
    }
    finally { [System.IO.File]::Delete($script) }
}
for ($i = 0; $i -lt $TerminalDir.Count; $i++) {
    $exe = Join-Path $TerminalDir[$i] 'terminal64.exe'
    if (-not (Test-Path -LiteralPath $exe)) { Add-TxRefusal "terminal not found: $exe"; continue }
    if (@(Get-TxTerminalProcess -TerminalDir $TerminalDir[$i]).Count -eq 0) {
        Add-TxRefusal "terminal $($TerminalDir[$i]) is not running: the position check only attaches to a running terminal"
        continue
    }
    if (-not (Test-Path -LiteralPath $PythonExe)) { Add-TxRefusal "python not found: $PythonExe (positions cannot be checked)"; continue }
    $r = Invoke-TxBrokerQuery $exe
    if (-not $r.ok) { Add-TxRefusal "position check failed on $($TerminalDir[$i]): $($r.error)"; continue }
    if ([long]$r.login -ne $AccountLogin[$i] -or "$($r.server)" -ne $Server) { Add-TxRefusal "$($TerminalDir[$i]) is logged in to $($r.login) on '$($r.server)', expected $($AccountLogin[$i]) on '$Server'"; continue }
    $hits = @()
    if ($r.hits) { $hits = @($r.hits) }
    Write-Output ("account  {0} on {1}: {2} position(s), {3} order(s) in total, {4} with magic {5}" -f $r.login, $r.server, $r.positions, $r.orders, $hits.Count, ($Magic -join '/'))
    foreach ($h in $hits) { Add-TxRefusal ("login {0}: {1} {2} magic {3} {4} {5} lots" -f $r.login, $h.kind, $h.ticket, $h.magic, $h.symbol, $h.volume) }
}

if ($refusals.Count -gt 0) {
    Write-Warning ("refused: {0} precondition(s) failed; nothing was changed." -f $refusals.Count)
    exit 2
}

#--- 4. plan and retire --------------------------------------------------------------------------------------------
$stamp = [datetime]::UtcNow.ToString('yyyyMMdd_HHmmss')
$archive = Join-Path $ArchiveRoot "python-runner-$stamp"
$hasDir = Test-Path -LiteralPath $RunnerDir -PathType Container
Write-Output 'plan:'
Write-Output "  create $archive (SYSTEM and Administrators only)"
if ($svc) { Write-Output "  export the service configuration to $archive\service-$ServiceName.reg and .txt" }
if ($hasDir) {
    $top = @(Get-ChildItem -LiteralPath $RunnerDir -Force | ForEach-Object { $_.Name })
    $count = @(Get-ChildItem -LiteralPath $RunnerDir -Recurse -File -Force).Count
    Write-Output ("  zip {0} ({1} file(s); top level: {2}) to {3}\Strategies.zip and record its SHA-256" -f $RunnerDir, $count, ($top -join ', '), $archive)
    Write-Output "  move $RunnerDir to $archive\Strategies"
}
else { Write-Output "  $RunnerDir does not exist: nothing to archive" }
if ($svc) { Write-Output "  sc.exe delete $ServiceName (the executable stays: QuantMonitorApi uses it)" }
if (-not $PSCmdlet.ShouldProcess("$ServiceName and $RunnerDir", "retire the Python runner (archive to $archive, delete the service registration)")) { exit 0 }

New-TxRestrictedDirectory -Path $archive
$zipHash = ''
if ($svc) {
    $regFile = Join-Path $archive "service-$ServiceName.reg"
    $regOut = & reg.exe export "HKLM\SYSTEM\CurrentControlSet\Services\$ServiceName" $regFile /y 2>&1
    if ($LASTEXITCODE -ne 0) { throw "reg export failed: $regOut" }
    $qc = @(& sc.exe qc $ServiceName 2>&1 | ForEach-Object { "$_" })
    [System.IO.File]::WriteAllLines((Join-Path $archive "service-$ServiceName.txt"),
        [string[]]($qc + @('', "PathName=$($svc.PathName)", "StartMode=$($svc.StartMode)", "StartName=$($svc.StartName)", "DisplayName=$($svc.DisplayName)")))
}
if ($hasDir) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = Join-Path $archive 'Strategies.zip'
    [System.IO.Compression.ZipFile]::CreateFromDirectory($RunnerDir, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $true)
    $files = @(Get-ChildItem -LiteralPath $RunnerDir -Recurse -File -Force).Count
    $za = [System.IO.Compression.ZipFile]::OpenRead($zip)
    try { $entries = @($za.Entries | Where-Object { $_.Name }).Count } finally { $za.Dispose() }
    if ($entries -ne $files) { throw "backup incomplete: $entries of $files file(s) in $zip; nothing moved or deleted" }
    $zipHash = Get-TxSha256 -Path $zip
    [System.IO.File]::WriteAllText((Join-Path $archive 'SHA256SUMS.txt'), "$zipHash  Strategies.zip`r`n")
    $moved = Join-Path $archive 'Strategies'
    Move-Item -LiteralPath $RunnerDir -Destination $moved
    & icacls.exe $moved /reset /T /C /Q | Out-Null   # take the archive's SYSTEM/Administrators-only ACL
    Write-Output "archived $files file(s): $zip (sha256 $zipHash) and $moved"
}
if ($svc) {
    $del = & sc.exe delete $ServiceName 2>&1
    if ($LASTEXITCODE -ne 0) { throw "sc.exe delete $ServiceName failed ($LASTEXITCODE): $del" }
    Write-Output "service registration $ServiceName deleted"
}
$record = [ordered]@{
    event = 'python-runner-retired'; service = $ServiceName; service_path = "$($svc.PathName)"; runner_dir = $RunnerDir
    archive = $archive; zip_sha256 = $zipHash; accounts = ($AccountLogin -join ','); magics = ($Magic -join ',')
}
Write-TxJsonFile -Path (Join-Path $archive 'retirement.json') -Object $record
Write-TxAudit -Record $record -Path $AuditLog
[void](Write-TxEvent -EntryType Information -EventId 4120 -Message "Trading X Python runner retired: service $ServiceName deleted, $RunnerDir archived to $archive (zip sha256 $zipHash).")
Write-Output "done: rollback steps in docs/operations/gold-s1-s2-ea.md; archive $archive"
exit 0
