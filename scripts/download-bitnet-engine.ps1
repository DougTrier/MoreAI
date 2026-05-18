# scripts/download-bitnet-engine.ps1
# ============================================================
# DEV-MODE HELPER — downloads llama-server.exe (CPU build)
# from the latest ggerganov/llama.cpp release into
# src-tauri/resources/bitnet_engine/ so that dev builds
# (npm run tauri dev) detect the engine as installed without
# needing to build the full installer.
#
# llama.cpp mainline supports BitNet b1.58 (TQ1_0/TQ2_0)
# out of the box — no special fork required.
#
# Run this once after cloning or when you want to update the
# engine binary in your dev environment.
# ============================================================

$ErrorActionPreference = "Continue"

$Root        = Split-Path $PSScriptRoot -Parent
$ResourceDir = "$Root\src-tauri\resources"
$BitNetDir   = "$ResourceDir\bitnet_engine"
$BitNetExe   = "$BitNetDir\llama-server.exe"
$Cache       = "$Root\.build-cache"
$BitNetZip   = "$Cache\bitnet_engine.zip"

New-Item -ItemType Directory -Force -Path $Cache       | Out-Null
New-Item -ItemType Directory -Force -Path $ResourceDir | Out-Null

if (Test-Path $BitNetExe) {
    $SizeMB = [math]::Round((Get-Item $BitNetExe).Length / 1MB, 1)
    Write-Host "[BitNet] Engine already present: llama-server.exe (${SizeMB} MB)" -ForegroundColor Green
    Write-Host "[BitNet] Delete '$BitNetDir' to force a fresh download." -ForegroundColor Gray
    exit 0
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

    # Priority: win-cpu-x64 > win-avx2-x64 > any win x64 (no CUDA/Vulkan/HIP)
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
            Where-Object { $_.name -match "win" -and $_.name -match "x64" -and $_.name -match "\.zip$" -and $_.name -notmatch "cuda|vulkan|hip|sycl|cudart" } |
            Select-Object -First 1
    }

    if (-not $winAsset) {
        $names = ($releaseInfo.assets | ForEach-Object { $_.name }) -join ", "
        Write-Host "[BitNet] No Windows CPU zip found. Available: $names" -ForegroundColor Red
        exit 1
    }

    Write-Host "[BitNet] Downloading $($winAsset.name)..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri $winAsset.browser_download_url -OutFile $BitNetZip -UseBasicParsing

    New-Item -ItemType Directory -Force -Path $BitNetDir | Out-Null

    $zip = [System.IO.Compression.ZipFile]::OpenRead($BitNetZip)
    $extracted = @()
    foreach ($entry in $zip.Entries) {
        $name = $entry.Name.ToLower()
        # Extract llama-server.exe and required DLLs, skip subdirectories
        # Only match the main inference server (llama-server.exe / server.exe).
        # Explicitly exclude llama-rpc-server.exe — it has a different CLI and
        # would overwrite the real binary if both are in the zip.
        $isServer = ($name -eq "llama-server.exe" -or $name -eq "server.exe") -and $name -notmatch "rpc"
        $isDll    = $name -match "\.dll$" -and $entry.Name -ne ""
        if (-not $isServer -and -not $isDll) { continue }
        if ($entry.FullName -match "/$") { continue }  # skip directory entries

        $destName = if ($isServer) { "llama-server.exe" } else { $entry.Name }
        $destPath = "$BitNetDir\$destName"
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)
        $extracted += $destName
        Write-Host "[BitNet]   $destName" -ForegroundColor Gray
    }
    $zip.Dispose()
    Remove-Item $BitNetZip -Force -ErrorAction SilentlyContinue

    if (Test-Path $BitNetExe) {
        # Write version.json so the in-app update checker has a baseline
        $utf8NoBom = New-Object System.Text.UTF8Encoding $false
        [System.IO.File]::WriteAllText("$BitNetDir\version.json",
            "{`"version`":`"$tagName`",`"installed_at`":`"`"}", $utf8NoBom)

        $SizeMB = [math]::Round((Get-Item $BitNetExe).Length / 1MB, 1)
        Write-Host ""
        Write-Host "[BitNet] Engine ready: llama-server.exe ${SizeMB} MB" -ForegroundColor Green
        Write-Host "[BitNet] Source: $($winAsset.name)" -ForegroundColor Gray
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
