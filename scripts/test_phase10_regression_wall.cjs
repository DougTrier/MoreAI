#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));

const packageJson = readJson('package.json');
const playwrightConfig = read('playwright.config.ts');
const selectorMatrix = read('scripts', 'test_model_selectability_matrix.cjs');
const modelManagement = read('scripts', 'test_model_management_contract.cjs');
const releasePackaging = read('scripts', 'test_release_packaging_contract.cjs');
const setupCenter = read('scripts', 'test_model_setup_center_contract.cjs');
const localInventory = read('scripts', 'test_local_model_inventory_contract.cjs');
const firstRun = read('scripts', 'test_first_run_onboarding_contract.cjs');
const settings = read('src', 'components', 'SettingsWorkspace.tsx');

const requiredScripts = [
  'test:model-selectability',
  'test:model-management',
  'test:local-model-inventory',
  'test:model-setup-center',
  'test:release-packaging',
  'test:first-run-onboarding',
  'test:clean-machine-acceptance',
  'audit:manual',
  'audit:i18n',
  'audit:jsx-i18n',
  'e2e:model-selection',
  'e2e:first-run-onboarding',
];

for (const script of requiredScripts) {
  assert.ok(packageJson.scripts[script], `package.json must expose ${script}`);
}

assert.match(playwrightConfig, /MORE_AI_E2E_NO_MONEY/, 'Playwright must set the no-money profile by default');
assert.match(playwrightConfig, /MORE_AI_DISABLE_PAID_PROVIDER_EXECUTION/, 'Playwright must block paid provider execution by default');
assert.match(selectorMatrix, /audio-only/, 'selector matrix must cover audio-only model assets');
assert.match(selectorMatrix, /video-only/, 'selector matrix must cover video-only model assets');
assert.match(selectorMatrix, /dugbee-tts-reserved/, 'selector matrix must cover DugBee/TTS reserved model assets');
assert.match(modelManagement, /hiddenNonChatLocalCount/, 'model management contract must guard non-chat models hidden from Chat');
assert.match(modelManagement, /SAFE_NO_MONEY_MODEL_IDS/, 'model selection E2E must use the no-money allow-list');
assert.match(localInventory, /partial/i, 'local inventory contract must guard partial/unsupported local assets');
assert.match(setupCenter, /cancel_ollama_pull/, 'setup center contract must guard cancellable Ollama setup');
assert.match(setupCenter, /cancel_bitnet_gguf_download/, 'setup center contract must guard cancellable BitNet setup');
assert.match(settings, /does not expose a safe pause\/cancel control yet/, 'setup center must not simulate pause/resume support');
assert.match(firstRun, /first-run-progress-shell/, 'first-run contract must guard the early visible startup shell');
assert.match(releasePackaging, /release-artifacts/, 'release packaging contract must guard installer artifact manifests');
assert.match(releasePackaging, /__MORE_AI_E2E_/, 'release packaging contract must guard test-only globals from production source');

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const env = {
  ...process.env,
  MORE_AI_E2E_NO_MONEY: '1',
  MORE_AI_DISABLE_PAID_PROVIDER_EXECUTION: '1',
  VITE_MORE_AI_E2E_NO_MONEY: '1',
};

for (const script of requiredScripts) {
  console.log(`\n[phase10] npm run ${script}`);
  const result = spawnSync(npm, ['run', script], {
    cwd: root,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    if (result.error) {
      console.error(`[phase10] Failed to launch npm for ${script}:`, result.error);
    }
    console.error(`[phase10] ${script} failed with status ${result.status} and signal ${result.signal ?? 'none'}.`);
    process.exit(result.status ?? 1);
  }
}

console.log('\nPASS: Phase 10 regression wall passed under the no-money profile.');
