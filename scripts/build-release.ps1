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
#   5. Runs npm run tauri build
#
# The resulting MSI/EXE installer is self-contained:
# users need no internet after install except to download AI model weights.
#
# PyTorch CUDA upgrade happens at onboarding if NVIDIA GPU detected —
# that's intentional (hardware-specific, 2GB+, not practical to bundle).
# ============================================================

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$Root        = Split-Path $PSScriptRoot -Parent
$Cache       = "$Root\.build-cache"
$PyEmbedDir  = "$Cache\python_embed"
$ResourceDir = "$Root\src-tauri\resources"
$ZipOut      = "$ResourceDir\python_env.zip"

$PyVersion   = "3.11.9"
$PyEmbedUrl  = "https://www.python.org/ftp/python/$PyVersion/python-$PyVersion-embed-amd64.zip"
$PyEmbedZip  = "$Cache\python-embed.zip"
$GetPipUrl   = "https://bootstrap.pypa.io/get-pip.py"
$GetPipFile  = "$Cache\get-pip.py"

# ── Packages to bundle (CPU torch; CUDA upgrade happens at onboarding) ──────
$Packages = @(
    # PyTorch CPU — CUDA is offered during onboarding if NVIDIA GPU detected
    "torch", "torchaudio", "--index-url", "https://download.pytorch.org/whl/cpu",
    # AceStep music generation (install separately due to GitHub source)
    "--no-deps", "git+https://github.com/ace-step/ACE-Step.git",
    # TTS / Voice
    "TTS",
    # Audio processing
    "soundfile", "lameenc", "pyloudnorm", "scipy", "pyaudio",
    # ML utilities
    "transformers", "accelerate",
    # Translation
    "argostranslate", "langdetect",
    # Web servers (all Python servers use these)
    "fastapi", "uvicorn", "pydantic",
    # Image / TTS utilities
    "Pillow", "pyttsx3",
    # DMARC / DNS
    "dnspython",
    # Common
    "numpy", "requests"
)

New-Item -ItemType Directory -Force -Path $Cache | Out-Null
New-Item -ItemType Directory -Force -Path $ResourceDir | Out-Null

# ── Step 1: Download Python embeddable ──────────────────────────────────────
if (-not (Test-Path "$PyEmbedDir\python.exe")) {
    Write-Host "[1/5] Downloading Python $PyVersion embeddable..." -ForegroundColor Cyan
    if (-not (Test-Path $PyEmbedZip)) {
        Invoke-WebRequest -Uri $PyEmbedUrl -OutFile $PyEmbedZip -UseBasicParsing
    }
    Write-Host "      Extracting..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $PyEmbedDir | Out-Null
    Expand-Archive -LiteralPath $PyEmbedZip -DestinationPath $PyEmbedDir -Force

    # Patch ._pth to enable site-packages (required for pip to work)
    Get-ChildItem -Path $PyEmbedDir -Filter "*._pth" | ForEach-Object {
        $content = Get-Content $_.FullName -Raw
        $content = $content -replace "#import site", "import site"
        Set-Content -Path $_.FullName -Value $content -Encoding UTF8
    }
    Write-Host "      Python embeddable ready." -ForegroundColor Green
} else {
    Write-Host "[1/5] Python embeddable already cached." -ForegroundColor Green
}

$PyExe = "$PyEmbedDir\python.exe"

# ── Step 2: Bootstrap pip ───────────────────────────────────────────────────
$PipCheck = & $PyExe -m pip --version 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "[2/5] Bootstrapping pip..." -ForegroundColor Cyan
    if (-not (Test-Path $GetPipFile)) {
        Invoke-WebRequest -Uri $GetPipUrl -OutFile $GetPipFile -UseBasicParsing
    }
    & $PyExe $GetPipFile --quiet
    if ($LASTEXITCODE -ne 0) { throw "pip bootstrap failed" }
    Write-Host "      pip ready." -ForegroundColor Green
} else {
    Write-Host "[2/5] pip already present." -ForegroundColor Green
}

# ── Step 3: Install all packages ────────────────────────────────────────────
Write-Host "[3/5] Installing Python packages (this takes a while on first run)..." -ForegroundColor Cyan
Write-Host "      torch CPU, torchaudio, aceStep, TTS, transformers, fastapi, etc." -ForegroundColor Gray

# Install PyTorch CPU first (separate index-url)
Write-Host "      Installing PyTorch CPU..." -ForegroundColor Gray
& $PyExe -m pip install --quiet torch torchaudio --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE -ne 0) { throw "PyTorch install failed" }

# Install AceStep from GitHub
Write-Host "      Installing AceStep..." -ForegroundColor Gray
& $PyExe -m pip install --quiet "git+https://github.com/ace-step/ACE-Step.git"
if ($LASTEXITCODE -ne 0) { Write-Warning "AceStep install failed — music generation may not work" }

# Install all remaining packages
Write-Host "      Installing remaining packages..." -ForegroundColor Gray
$OtherPackages = @(
    "TTS", "soundfile", "lameenc", "pyloudnorm", "scipy",
    "transformers", "accelerate",
    "argostranslate", "langdetect",
    "fastapi", "uvicorn", "pydantic",
    "Pillow", "pyttsx3",
    "dnspython",
    "numpy", "requests"
)
& $PyExe -m pip install --quiet @OtherPackages
if ($LASTEXITCODE -ne 0) { throw "Package installation failed" }

Write-Host "      All packages installed." -ForegroundColor Green

# ── Step 4: Package python_embed into zip ───────────────────────────────────
Write-Host "[4/5] Packaging python_env.zip (may be 500MB-1GB)..." -ForegroundColor Cyan
if (Test-Path $ZipOut) { Remove-Item $ZipOut -Force }
Compress-Archive -Path "$PyEmbedDir\*" -DestinationPath $ZipOut -CompressionLevel Optimal
$SizeMB = [math]::Round((Get-Item $ZipOut).Length / 1MB, 0)
Write-Host "      python_env.zip created ($SizeMB MB)" -ForegroundColor Green

# ── Step 5: Run Tauri build with python_env.zip injected via --config ────────
# tauri.conf.json does NOT reference python_env.zip (so dev mode never needs it).
# We pass it here via --config so it's only bundled in release installers.
Write-Host "[5/5] Running tauri build (injecting python_env.zip resource)..." -ForegroundColor Cyan
Set-Location $Root
$ExtraConfig = '{"bundle":{"resources":{"resources/python_env.zip":"python_env.zip"}}}'
npx tauri build --config $ExtraConfig
if ($LASTEXITCODE -ne 0) { throw "Tauri build failed" }

Write-Host ""
Write-Host "Build complete. Installer artifacts:" -ForegroundColor Green
Get-ChildItem "$Root\src-tauri\target\release\bundle" -Recurse -Include "*.msi","*.exe" |
    ForEach-Object { Write-Host "  $($_.FullName)  ($([math]::Round($_.Length/1MB,0)) MB)" }
