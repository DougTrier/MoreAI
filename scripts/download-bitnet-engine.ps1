# scripts/download-bitnet-engine.ps1
# ============================================================
# DEV-MODE HELPER - downloads llama-server.exe from the latest
# ggerganov/llama.cpp release into src-tauri/resources/bitnet_engine.
#
# Use -Force to refresh an existing engine.
# Use -InstallLocal to also update ~/.more_ai/bitnet_engine, which is the
# runtime path the installed/dev app prefers when it already exists.
# ============================================================

param(
    [switch]$Force,
    [switch]$InstallLocal
)

$ErrorActionPreference = "Continue"

$Root           = Split-Path $PSScriptRoot -Parent
$ResourceDir    = "$Root\src-tauri\resources"
$BitNetDir      = "$ResourceDir\bitnet_engine"
$BitNetExe      = "$BitNetDir\llama-server.exe"
$LocalBitNetDir = "$env:USERPROFILE\.more_ai\bitnet_engine"
$LocalBitNetExe = "$LocalBitNetDir\llama-server.exe"
$Cache          = "$Root\.build-cache"
$BitNetZip      = "$Cache\bitnet_engine.zip"

New-Item -ItemType Directory -Force -Path $Cache       | Out-Null
New-Item -ItemType Directory -Force -Path $ResourceDir | Out-Null

if ((Test-Path $BitNetExe) -and -not $Force) {
    $SizeMB = [math]::Round((Get-Item $BitNetExe).Length / 1MB, 1)
    Write-Host "[BitNet] Engine already present: llama-server.exe (${SizeMB} MB)" -ForegroundColor Green
    Write-Host "[BitNet] Re-run with -Force to download a fresh engine." -ForegroundColor Gray
    exit 0
}

function Test-WinX64Zip {
    param([string]$Name)
    return ($Name -match "win" -and $Name -match "x64|amd64" -and $Name -match "\.zip$")
}

function Test-CudaAsset {
    param([string]$Name)
    return ((Test-WinX64Zip $Name) -and $Name -match "^llama-" -and $Name -match "cuda|cublas|cu12" -and $Name -notmatch "cudart|hip|rocm")
}

function Test-CudaRuntimeAsset {
    param([string]$Name)
    return ((Test-WinX64Zip $Name) -and $Name -match "cudart|cuda-runtime|cublas")
}

function Test-VulkanAsset {
    param([string]$Name)
    return ((Test-WinX64Zip $Name) -and $Name -match "vulkan")
}

function Test-CpuAsset {
    param([string]$Name)
    return ((Test-WinX64Zip $Name) -and $Name -match "cpu|avx2|avx" -and $Name -notmatch "cuda|vulkan|hip|rocm|sycl|cudart")
}

function Get-CudaMarker {
    param([string]$Name)
    if ($Name -match "(cu\d+(?:\.\d+)?)") {
        return $Matches[1]
    }
    if ($Name -match "cuda-(\d+(?:\.\d+)?)") {
        return "cuda-$($Matches[1])"
    }
    return $null
}

function Expand-LlamaZip {
    param(
        [string]$ZipPath,
        [string[]]$TargetDirs
    )

    $zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
    $extracted = @()
    try {
        foreach ($entry in $zip.Entries) {
            $name = $entry.Name.ToLower()
            $isServer = ($name -eq "llama-server.exe" -or $name -eq "server.exe") -and $name -notmatch "rpc"
            $isDll = $name -match "\.dll$" -and $entry.Name -ne ""
            if (-not $isServer -and -not $isDll) { continue }
            if ($entry.FullName -match "/$") { continue }

            $destName = if ($isServer) { "llama-server.exe" } else { $entry.Name }
            foreach ($targetDir in $TargetDirs) {
                New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
                $destPath = "$targetDir\$destName"
                [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)
            }
            $extracted += $destName
            Write-Host "[BitNet]   $destName" -ForegroundColor Gray
        }
    } finally {
        $zip.Dispose()
    }
    return $extracted
}

Write-Host "[BitNet] Fetching latest llama.cpp release..." -ForegroundColor Cyan

