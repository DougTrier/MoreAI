#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));

const runbook = read('docs', 'CLEAN_MACHINE_TEST_RUNBOOK.md');
const packageJson = readJson('package.json');
const app = read('src', 'App.tsx');
const appCss = read('src', 'App.css');
const settings = read('src', 'components', 'SettingsWorkspace.tsx');
const pictureEditor = read('src', 'components', 'PictureEditorWorkspace.tsx');
const catalog = read('src', 'components', 'CatalogWorkspace.tsx');
const modelSelect = read('src', 'components', 'ModelSelect.tsx');
const modelUtils = read('src', 'lib', 'modelUtils.ts');
const firstRunBootstrap = read('src-tauri', 'src', 'commands', 'first_run_bootstrap.rs');
const runtimeDeps = read('src-tauri', 'src', 'commands', 'runtime_dependencies.rs');
const offlineExport = read('src-tauri', 'src', 'commands', 'offline_export.rs');
const dbHealth = read('src-tauri', 'src', 'commands', 'db_health.rs');
const dbRs = read('src-tauri', 'src', 'db.rs');
const startupRs = read('src-tauri', 'src', 'startup.rs');
const installedStartupSmoke = read('scripts', 'test_installed_db_startup_smoke.ps1');
const catalogue = read('src-tauri', 'src', 'commands', 'catalogue.rs');
const imageServer = read('image_server.py');
const imageEditor = read('src-tauri', 'src', 'commands', 'image_editor.rs');

const requiredRunbookScenarios = [
  /no AI runtimes installed/i,
  /Ollama models already installed/i,
  /Hugging Face cache/i,
  /ComfyUI already running/i,
  /Low-resource machine/i,
  /API-only setup/i,
  /Offline installer machine/i,
  /without terminal commands/i,
  /duplicate model prevention/i,
  /unsupported models hidden/i,
  /missing optional dependencies/i,
];

for (const scenario of requiredRunbookScenarios) {
  assert.match(runbook, scenario, `clean-machine runbook must cover ${scenario}`);
}

assert.match(
  runbook,
  /npm run test:clean-machine-acceptance/,
  'runbook must document the scripted clean-machine release gate',
);
assert.match(runbook, /npm run test:db-health/, 'runbook must require DB health contract');
assert.match(runbook, /npm run test:db-installed-startup/, 'runbook must require packaged EXE DB startup smoke');
assert.match(runbook, /npm run test:migrations/, 'runbook must require migration contract');
assert.match(runbook, /cannot pass/i, 'runbook must state the release-blocking nature of the gate');
assert.match(runbook, /No terminal commands/i, 'runbook must keep the user-facing install path terminal-free');
assert.match(runbook, /Database Health/i, 'runbook must include human-visible DB health verification');

assert.match(firstRunBootstrap, /pub async fn run_first_run_ai_bootstrap/, 'first-run bootstrap command missing');
assert.match(firstRunBootstrap, /scan_local_runtime_inventory/, 'first-run must scan local runtime inventory');
assert.match(firstRunBootstrap, /LocalInventoryAsset/, 'first-run must expose classified local inventory assets');
assert.match(firstRunBootstrap, /inventory_state_counts/, 'first-run must report inventory state counts');
assert.match(firstRunBootstrap, /ready_gguf/, 'first-run must identify external GGUF files that can be imported');
assert.match(firstRunBootstrap, /inventory_only/, 'first-run must keep unsupported or unverified assets out of runnable selectors');
assert.match(firstRunBootstrap, /huggingface_cache_model_count/, 'first-run must scan Hugging Face cache');
assert.match(firstRunBootstrap, /comfyui_checkpoint_count/, 'first-run must scan ComfyUI checkpoints');
assert.match(firstRunBootstrap, /lm_studio_folder_model_count/, 'first-run must scan LM Studio folders');
assert.match(firstRunBootstrap, /lm_studio_live_server_count/, 'first-run must scan live LM Studio servers');
assert.match(firstRunBootstrap, /more_ai_managed_model_count/, 'first-run must scan More AI managed model folders');
assert.match(firstRunBootstrap, /upsert_ollama_model/, 'first-run must import Ollama models');
assert.match(firstRunBootstrap, /upsert_lm_studio_model/, 'first-run must import live LM Studio models');
assert.match(firstRunBootstrap, /models:updated/, 'first-run must notify selectors after import');
assert.match(firstRunBootstrap, /choose_ollama_starter/, 'first-run must choose an Ollama starter model');
assert.match(firstRunBootstrap, /choose_llama_cpp_starter/, 'first-run must choose a llama.cpp starter model');
assert.match(firstRunBootstrap, /local model or API key will be needed later/i, 'skip/cancel guidance must explain the consequence');

