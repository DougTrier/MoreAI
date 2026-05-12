<#
.SYNOPSIS
Installs the More AI Bridge Agent as a Windows Service.

.DESCRIPTION
This script uses sc.exe to create a Windows Service for the More AI Bridge Agent.
It requires Administrator privileges to run.

.EXAMPLE
.\install-service-win.ps1
#>

# Requires Run as Administrator
if (-Not ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Warning "Please run this script as Administrator."
    exit
}

$ServiceName = "MoreAIBridgeAgent"
$DisplayName = "More AI Bridge Agent"
$Description = "Secure P2P Agentic Bridge for local LLM networking."
$CurrentDir = (Get-Item -Path ".\" -Verbose).FullName
$BinPath = "$CurrentDir\more-ai-bridge.exe"

if (-Not (Test-Path -Path $BinPath)) {
    Write-Error "Could not find more-ai-bridge.exe in the current directory. Please run from the directory containing the binary."
    exit
}

Write-Host "Installing service $ServiceName..."
sc.exe create $ServiceName binPath= $BinPath DisplayName= "$DisplayName" start= auto
sc.exe description $ServiceName "$Description"

Write-Host "Starting service..."
sc.exe start $ServiceName

Write-Host "Service installation complete."
