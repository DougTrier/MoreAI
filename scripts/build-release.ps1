# scripts/build-release.ps1
# ============================================================
# Full release build for More AI by Trier OS.
# Run this instead of "npm run tauri build".
#
# What it does:
#   1. Downloads Python 3.11.9 embeddable (cached after first run)
#   2. Bootstraps pip into the embedded Python
#   3. pip-installs ALL server dependencies (CPU torch variant)
#   4. Zips to src-tauri/resources/python_env.zip
#   5. Runs tauri build with python_env.zip injected via --config
#
# The resulting MSI/EXE installer is self-contained:
# users need no internet after install except to download AI model weights.
#
# PyTorch CUDA upgrade happens at onboarding if NVIDIA GPU detected -
# that's intentional (hardware-specific, 2GB+, not practical to bundle).
# ============================================================

# Use Continue so native exe stderr does not throw in PS5.1
$ErrorActionPreference = "Continue"

$Root        = Split-Path $PSScriptRoot -Parent
$Cache       = "$Root\.build-cache"
$PyEmbedDir  = "$Cache\python_embed"
$ResourceDir = "$Root\src-tauri\resources"
$ZipOut      = "$ResourceDir\python_env.zip"

$PyVersion  = "3.11.9"
$PyEmbedUrl = "https://www.python.org/ftp/python/$PyVersion/python-$PyVersion-embed-amd64.zip"
$PyEmbedZip = "$Cache\python-embed.zip"
$GetPipUrl  = "https://bootstrap.pypa.io/get-pip.py"
$GetPipFile = "$Cache\get-pip.py"

New-Item -ItemType Directory -Force -Path $Cache | Out-Null
New-Item -ItemType Directory -Force -Path $ResourceDir | Out-Null

# -- Step 1: Download Python embeddable --------------------------------------
if (-not (Test-Path "$PyEmbedDir\python.exe")) {
    Write-Host "[1/5] Downloading Python $PyVersion embeddable..." -ForegroundColor Cyan
    if (-not (Test-Path $PyEmbedZip)) {
        Invoke-WebRequest -Uri $PyEmbedUrl -OutFile $PyEmbedZip -UseBasicParsing
    }
    Write-Host "      Extracting..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $PyEmbedDir | Out-Null
    Expand-Archive -LiteralPath $PyEmbedZip -DestinationPath $PyEmbedDir -Force

    # Patch ._pth to enable site-packages (required for pip to work)
    # Must write without BOM - PS5.1 -Encoding UTF8 adds BOM which breaks Python path init
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    Get-ChildItem -Path $PyEmbedDir -Filter "*._pth" | ForEach-Object {
        $content = Get-Content $_.FullName -Raw
        $content = $content -replace "#import site", "import site"
        [System.IO.File]::WriteAllText($_.FullName, $content, $utf8NoBom)
    }
    Write-Host "      Python embeddable ready." -ForegroundColor Green
} else {
    Write-Host "[1/5] Python embeddable already cached." -ForegroundColor Green
}

$PyExe = "$PyEmbedDir\python.exe"

# -- Step 2: Bootstrap pip ---------------------------------------------------
# Test by checking if pip is importable (avoids 2>&1 stderr issue in PS5.1)
$pipTest = & $PyExe -c "import pip; print('ok')" 2>$null
if ($pipTest -ne "ok") {
    Write-Host "[2/5] Bootstrapping pip..." -ForegroundColor Cyan
    if (-not (Test-Path $GetPipFile)) {
        Invoke-WebRequest -Uri $GetPipUrl -OutFile $GetPipFile -UseBasicParsing
    }
    & $PyExe $GetPipFile --quiet
    if ($LASTEXITCODE -ne 0) {
        Write-Host "pip bootstrap failed" -ForegroundColor Red
        exit 1
    }
    Write-Host "      pip ready." -ForegroundColor Green
} else {
    Write-Host "[2/5] pip already present." -ForegroundColor Green
}

