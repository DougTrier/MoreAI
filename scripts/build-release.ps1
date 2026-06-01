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

$Root              = Split-Path $PSScriptRoot -Parent
$Cache             = "$Root\.build-cache"
$PyEmbedDir        = "$Cache\python_embed"
$ResourceDir       = "$Root\src-tauri\resources"
$ZipOut            = "$ResourceDir\python_env.zip"
$PlaywrightBrowsersDir = "$Cache\playwright_browsers"
$PlaywrightZipOut  = "$ResourceDir\playwright_browsers.zip"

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

# Install coqui-tts (maintained Coqui fork with XTTSv2 support)
# Use coqui-tts not TTS — coqui-tts has pre-built wheels and supports PyTorch 2.9+
Write-Host "      Installing coqui-tts (voice cloning)..." -ForegroundColor Gray
& $PyExe -m pip install --quiet --prefer-binary coqui-tts torchcodec
if ($LASTEXITCODE -ne 0) {
    Write-Host "WARNING: coqui-tts install failed - voice cloning may not work" -ForegroundColor Yellow
}
# Compatibility shim: coqui-tts expects isin_mps_friendly from transformers (removed in 5.x)
$PytorchUtils = & $PyExe -c "import transformers, os; print(os.path.join(os.path.dirname(transformers.__file__), 'pytorch_utils.py'))"
$Shim = "`n# Compatibility shim for coqui-tts`ndef isin_mps_friendly(elements, test_elements):`n    import torch`n    return torch.isin(elements, test_elements)`n"
if (-not (Select-String -Path $PytorchUtils -Pattern "isin_mps_friendly" -Quiet)) {
    Add-Content -Path $PytorchUtils -Value $Shim
    Write-Host "      Applied isin_mps_friendly shim to transformers" -ForegroundColor Gray
}

# Install audio-separator (Extract tab — vocal isolation via MDX-Net / UVR5)
Write-Host "      Installing audio-separator (vocal extraction)..." -ForegroundColor Gray
& $PyExe -m pip install --quiet --prefer-binary audio-separator
if ($LASTEXITCODE -ne 0) {
    Write-Host "WARNING: audio-separator install failed - Extract tab may not work" -ForegroundColor Yellow
}

# Install faiss-cpu (Train tab — HuBERT voice feature indexing) and torchcodec (coqui-tts dep)
Write-Host "      Installing faiss-cpu (voice training)..." -ForegroundColor Gray
& $PyExe -m pip install --quiet --prefer-binary faiss-cpu
if ($LASTEXITCODE -ne 0) {
    Write-Host "WARNING: faiss-cpu install failed - Train tab may not work" -ForegroundColor Yellow
}

