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
#   5. Verifies / refreshes optional managed runtimes
#   6. Runs tauri build with release resources injected via --config
#      and packages the selected Windows installer profile
#
# The Application NSIS installer is self-contained for core app runtimes.
# The Supplemental EXE carries optional heavyweight local acceleration/browser
# payloads: Playwright browser assets and NVIDIA CUDA BitNet/llama.cpp DLLs.
# The FullOffline profile is preserved for diagnostics only after v1.10 testing
# showed that a ~2.3 GB MSI can fail on another Windows machine.
#
# Application keeps heavyweight GPU/browser payloads out of the main installer.
# ============================================================

param(
    [switch]$CleanPythonCache,
    [switch]$PythonOnly,
    [switch]$MusicOnly,
    [switch]$UseExistingRuntimeZips,
    [switch]$IncludePlaywrightBrowsers,
    [switch]$IncludeCudaBitnet,
    [ValidateSet("Standard", "Application", "Supplemental", "FullOffline")]
    [string]$PackageProfile = "Standard",
    [string]$BundleTargets = ""
)

# Use Continue so native exe stderr does not throw in PS5.1
$ErrorActionPreference = "Continue"

$Root              = Split-Path $PSScriptRoot -Parent
$Cache             = "$Root\.build-cache"
$PyEmbedDir        = "$Cache\python_embed"
$MusicPyEmbedDir   = "$Cache\python_music_embed"
$ResourceDir       = "$Root\src-tauri\resources"
$ZipOut            = "$ResourceDir\python_env.zip"
$MusicZipOut       = "$ResourceDir\python_music_env.zip"
$PlaywrightBrowsersDir = "$Cache\playwright_browsers"
$PlaywrightZipOut  = "$ResourceDir\playwright_browsers.zip"
$PythonReleaseDir  = "$Root\scripts\python-release"
$PythonRequirements = "$PythonReleaseDir\requirements\embedded.txt"
$MusicRequirements = "$PythonReleaseDir\requirements\music.txt"
$PythonWheelhouse  = "$Cache\python-wheelhouses\embedded"
$MusicWheelhouse   = "$Cache\python-wheelhouses\music"
$PythonWheelManifest = "$PythonReleaseDir\manifests\embedded.wheelhouse.json"
$MusicWheelManifest = "$PythonReleaseDir\manifests\music.wheelhouse.json"
$PythonInstalledManifest = "$PythonReleaseDir\manifests\embedded.installed.json"
$MusicInstalledManifest = "$PythonReleaseDir\manifests\music.installed.json"
$PythonManifestTool = "$PythonReleaseDir\generate-python-manifest.py"
$PythonWheelVerifier = "$PythonReleaseDir\verify-wheelhouse.py"
$PythonWorkloadMatrix = "$PythonReleaseDir\workload-matrix.json"

$PyVersion  = "3.11.9"
$PyEmbedUrl = "https://www.python.org/ftp/python/$PyVersion/python-$PyVersion-embed-amd64.zip"
$PyEmbedZip = "$Cache\python-embed.zip"
$PyEmbedSha256 = "009D6BF7E3B2DDCA3D784FA09F90FE54336D5B60F0E0F305C37F400BF83CFD3B"
$GetPipFile = "$Cache\get-pip.py"
$GetPipCandidates = @(
    @{
        Url = "https://bootstrap.pypa.io/pip/3.11/get-pip.py"
        Sha256 = "66904BCCB878E363DB6236EA900E6935E507DCB887E9F178F6212EDFE7F46A76"
    },
    @{
        Url = "https://bootstrap.pypa.io/get-pip.py"
        Sha256 = "A341E1A43E38001C551A1508A73FF23636A11970B61D901D9A1CAD2A18F57055"
    }
)

function Assert-FileSha256 {
    param(
        [string]$Path,
        [string]$Expected
    )
    if (-not (Test-Path $Path)) {
        throw "Required file is missing: $Path"
    }
    $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToUpperInvariant()
    if ($actual -ne $Expected.ToUpperInvariant()) {
        throw "SHA-256 mismatch for $Path. Expected $Expected but found $actual"
    }
}

function Assert-FileSha256Any {
    param(
        [string]$Path,
        [string[]]$Expected
    )
    if (-not (Test-Path $Path)) {
        throw "Required file is missing: $Path"
    }
    $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToUpperInvariant()
    $expectedUpper = $Expected | ForEach-Object { $_.ToUpperInvariant() }
    if ($expectedUpper -notcontains $actual) {
        throw "SHA-256 mismatch for $Path. Expected one of $($Expected -join ', ') but found $actual"
    }
}

function Get-SizeMB {
    param([string]$Path)
    [math]::Round((Get-Item -LiteralPath $Path).Length / 1MB, 0)
}

function Enable-EmbeddedPythonSite {
    param([string]$PythonDir)
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    Get-ChildItem -Path $PythonDir -Filter "*._pth" | ForEach-Object {
        $content = Get-Content $_.FullName -Raw
        $content = $content -replace "#import site", "import site"
        [System.IO.File]::WriteAllText($_.FullName, $content, $utf8NoBom)
    }
}