# -- Step 3: Install all packages --------------------------------------------
Write-Host "[3/5] Installing Python packages (this takes a while on first run)..." -ForegroundColor Cyan

# Install PyTorch CPU first (separate index-url)
Write-Host "      Installing PyTorch CPU (~300 MB)..." -ForegroundColor Gray
& $PyExe -m pip install --quiet torch torchaudio --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE -ne 0) {
    Write-Host "PyTorch install failed" -ForegroundColor Red; exit 1
}

# Install AceStep from GitHub
Write-Host "      Installing AceStep..." -ForegroundColor Gray
& $PyExe -m pip install --quiet "git+https://github.com/ace-step/ACE-Step.git"
if ($LASTEXITCODE -ne 0) {
    Write-Host "WARNING: AceStep install failed - music generation may not work" -ForegroundColor Yellow
}

# Install build tools and numpy first (TTS requires Cython + numpy at build time)
Write-Host "      Installing build prerequisites (Cython, numpy, wheel)..." -ForegroundColor Gray
& $PyExe -m pip install --quiet Cython numpy wheel setuptools
if ($LASTEXITCODE -ne 0) {
    Write-Host "Build prerequisites install failed" -ForegroundColor Red; exit 1
}

# Install TTS (Coqui - voice cloning)
# --prefer-binary avoids compiling C extensions (Python embeddable has no .h headers)
Write-Host "      Installing TTS (voice cloning)..." -ForegroundColor Gray
& $PyExe -m pip install --quiet --prefer-binary TTS
if ($LASTEXITCODE -ne 0) {
    Write-Host "WARNING: TTS install failed - voice cloning may not work" -ForegroundColor Yellow
}

# Install all remaining packages
Write-Host "      Installing audio, ML, translation, and server packages..." -ForegroundColor Gray
& $PyExe -m pip install --quiet `
    soundfile lameenc pyloudnorm scipy `
    transformers accelerate `
    argostranslate langdetect `
    fastapi uvicorn pydantic `
    Pillow pyttsx3 `
    dnspython `
    requests
if ($LASTEXITCODE -ne 0) {
    Write-Host "Package installation failed" -ForegroundColor Red; exit 1
}

Write-Host "      All packages installed." -ForegroundColor Green

# -- Step 4: Package python_embed into zip -----------------------------------
Write-Host "[4/5] Packaging python_env.zip (may take several minutes)..." -ForegroundColor Cyan
if (Test-Path $ZipOut) { Remove-Item $ZipOut -Force }
Compress-Archive -Path "$PyEmbedDir\*" -DestinationPath $ZipOut -CompressionLevel Optimal
$SizeMB = [math]::Round((Get-Item $ZipOut).Length / 1MB, 0)
Write-Host "      python_env.zip created ($SizeMB MB)" -ForegroundColor Green

# -- Step 5: Run Tauri build with python_env.zip injected via --config -------
# tauri.conf.json does NOT reference python_env.zip (so dev mode never needs it).
# Write config to a temp file - PowerShell strips quotes from inline JSON args.
Write-Host "[5/5] Running tauri build (injecting python_env.zip resource)..." -ForegroundColor Cyan
Set-Location $Root
$TempConfig = "$env:TEMP\tauri-release-config.json"
[System.IO.File]::WriteAllText($TempConfig, '{"bundle":{"resources":{"resources/python_env.zip":"python_env.zip"}}}')
npx tauri build --config $TempConfig
if ($LASTEXITCODE -ne 0) {
    Write-Host "Tauri build failed" -ForegroundColor Red; exit 1
}

Write-Host ""
Write-Host "Build complete. Installer artifacts:" -ForegroundColor Green
$BundleDir = Join-Path $Root "src-tauri\target\release\bundle"
if (Test-Path $BundleDir) {
    Get-ChildItem $BundleDir -Recurse -Include "*.msi","*.exe" | ForEach-Object {
        Write-Host "  $($_.FullName)  ($([math]::Round($_.Length/1MB,0)) MB)"
    }
}
