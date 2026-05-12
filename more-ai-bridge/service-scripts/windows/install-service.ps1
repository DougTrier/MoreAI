$ErrorActionPreference = 'Stop'
Write-Host "Installing more-ai-bridge service (Requires Admin)..."
$ExePath = Resolve-Path "..\..\release\more-ai-bridge-windows-*.exe" | Select-Object -First 1
if (-not $ExePath) {
    Write-Host "Could not find release binary. Build first."
    exit 1
}
sc.exe create "MoreAIBridge" binPath= "$($ExePath.Path) run" start= auto
Write-Host "Service MoreAIBridge installed."