function Ensure-EmbeddedPip {
    param([string]$PythonExe)
    $pipTest = & $PythonExe -c "import pip; print('ok')" 2>$null
    if ($pipTest -eq "ok") {
        return
    }

    if (-not (Test-Path $GetPipFile)) {
        $downloadedGetPip = $false
        foreach ($candidate in $GetPipCandidates) {
            $tmpGetPip = "$GetPipFile.tmp"
            try {
                Invoke-WebRequest -Uri $candidate.Url -OutFile $tmpGetPip -UseBasicParsing
                Assert-FileSha256 $tmpGetPip $candidate.Sha256
                Move-Item -LiteralPath $tmpGetPip -Destination $GetPipFile -Force
                Write-Host "      Downloaded get-pip.py from $($candidate.Url)." -ForegroundColor Gray
                $downloadedGetPip = $true
                break
            } catch {
                Write-Host "      get-pip.py candidate failed ($($candidate.Url)): $_" -ForegroundColor Yellow
                Remove-Item -LiteralPath $tmpGetPip -Force -ErrorAction SilentlyContinue
            }
        }
        if (-not $downloadedGetPip) {
            Write-Host "Unable to download a verified get-pip.py candidate." -ForegroundColor Red
            exit 1
        }
    }
    Assert-FileSha256Any $GetPipFile ($GetPipCandidates | ForEach-Object { $_.Sha256 })
    & $PythonExe $GetPipFile --quiet
    if ($LASTEXITCODE -ne 0) {
        Write-Host "pip bootstrap failed for $PythonExe" -ForegroundColor Red
        exit 1
    }
}

New-Item -ItemType Directory -Force -Path $Cache | Out-Null
New-Item -ItemType Directory -Force -Path $ResourceDir | Out-Null

$IsApplicationProfile = $PackageProfile -eq "Application" -or $PackageProfile -eq "Standard"
$IsSupplementalProfile = $PackageProfile -eq "Supplemental"
$IsFullOfflineProfile = $PackageProfile -eq "FullOffline"
$EffectiveIncludePlaywrightBrowsers = $IncludePlaywrightBrowsers -or $IsFullOfflineProfile
$EffectiveIncludeCudaBitnet = $IncludeCudaBitnet -or $IsFullOfflineProfile

if ($IsSupplementalProfile) {
    Write-Host "Release package profile: Supplemental" -ForegroundColor Cyan
    Write-Host "Building More AI Supplemental only: NVIDIA CUDA BitNet DLLs and Playwright browsers." -ForegroundColor Cyan
    & "$PSScriptRoot\build-supplemental-installer.ps1"
    exit $LASTEXITCODE
}

if ([string]::IsNullOrWhiteSpace($BundleTargets)) {
    $ResolvedBundleTargets = if ($IsFullOfflineProfile) { "msi" } else { "nsis" }
} else {
    $ResolvedBundleTargets = $BundleTargets.Trim().ToLowerInvariant()
}

$AllowedBundleTargets = @("nsis", "msi", "msi,nsis")
if ($AllowedBundleTargets -notcontains $ResolvedBundleTargets) {
    Write-Host "Unsupported BundleTargets '$BundleTargets'. Allowed values: nsis, msi, msi,nsis." -ForegroundColor Red
    exit 1
}

if ($IsFullOfflineProfile -and $ResolvedBundleTargets -ne "msi") {
    Write-Host "FullOffline packages the oversized offline payload through split embedded CAB MSI packaging. Use BundleTargets 'msi' for this profile." -ForegroundColor Red
    exit 1
}

Write-Host "Release package profile: $PackageProfile" -ForegroundColor Cyan
Write-Host "Bundle targets: $ResolvedBundleTargets" -ForegroundColor Cyan
if ($IsApplicationProfile) {
    Write-Host "Application profile builds the main More AI Application installer without Playwright/CUDA supplemental payloads." -ForegroundColor Cyan
}
if ($IsFullOfflineProfile) {
    Write-Host "FullOffline includes Playwright browsers and NVIDIA CUDA BitNet runtime files. This profile is diagnostic only; prefer Application + Supplemental." -ForegroundColor Yellow
}

function Convert-FullOfflineWixSource {
    param(
        [string]$SourcePath,
        [string]$DestinationPath
    )

    if (-not (Test-Path $SourcePath)) {
        throw "Generated WiX source is missing: $SourcePath"
    }

    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    $wxs = [System.IO.File]::ReadAllText($SourcePath)
    $singleCab = '        <Media Id="1" Cabinet="app.cab" EmbedCab="yes" />'
    if ($wxs.IndexOf($singleCab, [StringComparison]::Ordinal) -lt 0) {
        throw "Generated WiX source does not contain the expected single-CAB media row."
    }

    $splitCab = @(
        '        <Media Id="1" Cabinet="app.cab" EmbedCab="yes" />',
        '        <Media Id="2" Cabinet="bitnet.cab" EmbedCab="yes" />',
        '        <Media Id="3" Cabinet="python.cab" EmbedCab="yes" />',
        '        <Media Id="4" Cabinet="music.cab" EmbedCab="yes" />',
        '        <Media Id="5" Cabinet="browser.cab" EmbedCab="yes" />'
    ) -join [Environment]::NewLine
    $wxs = $wxs.Replace($singleCab, $splitCab)

    $diskAssignments = @(
        @{ Name = "bitnet_engine.zip"; DiskId = "2" },
        @{ Name = "python_env.zip"; DiskId = "3" },
        @{ Name = "python_music_env.zip"; DiskId = "4" },
        @{ Name = "playwright_browsers.zip"; DiskId = "5" },
        @{ Name = "ffmpeg.exe"; DiskId = "5" }
    )

    foreach ($assignment in $diskAssignments) {
        $fileName = [regex]::Escape($assignment.Name)
        $pattern = "(<File\b(?=[^>]*Source=""[^""]*$fileName"")(?=[^>]*(?:/>|>)))([^>]*)(/>)"
        $diskId = $assignment.DiskId
        if (-not ([regex]::IsMatch($wxs, $pattern))) {
            throw "Unable to find WiX File row for $($assignment.Name)."
        }
        $wxs = [regex]::Replace(
            $wxs,
            $pattern,
            {
                param($match)
                if ($match.Groups[2].Value -match '\bDiskId=') {
                    return $match.Value
                }
                return $match.Groups[1].Value + $match.Groups[2].Value + ' DiskId="' + $diskId + '" ' + $match.Groups[3].Value
            },
            1
        )
        $verifyPattern = "<File\b(?=[^>]*Source=""[^""]*$fileName"")(?=[^>]*DiskId=""$diskId"")"
        if (-not ([regex]::IsMatch($wxs, $verifyPattern))) {
            throw "Unable to assign WiX DiskId $diskId to $($assignment.Name)."
        }
    }

    [System.IO.File]::WriteAllText($DestinationPath, $wxs, $utf8NoBom)
}

