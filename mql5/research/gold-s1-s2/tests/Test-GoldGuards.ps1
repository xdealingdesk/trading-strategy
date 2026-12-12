#Requires -Version 7.0
# Compile both research EAs against an in-memory MT5 adapter. No terminal,
# MetaEditor, external libraries, accounts, price files or network are needed.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (!(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $locator = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    $vs = & $locator -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (!$vs) { throw 'Install Visual Studio Desktop development with C++.' }
    Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
    Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
}

function Convert-GoldSource([string]$source) {
    # Translate MQL declarations and dynamic arrays. Keep the control flow,
    # indicator expressions, indexing, risk and order-handling code unchanged.
    $source = $source -creplace '(?m)^#property .*$', '' -creplace '(?m)^input group .*$', '' -creplace '(?m)^input ', ''
    $source = $source -creplace '\blong\b', 'long long'
    $source = $source -creplace '\b(double|int|MqlRates) &(\w+)\[\]', 'std::vector<$1> &$2'
    $source = [regex]::Replace($source, '(?m)^(\s*)(double|int|MqlRates) (\w+\[\](?:, \w+\[\])*)\;', {
        param($m)
        $m.Groups[1].Value + 'std::vector<' + $m.Groups[2].Value + '> ' + $m.Groups[3].Value.Replace('[]','') + ';'
    })
    $source.Replace('#include <TradingX\TxCore.mqh>', '#include "core.hpp"')
}

$root = Split-Path $PSScriptRoot
$lab = Join-Path ([IO.Path]::GetTempPath()) ('tx-gold-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $lab | Out-Null
Push-Location $lab
try {
    # Keep production lot normalization, protective level adjustment and retry
    # throttling. Only the surrounding SDK calls and fills use the fake broker.
    $core = Get-Content "$root/../../Include/TradingX/TxCore.mqh" -Raw
    $helpers = foreach ($name in 'TxValid','TxNormPrice','TxCount','TxLots','TxNormalizeLots','TxSanitizeStops','TxForceFlat') {
        $match = [regex]::Matches($core, "(?ms)^(?:bool|double|int|void) $name\(.*?^\}")
        if ($match.Count -ne 1) { throw "Cannot locate the production helper $name" }
        $match[0].Value
    }
    @('#pragma once','#include "fake-terminal.hpp"') + $helpers | Set-Content core.hpp -Encoding utf8
    foreach ($file in 'TxBarEntry.mqh','TxPineSeries.mqh') {
        Convert-GoldSource (Get-Content "$root/$file" -Raw) | Set-Content $file -Encoding utf8
    }
    foreach ($strategy in 'S1','S2') {
        Convert-GoldSource (Get-Content "$root/TX_Gold${strategy}_EA.mq5" -Raw) | Set-Content expert.hpp -Encoding utf8
        & cl.exe /nologo /std:c++20 /EHsc /utf-8 /W3 /WX /I. "/I$PSScriptRoot" "/Fe:$strategy.exe" "$PSScriptRoot/gold-guards.cpp"
        if ($LASTEXITCODE) { throw "$strategy compilation failed." }
        & "./$strategy.exe"
        if ($LASTEXITCODE) { throw "$strategy guard tests failed." }
    }
}
finally {
    Pop-Location
    foreach ($name in 'TxBarEntry.mqh','TxPineSeries.mqh','core.hpp','expert.hpp','gold-guards.obj','S1.exe','S2.exe') {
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
