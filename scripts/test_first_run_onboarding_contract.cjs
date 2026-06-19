#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));

const app = read('src', 'App.tsx');
const appCss = read('src', 'App.css');
const settings = read('src', 'components', 'SettingsWorkspace.tsx');
const packageJson = readJson('package.json');
const beeTemplates = readJson('src-tauri', 'resources', 'bee_templates.json');
const bitnetRegistry = readJson('src-tauri', 'resources', 'model_registry.json');

assert.equal(
  packageJson.scripts['test:first-run-onboarding'],
  'node scripts/test_first_run_onboarding_contract.cjs',
  'package.json must expose test:first-run-onboarding',
);

for (const phase of [
  'native_bridge',
  'webview_ready',
  'react_first_paint',
  'db_ready',
  'runtime_inventory',
  'first_run_bootstrap',
  'first_interactive',
]) {
  assert.match(app, new RegExp(phase), `startup timing must track ${phase}`);
}

assert.match(app, /createInitialStartupPhases/, 'App must initialize a first-paint progress shell before backend scans');
assert.match(app, /data-testid="first-run-progress-shell"/, 'App must render a first-run progress shell');
assert.match(app, /data-testid="startup-timing-phase"/, 'App must render per-phase startup timing rows');
assert.match(app, /window\.requestAnimationFrame\(\(\) => \{[\s\S]*window\.setTimeout\(\(\) => \{/m, 'first-run bootstrap must be deferred until after first paint');
assert.match(app, /markStartupPhase\('runtime_inventory', 'running'/, 'runtime inventory phase must show progress before bootstrap command resolves');
assert.match(app, /markStartupPhase\('first_run_bootstrap', 'done'/, 'first-run bootstrap completion must be recorded');
assert.match(app, /markStartupPhase\('first_interactive', 'done'/, 'first interactive shell timing must be recorded');
assert.match(app, /reportFrontendStartupReady/, 'App must report frontend startup readiness');
assert.match(app, /shell_tts_ready/, 'frontend startup readiness must not wait for slow first-run inventory');
assert.match(app, /mark_frontend_startup_ready/, 'App must write a native frontend startup readiness marker');
assert.match(app, /data-testid="dugbee-strip"|querySelector\('\[data-testid="dugbee-strip"\]'\)/, 'startup readiness must include DugBee strip mount evidence');
assert.match(app, /data-testid="talk-to-selector"|querySelector\('\[data-testid="talk-to-selector"\]'\)/, 'startup readiness must include Talk To selector mount evidence');
assert.match(app, /report\.ttsStatus !== 'ready'/, 'startup readiness must not pass while DugBee TTS is fallback or unknown');
assert.match(appCss, /\.first-run-progress-shell/, 'first-run progress shell styles missing');
assert.match(appCss, /@media \(max-width: 900px\)/, 'startup shell must fit smaller windows');

assert.match(settings, /type StarterPackMode = 'full' \| 'cpu_first'/, 'Starter Pack must have explicit full and CPU-first modes');
assert.match(settings, /data-testid="first-run-setup-wizard"/, 'Settings must render first-run setup wizard');
for (const testId of [
  'first-run-use-existing-models',
  'first-run-install-cpu-starter',
  'first-run-install-full-starter',
  'first-run-use-hosted-api',
  'first-run-skip-starter',
]) {
  assert.match(settings, new RegExp(`data-testid="${testId}"`), `wizard missing ${testId}`);
}

assert.match(settings, /bestDedicatedGpuMb < 2048/, 'no/low dedicated GPU machines must prefer CPU-first setup');
assert.match(settings, /recommendedStarterMode: StarterPackMode = cpuFirstStarterRecommended \? 'cpu_first' : 'full'/, 'recommended mode must derive from hardware');
assert.match(settings, /No dedicated GPU was detected/, 'CPU-first recommendation must be plain-language');
assert.match(settings, /Ollama remains optional/, 'CPU-first path must keep Ollama optional');
assert.match(settings, /Large downloads start only after you choose one of the install buttons/, 'large download consent must be explicit');
assert.match(settings, /More AI remains usable for non-model work/, 'skip must leave a usable/deferred state');
assert.match(settings, /Hosted\/API setup selected/, 'hosted/API choice must remain available when local setup is deferred');
assert.match(settings, /downloadLlamaCppStarter/, 'CPU-safe llama.cpp/BitNet starter path missing');
assert.match(settings, /downloadOllamaStarter/, 'full Starter Pack Ollama path missing');
assert.ok(
  settings.indexOf("if (mode === 'cpu_first')") < settings.indexOf("await downloadOllamaStarter();"),
  'CPU-first branch must be checked before the full Ollama path',
);
assert.match(settings, /download_bitnet_gguf/, 'CPU-safe starter must use the real BitNet GGUF downloader');
assert.match(settings, /pull_ollama_model/, 'full local starter must use the real Ollama pull command');

const generalBitnetCandidates = bitnetRegistry.intents.general.bitnet_candidates;
assert.ok(generalBitnetCandidates.length > 0, 'general BitNet starter candidates missing');
for (const tag of generalBitnetCandidates) {
  const entry = bitnetRegistry.bitnet_models.find(model => model.tag === tag);
  assert.ok(entry, `general BitNet candidate not found in registry: ${tag}`);
  assert.match(`${entry.label} ${entry.description}`, /Instruct|instruction-tuned/i, `general starter must be instruction-tuned, not a base/research model: ${entry.label}`);
  assert.notEqual(entry.category, 'research', `general starter must not use research category: ${entry.label}`);
}

const starterTemplate = beeTemplates.find(entry => entry.id === 'setup_starter_pack');
assert.ok(starterTemplate, 'DugBee must have a first-run Starter Pack explanation template');
assert.match(starterTemplate.response, /CPU-only systems should start with the llama\.cpp \/ BitNet instruct starter/, 'DugBee must explain the CPU-first recommendation plainly');
assert.match(starterTemplate.response, /full Starter Pack adds Ollama/, 'DugBee must explain Ollama as an added local route');
assert.match(starterTemplate.response, /hosted\/API route/, 'DugBee must explain hosted/API fallback');

for (const id of ['setup_download_model', 'setup_ollama', 'setup_first_model', 'setup_configure']) {
  const template = beeTemplates.find(entry => entry.id === id);
  assert.ok(template, `DugBee template missing: ${id}`);
  assert.match(template.response, /Settings > Local LLM|Model Setup Center|managed external runtime/, `${id} must point users to the current setup flow`);
}

console.log('PASS: first-run onboarding contract covers startup progress, deferred bootstrap, setup wizard choices, CPU-first BitNet guidance, explicit consent, and DugBee explanation.');