function Invoke-FullOfflineSplitCabMsi {
    param(
        [DateTime]$BuildStartedAt
    )

    $tauriConfigPath = Join-Path $Root "src-tauri\tauri.conf.json"
    $tauriConfig = Get-Content -LiteralPath $tauriConfigPath -Raw | ConvertFrom-Json
    $productName = [string]$tauriConfig.productName
    $productVersion = [string]$tauriConfig.version

    $wixDir = Join-Path $Root "src-tauri\target\release\wix\x64"
    $sourceWxs = Join-Path $wixDir "main.wxs"
    $splitWxs = Join-Path $wixDir "main.fulloffline-splitcab.wxs"
    $splitObj = Join-Path $wixDir "main.fulloffline-splitcab.wixobj"
    $localeWxl = Join-Path $wixDir "locale.wxl"
    $bundleMsiDir = Join-Path $Root "src-tauri\target\release\bundle\msi"
    $finalMsi = Join-Path $bundleMsiDir "${productName}_${productVersion}_x64_en-US.msi"

    if (-not (Test-Path $sourceWxs)) {
        throw "Tauri did not generate the WiX source needed for FullOffline MSI packaging."
    }
    $sourceInfo = Get-Item -LiteralPath $sourceWxs
    if ($sourceInfo.LastWriteTime -lt $BuildStartedAt.AddSeconds(-2)) {
        throw "Generated WiX source is stale; refusing to package FullOffline MSI from an older build."
    }
    if (-not (Test-Path $localeWxl)) {
        throw "Tauri did not generate the WiX locale file needed for FullOffline MSI packaging."
    }

    $wixToolDir = Join-Path $env:LOCALAPPDATA "tauri\WixTools314"
    $candleExe = Join-Path $wixToolDir "candle.exe"
    $lightExe = Join-Path $wixToolDir "light.exe"
    if (-not (Test-Path $candleExe)) {
        throw "WiX candle.exe is missing: $candleExe"
    }
    if (-not (Test-Path $lightExe)) {
        throw "WiX light.exe is missing: $lightExe"
    }

    New-Item -ItemType Directory -Force -Path $bundleMsiDir | Out-Null
    Convert-FullOfflineWixSource -SourcePath $sourceWxs -DestinationPath $splitWxs

    Write-Host "      Building FullOffline split-CAB MSI..." -ForegroundColor Cyan
    & $candleExe -nologo -arch x64 -ext WixUIExtension -out $splitObj $splitWxs
    if ($LASTEXITCODE -ne 0) {
        throw "WiX candle.exe failed while compiling FullOffline split-CAB MSI."
    }

    & $lightExe -nologo -spdb -ext WixUIExtension -cultures:en-us -loc $localeWxl -out $finalMsi $splitObj
    if ($LASTEXITCODE -ne 0) {
        throw "WiX light.exe failed while linking FullOffline split-CAB MSI."
    }

    $finalMB = [math]::Round((Get-Item -LiteralPath $finalMsi).Length / 1MB, 0)
    Write-Host "      FullOffline split-CAB MSI ready (${finalMB} MB)." -ForegroundColor Green
    return $finalMsi
}

if ($CleanPythonCache -and $UseExistingRuntimeZips) {
    Write-Host "CleanPythonCache cannot be used with UseExistingRuntimeZips." -ForegroundColor Red
    exit 1
}

if ($CleanPythonCache -and (Test-Path $PyEmbedDir)) {
    Write-Host "[clean] Removing cached embedded Python..." -ForegroundColor Cyan
    Remove-Item -LiteralPath $PyEmbedDir -Recurse -Force
}
if ($CleanPythonCache -and (Test-Path $MusicPyEmbedDir)) {
    Write-Host "[clean] Removing cached ACE-Step music Python..." -ForegroundColor Cyan
    Remove-Item -LiteralPath $MusicPyEmbedDir -Recurse -Force
}

if ($UseExistingRuntimeZips -and $MusicOnly) {
    Write-Host "MusicOnly cannot be used with UseExistingRuntimeZips." -ForegroundColor Red
    exit 1
}

