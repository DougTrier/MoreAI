$ErrorActionPreference = 'Stop'

$Target = "release"
If (!(Test-Path $Target)) {
    New-Item -ItemType Directory -Force -Path $Target | Out-Null
}

Write-Host "Building more-ai-bridge release..."
cargo build --release

$Version = cargo pkgid | ForEach-Object { $_.Split('#')[1].Split(':')[1] }
if (-not $Version) {
    $Version = cargo pkgid | ForEach-Object { $_.Split('@')[1] }
}

$ExePath = "target\release\more-ai-bridge.exe"
if (Test-Path $ExePath) {
    $OutName = "more-ai-bridge-windows-x86_64-v$Version.exe"
    $OutPath = "$Target\$OutName"
    Copy-Item $ExePath -Destination $OutPath -Force
    
    $Hash = (Get-FileHash $OutPath -Algorithm SHA256).Hash
    "$Hash  $OutName" | Out-File -FilePath "$Target\more-ai-bridge-windows-x86_64-v$Version.exe.sha256" -Encoding ascii
    Write-Host "Built Windows: $OutPath"
} else {
    Write-Host "Build failed, cannot find $ExePath"
    exit 1
}

Write-Host "Build and packaging complete."
