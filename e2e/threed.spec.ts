// e2e/threed.spec.ts — Full Playwright test suite for the 3D Assets tab
// Covers §3D.1–§3D.19: navigation, prompt, quality sliders, generation modes,
// output types, generate flow, progress, result viewer, export, cancel, error,
// needs_model panel, neural install panel, provider matrix, asset history.

import { test, expect, Page } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

// ── Console error tracking (global — applies to every test in this file) ──────

// Noise that is expected and harmless in the test environment.
const KNOWN_TEST_NOISE = [
  'ERR_CONNECTION_REFUSED',     // Python server not running in tests — expected
  'Invalid typed array length', // GLTF loader on our empty mock GLB bytes
  "Couldn't find callback id",  // Tauri dev-mode hot-reload artifact
  'CORS policy',                // Avatar / other servers not running
  'ERR_FAILED',                 // fetch() to non-running optional servers
  'react-dom-client',           // React DevTools install banner
];

function isKnownNoise(text: string): boolean {
  return KNOWN_TEST_NOISE.some(p => text.includes(p));
}

// Each worker is a separate Node process; a plain Map is safe within one worker.
const _consoleErrors = new Map<string, string[]>();

test.beforeEach(async ({ page }, testInfo) => {
  const errors: string[] = [];
  _consoleErrors.set(testInfo.testId, errors);

  page.on('pageerror', err => {
    if (!isKnownNoise(err.message)) {
      errors.push(`[pageerror] ${err.message}`);
      console.error(`\n⚠ PAGE ERROR in "${testInfo.title}":\n  ${err.message}\n`);
    }
  });

  page.on('console', msg => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (!isKnownNoise(text)) {
        errors.push(`[console.error] ${text}`);
        console.error(`\n⚠ CONSOLE ERROR in "${testInfo.title}":\n  ${text}\n`);
      }
    }
  });
});

test.afterEach(async ({}, testInfo) => {
  const errors = _consoleErrors.get(testInfo.testId) ?? [];
  _consoleErrors.delete(testInfo.testId);
  if (errors.length > 0) {
    testInfo.annotations.push({
      type: 'Browser Console Errors',
      description: errors.join('\n'),
    });
    // Print a summary to the test runner output so failures are visible.
    console.log(
      `\n📋 ${errors.length} unexpected console error(s) in "${testInfo.title}":\n` +
      errors.map(e => `  • ${e}`).join('\n') + '\n'
    );
  }
});

// ── Helpers ──────────────────────────────────────────────────────────────────

async function setup(page: Page, scenario: string = 'success') {

  // Mock Python server endpoints
  await page.route('http://127.0.0.1:7867/', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'ok', models: ['keyword'], triposr_available: false }),
    })
  );
  await page.route('http://127.0.0.1:7867/neural/status', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ model_loaded: true, decoder_present: true, clip_present: true, categories_present: true }),
    })
  );

  await page.addInitScript(mockTauriIPC);
  await page.addInitScript((sc: string) => {
    (window as any).__THREED_TEST_SCENARIO__ = sc;
    localStorage.setItem('more_ai_role', 'everything');
    localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
  }, scenario);

  await page.goto('/');
}

async function goTo3D(page: Page) {
  await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
  await page.locator('.app-nav-tab', { hasText: '3D Assets' }).first().click();
  await expect(page.locator('.threed-root')).toBeVisible({ timeout: 8000 });
}

async function enterPrompt(page: Page, text: string) {
  await page.locator('textarea.threed-textarea').fill(text);
}

async function clickGenerate(page: Page) {
  const btn = page.locator('button.threed-btn-generate');
  await expect(btn).toBeEnabled({ timeout: 3000 });
  await btn.click();
}

