#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));

const firstRun = read('src-tauri', 'src', 'commands', 'first_run_bootstrap.rs');
const ollama = read('src-tauri', 'src', 'commands', 'ollama.rs');
const bitnet = read('src-tauri', 'src', 'commands', 'bitnet_server.rs');
const gguf = read('src-tauri', 'src', 'commands', 'gguf_manager.rs');
const settings = read('src', 'components', 'SettingsWorkspace.tsx');
const packageJson = readJson('package.json');

assert.match(firstRun, /pub struct LocalInventoryAsset/, 'first-run must expose typed local inventory assets');
assert.match(firstRun, /pub inventory_state_counts: HashMap<String, usize>/, 'inventory must expose state counts');
assert.match(firstRun, /pub assets: Vec<LocalInventoryAsset>/, 'inventory must expose classified asset rows');
assert.match(firstRun, /collect_inventory_assets/, 'first-run must classify model files, not just count folders');
assert.match(firstRun, /classify_inventory_asset/, 'first-run must classify local model inventory assets');
assert.match(firstRun, /ends_with\("\.incomplete"\)/, 'partial Hugging Face downloads must be detected by extension');
assert.match(firstRun, /"partial_download"/, 'partial downloads must get a dedicated inventory capability');
assert.match(firstRun, /More AI will not register incomplete model files/, 'partial downloads must not be registered as runnable models');
assert.match(firstRun, /Resume or re-download the model before importing/, 'partial downloads must provide a real next action');

for (const state of [
  'inventory_only',
  'ready_chat',
  'ready_gguf',
  'ready_image',
  'ready_audio',
  'ready_video',
  'unsupported',
  'needs_runtime',
]) {
  assert.match(firstRun, new RegExp(`"${state}"`), `inventory state ${state} must be implemented`);
}

assert.match(firstRun, /collect_inventory_assets\(&mut inventory, &hf_cache, "huggingface_cache"\)/, 'Hugging Face cache must be classified');
assert.match(firstRun, /collect_inventory_assets\(&mut inventory, &lm_cache, "lm_studio_folder"\)/, 'LM Studio cache must be classified without a live server');
assert.match(firstRun, /collect_inventory_assets\(&mut inventory, &path, "lm_studio_folder"\)/, 'platform LM Studio folders must be classified');
assert.match(firstRun, /collect_inventory_assets\(&mut inventory, &path, "comfyui_checkpoint"\)/, 'ComfyUI checkpoints must be classified');
assert.match(firstRun, /is_inside_more_ai_bitnet_dir/, 'owned BitNet GGUFs must be distinguished from external GGUF inventory');
assert.match(firstRun, /not silently copied on first launch/, 'external GGUF inventory must not be silently bulk-copied during startup');
assert.match(firstRun, /Import this GGUF into More AI's BitNet models folder before running it/, 'external GGUFs must have a real import path');

assert.match(ollama, /scan_ollama_models_from_disk/, 'Ollama disk-manifest discovery must remain available');
assert.match(ollama, /OLLAMA_MODELS/, 'Ollama disk discovery must honor custom OLLAMA_MODELS paths');
assert.match(ollama, /read_manifest_size/, 'Ollama disk discovery must tolerate manifest parsing and size extraction');
assert.match(ollama, /read_manifest_size_returns_zero_for_corrupted_manifest/, 'Ollama disk discovery must tolerate corrupted manifests without crashing');
assert.match(ollama, /scan_ollama_models_from_disk\(\)/, 'Ollama API failures must fall back to disk discovery');

assert.match(bitnet, /pub async fn import_gguf_file/, 'BitNet runtime must expose a real GGUF import command');
assert.match(bitnet, /std::fs::copy\(&src, &dest\)/, 'GGUF import must copy the selected file into the More AI owned BitNet folder');
assert.match(bitnet, /INSERT OR IGNORE INTO models/, 'GGUF import must register imported files in the model registry');
assert.match(bitnet, /enforce_bitnet_routing/, 'BitNet routing repair must register owned GGUF files on startup');
assert.match(gguf, /scan_local_gguf_files/, 'GGUF manager must scan local GGUF files from known external locations');
assert.match(gguf, /lmstudio_model_dirs/, 'GGUF manager must scan LM Studio folders');
assert.match(gguf, /huggingface_cache_dirs/, 'GGUF manager must scan Hugging Face cache folders');

assert.match(settings, /interface LocalInventoryAsset/, 'Settings must type local inventory assets');
assert.match(settings, /inventory_state_counts: Record<string, number>/, 'Settings must type inventory state counts');
assert.match(settings, /data-testid="first-run-inventory-states"/, 'Settings must render inventory state counts');
assert.match(settings, /data-testid="first-run-inventory-assets"/, 'Settings must render inventory asset samples');
assert.match(settings, /asset\.next_action/, 'Settings must show the next action for inventory assets');

assert.equal(
  packageJson.scripts['test:local-model-inventory'],
  'node scripts/test_local_model_inventory_contract.cjs',
  'package.json must expose test:local-model-inventory',
);

console.log('PASS: local model inventory contract covers classified assets, Ollama disk discovery, LM Studio/Hugging Face GGUF import paths, and UI visibility.');
