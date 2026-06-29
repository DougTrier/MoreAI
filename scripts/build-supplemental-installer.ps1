# scripts/build-supplemental-installer.ps1
# ============================================================
# Builds the optional More AI Supplemental installer.
#
# The primary More AI Application installer carries the app, Python runtimes,
# FFmpeg/WebView2 resources, and the non-CUDA BitNet/llama.cpp engine.
# This supplemental package carries the large optional local payloads that are
# useful but too large/risky for the main installer:
#   - NVIDIA CUDA BitNet/llama.cpp DLLs
#   - Playwright browser automation runtime
# ============================================================

param(
    [string]$Version = "",
    [switch]$SkipPackage
)

$ErrorActionPreference = "Stop"

$Root = Split-Path $PSScriptRoot -Parent
$ResourceDir = Join-Path $Root "src-tauri\resources"
$BitNetDir = Join-Path $ResourceDir "bitnet_engine"
$PlaywrightZip = Join-Path $ResourceDir "playwright_browsers.zip"
$BundleDir = Join-Path $Root "src-tauri\target\release\bundle\supplemental"
$TempRoot = [System.IO.Path]::GetTempPath()
$WorkDir = Join-Path $TempRoot "moreai-supplemental-build"
$PayloadDir = Join-Path $WorkDir "payload"
$CudaZip = Join-Path $PayloadDir "bitnet_cuda_payload.zip"
$InstallCmd = Join-Path $PayloadDir "install_supplemental.cmd"
$InstallPs1 = Join-Path $PayloadDir "install_supplemental.ps1"
$ReadmePath = Join-Path $PayloadDir "README.txt"
$PayloadZip = Join-Path $WorkDir "supplemental_payload.zip"
$StubSource = Join-Path $Root "scripts\supplemental_stub.rs"
$StubExe = Join-Path $WorkDir "more-ai-supplemental-stub.exe"

if ([string]::IsNullOrWhiteSpace($Version)) {
    $tauriConfigPath = Join-Path $Root "src-tauri\tauri.conf.json"
    $tauriConfig = Get-Content -LiteralPath $tauriConfigPath -Raw | ConvertFrom-Json
    $Version = [string]$tauriConfig.version
}

