<#
  Safety helpers for the tools that manage the London EA terminals. Dot-source this file (it loads TxDesktop.ps1).

  - who may run a tool: SYSTEM, or an elevated administrator where that is enough
  - the broker identity (login, server) of an MT5 start config, never its password
  - ACL checks and SYSTEM/Administrators-only files for anything that holds or copies credentials
  - telemetry verdicts for the watchdog, JSON status files, the Windows event log and the audit trail
  - the deploy manifests (library, instance manifests, accounts.json) and their validation

  Event ids (Application log, source TradingX): 4100 terminal started, 4101 identity mismatch -> paused,
  4102 telemetry stale -> restart, 4103 watchdog error, 4110 LIVE install verified, 4111 SHADOW install verified,
  4112 install failed, 4120 Python runner retired.
#>
. (Join-Path $PSScriptRoot 'TxDesktop.ps1')
# loaded with -WhatIf off: auto-imported inside a -WhatIf run, CimCmdlets prints a "What if: Set Alias" line per alias
& { $WhatIfPreference = $false; Import-Module CimCmdlets -ErrorAction SilentlyContinue }

function Test-TxIsSystem {
    return ([System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value -eq 'S-1-5-18')
}

function Test-TxIsElevatedAdmin {
    $principal = New-Object System.Security.Principal.WindowsPrincipal([System.Security.Principal.WindowsIdentity]::GetCurrent())
    return $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Session-0 terminals belong to SYSTEM: their telemetry is in SYSTEM's Common\Files (read by the backend and the
# watchdog) and their charts live on session 0's WinSta0\Default. Run from another account, a tool would start a
# terminal in the wrong profile and session. -DryRun only warns, so a -WhatIf run can still show the plan.
function Assert-TxRunAs {
    param(
        [Parameter(Mandatory = $true)][ValidateSet('System', 'SystemOrAdmin')][string]$Require,
        [Parameter(Mandatory = $true)][string]$Tool,
        [switch]$DryRun
    )
    if ((Test-TxIsSystem) -or ($Require -eq 'SystemOrAdmin' -and (Test-TxIsElevatedAdmin))) { return }
    $need = if ($Require -eq 'System') { 'SYSTEM (its scheduled task or AWS SSM Run Command)' } else { 'SYSTEM or an elevated administrator' }
    $msg = "$Tool must run as $need; it runs as '$([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)'."
    if ($DryRun) { Write-Warning "$msg Dry run continues; a real run stops here."; return }
    throw $msg
}

# Login and server of an MT5 start config. The [Common] section also holds the password: it is read, never returned.
function Get-TxBrokerIdentity {
    param([Parameter(Mandatory = $true)][string]$ConfigPath)
    $login = 0L
    $server = ''
    foreach ($line in (Get-TxCommonSection -ConfigPath $ConfigPath)) {
        if ($line -match '^Login\s*=\s*(\d+)\s*$') { $login = [long]$Matches[1] }
        elseif ($line -match '^Server\s*=\s*(.+?)\s*$') { $server = $Matches[1] }
    }
    # "Server=1.2.3.4:443" is an address, not the name the terminal reports as ACCOUNT_SERVER
    $isAddress = ($server -match ':\d+$') -or ($server -match '^[\d\.]+$')
    return [pscustomobject]@{ Login = $login; Server = $server; ServerIsAddress = $isAddress }
}

# Principals other than SYSTEM and Administrators that the file's ACL lets read it (empty = properly restricted).
function Get-TxSecretAclProblem {
    param([Parameter(Mandatory = $true)][string]$Path)
    $problems = @()
    foreach ($rule in (Get-Acl -LiteralPath $Path).Access) {
        if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
        if (($rule.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0) { continue }
        $sid = "$($rule.IdentityReference)"
        try { $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { }
        if ($sid -in @('S-1-5-18', 'S-1-5-32-544')) { continue }
        $bits = [int]$rule.FileSystemRights
        # ReadData, GENERIC_ALL, or GENERIC_READ (the sign bit)
        if (($bits -band 1) -ne 0 -or ($bits -band 0x10000000) -ne 0 -or $bits -lt 0) { $problems += "$($rule.IdentityReference)" }
    }
    return $problems
}

# FullControl for SYSTEM and Administrators only (plus the caller when asked), inheritance from the parent cut.
function New-TxRestrictedSecurity {
    param([switch]$Directory, [switch]$IncludeCurrentUser)
    if ($Directory) { $sec = New-Object System.Security.AccessControl.DirectorySecurity }
    else { $sec = New-Object System.Security.AccessControl.FileSecurity }
    $sec.SetAccessRuleProtection($true, $false)
    $sids = @('S-1-5-18', 'S-1-5-32-544')
    if ($IncludeCurrentUser) { $sids += [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
    $inherit = [System.Security.AccessControl.InheritanceFlags]::None
    if ($Directory) { $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' }
    foreach ($s in ($sids | Select-Object -Unique)) {
        $id = New-Object System.Security.Principal.SecurityIdentifier($s)
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($id, [System.Security.AccessControl.FileSystemRights]::FullControl,
            $inherit, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow)
        $sec.AddAccessRule($rule)
    }
    return $sec
}

# Creates the file with the restricted ACL in place from the first byte (no window with an inherited ACL).
# -IncludeCurrentUser keeps the file readable for a terminal started by a non-SYSTEM caller (workstation use).
function Write-TxRestrictedText {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string[]]$Lines,
        [System.Text.Encoding]$Encoding = [System.Text.Encoding]::Unicode,
        [switch]$IncludeCurrentUser
    )
    if ([System.IO.File]::Exists($Path)) { [System.IO.File]::Delete($Path) }
    $sec = New-TxRestrictedSecurity -IncludeCurrentUser:$IncludeCurrentUser
    $fs = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::CreateNew, [System.Security.AccessControl.FileSystemRights]::Write,
        [System.IO.FileShare]::None, 4096, [System.IO.FileOptions]::None, $sec)
    $writer = New-Object System.IO.StreamWriter($fs, $Encoding)
    try { foreach ($l in $Lines) { $writer.WriteLine($l) } }
    finally { $writer.Dispose() }
}

function New-TxRestrictedDirectory {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not [System.IO.Directory]::Exists($Path)) { [System.IO.Directory]::CreateDirectory($Path, (New-TxRestrictedSecurity -Directory)) | Out-Null }
}

# SHA-256 in upper-case hex. Not Get-FileHash: under -WhatIf, Windows PowerShell 5.1's Get-FileHash returns nothing.
function Get-TxSha256 {
    param([Parameter(Mandatory = $true)][string]$Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $fs = [System.IO.File]::OpenRead($Path)
    try { return ([System.BitConverter]::ToString($sha.ComputeHash($fs)) -replace '-', '') }
    finally { $fs.Dispose(); $sha.Dispose() }
}

function Read-TxJson {
    param([Parameter(Mandatory = $true)][string]$Path)
    return ([System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json)
}

# UTF-8 without BOM, written through a temp file so readers never see half a file.
function Write-TxJsonFile {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)]$Object)
    $dir = Split-Path -Parent $Path
    if ($dir -and -not [System.IO.Directory]::Exists($dir)) { [System.IO.Directory]::CreateDirectory($dir) | Out-Null }
    $tmp = "$Path.tmp"
    [System.IO.File]::WriteAllText($tmp, ($Object | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
    # no backup file: PowerShell turns $null into "" for a string argument, which File.Replace rejects ("path is not
    # of a legal form") - NullString passes a real null
    if ([System.IO.File]::Exists($Path)) { [System.IO.File]::Replace($tmp, $Path, [System.Management.Automation.Language.NullString]::Value) }
    else { [System.IO.File]::Move($tmp, $Path) }
}

# Application log, source TradingX (created on first use; needs SYSTEM or an administrator). Returns $false on failure.
function Write-TxEvent {
    param(
        [ValidateSet('Information', 'Warning', 'Error')][string]$EntryType = 'Information',
        [int]$EventId = 4100,
        [Parameter(Mandatory = $true)][string]$Message
    )
    try {
        if (-not [System.Diagnostics.EventLog]::SourceExists('TradingX')) { [System.Diagnostics.EventLog]::CreateEventSource('TradingX', 'Application') }
        [System.Diagnostics.EventLog]::WriteEntry('TradingX', $Message, [System.Diagnostics.EventLogEntryType]$EntryType, $EventId)
        return $true
    }
    catch { return $false }
}

# One JSON line per record in %ProgramData%\TradingX\tx_account_audit.jsonl (folder: SYSTEM and Administrators only).
function Write-TxAudit {
    param([Parameter(Mandatory = $true)][System.Collections.IDictionary]$Record, [string]$Path = '')
    if (-not $Path) { $Path = Join-Path $env:ProgramData 'TradingX\tx_account_audit.jsonl' }
    New-TxRestrictedDirectory -Path (Split-Path -Parent $Path)
    $line = [ordered]@{
        utc     = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        run_as  = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        machine = $env:COMPUTERNAME
        pid     = $PID
    }
    foreach ($k in $Record.Keys) { $line[$k] = $Record[$k] }
    [System.IO.File]::AppendAllText($Path, (($line | ConvertTo-Json -Depth 4 -Compress) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
}

# Telemetry verdict for the watchdog. Only tx_strategy_<magic>.json of the given magics count. A file is alive
# evidence when its identity equals the expectation; it is mismatch evidence when it reports another magic,
# login, server or strategy (or LIVE under -ForbidLive) and was written since -EvidenceSinceUtc (the terminal's
# start), so a file left from an earlier run cannot pause a terminal. login 0 / empty server = not known yet.
function Get-TxTelemetryVerdict {
    param(
        [Parameter(Mandatory = $true)][string]$TelemetryDir,
        [Parameter(Mandatory = $true)][long[]]$Magics,
        [long]$ExpectedLogin = 0,
        [string]$ExpectedServer = '',
        [string]$ExpectedStrategyId = '',
        [switch]$ForbidLive,
        [switch]$RequireLive,
        [datetime]$EvidenceSinceUtc = [datetime]::MinValue
    )
    $newestOk = [datetime]::MinValue
    $mismatches = New-Object System.Collections.Generic.List[string]
    $files = 0; $unknown = 0; $reportsLive = $false
    foreach ($m in $Magics) {
        $item = Get-Item -LiteralPath (Join-Path $TelemetryDir "tx_strategy_$m.json") -ErrorAction SilentlyContinue
        if (-not $item) { continue }
        $files++
        $j = $null
        try { $j = Read-TxJson -Path $item.FullName } catch { }   # mid-rewrite or locked: next run
        if ($null -eq $j -or $null -eq $j.magic -or $null -eq $j.login) { $unknown++; continue }
        $fresh = ($item.LastWriteTimeUtc -ge $EvidenceSinceUtc)
        $login = 0L
        [void][long]::TryParse("$($j.login)", [ref]$login)
        $server = "$($j.server)".Trim()
        $runMode = "$($j.run_mode)"
        if ($fresh -and $runMode -eq 'LIVE') { $reportsLive = $true }
        $problems = @()
        if ([long]$j.magic -ne $m) { $problems += "magic $($j.magic)" }
        if ($ExpectedLogin -gt 0 -and $login -gt 0 -and $login -ne $ExpectedLogin) { $problems += "login $login" }
        if ($ExpectedServer -and $server -and $server -ne $ExpectedServer.Trim()) { $problems += "server '$server'" }
        if ($ExpectedStrategyId -and "$($j.strategy_id)" -cne $ExpectedStrategyId) { $problems += "strategy '$($j.strategy_id)'" }
        if ($RequireLive -and ($runMode -cne 'LIVE' -or $j.real_account_unlocked -ne $true -or $j.ea_algo_allowed -ne $true -or $j.terminal_algo_allowed -ne $true)) {
            $problems += 'broker execution flags do not match the LIVE binding'
        }
        if ($ForbidLive -and $runMode -eq 'LIVE') { $problems += 'run_mode LIVE on a SHADOW binding' }
        if ($problems.Count -gt 0) {
            if ($fresh) { $mismatches.Add(("tx_strategy_{0}.json reports {1}" -f $m, ($problems -join ', '))) }
            continue
        }
        if (($ExpectedLogin -gt 0 -and $login -le 0) -or ($ExpectedServer -and -not $server)) { $unknown++; continue }
        if ($item.LastWriteTimeUtc -gt $newestOk) { $newestOk = $item.LastWriteTimeUtc }
    }
    $age = [double]::PositiveInfinity
    if ($newestOk -gt [datetime]::MinValue) { $age = ([datetime]::UtcNow - $newestOk).TotalMinutes }
    return [pscustomobject]@{
        Files = $files; Unknown = $unknown; NewestOkUtc = $newestOk; AgeMinutes = $age
        Mismatches = $mismatches.ToArray(); ReportsLive = $reportsLive
    }
}

# Validate publisher identity via the specification and liveness via both timer-written files.
function Get-TxFeedVerdict([string]$TelemetryDir, [long]$Login, [string]$Server, [datetime]$StartedUtc) {
    $issues = @()
    $age = [double]::PositiveInfinity
    $spec = Get-Item -LiteralPath (Join-Path $TelemetryDir 'tx_market_symbols.json') -ErrorAction SilentlyContinue
    $quote = Get-Item -LiteralPath (Join-Path $TelemetryDir 'tradingx_live_quotes.json') -ErrorAction SilentlyContinue
    if ($spec -and $quote -and $spec.LastWriteTimeUtc -ge $StartedUtc -and $quote.LastWriteTimeUtc -ge $StartedUtc) {
        $identity = $null
        try { $identity = Read-TxJson $spec.FullName } catch {}
        if ($identity -and [long]$identity.login -gt 0 -and $identity.server) {
            if ([long]$identity.login -ne $Login -or ($Server -and $identity.server -ine $Server)) { $issues += 'Feed account or broker server disagrees with the binding.' }
            elseif (@($identity.symbols).Count -gt 0) {
                $age = ([datetime]::UtcNow - @($spec.LastWriteTimeUtc,$quote.LastWriteTimeUtc | Sort-Object)[0]).TotalMinutes
            }
        }
    }
    return [pscustomobject]@{ Mismatches=$issues; AgeMinutes=$age; ReportsLive=$false; Files=@($spec,$quote|Where-Object {$_}).Count }
}

#--- deploy manifests ---------------------------------------------------------------------------------------------

function Get-TxJsonPropertyNames($Node) {
    if ($null -eq $Node) { return }
    if ($Node -is [System.Management.Automation.PSCustomObject]) {
        foreach ($p in $Node.PSObject.Properties) { $p.Name; Get-TxJsonPropertyNames $p.Value }
    }
    elseif ($Node -is [System.Array]) { foreach ($x in $Node) { Get-TxJsonPropertyNames $x } }
}

function Get-TxProp($Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $p = $Object.PSObject.Properties[$Name]
    if ($p) { return $p.Value }
    return $null
}

function ConvertTo-TxInputTable($Inputs) {
    $h = @{}
    if ($Inputs) { foreach ($p in $Inputs.PSObject.Properties) { $h[$p.Name] = $p.Value } }
    return $h
}

function Read-TxSourceDefine([string]$Path, [string]$Name) {
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $enc = [System.Text.Encoding]::UTF8
    if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) { $enc = [System.Text.Encoding]::Unicode }
    $text = $enc.GetString($bytes)
    if ($text -match ('(?m)^\s*#define\s+' + [regex]::Escape($Name) + '\s+"?([^"\s]+)"?')) { return $Matches[1] }
    return $null
}

<#
  Validates every *.json of a deploy folder:
    instance manifests (library.json, forward-candidates.json, gold-strategies.json ...): schema 1, EA name, symbol,
      timeframe, magic; magics unique across all manifests (they name the shared tx_strategy_<magic>.json files);
      no manifest unlocks live trading (InpAllowLiveTrading=true or InpRunMode=2: only the installer sets those);
    accounts.json (the dedicated-account bindings): one binding per login and per terminal, unique task and
      profile names, the EA found exactly once in its instance manifest with a magic, matching login, group listed
      in test_groups (else LIVE is impossible: warning);
    everywhere: no property that looks like a credential.
  With -ExpertsDir, an EA source that exists must carry the manifest id as TX_STRATEGY_ID (error for bound EAs,
  warning for library instances, whose id is informational).
#>
function Test-TxDeployManifests {
    param(
        [Parameter(Mandatory = $true)][string]$DeployDir,
        [string]$ExpertsDir = '',
        [string]$AccountsFile = 'accounts.json'
    )
    $errors = New-Object System.Collections.Generic.List[string]
    $warnings = New-Object System.Collections.Generic.List[string]
    $timeframes = @('M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1')
    $secretKey = '(?i)(pass(word)?|secret|token|api[_-]?key|credential)'
    $manifests = @{}
    $magicOwner = @{}
    $sourceIds = @{}
    $accounts = $null
    $bindings = New-Object System.Collections.Generic.List[object]
    $testGroups = @()

    if (-not (Test-Path -LiteralPath $DeployDir -PathType Container)) { $errors.Add("deploy folder not found: $DeployDir") }
    else {
        foreach ($f in (Get-ChildItem -LiteralPath $DeployDir -Filter '*.json' -File | Sort-Object Name)) {
            $doc = $null
            try { $doc = Read-TxJson -Path $f.FullName } catch { $errors.Add("$($f.Name): not valid JSON ($($_.Exception.Message))"); continue }
            foreach ($k in @(Get-TxJsonPropertyNames $doc)) {
                if ($k -match $secretKey) { $errors.Add("$($f.Name): property '$k' looks like a credential; manifests never hold secrets") }
            }
            if ($f.Name -ieq $AccountsFile) { $accounts = $doc; continue }
            if ($null -eq (Get-TxProp $doc 'instances')) { $warnings.Add("$($f.Name): no 'instances', not an instance manifest"); continue }
            $manifests[$f.Name] = $doc
            if ((Get-TxProp $doc 'schema') -ne 1) { $errors.Add("$($f.Name): schema must be 1") }
            $defaults = ConvertTo-TxInputTable (Get-TxProp (Get-TxProp $doc 'defaults') 'inputs')
            $scopes = @(@{ where = "$($f.Name) defaults"; inputs = $defaults })
            $n = 0
            foreach ($i in @($doc.instances)) {
                $n++
                $ea = "$(Get-TxProp $i 'ea')"
                $where = "$($f.Name) instance $n ($ea)"
                $utility = [bool](Get-TxProp $i 'utility')
                if ($ea -notmatch '^[A-Za-z0-9_]+$') { $errors.Add("${where}: 'ea' must be an EA file name without extension") }
                if (-not "$(Get-TxProp $i 'symbol')") { $errors.Add("${where}: 'symbol' is missing") }
                if ("$(Get-TxProp $i 'tf')" -notin $timeframes) { $errors.Add("${where}: unsupported timeframe '$(Get-TxProp $i 'tf')'") }
                $magic = Get-TxProp $i 'magic'
                if ($utility) {
                    if ($magic) { $warnings.Add("${where}: utility instances carry no magic") }
                }
                else {
                    $mv = 0L
                    if (-not [long]::TryParse("$magic", [ref]$mv) -or $mv -le 0) { $errors.Add("${where}: 'magic' must be a positive integer") }
                    elseif ($magicOwner.ContainsKey($mv)) { $errors.Add("${where}: magic $mv is already used by $($magicOwner[$mv]); every instance needs its own magic") }
                    else { $magicOwner[$mv] = $where }
                    $id = "$(Get-TxProp $i 'id')"
                    if (-not $id) { $warnings.Add("${where}: no 'id' (TX_STRATEGY_ID): telemetry identity cannot be cross-checked") }
                    elseif ($ExpertsDir) {
                        $src = Join-Path $ExpertsDir "$ea.mq5"
                        if (Test-Path -LiteralPath $src) {
                            if (-not $sourceIds.ContainsKey($ea)) { $sourceIds[$ea] = Read-TxSourceDefine -Path $src -Name 'TX_STRATEGY_ID' }
                            if ($sourceIds[$ea] -and $sourceIds[$ea] -cne $id) {
                                $i | Add-Member -NotePropertyName '__idMismatch' -NotePropertyValue "${where}: id '$id' differs from TX_STRATEGY_ID '$($sourceIds[$ea])' in $ea.mq5" -Force
                            }
                        }
                        else { $i | Add-Member -NotePropertyName '__noSource' -NotePropertyValue $true -Force }
                    }
                }
                $scopes += @{ where = $where; inputs = (ConvertTo-TxInputTable (Get-TxProp $i 'inputs')) }
            }
            foreach ($s in $scopes) {
                if ($s.inputs.ContainsKey('InpAllowLiveTrading') -and $s.inputs['InpAllowLiveTrading'] -eq $true) { $errors.Add("$($s.where): sets InpAllowLiveTrading=true; only the installer's explicit human switches may unlock live trading") }
                if ($s.inputs.ContainsKey('InpRunMode') -and "$($s.inputs['InpRunMode'])" -eq '2') { $errors.Add("$($s.where): sets InpRunMode=2 (LIVE); only the installer's explicit human switches may do that") }
                foreach ($k in @('InpAllowedAccount', 'InpMagicNumber')) {
                    if ($s.inputs.ContainsKey($k)) { $warnings.Add("$($s.where): sets $k, which the tools set themselves") }
                }
            }
        }
    }

    if ($null -ne $accounts) {
        $af = $AccountsFile
        if ((Get-TxProp $accounts 'schema') -ne 1) { $errors.Add("${af}: schema must be 1") }
        $testGroups = @(Get-TxProp $accounts 'test_groups' | Where-Object { $_ })
        if ($testGroups.Count -eq 0) { $errors.Add("${af}: 'test_groups' must list the MT5 groups that use test money") }
        foreach ($g in $testGroups) { if ("$g" -notmatch '(?i)(^|\\)test(\\|$)') { $warnings.Add("${af}: test group '$g' has no 'Test' path segment; check it really is a test group") } }
        $seen = @{ login = @{}; terminal = @{}; task = @{} }
        $n = 0
        foreach ($a in @(Get-TxProp $accounts 'accounts')) {
            $n++
            $login = 0L
            [void][long]::TryParse("$(Get-TxProp $a 'login')", [ref]$login)
            $where = "$af account $n (login $login)"
            $ok = $true
            foreach ($field in @('server', 'group', 'instances', 'ea', 'terminal', 'profile', 'task')) {
                if (-not "$(Get-TxProp $a $field)") { $errors.Add("${where}: '$field' is missing"); $ok = $false }
            }
            if ($login -le 0) { $errors.Add("${where}: 'login' must be a positive integer"); $ok = $false }
            if (-not $ok) { continue }
            foreach ($pathField in @('terminal', 'config', 'binary')) {
                $pv = "$(Get-TxProp $a $pathField)"
                if ($pv -and $pv -notmatch '^[A-Za-z]:\\') { $errors.Add("${where}: '$pathField' must be an absolute Windows path on the server") }
            }
            if ("$(Get-TxProp $a 'binary')" -and "$(Get-TxProp $a 'binary')" -notmatch '\.ex5$') { $errors.Add("${where}: 'binary' must name an .ex5 file") }
            foreach ($nameField in @('profile', 'task', 'expert_folder')) {
                $nv = "$(Get-TxProp $a $nameField)"
                if ($nv -and $nv -notmatch '^[A-Za-z0-9_\-]+$') { $errors.Add("${where}: '$nameField' may only hold letters, digits, '_' and '-'") }
            }
            $keys = @{ login = "$login"; terminal = "$(Get-TxProp $a 'terminal')".TrimEnd('\').ToLowerInvariant(); task = "$(Get-TxProp $a 'task')".ToLowerInvariant() }
            foreach ($k in @('login', 'terminal', 'task')) {
                if ($seen[$k].ContainsKey($keys[$k])) { $errors.Add("${where}: $k '$($keys[$k])' is already bound by $($seen[$k][$keys[$k]]); one account, one terminal, one EA") }
                else { $seen[$k][$keys[$k]] = $where }
            }
            $group = "$(Get-TxProp $a 'group')"
            if (@($testGroups | Where-Object { "$_" -eq $group }).Count -eq 0) { $warnings.Add("${where}: group '$group' is not in test_groups; the installer will refuse LIVE") }
            $instFile = "$(Get-TxProp $a 'instances')"
            if (-not $manifests.ContainsKey($instFile)) { $errors.Add("${where}: instance manifest '$instFile' not found in $DeployDir"); continue }
            $ea = "$(Get-TxProp $a 'ea')"
            $hits = @($manifests[$instFile].instances | Where-Object { "$(Get-TxProp $_ 'ea')" -ceq $ea })
            if ($hits.Count -ne 1) { $errors.Add("${where}: '$ea' must appear exactly once in $instFile (found $($hits.Count))"); continue }
            $inst = $hits[0]
            if ([bool](Get-TxProp $inst 'utility')) { $errors.Add("${where}: '$ea' is a utility instance; bind a strategy"); continue }
            $instLogin = Get-TxProp $inst 'login'
            if ($null -ne $instLogin -and [long]$instLogin -ne $login) { $errors.Add("${where}: $instFile binds '$ea' to login $instLogin") }
            $mismatch = Get-TxProp $inst '__idMismatch'
            if ($mismatch) { $errors.Add($mismatch); $inst.PSObject.Properties.Remove('__idMismatch') }
            if (Get-TxProp $inst '__noSource') { $warnings.Add("${where}: source $ea.mq5 not found; TX_STRATEGY_ID not cross-checked"); $inst.PSObject.Properties.Remove('__noSource') }
            $inputs = ConvertTo-TxInputTable (Get-TxProp (Get-TxProp $manifests[$instFile] 'defaults') 'inputs')
            $own = ConvertTo-TxInputTable (Get-TxProp $inst 'inputs')
            foreach ($k in $own.Keys) { $inputs[$k] = $own[$k] }
            $folder = "$(Get-TxProp $a 'expert_folder')"
            if (-not $folder) { $folder = 'TradingX-Approved' }
            $inputHash = "$(Get-TxProp $a 'tester_inputs_sha256')"
            $ownerId = "$(Get-TxProp $a 'owner_binding_id')"
            if ($ownerId -and ($ownerId -cnotmatch '^[A-F0-9]{64}$' -or !$inputHash -or
                $login -notin @(988812497,988812498,988812499) -or $group -cne 'GR\Test\STP_TEST' -or
                "$(Get-TxProp $a 'server')" -cne 'GoldenRiverHolding-Trade')) {
                $errors.Add("$where invalid owner trading binding")
            }
            foreach ($reserved in 'InpEnableOwnerOpen','InpEnableOwnerClose','InpOwnerBindingId') {
                if ($inputs.ContainsKey($reserved)) { $errors.Add("$where owner access must be set by the dedicated installer") }
            }
            if ($inputHash -and $inputHash -notmatch '^[a-fA-F0-9]{64}$') { $errors.Add("${where}: malformed tester_inputs_sha256") }
            $bindings.Add([pscustomobject]@{
                    Login = $login; Server = "$(Get-TxProp $a 'server')"; Group = $group
                    InstancesFile = $instFile; Ea = $ea; Id = "$(Get-TxProp $inst 'id')"
                    Symbol = "$(Get-TxProp $inst 'symbol')"; Tf = "$(Get-TxProp $inst 'tf')"; Magic = [long](Get-TxProp $inst 'magic')
                    Inputs = $inputs; SymbolSuffix = "$(Get-TxProp $a 'symbol_suffix')"
                    TesterInputsHash = $inputHash; OwnerBindingId = $ownerId
                    Terminal = "$(Get-TxProp $a 'terminal')".TrimEnd('\'); Config = "$(Get-TxProp $a 'config')"; Binary = "$(Get-TxProp $a 'binary')"
                    Profile = "$(Get-TxProp $a 'profile')"; Task = "$(Get-TxProp $a 'task')"; ExpertFolder = $folder
                })
        }
        if ($n -eq 0) { $errors.Add("${af}: 'accounts' is empty") }
    }
    # library instances whose id differs from the source: informational only
    foreach ($doc in $manifests.Values) {
        foreach ($i in @($doc.instances)) {
            $mm = Get-TxProp $i '__idMismatch'
            if ($mm) { $warnings.Add($mm); $i.PSObject.Properties.Remove('__idMismatch') }
            if (Get-TxProp $i '__noSource') { $i.PSObject.Properties.Remove('__noSource') }
        }
    }
    return [pscustomobject]@{
        Errors = $errors.ToArray(); Warnings = $warnings.ToArray(); Bindings = $bindings.ToArray()
        TestGroups = $testGroups; Manifests = @($manifests.Keys | Sort-Object); Magics = @($magicOwner.Keys | Sort-Object)
    }
}
