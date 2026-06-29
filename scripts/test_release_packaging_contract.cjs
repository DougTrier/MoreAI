#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));
const exists = (...parts) => fs.existsSync(path.join(root, ...parts));

const tauriConf = readJson('src-tauri', 'tauri.conf.json');
const cargoToml = read('src-tauri', 'Cargo.toml');
const releaseScript = read('scripts', 'build-release.ps1');
const supplementalScript = read('scripts', 'build-supplemental-installer.ps1');
const supplementalStub = read('scripts', 'supplemental_stub.rs');
const releaseProcess = read('docs', 'RELEASE_BUILD_PROCESS.md');
const buildMetrics = read('docs', 'BUILD_METRICS.md');
const engineeringSpec = read('docs', 'ENGINEERING_SPEC.md');
const libRs = read('src-tauri', 'src', 'lib.rs');
const startupRs = read('src-tauri', 'src', 'startup.rs');
const dbRs = read('src-tauri', 'src', 'db.rs');
const dbHealthRs = read('src-tauri', 'src', 'commands', 'db_health.rs');
const voiceRs = read('src-tauri', 'src', 'commands', 'voice.rs');
const runtimeDependenciesRs = read('src-tauri', 'src', 'commands', 'runtime_dependencies.rs');
const bitnetServerRs = read('src-tauri', 'src', 'commands', 'bitnet_server.rs');
const voiceWorkspace = read('src', 'components', 'VoiceWorkspace.tsx');
const voiceServer = read('voice_server.py');
const installedStartupSmoke = read('scripts', 'test_installed_db_startup_smoke.ps1');
const packageJson = readJson('package.json');

function bmpDimensions(...parts) {
  const file = path.join(root, ...parts);
  const buffer = fs.readFileSync(file);
  assert.equal(buffer.toString('ascii', 0, 2), 'BM', `${file} must be a BMP`);
  return {
    width: buffer.readInt32LE(18),
    height: Math.abs(buffer.readInt32LE(22)),
  };
}

function walkFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, acc);
    } else {
      acc.push(full);
    }
  }
  return acc;
}

for (const icon of [
  'icons/32x32.png',
  'icons/128x128.png',
  'icons/128x128@2x.png',
  'icons/icon.icns',
  'icons/icon.ico',
]) {
  assert.ok(tauriConf.bundle.icon.includes(icon), `Tauri bundle icon missing ${icon}`);
  assert.ok(exists('src-tauri', icon), `Icon asset missing from disk: ${icon}`);
}

assert.equal(tauriConf.mainBinaryName, 'MoreAI', 'Tauri build/bundle must name the desktop executable MoreAI.exe');
assert.match(cargoToml, /default-run = "MoreAI"/, 'Cargo default run target must be the MoreAI desktop app');
assert.match(cargoToml, /autobins = false/, 'Cargo must not auto-create the legacy tauri-app.exe desktop binary');
assert.match(cargoToml, /\[\[bin\]\]\s+name = "MoreAI"\s+path = "src\/main\.rs"/, 'Cargo must explicitly build src/main.rs as MoreAI.exe');
assert.doesNotMatch(cargoToml, /default-run = "tauri-app"/, 'Legacy tauri-app.exe must not remain the default desktop binary');

const windows = tauriConf.bundle.windows;
assert.equal(windows.webviewInstallMode.type, 'embedBootstrapper', 'Release config must embed the WebView2 bootstrapper');
assert.equal(windows.nsis.headerImage, 'installer-assets/nsis_header.bmp', 'NSIS header image must be configured');
assert.equal(windows.nsis.sidebarImage, 'installer-assets/nsis_sidebar.bmp', 'NSIS sidebar image must be configured');
assert.equal(windows.wix.bannerPath, 'installer-assets/wix_banner.bmp', 'Wix banner image must be configured');
assert.equal(windows.wix.dialogImagePath, 'installer-assets/wix_dialog.bmp', 'Wix dialog image must be configured');

const expectedBmpSizes = new Map([
  ['nsis_header.bmp', [150, 57]],
  ['nsis_sidebar.bmp', [164, 314]],
  ['wix_banner.bmp', [493, 58]],
  ['wix_dialog.bmp', [493, 312]],
]);

for (const [file, [width, height]] of expectedBmpSizes) {
  assert.ok(exists('src-tauri', 'installer-assets', file), `Installer artwork missing: ${file}`);
  const actual = bmpDimensions('src-tauri', 'installer-assets', file);
  assert.deepEqual(actual, { width, height }, `${file} has wrong dimensions`);
}

