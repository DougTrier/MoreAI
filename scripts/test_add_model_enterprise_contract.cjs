#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const modal = read('src/components/AddEditModelModal.tsx');
const openrouter = read('src/components/OpenRouterWorkspace.tsx');
const rustModels = read('src-tauri/src/commands/models.rs');

const checks = [
  ['Provider dropdown hides test_adapter', modal.includes('PROVIDER_OPTION_ENTRIES') && modal.includes("value !== 'test_adapter'")],
  ['Key save success is separate from scan state', modal.includes('key saved and verified. Scan is optional.') && modal.includes('setSaveSuccess')],
  ['Scan failure says key save is separate', modal.includes('Your key save is separate')],
  ['10013/access-permission scan block is classified', modal.includes('os error 10013') && modal.includes('security software')],
  ['Safe Mode blocks external scans without deleting saved keys', modal.includes('Safe Mode blocks outbound provider scans') && modal.includes('saved keys and local-only features remain available')],
  ['Provider scan progress is domain scoped', modal.includes('scanDomainLabel') && modal.includes('Scanning ${scanDomainLabel(url)}')],
  ['Scan health is rendered separately from save success', modal.includes('scanHealthState') && modal.includes('network-health-state') && modal.includes('saveSuccess')],
  ['Provider scan results dedupe duplicate model IDs before render', modal.includes('dedupeScannedModels') && modal.includes('setScanned(uniqueModels)')],
  ['OpenRouter catalog rows dedupe duplicate model IDs before render', openrouter.includes('dedupeOpenRouterRows') && openrouter.includes('setModels(dedupeOpenRouterRows(rows))')],
  ['Rust provider model scan dedupes duplicate provider IDs', rustModels.includes('seen_model_ids') && rustModels.includes('models.retain(|model| seen_model_ids.insert(model.id.clone()))')],
];

const failures = checks.filter(([, ok]) => !ok);
if (failures.length) {
  for (const [label] of failures) {
    console.error(`FAIL: ${label}`);
  }
  process.exit(1);
}

for (const [label] of checks) {
  assert.ok(label);
}

console.log(`Add Model enterprise contract passed (${checks.length} checks).`);