function Assert-RequiredReleaseFile {
    param(
        [string]$Path,
        [string]$Message
    )
    if (-not (Test-Path $Path)) {
        throw "$Message Missing: $Path"
    }
}

$RequiredStaticReleaseFiles = @(
    @{ Path = "$ResourceDir\model_registry.json"; Message = "Required release resource is absent." },
    @{ Path = "$ResourceDir\model_manifest.fallback.json"; Message = "Required release resource is absent." },
    @{ Path = "$ResourceDir\dependency_manifest.json"; Message = "Required release resource is absent." },
    @{ Path = "$ResourceDir\bee_templates.json"; Message = "Required release resource is absent." },
    @{ Path = "$ResourceDir\shell_skills.json"; Message = "Required release resource is absent." }
)

foreach ($item in $RequiredStaticReleaseFiles) {
    Assert-RequiredReleaseFile -Path $item.Path -Message $item.Message
}

if ($UseExistingRuntimeZips) {
    Write-Host "[1/6] Reusing existing runtime zips from src-tauri/resources..." -ForegroundColor Cyan

    # ── Reassemble python_music_env.zip from split parts if the zip is missing ──
    # The zip is split into .001/.002/... parts in src-tauri/resources/splits/ so
    # each part stays under GitHub's 100 MB file size limit.
    $SplitsDir = "$Root\src-tauri\resources\splits"
    if (-not (Test-Path $MusicZipOut) -or (Get-Item $MusicZipOut).Length -lt 1MB) {
        $parts = Get-ChildItem -Path $SplitsDir -Filter "python_music_env.zip.*" -ErrorAction SilentlyContinue |
                 Sort-Object Name
        if ($parts -and $parts.Count -gt 0) {
            Write-Host "      Reassembling python_music_env.zip from $($parts.Count) split parts..." -ForegroundColor Cyan
            $outStream = [System.IO.File]::OpenWrite($MusicZipOut)
            foreach ($part in $parts) {
                $inStream = [System.IO.File]::OpenRead($part.FullName)
                $inStream.CopyTo($outStream)
                $inStream.Close()
            }
            $outStream.Close()
            $sz = [math]::Round((Get-Item $MusicZipOut).Length / 1MB, 0)
            Write-Host "      python_music_env.zip reassembled ($sz MB)." -ForegroundColor Green
        } else {
            Write-Host "      WARNING: No split parts found in $SplitsDir and python_music_env.zip is missing." -ForegroundColor Yellow
        }
    }

    Assert-RequiredReleaseFile -Path $ZipOut -Message "Missing python_env.zip. Run without -UseExistingRuntimeZips after resolving the reviewed wheelhouse."
    Assert-RequiredReleaseFile -Path $MusicZipOut -Message "Missing ACE-Step music runtime. Add split parts to src-tauri/resources/splits/ or run scripts/python-release/resolve-wheelhouse.ps1 -Environment music."
    Write-Host "      python_env.zip present ($(Get-SizeMB $ZipOut) MB)." -ForegroundColor Green
    Write-Host "      python_music_env.zip present ($(Get-SizeMB $MusicZipOut) MB)." -ForegroundColor Green
    if (Test-Path $PlaywrightZipOut) {
        $playwrightMode = if ($EffectiveIncludePlaywrightBrowsers) {
            "will be bundled"
        } else {
            "available; skipped by default to keep the NSIS installer under payload limits"
        }
        Write-Host "      playwright_browsers.zip present ($(Get-SizeMB $PlaywrightZipOut) MB) - $playwrightMode." -ForegroundColor Green
    } else {
        Write-Host "      WARNING: playwright_browsers.zip is missing; browser automation will require guided setup." -ForegroundColor Yellow
    }
    if ($PythonOnly) {
        Write-Host "Runtime zip reuse check complete." -ForegroundColor Green
        exit 0
    }
} else {

# -- Step 1: Download Python embeddable --------------------------------------
if (-not (Test-Path "$PyEmbedDir\python.exe")) {
    Write-Host "[1/6] Downloading Python $PyVersion embeddable..." -ForegroundColor Cyan
    if (-not (Test-Path $PyEmbedZip)) {
        Invoke-WebRequest -Uri $PyEmbedUrl -OutFile $PyEmbedZip -UseBasicParsing
    }
    Assert-FileSha256 $PyEmbedZip $PyEmbedSha256
    Write-Host "      Extracting..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $PyEmbedDir | Out-Null
    Expand-Archive -LiteralPath $PyEmbedZip -DestinationPath $PyEmbedDir -Force

    # Patch ._pth to enable site-packages (required for pip to work)
    # Must write without BOM - PS5.1 -Encoding UTF8 adds BOM which breaks Python path init
    Enable-EmbeddedPythonSite $PyEmbedDir
    Write-Host "      Python embeddable ready." -ForegroundColor Green
} else {
    Write-Host "[1/6] Python embeddable already cached." -ForegroundColor Green
}

$PyExe = "$PyEmbedDir\python.exe"

# -- Step 2: Bootstrap pip ---------------------------------------------------
# Test by checking if pip is importable (avoids 2>&1 stderr issue in PS5.1)
$pipTest = & $PyExe -c "import pip; print('ok')" 2>$null
if ($pipTest -ne "ok") {
    Write-Host "[2/6] Bootstrapping pip..." -ForegroundColor Cyan
    Ensure-EmbeddedPip $PyExe
    Write-Host "      pip ready." -ForegroundColor Green
} else {
    Write-Host "[2/6] pip already present." -ForegroundColor Green
}

# -- Step 3: Install reviewed embedded-runtime packages -----------------------
if (-not $MusicOnly) {
Write-Host "[3/6] Verifying reviewed embedded Python wheelhouse..." -ForegroundColor Cyan
if (-not (Test-Path $PythonWheelManifest)) {
    Write-Host "Reviewed wheelhouse manifest is missing: $PythonWheelManifest" -ForegroundColor Red
    Write-Host "Run scripts/python-release/resolve-wheelhouse.ps1 -Environment embedded, review the manifest, and retry." -ForegroundColor Yellow
    exit 1
}
& $PyExe $PythonWheelVerifier --wheelhouse $PythonWheelhouse --manifest $PythonWheelManifest
if ($LASTEXITCODE -ne 0) {
    Write-Host "Embedded Python wheelhouse verification failed" -ForegroundColor Red; exit 1
}

Write-Host "      Installing reviewed packages from local wheelhouse..." -ForegroundColor Gray
& $PyExe -m pip install --quiet --no-index --find-links $PythonWheelhouse --requirement $PythonRequirements
if ($LASTEXITCODE -ne 0) {
    Write-Host "Reviewed embedded Python package installation failed" -ForegroundColor Red; exit 1
}
& $PyExe -m pip check
if ($LASTEXITCODE -ne 0) {
    Write-Host "Embedded Python dependency consistency check failed" -ForegroundColor Red; exit 1
}
& $PyExe $PythonManifestTool --output $PythonInstalledManifest --matrix $PythonWorkloadMatrix --environment embedded
if ($LASTEXITCODE -ne 0) {
    Write-Host "Embedded Python import smoke test failed" -ForegroundColor Red; exit 1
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
Write-Host "[4/6] Packaging python_env.zip (may take several minutes)..." -ForegroundColor Cyan
if (Test-Path $ZipOut) { Remove-Item $ZipOut -Force }
Compress-Archive -Path "$PyEmbedDir\*" -DestinationPath $ZipOut -CompressionLevel Optimal
$SizeMB = [math]::Round((Get-Item $ZipOut).Length / 1MB, 0)
Write-Host "      python_env.zip created ($SizeMB MB)" -ForegroundColor Green
} else {
    Write-Host "[3/6] MusicOnly selected; skipping shared python_env.zip rebuild." -ForegroundColor Cyan
    if (-not (Test-Path $ZipOut)) {
        Write-Host "      WARNING: shared python_env.zip is missing; final installer build will fail until it exists." -ForegroundColor Yellow
    }
}

# -- Step 5: Package isolated ACE-Step music runtime -------------------------
Write-Host "[5/7] Packaging ACE-Step music runtime..." -ForegroundColor Cyan
if (-not (Test-Path $MusicWheelManifest)) {
    Write-Host "Reviewed music wheelhouse manifest is missing: $MusicWheelManifest" -ForegroundColor Red
    Write-Host "Run scripts/python-release/resolve-wheelhouse.ps1 -Environment music, review the manifest, and retry." -ForegroundColor Yellow
    exit 1
}
& $PyExe $PythonWheelVerifier --wheelhouse $MusicWheelhouse --manifest $MusicWheelManifest
if ($LASTEXITCODE -ne 0) {
    Write-Host "ACE-Step music wheelhouse verification failed" -ForegroundColor Red; exit 1
}

if (-not (Test-Path "$MusicPyEmbedDir\python.exe")) {
    Write-Host "      Creating isolated ACE-Step Python runtime..." -ForegroundColor Gray
    New-Item -ItemType Directory -Force -Path $MusicPyEmbedDir | Out-Null
    Expand-Archive -LiteralPath $PyEmbedZip -DestinationPath $MusicPyEmbedDir -Force
    Enable-EmbeddedPythonSite $MusicPyEmbedDir
}
$MusicPyExe = "$MusicPyEmbedDir\python.exe"
Ensure-EmbeddedPip $MusicPyExe

Write-Host "      Installing ACE-Step packages from reviewed local wheelhouse..." -ForegroundColor Gray
$musicArtifacts = Get-ChildItem -Path $MusicWheelhouse -File | Where-Object {
    $_.Name -match '\.(whl|zip|tar\.gz)$'
} | ForEach-Object { $_.FullName }
if (-not $musicArtifacts -or $musicArtifacts.Count -eq 0) {
    Write-Host "ACE-Step music wheelhouse has no installable artifacts: $MusicWheelhouse" -ForegroundColor Red
    exit 1
}
& $MusicPyExe -m pip install --quiet --no-index --find-links $MusicWheelhouse $musicArtifacts
if ($LASTEXITCODE -ne 0) {
    Write-Host "Reviewed ACE-Step music package installation failed" -ForegroundColor Red; exit 1
}
& $MusicPyExe -m pip check
if ($LASTEXITCODE -ne 0) {
    Write-Host "ACE-Step music dependency consistency check failed" -ForegroundColor Red; exit 1
}
& $MusicPyExe $PythonManifestTool --output $MusicInstalledManifest --matrix $PythonWorkloadMatrix --environment music
if ($LASTEXITCODE -ne 0) {
    Write-Host "ACE-Step music import smoke test failed" -ForegroundColor Red; exit 1
}

if (Test-Path $MusicZipOut) { Remove-Item $MusicZipOut -Force }
Compress-Archive -Path "$MusicPyEmbedDir\*" -DestinationPath $MusicZipOut -CompressionLevel Optimal
$MusicSizeMB = [math]::Round((Get-Item $MusicZipOut).Length / 1MB, 0)
Write-Host "      python_music_env.zip created ($MusicSizeMB MB)" -ForegroundColor Green

if ($PythonOnly -or $MusicOnly) {
    Write-Host "Python-only release bundle complete." -ForegroundColor Green
    exit 0
}

}

# -- Step 5b: Download FFmpeg binary (soft-fail) ------------------------------
# FFmpeg is needed for recording, voice, music export, and media features.
# Downloaded from gyan.dev GitHub releases and bundled as ffmpeg.exe.
Write-Host "[5b/7] Downloading FFmpeg..." -ForegroundColor Cyan
$FfmpegExe = "$ResourceDir\ffmpeg.exe"
$FfmpegZip = "$Cache\ffmpeg.zip"

if (Test-Path $FfmpegExe) {
    $FfmpegMB = [math]::Round((Get-Item $FfmpegExe).Length / 1MB, 1)
    Write-Host "[5b/7] FFmpeg already cached ($FfmpegMB MB)." -ForegroundColor Green
} else {
    try {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $FfmpegUrl = "https://github.com/GyanD/codexffmpeg/releases/download/7.1.1/ffmpeg-7.1.1-essentials_build.zip"
        Write-Host "      Downloading FFmpeg 7.1.1 essentials..." -ForegroundColor Gray
        Invoke-WebRequest -Uri $FfmpegUrl -OutFile $FfmpegZip -UseBasicParsing
        $FfmpegArchive = [System.IO.Compression.ZipFile]::OpenRead($FfmpegZip)
        $FfmpegEntry = $FfmpegArchive.Entries | Where-Object { $_.Name -eq "ffmpeg.exe" } | Select-Object -First 1
        if ($FfmpegEntry) {
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($FfmpegEntry, $FfmpegExe, $true)
        }
        $FfmpegArchive.Dispose()
        if (Test-Path $FfmpegZip) { Remove-Item $FfmpegZip -Force }
        if (Test-Path $FfmpegExe) {
            $FfmpegMB = [math]::Round((Get-Item $FfmpegExe).Length / 1MB, 1)
            Write-Host "      ffmpeg.exe ready ($FfmpegMB MB)." -ForegroundColor Green
        } else {
            Write-Host "      WARNING: ffmpeg.exe not found in zip. Media features need guided setup." -ForegroundColor Yellow
        }
    } catch {
        Write-Host "      WARNING: FFmpeg download failed: $_" -ForegroundColor Yellow
        if (Test-Path $FfmpegZip) { Remove-Item $FfmpegZip -Force -ErrorAction SilentlyContinue }
    }
}

# -- Step 6: Download BitNet engine binary (soft-fail) -----------------------
# The bitnet.cpp llama-server.exe is bundled into the installer so users
# never need to download the engine separately after install.
# If Microsoft has not yet published a pre-built Windows binary this step
# warns and continues — users will download via the in-app button instead.
Write-Host "[6/7] Downloading BitNet engine binary..." -ForegroundColor Cyan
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
    Write-Host "[6/7] BitNet engine already cached (${SizeMB} MB)." -ForegroundColor Green
}

