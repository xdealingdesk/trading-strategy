# Resolve deployed and research instances through the same catalog in the tester and publisher.
function Get-TxBacktestInstances {
    param([string]$Manifest, [string]$DeployDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy'))
    $files = if ($Manifest) { Get-Item -LiteralPath $Manifest -ErrorAction Stop }
             else { Get-ChildItem -LiteralPath $DeployDir -File -Filter '*.json' | Where-Object Name -ne 'accounts.json' | Sort-Object Name }
    $seen = @{}
    foreach ($file in $files) {
        $doc = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($doc.schema -ne 1 -or -not $doc.PSObject.Properties['instances']) { throw "Invalid strategy manifest: $file" }
        foreach ($item in $doc.instances) {
            if ($item.utility) { continue }
            if (-not $item.magic -or -not $item.ea -or -not $item.id -or -not $item.symbol -or -not $item.tf) { throw "Incomplete strategy in $file" }
            if ($seen.ContainsKey([long]$item.magic)) { throw "Duplicate strategy magic $($item.magic) in $file" }
            $seen[[long]$item.magic] = $true
            $inputs = @{}
            foreach ($layer in @($doc.defaults.inputs, $item.inputs)) {
                if ($layer) { foreach ($p in $layer.PSObject.Properties) { $inputs[$p.Name] = $p.Value } }
            }
            [pscustomobject]@{ ea=$item.ea; id=$item.id; magic=[long]$item.magic; symbol=$item.symbol; tf=$item.tf; inputs=$inputs }
        }
    }
}