# Install all remaining packages
Write-Host "      Installing audio, ML, translation, and server packages..." -ForegroundColor Gray
& $PyExe -m pip install --quiet `
    soundfile lameenc pyloudnorm scipy `
    transformers accelerate `
    argostranslate langdetect `
    fastapi uvicorn pydantic `
    edge-tts `
    Pillow pyttsx3 `
    rembg onnxruntime `
    dnspython `
    playwright playwright-stealth requests
if ($LASTEXITCODE -ne 0) {
    Write-Host "Package installation failed" -ForegroundColor Red; exit 1
}

Write-Host "      Installing Chromium binaries for Playwright..." -ForegroundColor Gray
# Direct browsers into the build cache so they can be zipped into the installer.
# PLAYWRIGHT_BROWSERS_PATH tells playwright where to store/find browser binaries.
New-Item -ItemType Directory -Force -Path $PlaywrightBrowsersDir | Out-Null
$env:PLAYWRIGHT_BROWSERS_PATH = $PlaywrightBrowsersDir
& $PyExe -m playwright install chromium
$playwrightOk = ($LASTEXITCODE -eq 0)
Remove-Item Env:\PLAYWRIGHT_BROWSERS_PATH -ErrorAction SilentlyContinue
if (-not $playwrightOk) {
    Write-Host "WARNING: Playwright Chromium install failed - browser agent will not work offline" -ForegroundColor Yellow
} else {
    $sizeMB = [math]::Round((Get-ChildItem $PlaywrightBrowsersDir -Recurse | Measure-Object -Property Length -Sum).Sum / 1MB, 0)
    Write-Host "      Playwright Chromium ready (~$sizeMB MB)" -ForegroundColor Green
}

# Package playwright browsers into a zip for bundling in the installer
if ($playwrightOk -and (Test-Path $PlaywrightBrowsersDir)) {
    Write-Host "      Packaging playwright_browsers.zip..." -ForegroundColor Gray
    if (Test-Path $PlaywrightZipOut) { Remove-Item $PlaywrightZipOut -Force }
    Compress-Archive -Path "$PlaywrightBrowsersDir\*" -DestinationPath $PlaywrightZipOut -CompressionLevel Fastest
    $sizeMB = [math]::Round((Get-Item $PlaywrightZipOut).Length / 1MB, 0)
    Write-Host "      playwright_browsers.zip created ($sizeMB MB)" -ForegroundColor Green
}

Write-Host "      All packages installed." -ForegroundColor Green

# -- Step 4: Package python_embed into zip -----------------------------------
Write-Host "[4/5] Packaging python_env.zip (may take several minutes)..." -ForegroundColor Cyan
if (Test-Path $ZipOut) { Remove-Item $ZipOut -Force }
Compress-Archive -Path "$PyEmbedDir\*" -DestinationPath $ZipOut -CompressionLevel Optimal
$SizeMB = [math]::Round((Get-Item $ZipOut).Length / 1MB, 0)
Write-Host "      python_env.zip created ($SizeMB MB)" -ForegroundColor Green

# -- Step 5: Download BitNet engine binary (soft-fail) -----------------------
# The bitnet.cpp llama-server.exe is bundled into the installer so users
# never need to download the engine separately after install.
# If Microsoft has not yet published a pre-built Windows binary this step
# warns and continues — users will download via the in-app button instead.
Write-Host "[5/6] Downloading BitNet engine binary..." -ForegroundColor Cyan
$BitNetDir = "$ResourceDir\bitnet_engine"
$BitNetExe = "$BitNetDir\llama-server.exe"
$BitNetZip = "$Cache\bitnet_engine.zip"

if (-not (Test-Path $BitNetExe)) {
    New-Item -ItemType Directory -Force -Path $BitNetDir | Out-Null
    try {
        Add-Type -AssemblyName System.IO.Compression.FileSystem

        $releaseInfo = Invoke-RestMethod `
            -Uri "https://api.github.com/repos/ggerganov/llama.cpp/releases/latest" `
            -Headers @{ "Accept" = "application/vnd.github+json"; "User-Agent" = "MoreAI-BuildScript/1.0" } `
            -UseBasicParsing

        # Priority: win-cpu-x64 > win-avx2-x64 > any win x64 (exclude GPU builds)
        $winAsset = $releaseInfo.assets |
            Where-Object { $_.name -match "win" -and $_.name -match "cpu" -and $_.name -match "x64" -and $_.name -match "\.zip$" } |
            Select-Object -First 1

        if (-not $winAsset) {
            $winAsset = $releaseInfo.assets |
                Where-Object { $_.name -match "win" -and $_.name -match "avx2" -and $_.name -match "x64" -and $_.name -match "\.zip$" } |
                Select-Object -First 1
        }

        if (-not $winAsset) {
            $winAsset = $releaseInfo.assets |
                Where-Object { $_.name -match "win" -and ($_.name -match "x64|amd64") -and $_.name -match "\.zip$" -and $_.name -notmatch "cuda|vulkan|hip|sycl|cudart" } |
                Select-Object -First 1
        }

        if ($winAsset) {
            Write-Host "      Downloading $($winAsset.name)..." -ForegroundColor Gray
            Invoke-WebRequest -Uri $winAsset.browser_download_url -OutFile $BitNetZip -UseBasicParsing

            $zip = [System.IO.Compression.ZipFile]::OpenRead($BitNetZip)
            $utf8NoBom = New-Object System.Text.UTF8Encoding $false
            foreach ($entry in $zip.Entries) {
                $name = $entry.Name.ToLower()
                $isServer = ($name -eq "llama-server.exe" -or $name -eq "server.exe") -and $name -notmatch "rpc"
                if ($isServer -or $name -match "\.dll$") {
                    $destName = if ($isServer) { "llama-server.exe" } else { $entry.Name }
                    $destPath = "$BitNetDir\$destName"
                    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)
                    Write-Host "      Extracted $destName" -ForegroundColor Gray
                }
            }
            $zip.Dispose()

            if (Test-Path $BitNetExe) {
                # Write version.json alongside the binary so the in-app update checker
                # has a baseline to compare against GitHub releases.
                $tagName = $releaseInfo.tag_name
                $versionJson = "{`"version`":`"$tagName`",`"installed_at`":`"`"}"
                $utf8NoBom = New-Object System.Text.UTF8Encoding $false
                [System.IO.File]::WriteAllText("$BitNetDir\version.json", $versionJson, $utf8NoBom)
                Write-Host "      Wrote version.json ($tagName)." -ForegroundColor Gray
                $SizeMB = [math]::Round((Get-Item $BitNetExe).Length / 1MB, 1)
                Write-Host "      BitNet engine ready (llama-server.exe ${SizeMB} MB)." -ForegroundColor Green
            } else {
                Write-Host "      WARNING: zip downloaded but llama-server.exe not found inside." -ForegroundColor Yellow
                Write-Host "      Users will install the engine from within the app." -ForegroundColor Yellow
                Remove-Item -Path $BitNetDir -Recurse -Force -ErrorAction SilentlyContinue
            }
        } else {
            $names = ($releaseInfo.assets | ForEach-Object { $_.name }) -join ", "
            Write-Host "      No Windows x64 zip asset found. Available: $names" -ForegroundColor Yellow
            Write-Host "      Users will install the engine from within the app." -ForegroundColor Yellow
            Remove-Item -Path $BitNetDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    } catch {
        Write-Host "      WARNING: BitNet engine download failed: $_" -ForegroundColor Yellow
        Write-Host "      Users will install the engine from within the app." -ForegroundColor Yellow
        Remove-Item -Path $BitNetDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path $BitNetZip) { Remove-Item $BitNetZip -Force }
} else {
    $SizeMB = [math]::Round((Get-Item $BitNetExe).Length / 1MB, 1)
    Write-Host "[5/6] BitNet engine already cached (${SizeMB} MB)." -ForegroundColor Green
}

# -- Step 6: Run Tauri build with resources injected via --config ------------
# tauri.conf.json does NOT reference python_env.zip or bitnet_engine (so dev
# mode never needs them). Write config to a temp file — PS5.1 strips quotes
# from inline JSON arguments.
Write-Host "[6/6] Running tauri build (injecting bundled resources)..." -ForegroundColor Cyan
Set-Location $Root
$TempConfig = "$env:TEMP\tauri-release-config.json"

$hasBitNet     = Test-Path $BitNetExe
$hasPlaywright = Test-Path $PlaywrightZipOut

$resources = @{ "resources/python_env.zip" = "python_env.zip" }
if ($hasBitNet)     { $resources["resources/bitnet_engine"]          = "bitnet_engine" }
if ($hasPlaywright) { $resources["resources/playwright_browsers.zip"] = "playwright_browsers.zip" }

# Build JSON manually — PS5.1 ConvertTo-Json adds BOM and wraps values weirdly
$resJson = ($resources.Keys | ForEach-Object { "`"$_`":`"$($resources[$_])`"" }) -join ","
$configJson = "{`"bundle`":{`"resources`":{$resJson}}}"
[System.IO.File]::WriteAllText($TempConfig, $configJson, (New-Object System.Text.UTF8Encoding $false))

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
