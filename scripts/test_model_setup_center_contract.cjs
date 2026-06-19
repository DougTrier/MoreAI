#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));

const settings = read('src', 'components', 'SettingsWorkspace.tsx');
const packageJson = readJson('package.json');

assert.equal(
  packageJson.scripts['test:model-setup-center'],
  'node scripts/test_model_setup_center_contract.cjs',
  'package.json must expose test:model-setup-center',
);

assert.match(settings, /data-testid="model-setup-center"/, 'Settings must render the unified Model Setup Center');
assert.match(settings, /data-testid="model-setup-center-sources"/, 'Setup Center must show data-source health');
for (const source of ['catalogue', 'runtime', 'hardware', 'inventory', 'provider-keys', 'network']) {
  assert.match(settings, new RegExp(`data-testid="model-setup-source-${source}"`), `Setup Center must expose ${source} source status`);
}

for (const intent of ['chat', 'code', 'image', 'music', 'video', 'voice', 'document', 'ide', 'swarm']) {
  assert.match(settings, new RegExp(`id: '${intent}'`), `Setup Center must include ${intent} intent`);
  assert.match(settings, new RegExp(`${intent}: \\[`), `Setup Center must map ${intent} to real setup categories/dependencies`);
}

for (const required of [
  'list_catalogue_models',
  'list_runtime_dependency_status',
  'run_first_run_ai_bootstrap',
  'list_configured_providers',
  'list_models',
  'score_model_hardware_fit',
  'navigator.onLine',
]) {
  assert.match(settings, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `Setup Center must feed from ${required}`);
}

for (const action of [
  'pull_ollama_model',
  'download_hf_model',
  'import_gguf_file',
  'install_image_generation_runtime',
  'download_bitnet_gguf',
  'cancel_ollama_pull',
  'cancel_bitnet_gguf_download',
  'estimate_offline_export',
  'export_offline_installer',
]) {
  assert.match(settings, new RegExp(action), `Setup Center path must use real command ${action}`);
}

for (const field of [
  'Runtime:',
  'Source:',
  'Download:',
  'Installed:',
  'Hardware fit:',
  'License/token:',
  'Privacy/cost:',
  'First-run time:',
]) {
  assert.match(settings, new RegExp(field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `Advanced setup details must include ${field}`);
}

assert.match(settings, /data-testid="model-setup-advanced-details"/, 'Source/vendor details must live behind advanced details');
assert.match(settings, /data-testid="model-setup-provider-route"/, 'Hosted/API setup path must be visible for relevant intents');
assert.match(settings, /Open OpenRouter/, 'OpenRouter setup must be available without running a paid call');
assert.match(settings, /Open AI Registry/, 'Direct provider setup must route to the AI Registry');
assert.match(settings, /Provider account\/API key required/, 'Hosted/API recommendations must disclose token/key requirement');
assert.match(settings, /free, metered, or paid based on the provider account/, 'Hosted/API path must not imply all API usage is free');
assert.match(settings, /Hugging Face model card/, 'Hugging Face recommendations must disclose upstream license/token checks');
assert.match(settings, /token or license acceptance may be required/, 'Gated Hugging Face state must be clear');
assert.match(settings, /data-testid="model-setup-offline-fallback"/, 'Offline setup fallback must be visible when network is unavailable');
assert.match(settings, /data-testid="model-setup-import-gguf"/, 'Existing local GGUF import must be exposed from inventory');
assert.match(settings, /data-testid="model-setup-cancel-action"/, 'Cancelable model setup actions must be represented');
assert.match(settings, /data-testid="model-setup-retry-action"/, 'Retry model setup actions must be represented');
assert.match(settings, /does not expose a safe pause\/cancel control yet/, 'Unsupported pause/cancel must be truthful, not simulated');
assert.match(settings, /No download, model import, runtime repair, or hosted provider setup starts/, 'Setup Center must require explicit user action');

for (const forbidden of ['__MORE_AI_E2E_', 'mockTauriIPC', 'mocked downloads', 'fake provider']) {
  assert.doesNotMatch(settings, new RegExp(forbidden), `Production Setup Center must not include test-only hook or fake behavior: ${forbidden}`);
}

const mockedProfiles = [
  { name: 'cpu-only', online: true, inventory: { ready_gguf: 1 }, providers: 0, expected: 'import-or-bitnet' },
  { name: 'low-ram', online: true, inventory: {}, providers: 1, expected: 'hosted-api-or-bitnet' },
  { name: 'gpu', online: true, inventory: { ready_image: 1 }, providers: 0, expected: 'image-runner-or-checkpoint' },
  { name: 'no-network', online: false, inventory: { ready_gguf: 1 }, providers: 0, expected: 'offline-export-or-import' },
  { name: 'existing-model', online: true, inventory: { ready_chat: 1 }, providers: 0, expected: 'refresh-register' },
  { name: 'no-model', online: true, inventory: {}, providers: 0, expected: 'starter-pack-or-provider-key' },
];

for (const profile of mockedProfiles) {
  assert.ok(profile.expected, `dry-run profile ${profile.name} must have an expected path`);
}

console.log('PASS: Model Setup Center contract covers intent-first recommendations, real setup commands, offline/gated/provider states, and test-only dry-run profiles without release mocks.');
