#Requires -Version 7.0
param([string]$JsonHeader)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$cmake = (Get-Command cmake.exe -ErrorAction SilentlyContinue).Source
if (!$cmake) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    $vs = & $vswhere -latest -products '*' -version '[17,18)' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (!$vs) { throw 'Install Visual Studio 2022 Desktop development with C++ and CMake.' }
    $cmake = Join-Path $vs 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
}
$bin = Join-Path $PSScriptRoot bin
$opts = @()
if ($JsonHeader) { $opts += "-DTX_JSON_HEADER:FILEPATH=$((Resolve-Path -LiteralPath $JsonHeader).Path)" }
& $cmake -S $PSScriptRoot -B $bin -G 'Visual Studio 17 2022' -A x64 @opts
& $cmake --build $bin --config Release --parallel
& (Join-Path (Split-Path -Parent $cmake) ctest.exe) --test-dir $bin -C Release --output-on-failure
