# Match the native tester input block. Account / server locks are added only by the installer.
function Assert-TxApprovedBuild {
    param(
        [Parameter(Mandatory)]$Binding,
        [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedHash,
        [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedInputsHash
    )
    if ((Get-TxSha256 -Path $Binding.Binary) -ne $ExpectedHash) { throw 'Approved EX5 differs from the tested binary.' }
    $inputs = $Binding.Inputs.Clone()
    foreach ($key in 'InpMagicNumber','InpRunMode','InpAllowLiveTrading','InpAllowedAccount','InpAllowedServer') {
        if ($inputs.ContainsKey($key)) { throw "Reserved input in approved binding: $key" }
    }
    $inputs['InpMagicNumber'] = $Binding.Magic
    $inputs['InpRunMode'] = 2
    $inputs['InpAllocatedCapital'] = [double]$inputs['InpAllocatedCapital']
    if ($inputs['InpAllocatedCapital'] -ne 10000) { throw 'Unexpected initial T-group capital.' }
    $lines = foreach ($k in ($inputs.Keys | Sort-Object)) {
        $v = $inputs[$k]
        if ($v -is [bool]) { $v = $v.ToString().ToLowerInvariant() }
        "$k=$v"
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($lines -join [char]10))
        $actual = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','')
    } finally { $sha.Dispose() }
    if ($actual -ne $ExpectedInputsHash) { throw 'Effective parameters differ from native tester InputsSha256.' }
}