New-Item -ItemType Directory -Force -Path $BundleDir | Out-Null
if (Test-Path $WorkDir) {
    Remove-Item -LiteralPath $WorkDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $PayloadDir | Out-Null

if (-not (Test-Path $PlaywrightZip)) {
    throw "Missing Playwright browser runtime zip: $PlaywrightZip"
}

if (-not (Test-Path $BitNetDir)) {
    throw "Missing BitNet engine directory: $BitNetDir"
}

$CudaDllNames = @(
    "ggml-cuda.dll",
    "cublas64_12.dll",
    "cublasLt64_12.dll",
    "cudart64_12.dll"
)

$CudaDlls = @()
foreach ($name in $CudaDllNames) {
    $path = Join-Path $BitNetDir $name
    if (-not (Test-Path $path)) {
        throw "Missing NVIDIA BitNet runtime file: $path"
    }
    $CudaDlls += (Get-Item -LiteralPath $path)
}

Copy-Item -LiteralPath $PlaywrightZip -Destination (Join-Path $PayloadDir "playwright_browsers.zip") -Force
Compress-Archive -Path ($CudaDlls | ForEach-Object { $_.FullName }) -DestinationPath $CudaZip -CompressionLevel Optimal

$utf8NoBom = New-Object System.Text.UTF8Encoding $false

$installCmdText = @'
@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_supplemental.ps1"
exit /b %ERRORLEVEL%
'@
[System.IO.File]::WriteAllText($InstallCmd, $installCmdText, $utf8NoBom)

$installPs1Text = @'
$ErrorActionPreference = "Stop"

$payloadRoot = Split-Path -Parent $PSCommandPath
$appDataRoot = Join-Path $env:APPDATA "com.trieross.more-ai"
$logsDir = Join-Path $appDataRoot "logs"
$moreAiHome = Join-Path $env:USERPROFILE ".more_ai"
$bitnetDir = Join-Path $moreAiHome "bitnet_engine"
$playwrightDir = Join-Path $appDataRoot "playwright_browsers"
$bitnetZip = Join-Path $payloadRoot "bitnet_cuda_payload.zip"
$playwrightZip = Join-Path $payloadRoot "playwright_browsers.zip"
$manifestPath = Join-Path $appDataRoot "supplemental-install.json"
$logPath = Join-Path $logsDir "supplemental-install.log"

New-Item -ItemType Directory -Force -Path $logsDir | Out-Null
New-Item -ItemType Directory -Force -Path $bitnetDir | Out-Null
New-Item -ItemType Directory -Force -Path $appDataRoot | Out-Null

"$(Get-Date -Format o) Starting More AI Supplemental install." | Out-File -LiteralPath $logPath -Encoding utf8

if (-not (Test-Path $bitnetZip)) {
    throw "Missing payload file: $bitnetZip"
}
if (-not (Test-Path $playwrightZip)) {
    throw "Missing payload file: $playwrightZip"
}

Expand-Archive -LiteralPath $bitnetZip -DestinationPath $bitnetDir -Force

if (Test-Path $playwrightDir) {
    Remove-Item -LiteralPath $playwrightDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $playwrightDir | Out-Null
Expand-Archive -LiteralPath $playwrightZip -DestinationPath $playwrightDir -Force

$manifest = [ordered]@{
    installed_at = (Get-Date).ToUniversalTime().ToString("o")
    bitnet_cuda_dir = $bitnetDir
    playwright_browsers_dir = $playwrightDir
    bitnet_cuda_payload_sha256 = (Get-FileHash -LiteralPath $bitnetZip -Algorithm SHA256).Hash
    playwright_payload_sha256 = (Get-FileHash -LiteralPath $playwrightZip -Algorithm SHA256).Hash
}
$manifest | ConvertTo-Json -Depth 4 | Out-File -LiteralPath $manifestPath -Encoding utf8

"$(Get-Date -Format o) More AI Supplemental install complete." | Out-File -LiteralPath $logPath -Encoding utf8 -Append
'@
[System.IO.File]::WriteAllText($InstallPs1, $installPs1Text, $utf8NoBom)

$readmeText = @"
More AI Supplemental $Version

This optional package installs:
- NVIDIA CUDA BitNet/llama.cpp runtime DLLs into %USERPROFILE%\.more_ai\bitnet_engine
- Playwright browser automation runtime into %APPDATA%\com.trieross.more-ai\playwright_browsers

Install More AI Application first for the app, Python runtimes, FFmpeg/WebView2 resources, and the bundled non-CUDA BitNet engine.
"@
[System.IO.File]::WriteAllText($ReadmePath, $readmeText, $utf8NoBom)

$targetName = Join-Path $BundleDir "More AI Supplemental_$Version`_x64-setup.exe"
$magic = [System.Text.Encoding]::ASCII.GetBytes("MOREAI_SUPP_V1!!")

if ($SkipPackage) {
    Write-Host "Supplemental payload staged at $PayloadDir" -ForegroundColor Green
    exit 0
}

if (-not (Test-Path $StubSource)) {
    throw "Missing supplemental installer stub source: $StubSource"
}

$rustc = (Get-Command rustc -ErrorAction SilentlyContinue)
if ($null -eq $rustc) {
    throw "rustc was not found. Install Rust or run the normal release build environment before building More AI Supplemental."
}

if (Test-Path $PayloadZip) {
    Remove-Item -LiteralPath $PayloadZip -Force
}
Compress-Archive -Path (Join-Path $PayloadDir "*") -DestinationPath $PayloadZip -CompressionLevel Fastest

& $rustc.Source $StubSource "-O" "-o" $StubExe
if ($LASTEXITCODE -ne 0) {
    throw "rustc failed while building More AI Supplemental installer stub."
}

$payloadLength = (Get-Item -LiteralPath $PayloadZip).Length
$lengthBytes = [System.BitConverter]::GetBytes([Int64]$payloadLength)

if (Test-Path $targetName) {
    Remove-Item -LiteralPath $targetName -Force
}

$outStream = [System.IO.File]::Open($targetName, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
try {
    $stubStream = [System.IO.File]::OpenRead($StubExe)
    try {
        $stubStream.CopyTo($outStream)
    } finally {
        $stubStream.Dispose()
    }

    $payloadStream = [System.IO.File]::OpenRead($PayloadZip)
    try {
        $payloadStream.CopyTo($outStream)
    } finally {
        $payloadStream.Dispose()
    }

    $outStream.Write($lengthBytes, 0, $lengthBytes.Length)
    $outStream.Write($magic, 0, $magic.Length)
} finally {
    $outStream.Dispose()
}

$artifact = Get-Item -LiteralPath $targetName
$hash = (Get-FileHash -LiteralPath $artifact.FullName -Algorithm SHA256).Hash.ToUpperInvariant()
$manifest = [ordered]@{
    generated_at = (Get-Date).ToUniversalTime().ToString("o")
    package = "More AI Supplemental"
    version = $Version
    artifact = $artifact.FullName
    size_bytes = [int64]$artifact.Length
    size_mb = [math]::Round($artifact.Length / 1MB, 2)
    sha256 = $hash
    package_format = "rust_sfx_with_appended_zip"
    payloads = @(
        [ordered]@{
            name = "bitnet_cuda_payload.zip"
            size_bytes = [int64](Get-Item -LiteralPath $CudaZip).Length
            sha256 = (Get-FileHash -LiteralPath $CudaZip -Algorithm SHA256).Hash.ToUpperInvariant()
        },
        [ordered]@{
            name = "supplemental_payload.zip"
            size_bytes = [int64](Get-Item -LiteralPath $PayloadZip).Length
            sha256 = (Get-FileHash -LiteralPath $PayloadZip -Algorithm SHA256).Hash.ToUpperInvariant()
        },
        [ordered]@{
            name = "playwright_browsers.zip"
            size_bytes = [int64](Get-Item -LiteralPath (Join-Path $PayloadDir "playwright_browsers.zip")).Length
            sha256 = (Get-FileHash -LiteralPath (Join-Path $PayloadDir "playwright_browsers.zip") -Algorithm SHA256).Hash.ToUpperInvariant()
        }
    )
}
$manifestPath = Join-Path $BundleDir "more-ai-supplemental-artifact.json"
[System.IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6), $utf8NoBom)

Write-Host "More AI Supplemental ready:" -ForegroundColor Green
Write-Host "  $($artifact.FullName) ($([math]::Round($artifact.Length / 1MB, 0)) MB)" -ForegroundColor Green
Write-Host "  SHA-256: $hash" -ForegroundColor Green
Write-Host "  Manifest: $manifestPath" -ForegroundColor Green