assert.match(app, /run_first_run_ai_bootstrap/, 'app startup must call first-run bootstrap');
assert.match(app, /data-testid="first-run-bootstrap-banner"/, 'app must show first-run guidance');
assert.match(appCss, /\.first-run-bootstrap-banner/, 'first-run banner styles missing');

assert.match(settings, /data-testid="starter-pack-card"/, 'Settings must expose Starter Pack setup');
assert.match(settings, /data-testid="first-run-inventory-states"/, 'Settings must show local inventory state counts');
assert.match(settings, /data-testid="first-run-inventory-assets"/, 'Settings must show local inventory asset samples');
assert.match(settings, /data-testid="starter-pack-tracks"/, 'Starter Pack must show separate tracks');
assert.match(settings, /Voice assets/, 'Starter Pack must show voice assets as a track');
assert.match(settings, /Local AI models/, 'Starter Pack must show local AI models as a track');
assert.match(settings, /Download Starter Pack/, 'Starter Pack must have a download action');
assert.match(settings, /Skip For Now/, 'Starter Pack must have skip action');
assert.match(settings, /Cancel Setup/, 'Starter Pack must have cancel action');
assert.match(settings, /data-testid="starter-pack-retry"/, 'Starter Pack must have retry action');
assert.match(settings, /data-testid="starter-pack-voice-repair"/, 'Starter Pack must have voice repair action');
assert.match(settings, /cancel_ollama_pull/, 'Starter Pack must cancel Ollama pulls');
assert.match(settings, /cancel_bitnet_gguf_download/, 'Starter Pack must cancel BitNet downloads');
assert.match(settings, /dugbee_discover_brains/, 'Starter Pack completion must refresh DugBee brain inventory');
assert.match(settings, /refreshBootstrapStatus/, 'Starter Pack completion must refresh bootstrap state');
assert.match(settings, /local model or API key later for the best experience/i, 'cancel/skip UI must be plain about next steps');

assert.match(settings, /score_model_hardware_fit/, 'download surfaces must score hardware fit');
assert.match(settings, /Hardware Fit Warning/, 'download surfaces must warn on poor hardware fit');
assert.match(settings, /Download anyway\?/, 'hardware warning must allow the user to continue');

assert.match(runtimeDeps, /pub struct RuntimeDependencyReport/, 'runtime dependency report missing');
assert.match(settings, /data-testid="runtime-dependency-contract-card"/, 'Settings must expose dependency guidance');
assert.match(settings, /data-testid="runtime-dependency-action"/, 'missing dependencies must expose repair actions');
assert.match(settings, /Missing items show the exact setup action/i, 'dependency UI must use user-facing setup guidance');
assert.match(dbHealth, /pub async fn get_database_health_report/, 'DB health command missing for clean-machine validation');
assert.match(dbRs, /MOREAI_DB_APP_DATA_DIR/, 'clean-machine DB smoke must support an isolated DB app-data root');
assert.match(startupRs, /resolve_database_app_data_dir/, 'startup log evidence must follow the isolated DB app-data root during smoke tests');
assert.match(startupRs, /mark_frontend_startup_ready/, 'clean-machine startup must include a frontend shell readiness marker');
assert.match(startupRs, /tts_status/, 'frontend readiness evidence must record DugBee TTS status');
assert.match(installedStartupSmoke, /MOREAI_DB_APP_DATA_DIR/, 'packaged DB startup smoke must not require moving the user app-data folder');
assert.match(installedStartupSmoke, /frontendReadySeen/, 'packaged startup smoke must distinguish DB ready from frontend ready');
assert.match(installedStartupSmoke, /ttsStatus -eq "ready"/, 'packaged startup smoke must not pass while DugBee TTS remains in fallback');
assert.doesNotMatch(installedStartupSmoke, /smoke-backup|Move-Item/, 'packaged DB startup smoke must not move the user live app-data profile');
assert.match(settings, /data-testid="database-health-card"/, 'Settings must expose database health diagnostics');
assert.match(settings, /data-testid="database-health-copy"/, 'Settings must allow copying DB diagnostics');
assert.match(settings, /does not read API keys|redacted/i, 'DB diagnostics UI must explain that diagnostics are redacted');

