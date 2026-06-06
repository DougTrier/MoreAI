#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const distAssets = path.join(root, 'dist', 'assets');
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const port = Number(process.env.MORE_AI_PERF_PORT ?? 4173);
const cpuRate = Number(process.env.MORE_AI_PERF_CPU_RATE ?? 4);
const iterations = Number(process.env.MORE_AI_PERF_ITERATIONS ?? 3);
const url = `http://127.0.0.1:${port}/`;
const readySelector = process.env.MORE_AI_PERF_READY_SELECTOR ?? '.app-header';

function buildTauriMockScript() {
  const mockPath = path.join(root, 'e2e', 'mock-tauri.ts');
  const source = fs.readFileSync(mockPath, 'utf8')
    .replace('export function mockTauriIPC()', 'function mockTauriIPC()');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.None,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;

  return `
${transpiled}
mockTauriIPC();
(() => {
  const baseInvoke = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    switch (cmd) {
      case 'get_live_token_stats':
        return { tokens_in: 0, tokens_out: 0, cost_usd: 0, session_count: 0 };
      case 'get_work_ledger_summary':
        return {
          total_runs: 0,
          success_count: 0,
          fail_count: 0,
          local_runs: 0,
          cloud_runs: 0,
          total_tokens_in: 0,
          total_tokens_out: 0,
          total_cost_usd: 0,
          api_cost_usd: 0,
          local_equiv_cost_usd: 0,
          roi_estimate_usd: 0,
          estimated_hours_saved: 0,
          total_cost_usd_all_time: 0,
        };
      case 'dugbee_get_talk_to_list':
        return [];
      case 'dugbee_brain_get_state':
        return { active_brain_id: null, active_brain_label: null, session_active: false, auto_escalate: false, threshold: 0.65 };
      case 'get_due_gauntlet_schedules':
      case 'get_ledger_run_history':
      case 'get_savings_vector_breakdown':
        return [];
      default:
        return baseInvoke(cmd, args);
    }
  };
})();`;
}

function bytesToMb(bytes) {
  return Number((bytes / 1024 / 1024).toFixed(3));
}

function summarizeBundle() {
  const assets = fs.existsSync(distAssets)
    ? fs.readdirSync(distAssets).map(name => {
        const filePath = path.join(distAssets, name);
        const stat = fs.statSync(filePath);
        return { name, bytes: stat.size, mb: bytesToMb(stat.size) };
      }).sort((a, b) => b.bytes - a.bytes)
    : [];

  const jsAssets = assets.filter(asset => asset.name.endsWith('.js'));
  const cssAssets = assets.filter(asset => asset.name.endsWith('.css'));
  const workerAssets = assets.filter(asset => /\.worker-.*\.js$/.test(asset.name));
  const mainJs = jsAssets.find(asset => /^index-.*\.js$/.test(asset.name)) ?? null;
  const mainCss = cssAssets.find(asset => /^index-.*\.css$/.test(asset.name)) ?? null;

  return {
    mainJs,
    mainCss,
    jsAssetCount: jsAssets.length,
    cssAssetCount: cssAssets.length,
    totalJsMb: bytesToMb(jsAssets.reduce((sum, asset) => sum + asset.bytes, 0)),
    totalCssMb: bytesToMb(cssAssets.reduce((sum, asset) => sum + asset.bytes, 0)),
    workerAssets: workerAssets.map(asset => ({ name: asset.name, mb: asset.mb })),
    largestAssets: assets.slice(0, 20),
  };
}

function waitForServer(child) {
  return new Promise((resolve, reject) => {
    const logs = [];
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`vite preview did not become ready within 30s on ${url}\n${logs.join('')}`));
    }, 30_000);

    const poll = setInterval(async () => {
      try {
        const res = await fetch(url);
        if (res.ok) {
          settled = true;
          clearInterval(poll);
          clearTimeout(timeout);
          resolve();
        }
      } catch {
        // Keep polling until Vite is ready or the timeout/exit path fires.
      }
    }, 250);

    const onData = data => {
      logs.push(String(data));
      if (!settled && logs.join('').includes(`http://127.0.0.1:${port}`)) {
        settled = true;
        clearInterval(poll);
        clearTimeout(timeout);
        resolve();
      }
    };

    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', code => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timeout);
      reject(new Error(`vite preview exited early with code ${code}\n${logs.join('')}`));
    });
  });
}

