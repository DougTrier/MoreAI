param(
  [string]$ExePath = "",
  [int]$TimeoutSeconds = 180,
  [string]$EvidenceDir = ""
)

$ErrorActionPreference = "Stop"

function New-DbState {
  param([string]$Root, [string]$Name)
  $path = Join-Path $Root $Name
  if (Test-Path -LiteralPath $path) {
    $item = Get-Item -LiteralPath $path
    return [ordered]@{
      name = $Name
      exists = $true
      bytes = $item.Length
      lastWriteTime = $item.LastWriteTime.ToString("o")
    }
  }
  return [ordered]@{
    name = $Name
    exists = $false
    bytes = 0
    lastWriteTime = $null
  }
}

function Read-StartupTail {
  param([string]$AppDataDir)
  $log = Join-Path $AppDataDir "logs\startup.log"
  if (-not (Test-Path -LiteralPath $log)) {
    return @()
  }
  return @(Get-Content -LiteralPath $log -Tail 80)
}

function Read-FrontendReadyMarker {
  param([string]$AppDataDir)
  $marker = Join-Path $AppDataDir "logs\frontend-startup-ready.json"
  if (-not (Test-Path -LiteralPath $marker)) {
    return $null
  }
  try {
    return Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
  } catch {
    return [ordered]@{
      parseError = $_.Exception.Message
    }
  }
}

