# TxCore 1.4.x persists one ledger per magic and loads its locks only in the same mode.
function Get-TxInstalledMode($Marker, $Heartbeat, [string[]]$StateLines, [bool]$HasInstall) {
    $modes = @()
    if ($null -ne $Marker) { $modes += [string]$Marker.mode }
    if ($null -ne $Heartbeat) { $modes += [string]$Heartbeat.run_mode }
    if ($StateLines.Count -gt 0) {
        $modeLine = @($StateLines -clike 'mode=*')
        if ($modeLine.Count -ne 1) { throw 'Saved state has no unique run mode.' }
        $modes += $modeLine[0].Substring(5)
    }
    if ($modes.Count -eq 0) {
        if ($HasInstall) { throw 'Existing installation has no verifiable run mode.' }
        return
    }
    if (@($modes | Where-Object { $_ -cnotin @('LIVE', 'SHADOW') }).Count -or
        @($modes | Select-Object -Unique).Count -ne 1) { throw 'Binding, heartbeat or saved state has a conflicting run mode.' }
    return $modes[0]
}

function Assert-TxSwitchLedger($Binding, $Marker, $Heartbeat, [string[]]$StateLines,
                               [string]$SourceMode, [datetime]$WrittenUtc, [datetime]$NowUtc) {
    $symbol = $Binding.Symbol + $Binding.SymbolSuffix
    if ($Marker.verified -isnot [bool] -or -not $Marker.verified -or
        [string]$Marker.mode -cne $SourceMode -or [long]$Marker.login -ne $Binding.Login -or
        [long]$Marker.magic -ne $Binding.Magic -or [string]$Marker.server -ine $Binding.Server -or
        [string]$Marker.strategy_id -cne $Binding.Id -or [string]$Marker.ea -cne $Binding.Ea -or
        [string]$Marker.symbol -cne $symbol -or [string]$Marker.timeframe -cne $Binding.Tf -or
        [string]$Marker.profile -cne $Binding.Profile) { throw 'Verified source binding does not match the account, strategy or profile.' }
    if ([long]$Heartbeat.login -ne $Binding.Login -or [long]$Heartbeat.magic -ne $Binding.Magic -or
        [string]$Heartbeat.server -ine $Binding.Server -or [string]$Heartbeat.strategy_id -cne $Binding.Id -or
        [string]$Heartbeat.symbol -cne $symbol -or [string]$Heartbeat.timeframe -cne $Binding.Tf -or
        [string]$Heartbeat.run_mode -cne $SourceMode) { throw 'Missing or mismatched source heartbeat identity.' }
    $updated = $Heartbeat.updated_utc
    if ($updated -is [datetime]) { $emitted = $updated.ToUniversalTime() }
    else {
        $emitted = [datetime]::ParseExact([string]$updated, 'yyyy-MM-ddTHH:mm:ssZ',
            [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal).ToUniversalTime()
    }
    foreach ($when in @($emitted, $WrittenUtc)) {
        $age = ($NowUtc - $when).TotalSeconds
        if ($age -lt -5 -or $age -gt 120) { throw 'Source heartbeat is stale or in the future.' }
    }
    foreach ($name in @('halted', 'day_blocked')) {
        if ($Heartbeat.$name -isnot [bool] -or $Heartbeat.$name) { throw "Source heartbeat risk lock is active or unknown: $name." }
    }
    if ($Heartbeat.positions -isnot [array] -or $Heartbeat.positions.Length -ne 0) {
        throw 'Source heartbeat position ledger is non-flat or unknown.'
    }
    foreach ($field in @('layers', 'lots')) {
        $value = $Heartbeat.position.$field
        if ($value -isnot [ValueType] -or $value -is [bool] -or [double]$value -ne 0) { throw "Invalid or nonzero source position $field." }
    }
    if ($StateLines.Count -gt 0) {
        foreach ($pair in @("mode=$SourceMode", 'halted=0', 'day_blocked=0')) {
            $key = $pair.Split('=')[0]
            $lines = @($StateLines -clike "$key=*")
            if ($lines.Count -ne 1 -or $lines[0] -cne $pair) { throw "Saved state conflicts with mode switch: $key." }
        }
        if (@($StateLines -clike 'pos=*').Count) { throw 'Saved SHADOW positions must be reconciled before a mode switch.' }
    }
}