async function measureStartup() {
  if (!fs.existsSync(viteBin)) {
    throw new Error(`Cannot find Vite binary at ${viteBin}`);
  }

  const preview = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  try {
    await waitForServer(preview);

    const browser = await chromium.launch({ headless: true });
    const samples = [];
    const tauriMockScript = buildTauriMockScript();
    try {
      for (let i = 0; i < iterations; i += 1) {
        const context = await browser.newContext();
        const page = await context.newPage();
        const browserLogs = [];
        page.on('console', msg => browserLogs.push(`console:${msg.type()}: ${msg.text()}`));
        page.on('pageerror', error => browserLogs.push(`pageerror: ${error.message}`));
        const cdp = await context.newCDPSession(page);
        await cdp.send('Performance.enable');
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });

        await page.addInitScript({ content: tauriMockScript });
        await page.addInitScript(() => {
          localStorage.setItem('more_ai_role', 'everything');
          localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
          localStorage.setItem('ide_first_run_complete', 'true');
          localStorage.setItem('ide_first_agent_complete', 'true');
          localStorage.setItem('app_active_tab', 'chat');
          localStorage.removeItem('app_mounted_tabs');
        });

        const started = Date.now();
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        try {
          await page.waitForSelector(readySelector, { timeout: 30_000 });
        } catch (error) {
          const bodyText = await page.locator('body').innerText({ timeout: 1000 }).catch(() => '');
          throw new Error(`${error.message}\nBody: ${bodyText.slice(0, 500)}\nBrowser logs:\n${browserLogs.join('\n')}`);
        }
        await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
        const readyMs = Date.now() - started;
        const chatVisible = await page.locator('[data-testid="chat-workspace"]').isVisible().catch(() => false);

        const nav = await page.evaluate(() => {
          const entry = performance.getEntriesByType('navigation')[0];
          if (!entry) return null;
          return {
            domContentLoadedMs: entry.domContentLoadedEventEnd - entry.startTime,
            loadEventMs: entry.loadEventEnd - entry.startTime,
            responseEndMs: entry.responseEnd - entry.startTime,
          };
        });
        const perf = await cdp.send('Performance.getMetrics');
        const metric = name => perf.metrics.find(item => item.name === name)?.value ?? null;
        samples.push({
          readyMs,
          domContentLoadedMs: nav?.domContentLoadedMs ?? null,
          loadEventMs: nav?.loadEventMs ?? null,
          responseEndMs: nav?.responseEndMs ?? null,
          jsHeapUsedMb: bytesToMb(metric('JSHeapUsedSize') ?? 0),
          jsHeapTotalMb: bytesToMb(metric('JSHeapTotalSize') ?? 0),
          nodes: metric('Nodes'),
          chatVisible,
        });

        await context.close();
      }
    } finally {
      await browser.close();
    }

    return samples;
  } finally {
    preview.kill();
  }
}

function average(samples, key) {
  const values = samples.map(sample => sample[key]).filter(value => typeof value === 'number');
  if (!values.length) return null;
  return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2));
}

(async () => {
  const bundle = summarizeBundle();
  const startupSamples = await measureStartup();
  const startupAverage = {
    readyMs: average(startupSamples, 'readyMs'),
    domContentLoadedMs: average(startupSamples, 'domContentLoadedMs'),
    loadEventMs: average(startupSamples, 'loadEventMs'),
    responseEndMs: average(startupSamples, 'responseEndMs'),
    jsHeapUsedMb: average(startupSamples, 'jsHeapUsedMb'),
    jsHeapTotalMb: average(startupSamples, 'jsHeapTotalMb'),
    nodes: average(startupSamples, 'nodes'),
  };

  console.log(JSON.stringify({
    generatedAt: new Date().toISOString(),
    profile: {
      url,
      iterations,
      cpuThrottleRate: cpuRate,
      note: 'Chromium production preview using a Tauri IPC mock and forced chat landing tab.',
      readySelector,
    },
    bundle,
    startupSamples,
    startupAverage,
  }, null, 2));
})().catch(error => {
  console.error(error);
  process.exit(1);
});