function ConvertTo-SmokeJsonLiteral {
  param([object]$Value)
  if ($null -eq $Value) {
    return "null"
  }
  if ($Value -is [bool]) {
    if ($Value) { return "true" }
    return "false"
  }
  if ($Value -is [byte] -or $Value -is [int16] -or $Value -is [int] -or $Value -is [long] -or $Value -is [double] -or $Value -is [decimal]) {
    return ([string]$Value)
  }
  $s = [string]$Value
  $s = $s.Replace("\", "\\").Replace('"', '\"').Replace("`r", "\r").Replace("`n", "\n").Replace("`t", "\t")
  return '"' + $s + '"'
}

function ConvertTo-SmokeJsonArray {
  param([object[]]$Values)
  if ($null -eq $Values) {
    return "[]"
  }
  $items = @($Values | ForEach-Object { ConvertTo-SmokeJsonLiteral $_ })
  return "[" + ($items -join ",") + "]"
}

function ConvertTo-DbStatesJson {
  param([object[]]$States)
  $items = @($States | ForEach-Object {
    "{" +
      '"name":' + (ConvertTo-SmokeJsonLiteral $_.name) + "," +
      '"exists":' + (ConvertTo-SmokeJsonLiteral $_.exists) + "," +
      '"bytes":' + (ConvertTo-SmokeJsonLiteral $_.bytes) + "," +
      '"lastWriteTime":' + (ConvertTo-SmokeJsonLiteral $_.lastWriteTime) +
    "}"
  })
  return "[" + ($items -join ",") + "]"
}

function ConvertTo-RecoveryFilesJson {
  param([object[]]$Files)
  $items = @($Files | ForEach-Object {
    "{" +
      '"name":' + (ConvertTo-SmokeJsonLiteral $_.name) + "," +
      '"bytes":' + (ConvertTo-SmokeJsonLiteral $_.bytes) + "," +
      '"lastWriteTime":' + (ConvertTo-SmokeJsonLiteral $_.lastWriteTime) +
    "}"
  })
  return "[" + ($items -join ",") + "]"
}

function ConvertTo-FrontendMarkerJson {
  param([object]$Marker)
  if ($null -eq $Marker) {
    return "null"
  }
  if ($Marker.parseError) {
    return "{" + '"parseError":' + (ConvertTo-SmokeJsonLiteral $Marker.parseError) + "}"
  }
  $phaseItems = @($Marker.phaseSnapshot | ForEach-Object {
    "{" +
      '"id":' + (ConvertTo-SmokeJsonLiteral $_.id) + "," +
      '"label":' + (ConvertTo-SmokeJsonLiteral $_.label) + "," +
      '"status":' + (ConvertTo-SmokeJsonLiteral $_.status) + "," +
      '"detail":' + (ConvertTo-SmokeJsonLiteral $_.detail) + "," +
      '"valueMs":' + (ConvertTo-SmokeJsonLiteral $_.valueMs) +
    "}"
  })
  return "{" +
    '"appShellMounted":' + (ConvertTo-SmokeJsonLiteral $Marker.appShellMounted) + "," +
    '"dugbeeMounted":' + (ConvertTo-SmokeJsonLiteral $Marker.dugbeeMounted) + "," +
    '"talkToMounted":' + (ConvertTo-SmokeJsonLiteral $Marker.talkToMounted) + "," +
    '"ttsStatus":' + (ConvertTo-SmokeJsonLiteral $Marker.ttsStatus) + "," +
    '"ttsEngineLabel":' + (ConvertTo-SmokeJsonLiteral $Marker.ttsEngineLabel) + "," +
    '"activeTab":' + (ConvertTo-SmokeJsonLiteral $Marker.activeTab) + "," +
    '"locationHref":' + (ConvertTo-SmokeJsonLiteral $Marker.locationHref) + "," +
    '"locationOrigin":' + (ConvertTo-SmokeJsonLiteral $Marker.locationOrigin) + "," +
    '"isDevUrl":' + (ConvertTo-SmokeJsonLiteral $Marker.isDevUrl) + "," +
    '"reason":' + (ConvertTo-SmokeJsonLiteral $Marker.reason) + "," +
    '"phaseSnapshot":[' + ($phaseItems -join ",") + "]" +
  "}"
}

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
if (-not $ExePath) {
  $ExePath = Join-Path $root "src-tauri\target\release\MoreAI.exe"
}
if (-not (Test-Path -LiteralPath $ExePath)) {
  throw "Packaged executable not found: $ExePath"
}

if (-not $EvidenceDir) {
  $EvidenceDir = Join-Path $root "test-results\db-startup-smoke"
}
New-Item -ItemType Directory -Force -Path $EvidenceDir | Out-Null

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dbAppDataDir = Join-Path $EvidenceDir "clean-db-appdata-$stamp"
$evidencePath = Join-Path $EvidenceDir "db-startup-smoke-$stamp.json"
$progressPath = Join-Path $EvidenceDir "db-startup-smoke-$stamp.progress.json"
$process = $null
$startedAt = Get-Date
$previousDbOverride = $env:MOREAI_DB_APP_DATA_DIR

function Write-SmokeProgress {
  param(
    [string]$Stage,
    [object]$ProcessRef = $null,
    [string]$Detail = ""
  )
  $progress = [ordered]@{
    generatedAt = (Get-Date).ToString("o")
    stage = $Stage
    detail = $Detail
    processId = if ($ProcessRef) { $ProcessRef.Id } else { $null }
    appDataDir = $dbAppDataDir
    evidencePath = $evidencePath
  }
  $progress | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $progressPath -Encoding UTF8
}

$expectedDbs = @(
  "more_ai.db",
  "keys.db",
  "model_scores.db",
  "operational_memory.db",
  "provenance.db",
  "agent_memory.db"
)

try {
  Write-SmokeProgress -Stage "creating_isolated_app_data"
  New-Item -ItemType Directory -Force -Path $dbAppDataDir | Out-Null
  $env:MOREAI_DB_APP_DATA_DIR = $dbAppDataDir
  Write-SmokeProgress -Stage "launching_process"
  $process = Start-Process -FilePath $ExePath -PassThru -WindowStyle Hidden
  Write-SmokeProgress -Stage "process_launched" -ProcessRef $process

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $mainWindowSeen = $false
  $mainWindowSeenAt = $null
  $ready = $false
  $dbReadyAt = $null
  $frontendFailureHint = $null

  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 1
    $process.Refresh()
    if ($process.HasExited) {
      break
    }
    if ($process.MainWindowHandle -ne 0) {
      $mainWindowSeen = $true
      if ($null -eq $mainWindowSeenAt) {
        $mainWindowSeenAt = Get-Date
      }
    }

    $lastTail = Read-StartupTail -AppDataDir $dbAppDataDir
    $dbStates = @($expectedDbs | ForEach-Object { New-DbState -Root $dbAppDataDir -Name $_ })
    $allDbsPresent = -not ($dbStates | Where-Object { -not $_.exists -or $_.bytes -le 0 })
    $hasMainReady = $lastTail -match "main_db_ready"
    $hasPostDb = $lastTail -match "post_db_startup_spawned"
    $dbReadyNow = $mainWindowSeen -and $allDbsPresent -and $hasMainReady -and $hasPostDb
    if ($dbReadyNow -and $null -eq $dbReadyAt) {
      $dbReadyAt = Get-Date
    }

    $frontendReady = Read-FrontendReadyMarker -AppDataDir $dbAppDataDir
    $frontendReadyOk = $null -ne $frontendReady `
      -and $frontendReady.appShellMounted -eq $true `
      -and $frontendReady.dugbeeMounted -eq $true `
      -and $frontendReady.talkToMounted -eq $true `
      -and $frontendReady.ttsStatus -eq "ready" `
      -and $frontendReady.isDevUrl -ne $true

    if ($null -ne $frontendReady -and $frontendReady.isDevUrl -eq $true) {
      $frontendFailureHint = "logs\frontend-startup-ready.json was written from a devUrl/localhost origin ($($frontendReady.locationOrigin)). This is not a valid installed-startup artifact. Build with npx tauri build --no-bundle or scripts/build-release.ps1 before claiming installed startup readiness."
      break
    }

    if ((((Get-Date) - $startedAt).TotalSeconds % 5) -lt 1.2) {
      Write-SmokeProgress -Stage "waiting_for_startup" -ProcessRef $process -Detail "mainWindowSeen=$mainWindowSeen dbReady=$dbReadyNow frontendReady=$frontendReadyOk ready=$ready"
    }

    if ($dbReadyNow -and $frontendReadyOk) {
      $ready = $true
      break
    }
    if ($mainWindowSeen -and $null -ne $mainWindowSeenAt -and -not $dbReadyNow -and ((Get-Date) - $mainWindowSeenAt).TotalSeconds -ge 45) {
      $frontendFailureHint = "A packaged app window appeared, but DB/frontend startup readiness did not complete within 45 seconds. Check logs\startup.log and logs\frontend-startup-ready.json. This often means the executable is a raw cargo build still pointing at devUrl/localhost, the WebView is blank, or native DB startup never reached main_db_ready/post_db_startup_spawned. Build with npx tauri build --no-bundle or scripts/build-release.ps1 before claiming installed startup readiness."
      break
    }
    if ($dbReadyNow -and $null -ne $dbReadyAt -and ((Get-Date) - $dbReadyAt).TotalSeconds -ge 90) {
      $frontendFailureHint = "DB startup completed and a window handle appeared, but logs\frontend-startup-ready.json was not written with TTS status 'ready' within 90 seconds. This usually means the WebView is blank, still pointing at a devUrl/localhost build, DugBee did not mount, Talk To did not mount, DugBee Local TTS stayed in fallback, or Bee TTS sidecar health did not complete its cold-start window."
      break
    }
  }

  $elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
  Write-SmokeProgress -Stage "stopping_process_before_evidence" -ProcessRef $process
  if ($process -and -not $process.HasExited) {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
    $process.Refresh()
  }

  Write-SmokeProgress -Stage "collecting_evidence" -ProcessRef $process
  Write-SmokeProgress -Stage "collecting_startup_tail" -ProcessRef $process
  $tail = Read-StartupTail -AppDataDir $dbAppDataDir
  Write-SmokeProgress -Stage "collecting_frontend_marker" -ProcessRef $process
  $frontendReadyMarker = Read-FrontendReadyMarker -AppDataDir $dbAppDataDir
  Write-SmokeProgress -Stage "collecting_db_states" -ProcessRef $process
  $dbStates = @($expectedDbs | ForEach-Object { New-DbState -Root $dbAppDataDir -Name $_ })
  Write-SmokeProgress -Stage "collecting_recovery_files" -ProcessRef $process
  $recoveryFiles = @()
  if (Test-Path -LiteralPath $dbAppDataDir) {
    $recoveryFiles = @(Get-ChildItem -LiteralPath $dbAppDataDir -Filter "*recovery*" -File -ErrorAction SilentlyContinue | ForEach-Object {
      [ordered]@{
        name = $_.Name
        bytes = $_.Length
        lastWriteTime = $_.LastWriteTime.ToString("o")
      }
    })
  }

  Write-SmokeProgress -Stage "checking_startup_signals" -ProcessRef $process
  $tailText = ($tail -join "`n").ToLowerInvariant()
  $badSignals = @(
    "startup-db-failed",
    "could not finish startup",
    "migration failed",
    "previously applied but has been modified",
    "access denied",
    "readonly",
    "locked or busy"
  ) | Where-Object { $tailText.Contains($_) }

  $missingDbs = @($dbStates | Where-Object { -not $_.exists -or $_.bytes -le 0 } | ForEach-Object { $_.name })
  $frontendReadySeen = $null -ne $frontendReadyMarker `
    -and $frontendReadyMarker.appShellMounted -eq $true `
    -and $frontendReadyMarker.dugbeeMounted -eq $true `
    -and $frontendReadyMarker.talkToMounted -eq $true `
    -and $frontendReadyMarker.ttsStatus -eq "ready" `
    -and $frontendReadyMarker.isDevUrl -ne $true
  $passed = $ready -and $frontendReadySeen -and $mainWindowSeen -and $missingDbs.Count -eq 0 -and $recoveryFiles.Count -eq 0 -and $badSignals.Count -eq 0

  Write-SmokeProgress -Stage "converting_evidence_json" -ProcessRef $process
  $evidenceJson = "{" +
    '"generatedAt":' + (ConvertTo-SmokeJsonLiteral (Get-Date).ToString("o")) + "," +
    '"exePath":' + (ConvertTo-SmokeJsonLiteral (Resolve-Path -LiteralPath $ExePath).Path) + "," +
    '"dbAppDataDir":' + (ConvertTo-SmokeJsonLiteral $dbAppDataDir) + "," +
    '"elapsedMs":' + (ConvertTo-SmokeJsonLiteral $elapsedMs) + "," +
    '"processId":' + (ConvertTo-SmokeJsonLiteral $(if ($process) { $process.Id } else { $null })) + "," +
    '"mainWindowSeen":' + (ConvertTo-SmokeJsonLiteral $mainWindowSeen) + "," +
    '"mainWindowSeenAt":' + (ConvertTo-SmokeJsonLiteral $(if ($mainWindowSeenAt) { $mainWindowSeenAt.ToString("o") } else { $null })) + "," +
    '"dbReadySeen":' + (ConvertTo-SmokeJsonLiteral ($null -ne $dbReadyAt)) + "," +
    '"dbReadyAt":' + (ConvertTo-SmokeJsonLiteral $(if ($dbReadyAt) { $dbReadyAt.ToString("o") } else { $null })) + "," +
    '"readyMarkersSeen":' + (ConvertTo-SmokeJsonLiteral $ready) + "," +
    '"frontendReadySeen":' + (ConvertTo-SmokeJsonLiteral $frontendReadySeen) + "," +
    '"frontendReadyMarker":' + (ConvertTo-FrontendMarkerJson $frontendReadyMarker) + "," +
    '"frontendFailureHint":' + (ConvertTo-SmokeJsonLiteral $frontendFailureHint) + "," +
    '"expectedDatabases":' + (ConvertTo-DbStatesJson $dbStates) + "," +
    '"recoveryFiles":' + (ConvertTo-RecoveryFilesJson $recoveryFiles) + "," +
    '"badStartupSignals":' + (ConvertTo-SmokeJsonArray @($badSignals)) + "," +
    '"startupLogTail":' + (ConvertTo-SmokeJsonArray @($tail)) + "," +
    '"passed":' + (ConvertTo-SmokeJsonLiteral $passed) +
  "}"
  Write-SmokeProgress -Stage "writing_evidence_file" -ProcessRef $process
  Set-Content -LiteralPath $evidencePath -Encoding UTF8 -Value $evidenceJson
  Write-SmokeProgress -Stage "evidence_written" -ProcessRef $process -Detail "Evidence: $evidencePath"

  if (-not $passed) {
    Write-SmokeProgress -Stage "failed" -ProcessRef $process -Detail "Evidence: $evidencePath"
    throw "Installed DB startup smoke failed. Evidence: $evidencePath"
  }

  Write-SmokeProgress -Stage "passed" -ProcessRef $process -Detail "Evidence: $evidencePath"
  Write-Host "PASS: installed DB startup smoke passed. Evidence: $evidencePath"
}
finally {
  Write-SmokeProgress -Stage "cleanup" -ProcessRef $process
  if ($process -and -not $process.HasExited) {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
  }

  if ($null -eq $previousDbOverride) {
    Remove-Item Env:\MOREAI_DB_APP_DATA_DIR -ErrorAction SilentlyContinue
  } else {
    $env:MOREAI_DB_APP_DATA_DIR = $previousDbOverride
  }
}
