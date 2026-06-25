import { test, expect } from '@playwright/test';
import { goToTab as goToCurrentTab, setupApp } from './helpers';

test.describe.configure({ mode: 'serial' });

async function setup(page: any) {
  page.on('console', (msg: any) => console.log('BROWSER CONSOLE:', msg.text()));
  page.on('pageerror', (err: any) => console.log('BROWSER ERROR:', err.message));
  await setupApp(page, { waitForWorkspace: false });
}

async function goToTab(page: any, catLabel: string, tabLabel: string) {
  await goToCurrentTab(page, catLabel, tabLabel);
}

async function askDugBee(page: any, text: string) {
  const input = page.getByTestId('dugbee-input');
  await input.fill(text);
  await page.getByTestId('dugbee-send').click();
}

test.describe('App Smoke Tests', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => { await setup(page); });

  test('app launches and shows primary navigation', async ({ page }) => {
    await expect(page.locator('.app-header')).toBeVisible();
    // CAT-14-001: Nav has 7 items: Chat, Build, AI Colosseum, AI Web, Collaborate, Create, Platform
    // (Grow is hidden). Use toBeGreaterThanOrEqual since future tabs may be added.
    const pillCount = await page.locator('.app-cat-pill').count();
    expect(pillCount).toBeGreaterThanOrEqual(7);
  });

  test('startup readiness marker includes shell, DugBee, Talk To, and ready TTS', async ({ page }) => {
    await expect(page.getByTestId('dugbee-strip')).toBeVisible();
    await expect(page.getByTestId('talk-to-selector')).toBeVisible();
    await expect(page.locator('.bee-tts-status')).toHaveClass(/bee-tts-status--ready/, { timeout: 10000 });
    await expect(page.getByTestId('talk-to-selector-button')).toHaveClass(/tts-btn--voice-ready/, { timeout: 10000 });
    await expect(page.getByTestId('coe-brain-settings')).toHaveClass(/tts-coe-panel--voice-ready/, { timeout: 10000 });

    const report = await page.waitForFunction(() => (window as any).__moreAiFrontendStartupReadyReport, null, { timeout: 10000 });
    const value = await report.jsonValue() as any;
    expect(value.appShellMounted).toBe(true);
    expect(value.dugbeeMounted).toBe(true);
    expect(value.talkToMounted).toBe(true);
    expect(value.ttsStatus).toBe('ready');
    expect(value.ttsEngineLabel).toBe('Mock Bee TTS');
    expect(value.locationOrigin).toMatch(/localhost:1420|127\.0\.0\.1:1420/);
    expect(value.isDevUrl).toBe(true);
  });

  test('Bee diagnostics wires TTS gate result UI', async ({ page }) => {
    // IPC harness coverage only. Real sidecar/audio acceptance lives in scripts/test_bee_tts_real_sidecar.cjs.
    await page.getByTestId('bee-tts-diagnostics-button').click();
    await page.getByRole('button', { name: /Gate/ }).click();
    await expect(page.getByTestId('bee-tts-live-gate-result')).toContainText(/Live gate passed/i, { timeout: 5000 });
  });

  test('can switch between all main tabs', async ({ page }) => {
    // Switch to IDE via Build category
    await goToTab(page, 'Build', 'Write Code');
    await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 5000 });

    // Switch to Metrics via the Platform agents hub
    await goToTab(page, 'Platform', 'Agents LLM/API');
    await page.locator('.agents-hub-card', { hasText: 'Usage & Cost' }).click();
    await expect(page.getByTestId('metrics-workspace')).toBeVisible({ timeout: 10000 });

    // Switch to Settings via Platform category
    await goToTab(page, 'Platform', 'Settings');
    await expect(page.getByTestId('settings-workspace')).toBeVisible({ timeout: 5000 });

    // Switch to AI (Connect AI) via the Platform agents hub
    await goToTab(page, 'Platform', 'Agents LLM/API');
    await page.locator('.agents-hub-card', { hasText: 'Connect AI' }).click();
    await expect(page.getByTestId('model-registry')).toBeVisible({ timeout: 5000 });

    // Switch back to Chat
    await page.locator('.app-cat-pill', { hasText: 'Chat' }).first().click();
    await expect(page.getByTestId('chat-workspace')).toBeVisible({ timeout: 5000 });
  });

  test('AI tab renders and can open Add Model form', async ({ page }) => {
    await goToTab(page, 'Platform', 'Agents LLM/API');
    await page.locator('.agents-hub-card', { hasText: 'Connect AI' }).click();
    await page.click('#btn-add-model');
    await expect(page.locator('.modal-card')).toBeVisible({ timeout: 3000 });
    // Close modal
    await page.locator('.modal-backdrop').pressSequentially('');
    await page.keyboard.press('Escape');
  });

  test('Chat tab renders prompt bar and model bar', async ({ page }) => {
    await expect(page.locator('.chat-prompt-bar')).toBeVisible();
    await expect(page.getByTestId('chat-workspace').locator('.chat-model-bar')).toBeVisible();
  });

  test('DugBee local basics handle identity, math, timer, alarm, and cancel', async ({ page }) => {
    await askDugBee(page, 'DugBee, what is the name of the application?');
    await expect(page.getByTestId('dugbee-response')).toContainText('More AI by Trier OS', { timeout: 5000 });

    await askDugBee(page, 'What is 10 times 10?');
    await expect(page.getByTestId('dugbee-response')).toContainText('100', { timeout: 5000 });

    await askDugBee(page, 'What time is it?');
    await expect(page.getByTestId('dugbee-response')).toContainText(/local time/i, { timeout: 5000 });

    await askDugBee(page, "What is today's date?");
    await expect(page.getByTestId('dugbee-response')).toContainText(/Today is/i, { timeout: 5000 });

    await askDugBee(page, 'Set a timer for 2 seconds');
    const timerCard = page.getByTestId('dugbee-timer-card');
    await expect(timerCard).toBeVisible({ timeout: 5000 });
    await expect(timerCard.getByRole('button', { name: /Stop timer/i })).toBeVisible({ timeout: 6000 });

    await askDugBee(page, 'Set an alarm in 1 minute');
    await expect(page.getByTestId('dugbee-alarm-card')).toBeVisible({ timeout: 5000 });

    await askDugBee(page, 'Cancel all timers and alarms');
    await expect(page.getByTestId('dugbee-response')).toContainText(/cancelled|canceled/i, { timeout: 5000 });
  });
});

test.describe('DugBee TTS startup recovery', () => {
  test('switches from provisional Web Speech fallback back to local TTS readiness', async ({ page }) => {
    await setupApp(page, { beeTtsReadyAfterMs: 9000, waitForWorkspace: false });

    const ttsStatus = page.locator('.bee-tts-status').first();
    const talkToButton = page.getByTestId('talk-to-selector-button');
    await expect(ttsStatus).toHaveClass(/bee-tts-status--fallback/, { timeout: 11000 });
    await expect(talkToButton).toHaveClass(/tts-btn--voice-fallback/, { timeout: 11000 });
    await expect(ttsStatus).toHaveClass(/bee-tts-status--ready/, { timeout: 18000 });
    await expect(talkToButton).toHaveClass(/tts-btn--voice-ready/, { timeout: 18000 });

    const status = await page.evaluate(() => {
      const globalStatus = (window as any).__moreAiDugBeeTtsStatus;
      return {
        status: globalStatus?.status,
        engineLabel: globalStatus?.engineLabel,
      };
    });
    expect(status.status).toBe('ready');
    expect(status.engineLabel).toBe('Mock Bee TTS');
  });
});