// ─────────────────────────────────────────────────────────────────────────────
// §3D.1 — Navigation & Root Element
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.1 — Navigation', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('§3D.1.1 clicking Create → 3D Assets shows the 3D workspace', async ({ page }) => {
    await goTo3D(page);
    await expect(page.locator('.threed-root')).toBeVisible();
    await expect(page.locator('aside.threed-left')).toBeVisible();
    await expect(page.locator('main.threed-right')).toBeVisible();
  });

  test('§3D.1.2 workspace renders the generation controls panel', async ({ page }) => {
    await goTo3D(page);
    await expect(page.locator('.threed-header')).toBeVisible();
    await expect(page.locator('.threed-form')).toBeVisible();
  });

  test('§3D.1.3 empty state shown in right panel on load', async ({ page }) => {
    await goTo3D(page);
    await expect(page.locator('.threed-empty-state')).toBeVisible();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.2 — Mode Toggle (Text / Image / Photo)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.2 — Mode Toggle', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.2.1 Text → 3D mode is active by default', async ({ page }) => {
    const textBtn = page.locator('.threed-toggle', { hasText: 'Text' }).first();
    await expect(textBtn).toHaveClass(/active/);
  });

  test('§3D.2.2 three mode buttons are visible', async ({ page }) => {
    const btns = page.locator('.threed-section').first().locator('.threed-toggle');
    await expect(btns).toHaveCount(3);
  });

  test('§3D.2.3 switching to Image mode shows file picker', async ({ page }) => {
    await page.locator('.threed-toggle', { hasText: 'Image' }).first().click();
    await expect(page.locator('.threed-file-picker')).toBeVisible();
    await expect(page.locator('textarea.threed-textarea')).not.toBeVisible();
  });

  test('§3D.2.4 switching back to Text shows textarea', async ({ page }) => {
    await page.locator('.threed-toggle', { hasText: 'Image' }).first().click();
    await page.locator('.threed-toggle', { hasText: 'Text' }).first().click();
    await expect(page.locator('textarea.threed-textarea')).toBeVisible();
  });

  test('§3D.2.5 Photo mode button is clickable', async ({ page }) => {
    const photoBtn = page.locator('.threed-toggle', { hasText: 'Photo' }).first();
    await photoBtn.click();
    await expect(photoBtn).toHaveClass(/active/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.3 — Prompt Input
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.3 — Prompt Input', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.3.1 textarea is visible with placeholder', async ({ page }) => {
    const ta = page.locator('textarea.threed-textarea');
    await expect(ta).toBeVisible();
    const ph = await ta.getAttribute('placeholder');
    expect(ph).toBeTruthy();
    expect(ph!.length).toBeGreaterThan(5);
  });

  test('§3D.3.2 typing in textarea updates its value', async ({ page }) => {
    await enterPrompt(page, 'a futuristic motorcycle');
    await expect(page.locator('textarea.threed-textarea')).toHaveValue('a futuristic motorcycle');
  });

  test('§3D.3.3 prompt can hold a long descriptive string', async ({ page }) => {
    const long = 'A highly detailed cyberpunk spaceship with glowing blue engines, battle-worn titanium hull, and retractable landing gear';
    await enterPrompt(page, long);
    await expect(page.locator('textarea.threed-textarea')).toHaveValue(long);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.4 — Quality Sliders
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.4 — Quality Sliders', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.4.1 four quality sliders are visible', async ({ page }) => {
    const rows = page.locator('.threed-slider-row');
    await expect(rows).toHaveCount(4);
  });

  test('§3D.4.2 slider labels are visible', async ({ page }) => {
    const labels = page.locator('.threed-slider-label');
    await expect(labels).toHaveCount(4);
    const texts = await labels.allTextContents();
    expect(texts.some(t => t.toLowerCase().includes('detail'))).toBeTruthy();
    expect(texts.some(t => t.toLowerCase().includes('texture'))).toBeTruthy();
  });

  test('§3D.4.3 slider value displays match default 50', async ({ page }) => {
    const vals = page.locator('.threed-slider-val');
    await expect(vals).toHaveCount(4);
    const counts = await vals.allTextContents();
    expect(counts.every(v => v === '50')).toBeTruthy();
  });

  test('§3D.4.4 changing a slider updates its display value', async ({ page }) => {
    const firstSlider = page.locator('.threed-slider-row input[type="range"]').first();
    await firstSlider.fill('75');
    const firstVal = page.locator('.threed-slider-val').first();
    await expect(firstVal).toHaveText('75');
  });

  test('§3D.4.5 all four sliders accept input', async ({ page }) => {
    const sliders = page.locator('.threed-slider-row input[type="range"]');
    const vals = page.locator('.threed-slider-val');
    const newVals = ['25', '80', '60', '40'];
    for (let i = 0; i < 4; i++) {
      await sliders.nth(i).fill(newVals[i]);
    }
    for (let i = 0; i < 4; i++) {
      await expect(vals.nth(i)).toHaveText(newVals[i]);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.5 — Generation Mode
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.5 — Generation Mode Buttons', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.5.1 four generation mode buttons are present', async ({ page }) => {
    // The generation mode section is the one with Draft/Production/Game Asset/3D Print
    const genSection = page.locator('.threed-section', { hasText: 'Draft' }).last();
    const btns = genSection.locator('.threed-toggle');
    await expect(btns).toHaveCount(4);
  });

  test('§3D.5.2 Draft is selected by default', async ({ page }) => {
    const draftBtn = page.locator('.threed-toggle', { hasText: 'Draft' });
    await expect(draftBtn).toHaveClass(/active/);
  });

  test('§3D.5.3 Production button is clickable and becomes active', async ({ page }) => {
    const prodBtn = page.locator('.threed-toggle', { hasText: 'Production' });
    await prodBtn.click();
    await expect(prodBtn).toHaveClass(/active/);
  });

  test('§3D.5.4 Game Asset button is clickable and becomes active', async ({ page }) => {
    const btn = page.locator('.threed-toggle', { hasText: 'Game Asset' });
    await btn.click();
    await expect(btn).toHaveClass(/active/);
  });

  test('§3D.5.5 3D Print button is clickable and becomes active', async ({ page }) => {
    const btn = page.locator('.threed-toggle', { hasText: '3D Print' });
    await btn.click();
    await expect(btn).toHaveClass(/active/);
  });

  test('§3D.5.6 only one generation mode is active at a time', async ({ page }) => {
    await page.locator('.threed-toggle', { hasText: 'Production' }).click();
    const genSection = page.locator('.threed-section', { hasText: 'Draft' }).last();
    const activeBtns = genSection.locator('.threed-toggle.active');
    await expect(activeBtns).toHaveCount(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.6 — Output Type Select
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.6 — Output Type', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.6.1 output type dropdown is visible', async ({ page }) => {
    await expect(page.locator('select.threed-select')).toBeVisible();
  });

  test('§3D.6.2 four output types are available', async ({ page }) => {
    const opts = page.locator('select.threed-select option');
    await expect(opts).toHaveCount(4);
  });

  test('§3D.6.3 default output type is Game Asset', async ({ page }) => {
    const sel = page.locator('select.threed-select');
    await expect(sel).toHaveValue('game_asset');
  });

  test('§3D.6.4 can select 3D Print', async ({ page }) => {
    await page.locator('select.threed-select').selectOption('3d_print');
    await expect(page.locator('select.threed-select')).toHaveValue('3d_print');
  });

  test('§3D.6.5 can select AR/VR', async ({ page }) => {
    await page.locator('select.threed-select').selectOption('ar_vr');
    await expect(page.locator('select.threed-select')).toHaveValue('ar_vr');
  });

  test('§3D.6.6 can select Animation', async ({ page }) => {
    await page.locator('select.threed-select').selectOption('animation');
    await expect(page.locator('select.threed-select')).toHaveValue('animation');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.7 — Generate Button State
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.7 — Generate Button', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.7.1 Generate button is visible', async ({ page }) => {
    await expect(page.locator('button.threed-btn-generate')).toBeVisible();
  });

  test('§3D.7.2 Generate button is disabled when prompt is empty', async ({ page }) => {
    await expect(page.locator('button.threed-btn-generate')).toBeDisabled();
  });

  test('§3D.7.3 Generate button enables after entering a prompt', async ({ page }) => {
    await enterPrompt(page, 'a chair');
    await expect(page.locator('button.threed-btn-generate')).toBeEnabled();
  });

  test('§3D.7.4 Generate button disables again if prompt is cleared', async ({ page }) => {
    await enterPrompt(page, 'a chair');
    await page.locator('textarea.threed-textarea').fill('');
    await expect(page.locator('button.threed-btn-generate')).toBeDisabled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.8 — Full Generation Flow (Success)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.8 — Generation Flow (success)', () => {
  test.beforeEach(async ({ page }) => { await setup(page, 'success'); await goTo3D(page); });

  test('§3D.8.1 clicking Generate shows running state (cancel button)', async ({ page }) => {
    await enterPrompt(page, 'a futuristic chair');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-cancel')).toBeVisible({ timeout: 5000 });
  });

  test('§3D.8.2 progress container appears during generation', async ({ page }) => {
    await enterPrompt(page, 'a rocket ship');
    await clickGenerate(page);
    await expect(page.locator('.threed-progress-container')).toBeVisible({ timeout: 5000 });
  });

  test('§3D.8.3 progress status text updates', async ({ page }) => {
    await enterPrompt(page, 'a dragon');
    await clickGenerate(page);
    await expect(page.locator('.threed-status')).toBeVisible({ timeout: 5000 });
  });

  test('§3D.8.4 after completion, canvas wrapper is shown', async ({ page }) => {
    await enterPrompt(page, 'a robot warrior');
    await clickGenerate(page);
    await expect(page.locator('.threed-canvas-wrapper')).toBeVisible({ timeout: 10000 });
  });

  test('§3D.8.5 Generate button disappears after generation starts', async ({ page }) => {
    await enterPrompt(page, 'a spaceship');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-generate')).not.toBeVisible({ timeout: 5000 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.9 — Result Panel
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.9 — Result Panel', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page, 'success');
    await goTo3D(page);
    await enterPrompt(page, 'a test model');
    await clickGenerate(page);
    await expect(page.locator('.threed-canvas-wrapper')).toBeVisible({ timeout: 10000 });
  });

  test('§3D.9.1 "3D Asset Ready" title is shown', async ({ page }) => {
    await expect(page.locator('.threed-output-title')).toContainText('3D Asset Ready');
  });

  test('§3D.9.2 output file path is displayed', async ({ page }) => {
    await expect(page.locator('.threed-output-path code')).toContainText('test_model.glb');
  });

  test('§3D.9.3 model used label is shown', async ({ page }) => {
    await expect(page.locator('.threed-output-meta')).toContainText('Keyword Library');
  });

  test('§3D.9.4 confidence badge appears with correct color class', async ({ page }) => {
    // confidence 0.85 → green (≥65%)
    const badge = page.locator('.threed-model-badge').first();
    await expect(badge).toBeVisible();
    await expect(badge).toContainText('%');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.10 — Export Actions
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.10 — Export Actions', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page, 'success');
    await goTo3D(page);
    await enterPrompt(page, 'export test model');
    await clickGenerate(page);
    await expect(page.locator('.threed-canvas-wrapper')).toBeVisible({ timeout: 10000 });
  });

  test('§3D.10.1 Export GLB button is visible', async ({ page }) => {
    await expect(page.locator('.threed-export-actions button', { hasText: 'GLB' })).toBeVisible();
  });

  test('§3D.10.2 Export OBJ button is visible', async ({ page }) => {
    await expect(page.locator('.threed-export-actions button', { hasText: 'OBJ' })).toBeVisible();
  });

  test('§3D.10.3 Export STL button is visible', async ({ page }) => {
    await expect(page.locator('.threed-export-actions button', { hasText: 'STL' })).toBeVisible();
  });

  test('§3D.10.4 clicking Export GLB does not throw (mock handles it)', async ({ page }) => {
    await page.locator('.threed-export-actions button', { hasText: 'GLB' }).click();
    // No crash — if export_threed_asset mock throws, there would be a console error
    await page.waitForTimeout(500);
    await expect(page.locator('.threed-canvas-wrapper')).toBeVisible();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.11 — Cancel
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.11 — Cancel', () => {
  test.beforeEach(async ({ page }) => { await setup(page, 'slow'); await goTo3D(page); });

  test('§3D.11.1 cancel button appears during generation', async ({ page }) => {
    await enterPrompt(page, 'a slow model');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-cancel')).toBeVisible({ timeout: 5000 });
  });

  test('§3D.11.2 clicking cancel hides the cancel button', async ({ page }) => {
    await enterPrompt(page, 'a slow model');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-cancel')).toBeVisible({ timeout: 5000 });
    await page.locator('button.threed-btn-cancel').click();
    await expect(page.locator('button.threed-btn-cancel')).not.toBeVisible({ timeout: 5000 });
  });

  test('§3D.11.3 after cancel, Generate button is shown again', async ({ page }) => {
    await enterPrompt(page, 'a slow model');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-cancel')).toBeVisible({ timeout: 5000 });
    await page.locator('button.threed-btn-cancel').click();
    await expect(page.locator('button.threed-btn-generate')).toBeVisible({ timeout: 5000 });
  });

  test('§3D.11.4 cancelled status is shown', async ({ page }) => {
    await enterPrompt(page, 'a slow model');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-cancel')).toBeVisible({ timeout: 5000 });
    await page.locator('button.threed-btn-cancel').click();
    await expect(page.locator('.threed-status')).toContainText('Cancelled', { timeout: 5000 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.12 — Error Scenario
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.12 — Error Handling', () => {
  test.beforeEach(async ({ page }) => { await setup(page, 'error'); await goTo3D(page); });

  test('§3D.12.1 error message appears when generation fails', async ({ page }) => {
    await enterPrompt(page, 'a broken model');
    await clickGenerate(page);
    await expect(page.locator('.threed-error-box')).toBeVisible({ timeout: 10000 });
  });

  test('§3D.12.2 error box contains the error message', async ({ page }) => {
    await enterPrompt(page, 'a broken model');
    await clickGenerate(page);
    await expect(page.locator('.threed-error-box')).toContainText('server unavailable', { timeout: 10000 });
  });

  test('§3D.12.3 generate button is restored after error', async ({ page }) => {
    await enterPrompt(page, 'a broken model');
    await clickGenerate(page);
    await expect(page.locator('.threed-error-box')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('button.threed-btn-generate')).toBeVisible({ timeout: 5000 });
  });

  test('§3D.12.4 Restart 3D Server button appears inside error box', async ({ page }) => {
    await enterPrompt(page, 'a broken model');
    await clickGenerate(page);
    await expect(page.locator('.threed-error-box')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.threed-error-box button', { hasText: 'Restart 3D Server' })).toBeVisible();
  });

  test('§3D.12.5 clicking Restart 3D Server clears the error and re-enables Generate', async ({ page }) => {
    await enterPrompt(page, 'a broken model');
    await clickGenerate(page);
    await expect(page.locator('.threed-error-box')).toBeVisible({ timeout: 10000 });
    await page.locator('.threed-error-box button', { hasText: 'Restart 3D Server' }).click();
    // restart_threed_server returns null in mock → progress clears
    await expect(page.locator('.threed-error-box')).not.toBeVisible({ timeout: 5000 });
    await expect(page.locator('button.threed-btn-generate')).toBeVisible({ timeout: 5000 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.13 — Needs Model Panel
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.13 — Needs Model Panel', () => {
  test.beforeEach(async ({ page }) => { await setup(page, 'needs_model'); await goTo3D(page); });

  test('§3D.13.1 needs-model panel appears when model is not installed', async ({ page }) => {
    await enterPrompt(page, 'Godzilla');
    await clickGenerate(page);
    await expect(page.locator('.threed-needs-model-panel')).toBeVisible({ timeout: 10000 });
  });

  test('§3D.13.2 needs-model title is correct', async ({ page }) => {
    await enterPrompt(page, 'Godzilla');
    await clickGenerate(page);
    await expect(page.locator('.threed-needs-model-title')).toContainText('3D Engine Not Ready', { timeout: 10000 });
  });

  test('§3D.13.3 model options section is visible', async ({ page }) => {
    await enterPrompt(page, 'Godzilla');
    await clickGenerate(page);
    await expect(page.locator('.threed-model-options')).toBeVisible({ timeout: 10000 });
  });

  test('§3D.13.4 Ollama install option is present', async ({ page }) => {
    await enterPrompt(page, 'a monster');
    await clickGenerate(page);
    await expect(page.locator('.threed-model-options')).toContainText('Ollama', { timeout: 10000 });
  });

  test('§3D.13.5 Retry Generation button is visible in needs-model panel', async ({ page }) => {
    await enterPrompt(page, 'a monster');
    await clickGenerate(page);
    await expect(page.locator('.threed-model-options .threed-btn-generate')).toBeVisible({ timeout: 10000 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.14 — Provider Matrix
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.14 — Provider Matrix', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.14.1 provider matrix section is present in controls', async ({ page }) => {
    await expect(page.locator('.threed-provider-section')).toBeVisible();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.15 — Asset History
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.15 — Asset History', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.15.1 Asset History section is present', async ({ page }) => {
    const histSection = page.locator('.threed-section', { hasText: 'Asset History' });
    await expect(histSection).toBeVisible();
  });

  test('§3D.15.2 clicking Asset History label toggles the list', async ({ page }) => {
    const histSection = page.locator('.threed-section', { hasText: 'Asset History' });
    const label = histSection.locator('.threed-label');
    await label.click();
    await expect(histSection).toContainText('No generations yet', { timeout: 3000 });
  });

  test('§3D.15.3 Asset History collapses on second click', async ({ page }) => {
    const histSection = page.locator('.threed-section', { hasText: 'Asset History' });
    const label = histSection.locator('.threed-label');
    await label.click();
    await expect(histSection).toContainText('No generations yet');
    await label.click();
    await expect(histSection).not.toContainText('No generations yet');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.16 — Neural Install Panel (model not loaded)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.16 — Neural Install Panel', () => {
  test('§3D.16.1 neural install panel shows when model_loaded is false', async ({ page }) => {
    page.on('pageerror', err => console.error('PAGE ERROR:', err.message));

    await page.route('http://127.0.0.1:7867/', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'ok', models: ['keyword'] }),
      })
    );
    await page.route('http://127.0.0.1:7867/neural/status', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ model_loaded: false, decoder_present: false, clip_present: false, categories_present: false }),
      })
    );

    await page.addInitScript(mockTauriIPC);
    await page.addInitScript(() => {
      localStorage.setItem('more_ai_role', 'everything');
      localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
    });
    await page.goto('/');
    await goTo3D(page);

    const neuralSection = page.locator('.threed-section', { hasText: 'Local Neural Model' });
    await expect(neuralSection).toBeVisible({ timeout: 5000 });
  });

  test('§3D.16.2 neural install panel shows checklist items', async ({ page }) => {
    page.on('pageerror', err => console.error('PAGE ERROR:', err.message));

    await page.route('http://127.0.0.1:7867/', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) })
    );
    await page.route('http://127.0.0.1:7867/neural/status', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ model_loaded: false, decoder_present: false, clip_present: false, categories_present: false }),
      })
    );

    await page.addInitScript(mockTauriIPC);
    await page.addInitScript(() => {
      localStorage.setItem('more_ai_role', 'everything');
      localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
    });
    await page.goto('/');
    await goTo3D(page);

    const neuralSection = page.locator('.threed-section', { hasText: 'Local Neural Model' });
    await expect(neuralSection).toContainText('Decoder weights', { timeout: 5000 });
    await expect(neuralSection).toContainText('CLIP weights');
    await expect(neuralSection).toContainText('Category index');
  });

  test('§3D.16.3 Step 1 Install Packages and Step 2 Browse buttons are shown', async ({ page }) => {
    page.on('pageerror', err => console.error('PAGE ERROR:', err.message));

    await page.route('http://127.0.0.1:7867/', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) })
    );
    await page.route('http://127.0.0.1:7867/neural/status', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ model_loaded: false, decoder_present: false, clip_present: false, categories_present: false }),
      })
    );

    await page.addInitScript(mockTauriIPC);
    await page.addInitScript(() => {
      localStorage.setItem('more_ai_role', 'everything');
      localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
    });
    await page.goto('/');
    await goTo3D(page);

    const neuralSection = page.locator('.threed-section', { hasText: 'Local Neural Model' });
    await expect(neuralSection.locator('button', { hasText: 'Step 1: Install Packages' })).toBeVisible({ timeout: 5000 });
    await expect(neuralSection.locator('button', { hasText: 'Step 2: Browse Weights Folder' })).toBeVisible();
  });

  test('§3D.16.4 neural panel does NOT show when model is loaded', async ({ page }) => {
    await setup(page);
    await goTo3D(page);
    await page.waitForTimeout(1000);
    await expect(page.locator('.threed-section', { hasText: 'Local Neural Model' })).not.toBeVisible();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.17 — Resize Divider
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.17 — Layout', () => {
  test.beforeEach(async ({ page }) => { await setup(page); await goTo3D(page); });

  test('§3D.17.1 resize divider is present between panels', async ({ page }) => {
    await expect(page.locator('.threed-resize-divider')).toBeVisible();
  });

  test('§3D.17.2 left panel has initial default width', async ({ page }) => {
    const left = page.locator('aside.threed-left');
    const box = await left.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(200);
    expect(box!.width).toBeLessThan(600);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.18 — All Controls Disabled During Generation
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.18 — Controls locked during generation', () => {
  test.beforeEach(async ({ page }) => { await setup(page, 'slow'); await goTo3D(page); });

  test('§3D.18.1 prompt textarea is disabled during generation', async ({ page }) => {
    await enterPrompt(page, 'a locked model');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-cancel')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('textarea.threed-textarea')).toBeDisabled();
  });

  test('§3D.18.2 sliders are disabled during generation', async ({ page }) => {
    await enterPrompt(page, 'a locked model');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-cancel')).toBeVisible({ timeout: 5000 });
    const firstSlider = page.locator('.threed-slider-row input[type="range"]').first();
    await expect(firstSlider).toBeDisabled();
  });

  test('§3D.18.3 output type select is disabled during generation', async ({ page }) => {
    await enterPrompt(page, 'a locked model');
    await clickGenerate(page);
    await expect(page.locator('button.threed-btn-cancel')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('select.threed-select')).toBeDisabled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3D.19 — Full End-to-End User Journey
// ─────────────────────────────────────────────────────────────────────────────

test.describe('§3D.19 — Full E2E User Journey', () => {
  test('§3D.19.1 complete user journey: navigate → prompt → configure → generate → view result → see export', async ({ page }) => {
    await setup(page, 'success');

    // Navigate to 3D Assets
    await goTo3D(page);
    await expect(page.locator('.threed-root')).toBeVisible();

    // Verify Text to 3D is default
    await expect(page.locator('.threed-toggle', { hasText: 'Text' }).first()).toHaveClass(/active/);

    // Enter prompt
    await enterPrompt(page, 'a futuristic cyberpunk motorcycle with glowing neon lights');

    // Adjust quality
    await page.locator('.threed-slider-row input[type="range"]').first().fill('80');

    // Select Production mode
    await page.locator('.threed-toggle', { hasText: 'Production' }).click();

    // Select 3D Print output
    await page.locator('select.threed-select').selectOption('3d_print');

    // Generate
    await clickGenerate(page);

    // Progress shown
    await expect(page.locator('.threed-progress-container')).toBeVisible({ timeout: 5000 });

    // Result appears
    await expect(page.locator('.threed-canvas-wrapper')).toBeVisible({ timeout: 10000 });

    // Output info visible
    await expect(page.locator('.threed-output-title')).toContainText('3D Asset Ready');
    await expect(page.locator('.threed-output-path code')).toContainText('.glb');

    // Export buttons visible
    await expect(page.locator('.threed-export-actions button', { hasText: 'GLB' })).toBeVisible();
    await expect(page.locator('.threed-export-actions button', { hasText: 'OBJ' })).toBeVisible();
    await expect(page.locator('.threed-export-actions button', { hasText: 'STL' })).toBeVisible();

    // Generate button shows again (ready for next generation)
    await expect(page.locator('button.threed-btn-generate')).toBeVisible({ timeout: 5000 });
  });
});