for (const required of [
  'resources/python_env.zip',
  'resources/python_music_env.zip',
  'resources/model_registry.json',
  'resources/model_manifest.fallback.json',
  'resources/dependency_manifest.json',
  'resources/bee_templates.json',
  'resources/shell_skills.json',
]) {
  assert.match(releaseScript, new RegExp(`Add-BundleResource "${required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), `${required} must be injected into release builds`);
}

assert.doesNotMatch(releaseScript, /python_voice_env\.zip/, 'XTTS voice cloning must stay disabled until a reviewed python_voice_env.zip release path exists');
assert.match(voiceRs, /XTTS voice cloning is not packaged in this release/, 'Rust voice clone command must truthfully report XTTS unavailable');
assert.match(voiceRs, /MORE_AI_ENABLE_EXPERIMENTAL_XTTS/, 'XTTS must stay gated behind an explicit experimental override until the runtime is reviewed');
assert.match(voiceWorkspace, /XTTS voice cloning is not packaged in this release/, 'Voice Studio UI must label XTTS voice cloning as unavailable');
assert.match(voiceWorkspace, /Voice Clone Unavailable/, 'Voice Studio must not present XTTS generation as an available release action');
assert.match(voiceServer, /xtts_available":\s+False/, 'Voice sidecar health must report XTTS unavailable');

for (const optional of [
  'resources/bitnet_engine',
  'resources/playwright_browsers.zip',
  'resources/MicrosoftEdgeWebView2RuntimeInstallerX64.exe',
  'resources/ffmpeg.exe',
]) {
  assert.match(releaseScript, new RegExp(optional.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${optional} must remain tracked by release packaging`);
}

assert.match(releaseScript, /release-resources-manifest\.json/, 'build-release must generate a release resource manifest');
assert.match(releaseScript, /release-artifacts\.json/, 'build-release must generate release artifact hash/size manifest');
assert.match(releaseScript, /Get-FileHash -LiteralPath \$_.FullName -Algorithm SHA256/, 'installer artifacts must get SHA-256 hashes after build');
assert.match(releaseScript, /\[ValidateSet\("Standard", "Application", "Supplemental", "FullOffline"\)\]/, 'build-release must expose application, supplemental, and diagnostic full-offline package profiles');
assert.match(releaseScript, /build-supplemental-installer\.ps1/, 'build-release must route the supplemental profile through the supplemental installer builder');
assert.match(releaseScript, /\$ResolvedBundleTargets = if \(\$IsFullOfflineProfile\) \{ "msi" \} else \{ "nsis" \}/, 'FullOffline must default to MSI while Standard stays NSIS');
assert.match(releaseScript, /FullOffline packages the oversized offline payload through split embedded CAB MSI packaging/, 'FullOffline must reject non-MSI targets so the oversized payload does not silently fall back to NSIS');
assert.match(releaseScript, /\$EffectiveIncludePlaywrightBrowsers = \$IncludePlaywrightBrowsers -or \$IsFullOfflineProfile/, 'FullOffline must include Playwright browsers automatically');
assert.match(releaseScript, /\$EffectiveIncludeCudaBitnet = \$IncludeCudaBitnet -or \$IsFullOfflineProfile/, 'FullOffline must include CUDA BitNet runtime files automatically');
assert.match(releaseScript, /More AI Application_\$version`_x64-setup\.exe/, 'Application profile must create a clear More AI Application installer alias');
assert.match(releaseScript, /bitnet_engine\.zip/, 'FullOffline must compress the BitNet/CUDA runtime as a single bundled resource');
assert.match(releaseScript, /Compress-Archive -Path "\$BitNetStagingDir\\\*" -DestinationPath \$BitNetZipBundleOut -CompressionLevel Optimal/, 'FullOffline BitNet runtime zip must be compressed before bundling');
assert.match(releaseScript, /tauri build --bundles \$ResolvedBundleTargets --config \$TempConfig/, 'official release build must use the selected bundle target profile');
assert.match(releaseScript, /function Convert-FullOfflineWixSource/, 'FullOffline must rewrite generated WiX source for split embedded CAB packaging');
assert.match(releaseScript, /<Media Id="2" Cabinet="bitnet\.cab" EmbedCab="yes" \/>/, 'FullOffline WiX rewrite must put BitNet/CUDA payload in its own embedded CAB');
assert.match(releaseScript, /<Media Id="3" Cabinet="python\.cab" EmbedCab="yes" \/>/, 'FullOffline WiX rewrite must put the main Python payload in its own embedded CAB');
assert.match(releaseScript, /<Media Id="5" Cabinet="browser\.cab" EmbedCab="yes" \/>/, 'FullOffline WiX rewrite must put browser automation payloads in their own embedded CAB');
assert.match(releaseScript, /Invoke-FullOfflineSplitCabMsi/, 'FullOffline build must link the split-CAB MSI after Tauri generates WiX source');
assert.match(releaseScript, /Tauri MSI packaging failed on the oversized FullOffline payload; attempting split-CAB MSI packaging/, 'FullOffline must recover from Tauri single-CAB MSI payload failures');
assert.match(releaseScript, /package_profile = \$PackageProfile/, 'release resource manifest must record the package profile');
assert.match(releaseScript, /includes_playwright_browsers = \[bool\]\$hasPlaywright/, 'release resource manifest must record Playwright inclusion');
assert.match(releaseScript, /includes_cuda_bitnet = \[bool\]\$EffectiveIncludeCudaBitnet/, 'release resource manifest must record CUDA BitNet inclusion');
assert.match(releaseScript, /recommended_installer = if \(\$IsFullOfflineProfile\) \{ "msi_full_offline_diagnostic_only" \} elseif \(\$IsApplicationProfile\) \{ "more_ai_application_nsis_exe" \} else \{ "nsis_exe" \}/, 'release artifact manifest must make Application + Supplemental the primary release path');
assert.match(releaseScript, /diagnostic_only_failed_external_install_validation/, 'MSI status must record that FullOffline failed external install validation');
assert.match(supplementalScript, /More AI Supplemental_\$Version`_x64-setup\.exe/, 'supplemental builder must produce a named More AI Supplemental EXE');
assert.match(supplementalScript, /bitnet_cuda_payload\.zip/, 'supplemental builder must package NVIDIA BitNet CUDA DLLs separately');
assert.match(supplementalScript, /playwright_browsers\.zip/, 'supplemental builder must package Playwright browser automation separately');
assert.match(supplementalScript, /supplemental_stub\.rs/, 'supplemental builder must use the custom self-extracting EXE stub');
assert.match(supplementalScript, /supplemental_payload\.zip/, 'supplemental builder must append a single payload zip to the installer stub');
assert.match(supplementalScript, /MOREAI_SUPP_V1!!/, 'supplemental builder must append a trailer marker for payload extraction');
assert.match(supplementalStub, /env::current_exe\(\)/, 'supplemental stub must extract the payload from its own EXE');
assert.doesNotMatch(supplementalStub, /LiteralPath \$args\[0\]/, 'supplemental stub must not rely on PowerShell $args for payload extraction paths');
assert.match(supplementalStub, /powershell_single_quoted_path/, 'supplemental stub must quote extraction paths before passing them to PowerShell');
assert.match(supplementalStub, /Expand-Archive -LiteralPath \{\} -DestinationPath \{\} -Force/, 'supplemental stub must expand the appended payload zip without internet access');
assert.match(supplementalStub, /install_supplemental\.ps1/, 'supplemental stub must run the staged supplemental installer script');
assert.match(supplementalScript, /%USERPROFILE%\\\.more_ai\\bitnet_engine/, 'supplemental README must document the BitNet install location');
assert.match(supplementalScript, /%APPDATA%\\com\.trieross\.more-ai\\playwright_browsers/, 'supplemental README must document the Playwright install location');
assert.match(runtimeDependenciesRs, /Supplemental browser automation runtime is installed/, 'runtime dependency status must recognize supplemental-installed Playwright browsers');
assert.match(bitnetServerRs, /BITNET_ENGINE_ZIP_NAME/, 'BitNet server must know about the full-offline engine zip resource');
assert.match(bitnetServerRs, /fn bundled_engine_zip_path/, 'BitNet server must locate the full-offline engine zip resource');
assert.match(bitnetServerRs, /zip::ZipArchive/, 'BitNet server must extract the bundled engine zip without external tools');
assert.match(bitnetServerRs, /entry\.enclosed_name\(\)/, 'BitNet zip extraction must reject unsafe archive paths');
assert.match(bitnetServerRs, /extracted_engine_matches_bundle/, 'BitNet server must refresh extracted engines when packaged runtime resources change');

assert.match(startupRs, /append_native_startup_log/, 'native startup log helper missing');
assert.match(startupRs, /show_native_startup_recovery_dialog/, 'native startup recovery dialog helper missing');
assert.match(startupRs, /logs"\)\.join\("startup\.log"/, 'startup log must write under app-data logs/startup.log');
assert.match(startupRs, /FrontendStartupReadyReport/, 'frontend startup ready report contract missing');
assert.match(startupRs, /mark_frontend_startup_ready/, 'frontend startup ready marker command missing');
assert.match(startupRs, /frontend-startup-ready\.json/, 'frontend startup marker must write a JSON evidence file');
assert.match(startupRs, /frontend_shell_ready/, 'frontend startup marker must append a native startup log stage');
assert.match(startupRs, /pub is_dev_url: bool/, 'frontend startup marker must carry devUrl provenance');
assert.match(libRs, /tauri_setup_entered/, 'lib.rs must log entry into native Tauri setup');
assert.match(libRs, /main_db_start/, 'lib.rs must log main DB migration start');
assert.match(libRs, /main_db_ready/, 'lib.rs must log main DB migration success');
assert.match(libRs, /startup::mark_frontend_startup_ready/, 'frontend startup ready marker command must be registered');
assert.match(libRs, /More AI Startup Recovery/, 'DB startup failures must show a user-visible recovery dialog');
assert.match(libRs, /more-ai:startup-db-failed/, 'DB startup failure must remain visible to the frontend');
assert.doesNotMatch(libRs, /std::process::exit\(1\)/, 'DB startup failure must not close the app immediately after the recovery dialog');
assert.match(dbHealthRs, /get_database_health_report/, 'release builds must include DB health diagnostics');
assert.match(dbRs, /MOREAI_DB_APP_DATA_DIR/, 'DB startup smoke must have an explicit isolated DB app-data override');
assert.match(startupRs, /resolve_database_app_data_dir/, 'native startup logs must follow the isolated DB app-data override during DB smoke tests');
assert.equal(packageJson.scripts['test:db-health'], 'node scripts/test_db_health_contract.cjs', 'release gate must include DB health contract');
assert.equal(
  packageJson.scripts['test:db-installed-startup'],
  'powershell -ExecutionPolicy Bypass -File scripts/test_installed_db_startup_smoke.ps1',
  'release gate must expose the packaged EXE startup DB smoke script'
);
assert.equal(packageJson.scripts['test:migrations'], 'node scripts/test_migration_contract.cjs', 'release gate must include migration contract');
assert.ok(exists('scripts', 'test_installed_db_startup_smoke.ps1'), 'installed startup DB smoke script must exist');
assert.match(installedStartupSmoke, /MOREAI_DB_APP_DATA_DIR/, 'installed startup DB smoke must use an isolated DB root instead of moving live app data');
assert.match(installedStartupSmoke, /clean-db-appdata-/, 'installed startup DB smoke must keep clean DB evidence in a dedicated folder');
assert.match(installedStartupSmoke, /Read-FrontendReadyMarker/, 'installed startup smoke must read frontend startup readiness evidence');
assert.match(installedStartupSmoke, /frontend-startup-ready\.json/, 'installed startup smoke must wait for frontend-startup-ready.json');
assert.match(installedStartupSmoke, /ttsStatus -eq "ready"/, 'installed startup smoke must require DugBee TTS ready, not fallback');
assert.match(installedStartupSmoke, /isDevUrl -ne \$true/, 'installed startup smoke must reject devUrl frontend markers');
assert.match(installedStartupSmoke, /not a valid installed-startup artifact/, 'installed startup smoke must explain why devUrl markers are rejected');
assert.match(installedStartupSmoke, /devUrl\/localhost build|WebView is blank/, 'installed startup smoke must fail fast with blank/devUrl guidance');
assert.match(installedStartupSmoke, /DB\/frontend startup readiness did not complete within 45 seconds/, 'installed startup smoke must fail fast after a visible window without DB/frontend readiness');
assert.match(installedStartupSmoke, /npx tauri build --no-bundle or scripts\/build-release\.ps1/, 'installed startup smoke must tell developers how to produce a valid packaged artifact');
assert.match(installedStartupSmoke, /mainWindowSeenAt/, 'installed startup smoke must record when the packaged window first appeared');
assert.doesNotMatch(installedStartupSmoke, /smoke-backup|Move-Item/, 'installed startup DB smoke must not move the user live app-data profile');
assert.doesNotMatch(installedStartupSmoke, /Get-Process\s+-Name|Stop-MoreAiProcessTree/, 'installed startup smoke must not stop broad process names; it may only stop the process it launched');
assert.match(installedStartupSmoke, /Stop-Process -Id \$process\.Id/, 'installed startup smoke cleanup must target only its launched process ID');
assert.match(installedStartupSmoke, /db-startup-smoke-\$stamp\.progress\.json/, 'installed startup smoke must write a progress heartbeat file for timeout diagnosis');
assert.match(installedStartupSmoke, /Write-SmokeProgress/, 'installed startup smoke must record progress stages before launch, during wait, and during cleanup');
assert.match(installedStartupSmoke, /Start-Process -FilePath \$ExePath -PassThru -WindowStyle Hidden/, 'installed startup smoke should launch the packaged app hidden because it collects marker evidence');
assert.doesNotMatch(installedStartupSmoke, /WindowStyle Normal/, 'installed startup smoke must not force a visible app window from automation');

assert.match(releaseProcess, /Application profile[\s\S]*NSIS/i, 'release process must document the application NSIS profile');
assert.match(releaseProcess, /Supplemental profile[\s\S]*NVIDIA CUDA[\s\S]*Playwright/i, 'release process must document the supplemental optional runtime package');
assert.match(releaseProcess, /FullOffline profile[\s\S]*diagnostic/i, 'release process must document the full-offline MSI as diagnostic-only');
assert.match(releaseProcess, /bitnet_engine\.zip/i, 'release process must document the compressed full-offline BitNet runtime resource');
assert.match(releaseProcess, /playwright_browsers\.zip/i, 'release process must document Playwright browser inclusion for full-offline builds');
assert.match(releaseProcess, /src-tauri\\resources\\bee_server\.py/, 'release process must document Bee TTS packaged resource');
assert.match(releaseProcess, /%USERPROFILE%\\\.more_ai\\bee/, 'release process must document Bee TTS writable voice asset root');
assert.match(releaseProcess, /frontend-startup-ready\.json/, 'release process must document frontend startup readiness evidence');
assert.match(releaseProcess, /Web Speech fallback .*not a release-ready voice pass/i, 'release process must not treat Web Speech fallback as clean-machine voice success');
assert.match(releaseProcess, /AV_SAFE_VERIFICATION_RUNBOOK\.md/, 'release process must reference the AV-safe verification runbook before high-risk smoke commands');
assert.match(releaseProcess, /malformed or insufficiently checked Codex-launched command lines/i, 'release process must identify malformed command lines as the command-safety problem');
assert.match(releaseProcess, /antivirus-blocked, interrupted, quarantined, or malformed-command run/i, 'release process must reject AV-blocked or malformed-command smoke evidence');
assert.match(releaseProcess, /DUGBEE_TTS_LIVE_ACCEPTANCE_CHECKLIST\.md/, 'release process must provide a manual DugBee/TTS live acceptance path when automated smoke is unsafe');
assert.match(releaseProcess, /script_source: source_checkout/, 'release process must fail installed acceptance when Bee TTS loads from source checkout');
assert.match(releaseProcess, /npm run test:db-health/, 'release process must run DB health contract before packaging');
assert.match(releaseProcess, /npm run test:db-installed-startup/, 'release process must document packaged EXE DB startup smoke');
assert.match(releaseProcess, /npm run test:migrations/, 'release process must run migration immutability contract before packaging');
assert.match(releaseProcess, /Database health is a release blocker/i, 'release process must document DB health as a release blocker');
assert.match(releaseProcess, /100%, 125%, and 150%/i, 'release process must require installer visual validation at Windows scaling levels');
assert.match(buildMetrics, /release-artifacts\.json/, 'build metrics must mention generated artifact manifest');
assert.match(buildMetrics, /Phase 9 Installer Packaging verification run on 2026-06-14:/, 'build metrics must retain Phase 9 installer packaging evidence');
assert.match(engineeringSpec, /Phase 9 installer packaging verification performed on 2026-06-14:/, 'engineering spec must retain Phase 9 installer packaging evidence');

for (const dir of ['src', path.join('src-tauri', 'src')]) {
  for (const file of walkFiles(path.join(root, dir))) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /__MORE_AI_E2E_/, `${path.relative(root, file)} must not depend on E2E-only globals`);
    assert.doesNotMatch(text, /mock-tauri/i, `${path.relative(root, file)} must not import or reference the E2E mock Tauri bridge`);
  }
}

assert.match(engineeringSpec, /compiled EXE\/MSI builds must call the real Tauri commands/i, 'engineering spec must keep the no-mock compiled-build rule');
assert.match(releaseProcess, /No mock or fake release paths/i, 'release process must document the no-mock/no-fake release rule');

console.log('PASS: release packaging contract covers installer branding, standard/full-offline package profiles, WebView2 bootstrapper mode, resource injection, artifact manifests, and native startup recovery logging.');
