param(
    [ValidateSet("embedded", "music", "voice-xtts")]
    [string]$Environment = "embedded"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$Cache = Join-Path $Root ".build-cache"
$Python = Join-Path $Cache "python_embed\python.exe"
$Requirements = Join-Path $PSScriptRoot "requirements\$Environment.txt"
$Wheelhouse = Join-Path $Cache "python-wheelhouses\$Environment"
$Manifest = Join-Path $PSScriptRoot "manifests\$Environment.wheelhouse.json"
$Verifier = Join-Path $PSScriptRoot "verify-wheelhouse.py"
$ResolvedCache = [System.IO.Path]::GetFullPath($Cache)
$ResolvedWheelhouse = [System.IO.Path]::GetFullPath($Wheelhouse)

if (-not $ResolvedWheelhouse.StartsWith($ResolvedCache + [System.IO.Path]::DirectorySeparatorChar)) {
    throw "Refusing to refresh wheelhouse outside build cache: $ResolvedWheelhouse"
}

if (-not (Test-Path $Python)) {
    throw "Embedded build Python is missing. Run scripts/build-release.ps1 once to bootstrap it."
}
if (-not (Test-Path $Requirements)) {
    throw "Requirements file is missing: $Requirements"
}
if (Test-Path $Wheelhouse) {
    Remove-Item -LiteralPath $Wheelhouse -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $Wheelhouse | Out-Null

& $Python -m pip download --dest $Wheelhouse --requirement $Requirements
if ($LASTEXITCODE -ne 0) {
    throw "pip download failed for $Environment"
}
& $Python $Verifier --wheelhouse $Wheelhouse --manifest $Manifest --write
if ($LASTEXITCODE -ne 0) {
    throw "wheelhouse manifest generation failed for $Environment"
}
Write-Host "Review and commit $Manifest before building a release." -ForegroundColor Green