assert.match(modelUtils, /normalizeModelIdentity/, 'model identity normalizer missing');
assert.match(modelUtils, /dedupeModelsByIdentity/, 'model dedupe helper missing');
assert.match(modelUtils, /classifyModelCapabilities/, 'model capability classifier missing');
assert.match(modelUtils, /filterSelectableModels/, 'selector hygiene helper missing');
assert.match(modelUtils, /selectionStatus === 'reserved'/, 'reserved models must be hidden from primary selectors');
assert.match(modelUtils, /selectionStatus === 'occupied'/, 'occupied models must be hidden from primary selectors');
assert.match(modelUtils, /model\.health_status === 'offline'/, 'offline models must be hidden from primary selectors');
assert.match(modelSelect, /filterSelectableModels|isModelSelectable/, 'shared selector must use selector hygiene');
assert.match(catalog, /!myShowDisabled && !isModelSelectable\(m\)/, 'catalog must hide unavailable models by default');

assert.match(imageServer, /_first_verified_comfyui_url/, 'local image path must verify ComfyUI instead of assuming a port');
assert.match(imageServer, /_scan_comfyui_models/, 'local image path must scan ComfyUI checkpoints');
assert.match(imageServer, /_scan_more_ai_hf_image_repos/, 'local image path must scan More AI HF image folders');
assert.match(imageServer, /local_image_runtime_unavailable/, 'local image path must report runner-not-ready clearly');
assert.match(imageEditor, /install_image_generation_runtime/, 'image setup command must exist');
assert.match(pictureEditor, /formatImageUserError/, 'Picture Editor must sanitize errors');
assert.match(pictureEditor, /hiddenUnavailableLocalImageModels/, 'Picture Editor must keep unusable local image models out of primary selector');
assert.match(pictureEditor, /No runnable image models/, 'Picture Editor must show an honest empty local state');
assert.match(pictureEditor, /Set Up Local Generation/, 'Picture Editor must expose a setup action');
assert.match(pictureEditor, /OpenRouter Setup|Web \/ Copilot Handoff/, 'Picture Editor must guide non-local fallback paths');
assert.doesNotMatch(pictureEditor, /Local setup failed: \$\{e\}/, 'Picture Editor must not surface raw local setup errors');
assert.doesNotMatch(pictureEditor, /API image generation failed: \$\{e\}/, 'Picture Editor must not surface raw API errors');

assert.match(offlineExport, /pub struct OfflineExportRequest/, 'offline export request contract missing');
assert.match(offlineExport, /offline_manifest\.json/, 'offline export must write an offline manifest');
assert.match(offlineExport, /copy_ollama_model_payload/, 'offline export must include selected Ollama payloads');
assert.match(offlineExport, /embedded_python/, 'offline export must include embedded Python dependency plan');
assert.match(offlineExport, /dugbee_voice_assets/, 'offline export must include DugBee voice assets');
assert.match(settings, /data-testid="offline-export-card"/, 'Settings must expose offline export');
assert.match(settings, /export_offline_installer/, 'Settings must call offline installer export');

assert.match(catalogue, /refresh_curated_model_manifest/, 'curated model manifest refresh command missing');
assert.match(settings, /refresh_curated_model_manifest/, 'Settings must refresh curated model manifests');
assert.match(settings, /entry\.source_url/, 'Settings must show source links for model-selection decisions');
assert.match(settings, /entry\.deprecation_status/, 'Settings must show deprecation state for model-selection decisions');

assert.equal(
  packageJson.scripts['test:clean-machine-acceptance'],
  'node scripts/test_clean_machine_acceptance_contract.cjs',
  'package.json must expose test:clean-machine-acceptance',
);
assert.equal(packageJson.scripts['test:db-health'], 'node scripts/test_db_health_contract.cjs', 'package.json must expose test:db-health');
assert.equal(
  packageJson.scripts['test:db-installed-startup'],
  'powershell -ExecutionPolicy Bypass -File scripts/test_installed_db_startup_smoke.ps1',
  'package.json must expose test:db-installed-startup'
);
assert.equal(packageJson.scripts['test:migrations'], 'node scripts/test_migration_contract.cjs', 'package.json must expose test:migrations');

console.log('PASS: clean-machine acceptance contract covers first launch, DB health, migration gates, model import, Starter Pack, selector hygiene, image setup, dependency guidance, offline export, and user-facing runbook gates.');
