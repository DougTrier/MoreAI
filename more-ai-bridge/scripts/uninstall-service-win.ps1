<#
.SYNOPSIS
Uninstalls the More AI Bridge Agent Windows Service.

.DESCRIPTION
This script uses sc.exe to stop and delete the Windows Service for the More AI Bridge Agent.
It requires Administrator privileges to run.
#>

if (-Not ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Warning "Please run this script as Administrator."
    exit
}

$ServiceName = "MoreAIBridgeAgent"

Write-Host "Stopping service $ServiceName..."
sc.exe stop $ServiceName
Start-Sleep -Seconds 2

Write-Host "Deleting service $ServiceName..."
sc.exe delete $ServiceName

Write-Host "Service uninstalled successfully."
