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
  'ace_step_music_runtime',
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
assert.equal(byId.get('ace_step_music_runtime').setup_action, 'ensure_musicgen_server', 'ACE-Step music runtime must start through Music Studio');
assert.equal(byId.get('comfyui_image_runner').setup_action, 'install_image_generation_runtime', 'image runner must have a setup action');

const tauriConf = read('src-tauri/tauri.conf.json');
assert.match(tauriConf, /dependency_manifest\.json/, 'Tauri config must bundle dependency_manifest.json');

const releaseScript = read('scripts/build-release.ps1');
assert.match(releaseScript, /dependency_manifest\.json/, 'release build must include dependency_manifest.json');
assert.match(releaseScript, /python_music_env\.zip/, 'release build must include the isolated ACE-Step music runtime');
assert.match(releaseScript, /resources\/bee_templates\.json/, 'release build must include DugBee template resources');
assert.match(releaseScript, /resources\/shell_skills\.json/, 'release build must include shell skill resources');

const mod = read('src-tauri/src/commands/mod.rs');
const lib = read('src-tauri/src/lib.rs');
const rust = read('src-tauri/src/commands/runtime_dependencies.rs');
const processUtils = read('src-tauri/src/commands/process_utils.rs');
const ollamaServer = read('src-tauri/src/commands/ollama_server.rs');
const gateway = read('src-tauri/src/phase6_execution_gateway.rs');
const frontendConstants = read('src/lib/constants.ts');
const recording = read('src-tauri/src/commands/p2p/recording.rs');
assert.match(mod, /pub mod runtime_dependencies;/, 'runtime_dependencies module must be declared');
assert.match(mod, /pub mod process_utils;/, 'process_utils module must be declared');
assert.match(lib, /commands::runtime_dependencies::list_runtime_dependency_status/, 'runtime dependency command must be registered');
assert.match(rust, /pub struct RuntimeDependencyStatus/, 'runtime status contract missing');
assert.match(rust, /pub struct RuntimeDependencyReport/, 'runtime report contract missing');
assert.match(rust, /find_ollama_installer/, 'Ollama installer path must be tracked');
assert.match(rust, /get_bitnet_engine_status/, 'BitNet runtime status must be tracked');
assert.match(rust, /python_env\.zip/, 'Embedded Python runtime must be tracked');
assert.match(rust, /python_music_env\.zip/, 'ACE-Step music runtime must be tracked');
assert.match(rust, /bee_tts_status/, 'DugBee voice status must be tracked');
assert.match(rust, /ffmpeg_media_tools|ffmpeg/, 'FFmpeg/media tooling must be tracked');
assert.match(rust, /find_managed_ffmpeg/, 'Runtime dependency status must recognize More AI managed FFmpeg downloads');
assert.match(rust, /webview2_bootstrapper|WebView2/, 'WebView2/bootstrapper status must be tracked');
assert.match(rust, /comfyui_image_runner|find_comfyui_dir/, 'ComfyUI/image runner status must be tracked');
assert.match(rust, /gpu_acceleration_guidance|describe_gpu_guidance/, 'GPU driver guidance must be tracked');
assert.match(processUtils, /CREATE_NO_WINDOW/, 'Windows child processes must support hidden-window execution');
assert.match(ollamaServer, /http:\/\/127\.0\.0\.1:11434/, 'Ollama base URL must use explicit IPv4 loopback');
assert.doesNotMatch(ollamaServer, /http:\/\/localhost:11434/, 'Ollama server lifecycle must not depend on localhost resolution');
assert.match(ollamaServer, /hide_window_tokio/, 'Ollama server starts must hide child console windows on Windows');
assert.match(ollamaServer, /did not become healthy within 30 seconds/, 'Ollama startup must not report ready after a failed health probe');
assert.match(frontendConstants, /OLLAMA_BASE_URL = 'http:\/\/127\.0\.0\.1:11434'/, 'Frontend Ollama imports must use explicit IPv4 loopback');
assert.match(gateway, /normalize_ollama_base_url/, 'Gateway must normalize stale Ollama localhost and /v1 routes');
assert.match(gateway, /wait_for_ollama_ready/, 'Gateway must probe Ollama before native chat requests');
assert.match(recording, /FFMPEG_RELEASE_API/, 'FFmpeg download must discover the current GitHub release asset');
assert.match(recording, /gyan\.dev\/ffmpeg\/builds\/ffmpeg-release-essentials\.zip/, 'FFmpeg download must have a non-404 fallback URL');
assert.doesNotMatch(recording, /releases\/download\/latest\/ffmpeg-master-latest-win64-gpl\.zip/, 'FFmpeg download must not depend on the stale BtbN latest URL');
assert.match(recording, /hide_window/, 'FFmpeg checks and renders must hide child console windows on Windows');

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
