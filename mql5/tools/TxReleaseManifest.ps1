# Retire obsolete catalog definitions before subsequent installs read the merged directory.
# The publisher passes the incoming package names, including accounts.json and the feed manifest.
function Move-TxObsoleteManifests([string]$DeployDir, [string[]]$Incoming, [string]$ArchiveDir) {
    if ('accounts.json' -notin $Incoming -or 'library.json' -notin $Incoming) { throw 'Incomplete deployment package.' }
    if (!(Test-Path -LiteralPath $DeployDir)) { return }
    foreach ($file in Get-ChildItem -LiteralPath $DeployDir -Filter '*.json' -File) {
        if ($file.Name -in $Incoming) { continue }
        $old = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($old.schema -ne 1 -or !$old.PSObject.Properties['instances']) { throw "Unknown deployment file: $($file.Name)" }
        if (!(Test-Path -LiteralPath $ArchiveDir)) { New-Item -ItemType Directory -Path $ArchiveDir -Force | Out-Null }
        Move-Item -LiteralPath $file.FullName -Destination (Join-Path $ArchiveDir $file.Name) -ErrorAction Stop
    }
}

# Sources managed by the library build are named TX_*_EA.mq5. Keep their source and binary together.
function Move-TxObsoleteExperts([string]$ExpertDir, [string[]]$Incoming, [string]$ArchiveDir) {
    if ('TX_MarketFeed_EA.mq5' -notin $Incoming) { throw 'Missing market data publisher in release.' }
    if (!(Test-Path -LiteralPath $ExpertDir)) { return }
    foreach ($file in Get-ChildItem -LiteralPath $ExpertDir -File -Filter 'TX_*_EA.mq5') {
        if ($file.Name -in $Incoming) { continue }
        if (!(Test-Path -LiteralPath $ArchiveDir)) { New-Item -ItemType Directory -Path $ArchiveDir -Force | Out-Null }
        foreach ($path in @($file.FullName, [IO.Path]::ChangeExtension($file.FullName, '.ex5'))) {
            if (Test-Path -LiteralPath $path -PathType Leaf) {
                Move-Item -LiteralPath $path -Destination (Join-Path $ArchiveDir ([IO.Path]::GetFileName($path))) -ErrorAction Stop
            }
        }
    }
}
