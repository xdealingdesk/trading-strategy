<#
.SYNOPSIS
  Push the Trading X strategy library (EA sources, framework, tools, manifest) to the EA host server
  through AWS Systems Manager, then optionally compile it there.

.DESCRIPTION
  No file share or open port is needed: the package is zipped, sent in chunks with SSM Run Command and
  unpacked to <RemoteRoot>\mql5, mirroring this repository's mql5 folder, so every tool works the same
  on the server. Requires the AWS CLI with a valid session (aws login) and SSM access to the instance.

.EXAMPLE
  .\Publish-TxLibrary.ps1 -InstanceId i-0123456789abcdef0 -Region eu-west-2 -Build -TerminalDir C:\MT5-Quant\S2-XHS
#>
[CmdletBinding()]
param(
    [string]$InstanceId = $env:TX_AWS_INSTANCE,
    [string]$Region = $(if ($env:TX_AWS_REGION) { $env:TX_AWS_REGION } else { 'eu-west-2' }),
    [string]$RemoteRoot = 'C:\MT5-Quant\TradingX',
    [switch]$Build,
    [string]$TerminalDir = 'C:\MT5-Quant\S2-XHS',
    [int]$ChunkChars = 20000
)

$ErrorActionPreference = 'Stop'
if (-not $InstanceId) { throw 'Pass -InstanceId or set TX_AWS_INSTANCE.' }
$mql5 = Split-Path -Parent $PSScriptRoot

function Invoke-TxSsm([string]$script, [int]$timeoutSeconds = 300) {
    $payload = @{ commands = @($script) } | ConvertTo-Json -Compress
    $tmp = Join-Path $env:TEMP ("txssm_" + [guid]::NewGuid().ToString('N') + '.json')
    [System.IO.File]::WriteAllText($tmp, $payload, (New-Object System.Text.UTF8Encoding($false)))
    try {
        $cmdId = aws ssm send-command --region $Region --instance-ids $InstanceId --document-name AWS-RunPowerShellScript --parameters "file://$tmp" --query Command.CommandId --output text
        if (-not $cmdId) { throw 'send-command returned no command id' }
        $deadline = (Get-Date).AddSeconds($timeoutSeconds)
        $status = 'Pending'
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 1500
            $status = aws ssm get-command-invocation --region $Region --command-id $cmdId --instance-id $InstanceId --query Status --output text 2>$null
            if ($status -in 'Success', 'Failed', 'Cancelled', 'TimedOut') { break }
        }
        $inv = aws ssm get-command-invocation --region $Region --command-id $cmdId --instance-id $InstanceId --output json | ConvertFrom-Json
        if ($inv.Status -ne 'Success') { throw "remote step failed ($($inv.Status)): $($inv.StandardErrorContent) $($inv.StandardOutputContent)" }
        return $inv.StandardOutputContent
    }
    finally { Remove-Item -Force $tmp -ErrorAction SilentlyContinue }
}

# --- package -------------------------------------------------------------------------------------
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$files = @()
$files += Get-ChildItem (Join-Path $mql5 'Experts\TradingX') -Filter *.mq5
$files += Get-ChildItem (Join-Path $mql5 'Include\TradingX') -Filter *.mqh
$files += Get-ChildItem (Join-Path $mql5 'tools') -Filter *.ps1
$files += Get-ChildItem (Join-Path $mql5 'deploy') -Filter *.json -ErrorAction SilentlyContinue
$zipPath = Join-Path $env:TEMP ("txlib_" + [guid]::NewGuid().ToString('N') + '.zip')
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')
try {
    foreach ($f in $files) {
        $rel = 'mql5/' + $f.FullName.Substring($mql5.Length + 1).Replace('\', '/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $rel, 'Optimal') | Out-Null
    }
}
finally { $zip.Dispose() }
$bytes = [System.IO.File]::ReadAllBytes($zipPath)
$hash = (Get-FileHash $zipPath -Algorithm SHA256).Hash
Remove-Item $zipPath -Force
$b64 = [Convert]::ToBase64String($bytes)
$chunks = [math]::Ceiling($b64.Length / $ChunkChars)
Write-Host ("package: {0} files, {1:N0} bytes, {2} chunk(s), sha256 {3}" -f $files.Count, $bytes.Length, $chunks, $hash.Substring(0, 12))

# --- upload --------------------------------------------------------------------------------------
$remoteB64 = "$RemoteRoot\upload\pkg.b64"
for ($i = 0; $i -lt $chunks; $i++) {
    $part = $b64.Substring($i * $ChunkChars, [math]::Min($ChunkChars, $b64.Length - $i * $ChunkChars))
    $mode = if ($i -eq 0) { 'Create' } else { 'Append' }
    $script = @"
`$ErrorActionPreference='Stop'
New-Item -ItemType Directory -Force -Path '$RemoteRoot\upload' | Out-Null
`$fs = [System.IO.File]::Open('$remoteB64', '$mode', 'Write')
`$b = [System.Text.Encoding]::ASCII.GetBytes('$part'); `$fs.Write(`$b, 0, `$b.Length); `$fs.Close()
'chunk $($i + 1)/$chunks ok'
"@
    Write-Host (Invoke-TxSsm $script).Trim()
}

$buildStep = ''
if ($Build) {
    $buildStep = "& '$RemoteRoot\mql5\tools\Build-TxLibrary.ps1' -TerminalDir '$TerminalDir' | Out-String -Width 200"
}
$script = @"
`$ErrorActionPreference='Stop'
`$zip = '$RemoteRoot\upload\pkg.zip'
[System.IO.File]::WriteAllBytes(`$zip, [Convert]::FromBase64String([System.IO.File]::ReadAllText('$remoteB64')))
`$h = (Get-FileHash `$zip -Algorithm SHA256).Hash
if (`$h -ne '$hash') { throw "package hash mismatch: `$h" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
`$a = [System.IO.Compression.ZipFile]::OpenRead(`$zip)
try {
  `$names = @(`$a.Entries | Where-Object { `$_.FullName -match '^mql5/deploy/[^/]+\.json$' } | ForEach-Object Name)
  if ('accounts.json' -notin `$names -or 'library.json' -notin `$names) { throw 'Incomplete deployment catalog.' }
  foreach (`$e in `$a.Entries) {
    `$dest = Join-Path '$RemoteRoot' (`$e.FullName -replace '/', '\')
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent `$dest) | Out-Null
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile(`$e, `$dest, `$true)
    # zip entries keep the workstation's local time; in another time zone that lands in the future and breaks
    # the "EX5 newer than before" check of Build-TxLibrary.ps1
    [System.IO.File]::SetLastWriteTimeUtc(`$dest, [datetime]::UtcNow)
  }
  . '$RemoteRoot\mql5\tools\TxReleaseManifest.ps1'
  `$archive = Join-Path '$RemoteRoot\archive' ([guid]::NewGuid().ToString('N'))
  Move-TxObsoleteManifests '$RemoteRoot\mql5\deploy' `$names (Join-Path `$archive 'deploy')
  `$eaNames = @(`$a.Entries | Where-Object { `$_.FullName -match '^mql5/Experts/TradingX/[^/]+\.mq5$' } | ForEach-Object Name)
  Move-TxObsoleteExperts '$RemoteRoot\mql5\Experts\TradingX' `$eaNames (Join-Path `$archive 'experts')
  "unpacked `$(`$a.Entries.Count) files to $RemoteRoot\mql5 (sha256 ok)"
} finally { `$a.Dispose() }
Remove-Item '$RemoteRoot\upload' -Recurse -Force
$buildStep
"@
Write-Host (Invoke-TxSsm $script 600).Trim()
