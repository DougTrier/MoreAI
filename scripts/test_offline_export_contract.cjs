#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const rust = read('src-tauri/src/commands/offline_export.rs');
const mod = read('src-tauri/src/commands/mod.rs');
const lib = read('src-tauri/src/lib.rs');
const settings = read('src/components/SettingsWorkspace.tsx');
const pkg = JSON.parse(read('package.json'));

assert.match(mod, /pub mod offline_export;/, 'offline_export command module must be declared');
assert.match(lib, /commands::offline_export::estimate_offline_export/, 'estimate command must be registered');
assert.match(lib, /commands::offline_export::export_offline_installer/, 'export command must be registered');

assert.match(rust, /pub struct OfflineExportRequest/, 'request contract missing');
assert.match(rust, /pub struct OfflineManifest/, 'offline manifest contract missing');
assert.match(rust, /pub struct OfflineExportPlan/, 'estimate plan contract missing');
assert.match(rust, /pub struct OfflineExportResult/, 'export result contract missing');
assert.match(rust, /offline_manifest\.json/, 'export must write offline_manifest.json');
assert.match(rust, /copy_ollama_model_payload/, 'Ollama model export must follow manifest payloads');
assert.match(rust, /sha256/i, 'manifest integrity must use SHA-256');
assert.match(rust, /database_migrations/, 'database migrations must be included in the dependency plan');
assert.match(rust, /embedded_python/, 'embedded Python must be included in the dependency plan');
assert.match(rust, /dugbee_voice_assets/, 'DugBee voice assets must be included in the dependency plan');
assert.match(rust, /ffmpeg_media_tools/, 'FFmpeg/media tools must be included in the dependency plan');
assert.match(rust, /webview2_bootstrapper/, 'WebView2/bootstrapper must be included in the dependency plan');

assert.match(settings, /interface OfflineExportPlan/, 'Settings UI must understand offline export plans');
assert.match(settings, /data-testid="offline-export-card"/, 'Settings UI must expose the offline export card');
assert.match(settings, /estimate_offline_export/, 'Settings UI must call the estimate command');
assert.match(settings, /export_offline_installer/, 'Settings UI must call the export command');
assert.match(settings, /offlineExportPlan\.models\.filter/, 'Settings UI must summarize included model count');
assert.match(settings, /offlineExportResult\.manifest_path/, 'Settings UI must show the manifest path after export');

assert.equal(
  pkg.scripts['test:offline-export'],
  'node scripts/test_offline_export_contract.cjs',
  'package.json must expose test:offline-export'
);

console.log('PASS: offline export contract is wired through Rust, Settings UI, and package scripts.');
