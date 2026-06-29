param(
    [string]$AppDataDir = "G:\More AI by Trier OS\.dev-app-data"
)

$ErrorActionPreference = "Stop"
Set-Location -LiteralPath "G:\More AI by Trier OS"
New-Item -ItemType Directory -Force -Path $AppDataDir | Out-Null
$env:MOREAI_DB_APP_DATA_DIR = $AppDataDir
npm run tauri -- dev
