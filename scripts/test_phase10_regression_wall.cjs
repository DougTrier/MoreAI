#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, execSync, spawn, spawnSync } = require('node:child_process');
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
const playwrightCli = path.join(root, 'node_modules', '@playwright', 'test', 'cli.js');
const phase10PlaywrightConfig = path.join(root, 'playwright.phase10.config.ts');
const env = {
  ...process.env,
  MORE_AI_E2E_NO_MONEY: '1',
  MORE_AI_DISABLE_PAID_PROVIDER_EXECUTION: '1',
  VITE_MORE_AI_E2E_NO_MONEY: '1',
};

function clearPort(port) {
  try {
    if (process.platform === 'win32') {
      const out = execSync('netstat -ano', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
      const pids = new Set();
      for (const line of out.split('\n')) {
        const match = line.match(new RegExp(`:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`));
        if (match && match[1] !== '0') pids.add(match[1]);
      }
      for (const pid of pids) {
        execFileSync('taskkill', ['/F', '/PID', pid], { stdio: 'ignore', windowsHide: true });
        console.log(`[phase10] Cleared port ${port} (PID ${pid})`);
      }
      return;
    }
    const pid = execSync(`lsof -ti :${port} 2>/dev/null`, { encoding: 'utf8' }).trim();
    if (pid) {
      execFileSync('kill', ['-9', pid], { stdio: 'ignore' });
      console.log(`[phase10] Cleared port ${port} (PID ${pid})`);
    }
  } catch (_) {}
}

function runChild(command, args, timeoutMs) {
  return new Promise(resolve => {
    const child = spawn(command, args, {
      cwd: root,
      env,
      stdio: 'inherit',
      shell: false,
      windowsHide: true,
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      resolve({ status: null, signal: 'SIGTERM', error: new Error('ETIMEDOUT') });
    }, timeoutMs);
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: null, signal: null, error });
    });
    child.on('exit', (status, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, signal, error: null });
    });
  });
}

async function runPlaywrightScript(packageCommand) {
  clearPort(1420);
  const { createServer } = await import('vite');
  const server = await createServer({
    root,
    clearScreen: false,
    logLevel: 'warn',
    server: {
      host: '127.0.0.1',
      port: 1420,
      strictPort: true,
    },
  });
  await server.listen();
  try {
    const playwrightArgs = packageCommand.split(/\s+/).slice(1);
    return await runChild(
      process.execPath,
      [playwrightCli, ...playwrightArgs, '--config', phase10PlaywrightConfig],
      15 * 60 * 1000,
    );
  } finally {
    await server.close();
    clearPort(1420);
  }
}

async function main() {
  for (const script of requiredScripts) {
    console.log(`\n[phase10] npm run ${script}`);
    const packageCommand = packageJson.scripts[script];
    const isPlaywrightScript = packageCommand.startsWith('playwright test');
    const command = npm;
    const args = ['run', script];
    let result;
    if (isPlaywrightScript) {
      result = await runPlaywrightScript(packageCommand);
    } else {
      result = spawnSync(command, args, {
        cwd: root,
        env,
        stdio: 'inherit',
        shell: process.platform === 'win32',
        timeout: 15 * 60 * 1000,
      });
    }
    if (result.status !== 0) {
      if (result.error) {
        console.error(`[phase10] Failed to launch npm for ${script}:`, result.error);
      }
      console.error(`[phase10] ${script} failed with status ${result.status} and signal ${result.signal ?? 'none'}.`);
      process.exit(result.status ?? 1);
    }
  }

  console.log('\nPASS: Phase 10 regression wall passed under the no-money profile.');
}

main().catch(error => {
  console.error('[phase10] Unexpected failure:', error);
  process.exit(1);
});