try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    $releaseInfo = Invoke-RestMethod `
        -Uri "https://api.github.com/repos/ggerganov/llama.cpp/releases/latest" `
        -Headers @{ "Accept" = "application/vnd.github+json"; "User-Agent" = "MoreAI-DevScript/1.0" } `
        -UseBasicParsing

    $tagName = $releaseInfo.tag_name
    Write-Host "[BitNet] Latest llama.cpp: $tagName" -ForegroundColor Gray

    $gpuName = $null
    $hasNvidia = $false
    try {
        $gpuName = (& nvidia-smi --query-gpu=name --format=csv,noheader 2>$null | Select-Object -First 1)
        if (-not [string]::IsNullOrWhiteSpace($gpuName)) {
            $hasNvidia = $true
            Write-Host "[BitNet] NVIDIA GPU detected: $gpuName" -ForegroundColor Green
        }
    } catch {
        $hasNvidia = $false
    }

    $winAsset = $null
    if ($hasNvidia) {
        $winAsset = $releaseInfo.assets |
            Where-Object { Test-CudaAsset $_.name } |
            Select-Object -First 1
    }

    if (-not $winAsset) {
        $winAsset = $releaseInfo.assets |
            Where-Object { Test-VulkanAsset $_.name } |
            Select-Object -First 1
    }

    if (-not $winAsset) {
        $winAsset = $releaseInfo.assets |
            Where-Object { $_.name -match "win" -and $_.name -match "cpu" -and $_.name -match "x64" -and $_.name -match "\.zip$" } |
            Select-Object -First 1
    }

    if (-not $winAsset) {
        $winAsset = $releaseInfo.assets |
            Where-Object { $_.name -match "win" -and $_.name -match "avx2" -and $_.name -match "x64" -and $_.name -match "\.zip$" } |
            Select-Object -First 1
    }

    if (-not $winAsset) {
        $winAsset = $releaseInfo.assets |
            Where-Object { Test-CpuAsset $_.name } |
            Select-Object -First 1
    }

    if (-not $winAsset) {
        $names = ($releaseInfo.assets | ForEach-Object { $_.name }) -join ", "
        Write-Host "[BitNet] No Windows llama.cpp zip found. Available: $names" -ForegroundColor Red
        exit 1
    }

    $targetDirs = @($BitNetDir)
    if ($InstallLocal) {
        $targetDirs += $LocalBitNetDir
    }

    $selectedAssets = @($winAsset)
    if (Test-CudaAsset $winAsset.name) {
        $marker = Get-CudaMarker $winAsset.name
        $runtimeAssets = $releaseInfo.assets |
            Where-Object {
                $_.name -ne $winAsset.name -and
                (Test-CudaRuntimeAsset $_.name) -and
                ((-not $marker) -or $_.name -match [regex]::Escape($marker))
            }
        foreach ($runtimeAsset in $runtimeAssets) {
            $selectedAssets += $runtimeAsset
        }
    }

    $extracted = @()
    foreach ($asset in $selectedAssets) {
        Write-Host "[BitNet] Downloading $($asset.name)..." -ForegroundColor Cyan
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $BitNetZip -UseBasicParsing
        $extracted += Expand-LlamaZip -ZipPath $BitNetZip -TargetDirs $targetDirs
        Remove-Item $BitNetZip -Force -ErrorAction SilentlyContinue
    }

    if (Test-Path $BitNetExe) {
        $utf8NoBom = New-Object System.Text.UTF8Encoding $false
        [System.IO.File]::WriteAllText("$BitNetDir\version.json",
            "{`"version`":`"$tagName`",`"installed_at`":`"`"}", $utf8NoBom)
        if ($InstallLocal -and (Test-Path $LocalBitNetDir)) {
            [System.IO.File]::WriteAllText("$LocalBitNetDir\version.json",
                "{`"version`":`"$tagName`",`"installed_at`":`"`"}", $utf8NoBom)
        }

        $SizeMB = [math]::Round((Get-Item $BitNetExe).Length / 1MB, 1)
        Write-Host ""
        Write-Host "[BitNet] Engine ready: llama-server.exe ${SizeMB} MB" -ForegroundColor Green
        Write-Host "[BitNet] Source: $($winAsset.name)" -ForegroundColor Gray
        if ($InstallLocal -and (Test-Path $LocalBitNetExe)) {
            $LocalSizeMB = [math]::Round((Get-Item $LocalBitNetExe).Length / 1MB, 1)
            Write-Host "[BitNet] Local app engine updated: $LocalBitNetExe (${LocalSizeMB} MB)" -ForegroundColor Green
        }
        Write-Host "[BitNet] Dev builds will now detect the engine automatically." -ForegroundColor Green
        Write-Host "[BitNet] Restart 'npm run tauri dev' to pick up the change." -ForegroundColor Yellow
    } else {
        Write-Host "[BitNet] ERROR: zip extracted but llama-server.exe not found inside." -ForegroundColor Red
        Write-Host "[BitNet] Contents of zip: $($extracted -join ', ')" -ForegroundColor Gray
        exit 1
    }
} catch {
    Write-Host "[BitNet] Download failed: $_" -ForegroundColor Red
    exit 1
}
