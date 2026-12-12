# Offline contract: a known native tester hash, plus negative controls. No MT5 or broker access.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. "$root\tools\TxSafety.ps1"
. "$root\tools\TxApprovedBuild.ps1"
$check = Test-TxDeployManifests -DeployDir "$root\deploy" -ExpertsDir "$root\Experts\TradingX"
if ($check.Errors.Count -or $check.Warnings.Count -or !$check.Bindings.Count) { throw 'Invalid manifest.' }
$sample = Join-Path $PSScriptRoot 'Test-TxApprovedBuild.ps1'
$sampleHash = Get-TxSha256 $sample
function Expect-Rejected([scriptblock]$Case) {
    try { & $Case } catch { return }
    throw 'Unsafe change was accepted.'
}
foreach ($b in $check.Bindings) {
    if ($b.TesterInputsHash -notmatch '^[A-F0-9]{64}$' -or $b.Binary -notmatch '\\approved\\[A-F0-9]{64}\\') {
        throw "Unpinned production binding $($b.Login)"
    }
    $b.Binary = $sample
    $hash = $b.TesterInputsHash
    Assert-TxApprovedBuild $b $sampleHash $hash
    Expect-Rejected { Assert-TxApprovedBuild $b ('0' * 64) $hash }
    Expect-Rejected { Assert-TxApprovedBuild $b $sampleHash ('0' * 64) }
    $b.Magic++
    Expect-Rejected { Assert-TxApprovedBuild $b $sampleHash $hash }
    $b.Magic--
    foreach ($key in 'InpRiskPct','InpRunMode','InpAllowedServer','InpAllowedAccount','InpMagicNumber','InpAllowLiveTrading') {
        $before = $b.Inputs.Clone()
        $b.Inputs[$key] = 2
        Expect-Rejected { Assert-TxApprovedBuild $b $sampleHash $hash }
        $b.Inputs = $before
    }
    Assert-TxApprovedBuild $b $sampleHash $hash
}
"Verified native tester input pins for $($check.Bindings.Count) broker accounts."
