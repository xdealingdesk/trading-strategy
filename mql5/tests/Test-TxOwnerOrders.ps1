#Requires -Version 7.0
# Windows / MSVC, offline. No MT5 login, terminal launch, local inbox or broker.
# Exercise the actual MQL handlers against in-memory stand-ins for MT5 and TxCore.
# This complements, and cannot replace, compiling the EA and running Strategy Tester.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (!(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $locator = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    $vs = & $locator -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (!$vs) { throw 'Install Visual Studio Desktop development with C++.' }
    Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
    Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
}

$root = Split-Path $PSScriptRoot
$lab = Join-Path ([IO.Path]::GetTempPath()) ('tx-owner-fixture-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $lab | Out-Null
Push-Location $lab
try {
    # Change only declarations and include syntax, keeping both decision paths intact.
    # MQL long is 64-bit, MSVC long is 32-bit.
    $open = (Get-Content "$root/Include/TradingX/TxOwnerOpen.mqh" -Raw) -creplace '\blong\b', 'long long'
    $close = (Get-Content "$root/Include/TradingX/TxOwnerClose.mqh" -Raw) -creplace '\blong\b', 'long long'
    $close = $close -replace '(?m)^input group .*$', '' -replace '(?m)^input ', ''
    $close = $close -replace '(?m)^#define TX_OWNER_FOLDER ".*"\r?$', '#define TX_OWNER_FOLDER inbox'
    $close = $close.Replace('#include <TradingX\TxOwnerOpen.mqh>', '#include "open.hpp"')
    $close = $close.Replace('const string &fields[]', 'const std::vector<string> &fields')
    $close = $close.Replace('string raw, fields[];', 'string raw; std::vector<string> fields;')
    $close.Replace('uchar bytes[];', 'std::vector<uchar> bytes;') | Set-Content close.hpp -Encoding utf8
    $open.Replace('const string &f[]', 'const std::vector<string> &f') | Set-Content open.hpp -Encoding utf8

    $accounts = (Get-Content "$root/deploy/accounts.json" -Raw | ConvertFrom-Json).accounts
    if ($accounts.Count -ne 3) { throw 'Expected three owner bindings.' }
    foreach ($account in $accounts) {
        $ea = Get-Content "$root/Experts/TradingX/$($account.ea).mq5" -Raw
        $spec = Get-Content "$root/deploy/$($account.instances)" -Raw | ConvertFrom-Json
        $row = @($spec.instances | Where-Object ea -eq $account.ea)
        if ($row.Count -ne 1 -or $row[0].login -ne $account.login -or $ea -notmatch '(?m)^#define TX_OWNER_CLOSE\s*$') {
            throw "Invalid EA binding for $($account.ea)"
        }
        $row = $row[0]
        $index = if ($ea -match '(?m)^#define TX_OWNER_INDEX\s*$') { '#define TX_OWNER_INDEX' } else { '' }
        @"
$index
constexpr int TX_DEFAULT_MAGIC = $($row.magic);
constexpr int InpAllowedAccount = $($row.login);
constexpr int InpSlippagePoints = $($row.inputs.InpSlippagePoints);
const string TX_STRATEGY_ID = "$($row.id)";
const string _Symbol = "$($row.symbol)$($account.symbol_suffix)";
const string InpAllowedServer = "$($account.server)";
"@ | Set-Content binding.hpp -Encoding utf8
        & cl.exe /nologo /std:c++20 /EHsc /W3 /WX /I. /Fe:owner.exe "$PSScriptRoot/owner-orders.cpp"
        if ($LASTEXITCODE) { throw 'Fixture compilation failed.' }
        & ./owner.exe
        if ($LASTEXITCODE) { throw 'Owner order contract failed.' }
    }
}
finally {
    Pop-Location
    foreach ($name in 'open.hpp','close.hpp','binding.hpp','owner-orders.obj','owner.exe') {
        # Antivirus can briefly hold the newly linked binary after execution.
        for ($attempt=0; ; $attempt++) {
            try { [IO.File]::Delete((Join-Path $lab $name)); break }
            catch [IO.IOException] {
                if ($attempt -ge 20) { throw }
                Start-Sleep -Milliseconds 100
            }
        }
    }
    [IO.Directory]::Delete($lab)
}
