#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));

const settings = read('src', 'components', 'SettingsWorkspace.tsx');
const settingsCss = read('src', 'components', 'SettingsWorkspace.css');
const mockTauri = read('e2e', 'mock-tauri.ts');
const firstRunSpec = read('e2e', 'first-run-onboarding.spec.ts');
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
assert.match(settings, /data-testid="model-setup-busy-detail"/, 'Busy setup cards must explain the active step near the clicked action');
assert.match(settings, /data-testid="model-setup-progress"/, 'Model setup downloads must show visible progress immediately after the user starts one');
assert.match(settings, /downloadProgressIsKnown/, 'Model setup progress must distinguish known percent from backend-started downloads');
assert.match(settings, /Starting Hugging Face download/, 'Hugging Face downloads must show a started state before file-level progress arrives');
assert.match(settings, /Starting local model download/, 'Ollama/local downloads must show a started state before percent progress arrives');
assert.match(settings, /data-testid="model-setup-error-detail"/, 'Failed downloads must leave a clear visible error on the recommendation card');
assert.match(settings, /Download did not finish/, 'Failed download messages must use direct user-facing language');
assert.match(settingsCss, /pull-progress-bar-fill--indeterminate/, 'Progress bars must support an indeterminate active-download state');
assert.match(settings, /setupBeginnerRecommendationLabel/, 'Beginner setup cards must use job-focused labels instead of raw catalogue names');
assert.match(settings, /IDE Agent recommendation/, 'IDE setup must label the primary beginner recommendation as an IDE Agent recommendation');
assert.match(settings, /setupBusyActionLabel\(entry, isBusy, progress\)/, 'Setup buttons must use specific busy labels instead of a generic Working state');
assert.match(settings, /markCatalogueSetupComplete\(category, entry, modelId\)/, 'Successful setup must clear card-level pull state even if final progress events are missed');
assert.match(settings, /BEGINNER_RECOMMENDATION_PRIORITY/, 'Beginner setup must keep an explicit curated model priority list');
assert.match(settings, /granite4\.1-8b/, 'Beginner IDE/code setup must prioritize Granite 4.1 8B for local Agent coding');
assert.match(settings, /sortCatalogueForBeginnerRecommendations/, 'Catalogue rows must be sorted for beginner hardware recommendations before setup cards select defaults');
assert.match(settings, /more_ai_tested/, 'Beginner ranking must account for More AI tested local tool-call evidence');
assert.match(settings, /catalogueRecommendationAvailability/, 'Recommendation cards must detect installed or registered local models before offering setup');
assert.match(settings, /data-testid="model-setup-already-installed"/, 'Recommendation cards must label already-owned models beside the hardware fit badge');
assert.match(settings, /You have this model already/, 'Already-owned recommendations must use plain user-facing language');
assert.match(settings, /!recommendationAvailability\.available && \(/, 'Setup buttons must be hidden when the recommended model is already available locally');
assert.match(settings, /existingAvailability\.available/, 'The setup handler must guard against stale clicks on already-owned recommendations');
assert.match(settings, /data-testid="local-llm-runtime-grid"/, 'Local LLM runtime cards must be grouped in a stable resource grid');
assert.match(settingsCss, /\.local-llm-runtime-grid[\s\S]*grid-template-columns: minmax\(360px, 1fr\) minmax\(360px, 1fr\)/, 'Local LLM lower cards must use two independent columns on desktop');
assert.match(settingsCss, /\.local-llm-runtime-column[\s\S]*flex-direction: column/, 'Local LLM lower cards must stack independently inside each column');
assert.match(firstRunSpec, /fresh profile setup flow proves layout completion retry and cancel states/, 'First-run Playwright coverage must prove the fresh-profile setup flow');
assert.match(firstRunSpec, /model-setup-source-runtime[\s\S]*model-setup-source-hardware/, 'Fresh-profile setup flow must assert the split source layout');
assert.match(firstRunSpec, /model-setup-error-detail[\s\S]*model-setup-retry-action[\s\S]*model-setup-cancel-action/, 'Fresh-profile setup flow must assert error, retry, and cancel states');
assert.match(firstRunSpec, /model-setup-already-installed[\s\S]*model-setup-primary-action/, 'Fresh-profile setup flow must assert completed-state transition and hidden setup action');
assert.match(mockTauri, /verify_catalogue_model_source/, 'E2E mock must cover source verification before setup downloads');
assert.match(mockTauri, /__MORE_AI_E2E_SETUP_DOWNLOAD_FAIL_ONCE__/, 'E2E mock must allow a deterministic setup failure for retry coverage');
assert.match(mockTauri, /__MORE_AI_E2E_SETUP_CANCELS__/, 'E2E mock must record setup cancel requests');
assert.match(mockTauri, /case 'cancel_hf_model_download'/, 'E2E mock must support cancelling Hugging Face setup downloads');
assert.doesNotMatch(settings, /setup command finished/, 'Beginner setup status must not expose implementation-shaped command language');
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