$BitNetBundleSource = $null
$BitNetBundleDestination = "bitnet_engine"
$BitNetStagingDir = "$Root\src-tauri\target\release\release-resources\bitnet_engine"
$BitNetZipBundleOut = "$Root\src-tauri\target\release\release-resources\bitnet_engine.zip"
$CudaBitNetDlls = @("ggml-cuda.dll", "cublas64_12.dll", "cublasLt64_12.dll", "cudart64_12.dll")
if (Test-Path $BitNetExe) {
    $stagingParent = Split-Path -Parent $BitNetStagingDir
    New-Item -ItemType Directory -Force -Path $stagingParent | Out-Null
    if (Test-Path $BitNetStagingDir) {
        Remove-Item -LiteralPath $BitNetStagingDir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $BitNetStagingDir | Out-Null

    $bitnetRoot = (Resolve-Path -LiteralPath $BitNetDir).Path
    $copiedBytes = [int64]0
    $skippedCudaBytes = [int64]0
    $copiedCount = 0
    $skippedCudaCount = 0
    $bitnetFiles = Get-ChildItem -LiteralPath $BitNetDir -Recurse -File
    foreach ($bitnetFile in $bitnetFiles) {
        $relative = $bitnetFile.FullName.Substring($bitnetRoot.Length)
        while ($relative.StartsWith("\") -or $relative.StartsWith("/")) {
            $relative = $relative.Substring(1)
        }
        if ((-not $EffectiveIncludeCudaBitnet) -and ($CudaBitNetDlls -contains $bitnetFile.Name)) {
            $skippedCudaBytes += [int64]$bitnetFile.Length
            $skippedCudaCount += 1
        } else {
            $destPath = Join-Path $BitNetStagingDir $relative
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destPath) | Out-Null
            Copy-Item -LiteralPath $bitnetFile.FullName -Destination $destPath -Force
            $copiedBytes += [int64]$bitnetFile.Length
            $copiedCount += 1
        }
    }
    $BitNetBundleSource = "target/release/release-resources/bitnet_engine"
    $copiedMB = [math]::Round($copiedBytes / 1MB, 1)
    Write-Host "      Staged BitNet release engine ($copiedCount files, ${copiedMB} MB)." -ForegroundColor Green
    if ($skippedCudaCount -gt 0) {
        $skippedMB = [math]::Round($skippedCudaBytes / 1MB, 1)
        Write-Host "      Skipped CUDA BitNet DLLs by default ($skippedCudaCount files, ${skippedMB} MB). Use -IncludeCudaBitnet only for a separate oversized CUDA package." -ForegroundColor Yellow
    }
    if ($IsFullOfflineProfile) {
        if (Test-Path $BitNetZipBundleOut) {
            Remove-Item -LiteralPath $BitNetZipBundleOut -Force
        }
        Write-Host "      Compressing FullOffline BitNet/CUDA runtime payload..." -ForegroundColor Cyan
        Compress-Archive -Path "$BitNetStagingDir\*" -DestinationPath $BitNetZipBundleOut -CompressionLevel Optimal
        $zipMB = [math]::Round((Get-Item -LiteralPath $BitNetZipBundleOut).Length / 1MB, 1)
        $BitNetBundleSource = "target/release/release-resources/bitnet_engine.zip"
        $BitNetBundleDestination = "bitnet_engine.zip"
        Write-Host "      FullOffline BitNet runtime zip ready (${zipMB} MB)." -ForegroundColor Green
    }
}

# -- Step 7: Run Tauri build with resources injected via --config ------------
# tauri.conf.json does NOT reference python_env.zip or bitnet_engine (so dev
# mode never needs them). Write config to a temp file — PS5.1 strips quotes
# from inline JSON arguments.
Write-Host "[7/7] Running tauri build (injecting bundled resources)..." -ForegroundColor Cyan
Set-Location $Root
$TempConfig = "$env:TEMP\tauri-release-config.json"

$hasBitNet     = ($null -ne $BitNetBundleSource)
$hasPlaywright = $EffectiveIncludePlaywrightBrowsers -and (Test-Path $PlaywrightZipOut)

$resources = @{}

function Add-BundleResource {
    param(
        [string]$Source,
        [string]$Destination,
        [bool]$Required
    )
    $sourcePath = Join-Path "$Root\src-tauri" $Source
    if (Test-Path $sourcePath) {
        $script:resources[$Source] = $Destination
        return
    }
    if ($Required) {
        Write-Host "Required release resource missing: $sourcePath" -ForegroundColor Red
        exit 1
    }
    Write-Host "      Optional release resource not present: $Source" -ForegroundColor Yellow
}

Add-BundleResource "resources/python_env.zip" "python_env.zip" $true
Add-BundleResource "resources/python_music_env.zip" "python_music_env.zip" $true
Add-BundleResource "resources/model_registry.json" "model_registry.json" $true
Add-BundleResource "resources/model_manifest.fallback.json" "model_manifest.fallback.json" $true
Add-BundleResource "resources/dependency_manifest.json" "dependency_manifest.json" $true
Add-BundleResource "resources/bee_templates.json" "bee_templates.json" $true
Add-BundleResource "resources/shell_skills.json" "shell_skills.json" $true
if ($hasBitNet)     { Add-BundleResource $BitNetBundleSource $BitNetBundleDestination $false }
if ($hasPlaywright) { Add-BundleResource "resources/playwright_browsers.zip" "playwright_browsers.zip" $false }
if ((-not $EffectiveIncludePlaywrightBrowsers) -and (Test-Path $PlaywrightZipOut)) {
    Write-Host "      Optional release resource skipped by default: resources/playwright_browsers.zip. Use -IncludePlaywrightBrowsers for a separate offline browser-automation package." -ForegroundColor Yellow
}
Add-BundleResource "resources/MicrosoftEdgeWebView2RuntimeInstallerX64.exe" "MicrosoftEdgeWebView2RuntimeInstallerX64.exe" $false
Add-BundleResource "resources/MicrosoftEdgeWebview2Setup.exe" "MicrosoftEdgeWebview2Setup.exe" $false
Add-BundleResource "resources/ffmpeg" "ffmpeg" $false
Add-BundleResource "resources/ffmpeg.exe" "ffmpeg.exe" $false

Write-Host "      Release resources:" -ForegroundColor Gray
$resources.Keys | Sort-Object | ForEach-Object {
    Write-Host "        $_ -> $($resources[$_])" -ForegroundColor Gray
}

# Build JSON manually — PS5.1 ConvertTo-Json adds BOM and wraps values weirdly
$resJson = ($resources.Keys | ForEach-Object { "`"$_`":`"$($resources[$_])`"" }) -join ","
$configJson = "{`"bundle`":{`"resources`":{$resJson}}}"
[System.IO.File]::WriteAllText($TempConfig, $configJson, (New-Object System.Text.UTF8Encoding $false))

$BuildStartedAt = Get-Date
npx tauri build --bundles $ResolvedBundleTargets --config $TempConfig
if ($LASTEXITCODE -ne 0) {
    if ($IsFullOfflineProfile -and $ResolvedBundleTargets -eq "msi") {
        Write-Host "      Tauri MSI packaging failed on the oversized FullOffline payload; attempting split-CAB MSI packaging from the generated WiX source." -ForegroundColor Yellow
    } else {
        Write-Host "Tauri build failed" -ForegroundColor Red; exit 1
    }
}

if ($IsFullOfflineProfile -and $ResolvedBundleTargets -eq "msi") {
    try {
        Invoke-FullOfflineSplitCabMsi -BuildStartedAt $BuildStartedAt | Out-Null
    } catch {
        Write-Host "FullOffline split-CAB MSI packaging failed: $_" -ForegroundColor Red
        exit 1
    }
}

Write-Host ""
Write-Host "Build complete. Installer artifacts:" -ForegroundColor Green
$BundleDir = Join-Path $Root "src-tauri\target\release\bundle"
if (Test-Path $BundleDir) {
    if ($IsApplicationProfile) {
        $tauriConfigPath = Join-Path $Root "src-tauri\tauri.conf.json"
        $tauriConfig = Get-Content -LiteralPath $tauriConfigPath -Raw | ConvertFrom-Json
        $version = [string]$tauriConfig.version
        $sourceInstaller = Join-Path $BundleDir "nsis\More AI by Trier OS_$version`_x64-setup.exe"
        $applicationInstaller = Join-Path $BundleDir "nsis\More AI Application_$version`_x64-setup.exe"
        if (Test-Path $sourceInstaller) {
            if (Test-Path $applicationInstaller) {
                Remove-Item -LiteralPath $applicationInstaller -Force
            }
            try {
                New-Item -ItemType HardLink -Path $applicationInstaller -Target $sourceInstaller | Out-Null
                Write-Host "  Application installer alias: $applicationInstaller" -ForegroundColor Green
            } catch {
                Copy-Item -LiteralPath $sourceInstaller -Destination $applicationInstaller -Force
                Write-Host "  Application installer copy: $applicationInstaller" -ForegroundColor Green
            }
        }
    }

    Get-ChildItem $BundleDir -Recurse -Include "*.msi","*.exe" | ForEach-Object {
        Write-Host "  $($_.FullName)  ($([math]::Round($_.Length/1MB,0)) MB)"
    }

    $GeneratedAt = (Get-Date).ToUniversalTime().ToString("o")
    $Utf8NoBom = New-Object System.Text.UTF8Encoding $false

    function New-ResourceManifestEntry {
        param(
            [string]$Source,
            [string]$Destination
        )
        $sourcePath = Join-Path "$Root\src-tauri" $Source
        $item = Get-Item -LiteralPath $sourcePath
        if ($item.PSIsContainer) {
            $files = @(Get-ChildItem -LiteralPath $sourcePath -Recurse -File)
            $totalBytes = ($files | Measure-Object -Property Length -Sum).Sum
            if ($null -eq $totalBytes) { $totalBytes = 0 }
            return [ordered]@{
                source = $Source
                destination = $Destination
                type = "directory"
                size_bytes = [int64]$totalBytes
                file_count = $files.Count
                sha256 = $null
            }
        }
        return [ordered]@{
            source = $Source
            destination = $Destination
            type = "file"
            size_bytes = [int64]$item.Length
            file_count = 1
            sha256 = (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash.ToUpperInvariant()
        }
    }

    $resourceManifest = [ordered]@{
        generated_at = $GeneratedAt
        bundle_dir = $BundleDir
        package_profile = $PackageProfile
        bundle_targets = $ResolvedBundleTargets
        includes_playwright_browsers = [bool]$hasPlaywright
        includes_cuda_bitnet = [bool]$EffectiveIncludeCudaBitnet
        resources = @($resources.Keys | Sort-Object | ForEach-Object {
            New-ResourceManifestEntry -Source $_ -Destination $resources[$_]
        })
    }
    $resourceManifestPath = Join-Path $BundleDir "release-resources-manifest.json"
    [System.IO.File]::WriteAllText(
        $resourceManifestPath,
        ($resourceManifest | ConvertTo-Json -Depth 8),
        $Utf8NoBom
    )
    Write-Host "  Resource manifest: $resourceManifestPath" -ForegroundColor Green

    $artifactRows = @(Get-ChildItem $BundleDir -Recurse -Include "*.msi","*.exe" | Sort-Object FullName | ForEach-Object {
        [ordered]@{
            kind = if ($_.Extension -ieq ".msi") { "msi" } else { "nsis_exe" }
            path = $_.FullName
            file_name = $_.Name
            size_bytes = [int64]$_.Length
            size_mb = [math]::Round($_.Length / 1MB, 2)
            sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToUpperInvariant()
        }
    })
    $artifactManifest = [ordered]@{
        generated_at = $GeneratedAt
        bundle_dir = $BundleDir
        package_profile = $PackageProfile
        bundle_targets = $ResolvedBundleTargets
        recommended_installer = if ($IsFullOfflineProfile) { "msi_full_offline_diagnostic_only" } elseif ($IsApplicationProfile) { "more_ai_application_nsis_exe" } else { "nsis_exe" }
        supplemental_installer = if ($IsApplicationProfile) { "build with .\scripts\build-release.ps1 -PackageProfile Supplemental" } else { $null }
        msi_release_status = if ($IsFullOfflineProfile) { "diagnostic_only_failed_external_install_validation" } else { "not_primary_release_path" }
        artifacts = $artifactRows
    }
    $artifactManifestPath = Join-Path $BundleDir "release-artifacts.json"
    [System.IO.File]::WriteAllText(
        $artifactManifestPath,
        ($artifactManifest | ConvertTo-Json -Depth 8),
        $Utf8NoBom
    )
    Write-Host "  Artifact manifest: $artifactManifestPath" -ForegroundColor Green
}
