#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const manifestPath = path.join(root, 'src-tauri/resources/dependency_manifest.json');
assert.ok(fs.existsSync(manifestPath), 'dependency manifest is missing');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
assert.ok(manifest.version, 'dependency manifest must include a version');
assert.ok(manifest.last_updated, 'dependency manifest must include last_updated');
assert.ok(Array.isArray(manifest.dependencies), 'dependency manifest must include dependencies');

const requiredIds = [
  'ollama_runtime',
  'llama_cpp_bitnet_runtime',
  'embedded_python',
  'python_wheels',
  'dugbee_voice_assets',
  'web_speech_fallback',
  'ffmpeg_media_tools',
  'playwright_browsers',
  'webview2_bootstrapper',
  'comfyui_image_runner',
  'gpu_acceleration_guidance',
];

const byId = new Map(manifest.dependencies.map((d) => [d.id, d]));
for (const id of requiredIds) {
  assert.ok(byId.has(id), `dependency manifest must track ${id}`);
  const dep = byId.get(id);
  assert.ok(dep.label, `${id} needs a label`);
  assert.ok(dep.kind, `${id} needs a kind`);
  assert.ok(dep.category, `${id} needs a category`);
  assert.ok(Array.isArray(dep.required_for) && dep.required_for.length > 0, `${id} needs required_for`);
  assert.ok(dep.missing_user_message, `${id} needs a missing_user_message`);
}

assert.equal(byId.get('ollama_runtime').setup_action, 'download_and_install_ollama', 'Ollama must have a one-click setup action');
assert.equal(byId.get('llama_cpp_bitnet_runtime').setup_action, 'ensure_bitnet_engine', 'BitNet must have a one-click setup action');
assert.equal(byId.get('dugbee_voice_assets').setup_action, 'start_bee_tts_server', 'DugBee voice must have a repair/start action');
assert.equal(byId.get('comfyui_image_runner').setup_action, 'install_image_generation_runtime', 'image runner must have a setup action');

const tauriConf = read('src-tauri/tauri.conf.json');
assert.match(tauriConf, /dependency_manifest\.json/, 'Tauri config must bundle dependency_manifest.json');

const releaseScript = read('scripts/build-release.ps1');
assert.match(releaseScript, /dependency_manifest\.json/, 'release build must include dependency_manifest.json');

const mod = read('src-tauri/src/commands/mod.rs');
const lib = read('src-tauri/src/lib.rs');
const rust = read('src-tauri/src/commands/runtime_dependencies.rs');
assert.match(mod, /pub mod runtime_dependencies;/, 'runtime_dependencies module must be declared');
assert.match(lib, /commands::runtime_dependencies::list_runtime_dependency_status/, 'runtime dependency command must be registered');
assert.match(rust, /pub struct RuntimeDependencyStatus/, 'runtime status contract missing');
assert.match(rust, /pub struct RuntimeDependencyReport/, 'runtime report contract missing');
assert.match(rust, /find_ollama_installer/, 'Ollama installer path must be tracked');
assert.match(rust, /get_bitnet_engine_status/, 'BitNet runtime status must be tracked');
assert.match(rust, /python_env\.zip/, 'Embedded Python runtime must be tracked');
assert.match(rust, /bee_tts_status/, 'DugBee voice status must be tracked');
assert.match(rust, /ffmpeg_media_tools|ffmpeg/, 'FFmpeg/media tooling must be tracked');
assert.match(rust, /webview2_bootstrapper|WebView2/, 'WebView2/bootstrapper status must be tracked');
assert.match(rust, /comfyui_image_runner|find_comfyui_dir/, 'ComfyUI/image runner status must be tracked');
assert.match(rust, /gpu_acceleration_guidance|describe_gpu_guidance/, 'GPU driver guidance must be tracked');

const settings = read('src/components/SettingsWorkspace.tsx');
assert.match(settings, /interface RuntimeDependencyStatus/, 'Settings UI must type runtime dependency rows');
assert.match(settings, /list_runtime_dependency_status/, 'Settings UI must call the runtime dependency command');
assert.match(settings, /data-testid="runtime-dependency-contract-card"/, 'Settings UI must expose runtime dependency card');
assert.match(settings, /data-testid="runtime-dependency-refresh"/, 'Settings UI must expose refresh action');
assert.match(settings, /data-testid="runtime-dependency-row"/, 'Settings UI must render dependency rows');
assert.match(settings, /data-testid="runtime-dependency-action"/, 'Settings UI must expose setup or repair actions');
assert.match(settings, /runtimeSetupCommand/, 'Settings UI must whitelist dependency setup commands');

const pkg = JSON.parse(read('package.json'));
assert.equal(
  pkg.scripts['test:runtime-dependencies'],
  'node scripts/test_runtime_dependency_contract.cjs',
  'package.json must expose test:runtime-dependencies',
);

console.log('PASS: runtime dependency contract is manifested, bundled, reported by Rust, visible in Settings, and guarded by setup actions.');
