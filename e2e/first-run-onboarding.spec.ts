import { test, expect, type Page } from '@playwright/test';
import { navigateByEvent, setupApp } from './helpers';

type FirstRunProfile =
  | 'no-model'
  | 'existing-ollama'
  | 'existing-lmstudio-gguf'
  | 'existing-hf-gguf'
  | 'no-gpu'
  | 'offline'
  | 'skipped-starter'
  | 'returning-user';

const SETUP_COMMANDS = new Set([
  'download_bitnet_gguf',
  'download_and_install_ollama',
  'launch_ollama',
  'pull_ollama_model',
  'download_hf_model',
  'import_gguf_file',
  'cancel_hf_model_download',
  'cancel_ollama_pull',
  'cancel_bitnet_gguf_download',
]);

async function setupFirstRun(page: Page, profile: FirstRunProfile) {
  await setupApp(page, {
    firstRunProfile: profile,
    forceOffline: profile === 'offline',
    waitForWorkspace: false,
    expectStartupShellWithinMs: 50000,
  });
  await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 60000 });
}

async function openLocalLlm(page: Page) {
  await navigateByEvent(page, 'settings');
  await expect(page.getByTestId('settings-workspace')).toBeVisible({ timeout: 10000 });
  await page.locator('.settings-nav-item', { hasText: 'Local LLM' }).first().click();
  await expect(page.locator('.settings-nav-item.active')).toContainText('Local LLM', { timeout: 5000 });
  await expect(page.getByTestId('model-setup-center')).toBeVisible({ timeout: 10000 });
}

async function setupCommandsInvoked(page: Page) {
  const log = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
  return log.map((entry: { cmd: string }) => entry.cmd).filter((cmd: string) => SETUP_COMMANDS.has(cmd));
}

async function expectNoSetupCommandInvoked(page: Page) {
  await expect.poll(() => setupCommandsInvoked(page), {
    message: 'first-run setup must not install, import, or download until a user presses an action button',
    timeout: 1000,
  }).toEqual([]);
}

test.describe('first-run onboarding profiles', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(120000);

  test('no local models shows visible startup progress and the setup wizard without auto-downloads', async ({ page }) => {
    await setupFirstRun(page, 'no-model');

    await expect(page.getByTestId('first-run-bootstrap-banner')).toContainText(/No usable local AI model/i, { timeout: 10000 });
    await openLocalLlm(page);
    await expect(page.getByTestId('first-run-setup-wizard')).toBeVisible();
    await expect(page.getByTestId('first-run-recommendation')).toContainText(/CPU-safe|BitNet|llama\.cpp/i);
    await expect(page.getByTestId('first-run-install-cpu-starter')).toBeVisible();
    await expect(page.getByTestId('first-run-install-full-starter')).toBeVisible();
    await expect(page.getByTestId('first-run-use-hosted-api')).toBeVisible();
    await expectNoSetupCommandInvoked(page);
  });

  test('fresh profile setup flow proves layout completion retry and cancel states', async ({ page }) => {
    page.on('dialog', dialog => dialog.accept());
    await setupFirstRun(page, 'no-model');
    await openLocalLlm(page);

    const sourceRuntime = page.getByTestId('model-setup-source-runtime');
    const sourceHardware = page.getByTestId('model-setup-source-hardware');
    const sourceRuntimeBox = await sourceRuntime.boundingBox();
    const sourceHardwareBox = await sourceHardware.boundingBox();
    expect(sourceRuntimeBox, 'runtime setup source card should be visible').not.toBeNull();
    expect(sourceHardwareBox, 'hardware setup source card should be visible').not.toBeNull();
    expect(Math.abs((sourceHardwareBox?.x ?? 0) - (sourceRuntimeBox?.x ?? 0))).toBeGreaterThan(40);

    const recommendation = page.getByTestId('model-setup-recommendation').first();
    await expect(recommendation).toBeVisible();
    await expect(recommendation.getByTestId('model-setup-primary-action')).toBeVisible();

    await page.evaluate(() => {
      (window as any).__MORE_AI_E2E_SETUP_DOWNLOAD_FAIL_ONCE__ = true;
    });
    await recommendation.getByTestId('model-setup-primary-action').click();
    await expect(recommendation.getByTestId('model-setup-error-detail')).toContainText(/E2E forced setup download failure/i, { timeout: 10000 });
    await expect(recommendation.getByTestId('model-setup-retry-action')).toBeVisible();

    await page.evaluate(() => {
      (window as any).__MORE_AI_E2E_SETUP_DOWNLOAD_HOLD_MS__ = 600;
      (window as any).__MORE_AI_E2E_SETUP_CANCELS__ = [];
    });
    await recommendation.getByTestId('model-setup-retry-action').click();
    await expect(recommendation.getByTestId('model-setup-progress')).toBeVisible({ timeout: 5000 });
    await expect(recommendation.getByTestId('model-setup-cancel-action')).toBeVisible({ timeout: 5000 });
    await recommendation.getByTestId('model-setup-cancel-action').click();
    await expect.poll(async () => page.evaluate(() => (window as any).__MORE_AI_E2E_SETUP_CANCELS__ ?? []), {
      message: 'cancel should call the backend cancel route for the active setup download',
      timeout: 5000,
    }).not.toEqual([]);
    const cancels = await page.evaluate(() => (window as any).__MORE_AI_E2E_SETUP_CANCELS__ ?? []);
    expect(cancels.some((cmd: string) => cmd === 'cancel_hf_model_download' || cmd === 'cancel_ollama_pull')).toBe(true);

    await expect(recommendation.getByTestId('model-setup-already-installed')).toContainText(/You have this model already/i, { timeout: 15000 });
    await expect(recommendation.getByTestId('model-setup-already-installed-detail')).toContainText(/already|local/i);
    await expect(recommendation.getByTestId('model-setup-primary-action')).toHaveCount(0);

    const commands = await setupCommandsInvoked(page);
    expect(commands.some((cmd: string) => cmd === 'download_hf_model' || cmd === 'pull_ollama_model')).toBe(true);
    expect(commands.some((cmd: string) => cmd === 'cancel_hf_model_download' || cmd === 'cancel_ollama_pull')).toBe(true);
  });

  test('existing Ollama model skips starter dead ends and leaves Chat usable', async ({ page }) => {
    await setupFirstRun(page, 'existing-ollama');

    await expect(page.getByTestId('first-run-bootstrap-banner')).toContainText(/existing local model|ready for chat/i, { timeout: 10000 });
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect(page.locator('#btn-manual')).toBeVisible();
    await expect(page.getByTestId('starter-pack-card')).toHaveCount(0);

    await openLocalLlm(page);
    await expect(page.getByTestId('model-setup-source-runtime')).toContainText(/ready|missing/i);
    await expectNoSetupCommandInvoked(page);
  });

  test('existing LM Studio GGUF is offered as an importable local file', async ({ page }) => {
    await setupFirstRun(page, 'existing-lmstudio-gguf');
    await openLocalLlm(page);

    await expect(page.getByTestId('model-setup-local-inventory-card')).toBeVisible();
    await expect(page.getByTestId('model-setup-local-asset')).toContainText(/gemma-2-9b-it\.Q4_K_M\.gguf/i);
    await expect(page.getByTestId('model-setup-import-gguf')).toContainText(/Import GGUF/i);
    await expectNoSetupCommandInvoked(page);
  });

  test('existing Hugging Face GGUF is offered as an importable local file', async ({ page }) => {
    await setupFirstRun(page, 'existing-hf-gguf');
    await openLocalLlm(page);

    await expect(page.getByTestId('model-setup-local-inventory-card')).toBeVisible();
    await expect(page.getByTestId('model-setup-local-asset')).toContainText(/BitNet-b1\.58-2B-4T-I2_S\.gguf/i);
    await expect(page.getByTestId('model-setup-import-gguf')).toContainText(/Import GGUF/i);
    await expectNoSetupCommandInvoked(page);
  });

  test('no dedicated GPU recommends CPU-safe BitNet first', async ({ page }) => {
    await setupFirstRun(page, 'no-gpu');
    await openLocalLlm(page);

    await expect(page.getByTestId('model-setup-source-hardware')).toContainText(/CPU-first/i);
    await expect(page.getByTestId('first-run-recommendation')).toContainText(/No dedicated GPU|CPU-safe|Ollama is optional/i);
    await expect(page.getByTestId('first-run-install-cpu-starter')).toHaveClass(/btn-download/);
    await expectNoSetupCommandInvoked(page);
  });

  test('offline first run shows the offline fallback and keeps local import paths available', async ({ page }) => {
    await setupFirstRun(page, 'offline');
    await openLocalLlm(page);

    await expect(page.getByTestId('model-setup-source-network')).toContainText(/offline mode/i);
    await expect(page.getByTestId('model-setup-offline-fallback')).toBeVisible();
    await expect(page.getByTestId('first-run-setup-wizard')).toBeVisible();
    await expectNoSetupCommandInvoked(page);
  });

  test('skipping the Starter Pack leaves a clear deferred but usable state', async ({ page }) => {
    await setupFirstRun(page, 'skipped-starter');
    await openLocalLlm(page);

    await page.getByTestId('first-run-skip-starter').click();
    await expect(page.getByTestId('starter-pack-skipped-note')).toContainText(/Starter Pack skipped|usable/i);
    await expect(page.getByTestId('first-run-setup-wizard')).toHaveCount(0);
    await expect(page.locator('#btn-manual')).toBeVisible();
    await expectNoSetupCommandInvoked(page);
  });

  test('returning user reaches an interactive shell without the Starter Pack wizard', async ({ page }) => {
    await setupFirstRun(page, 'returning-user');

    await expect(page.getByTestId('first-run-bootstrap-banner')).toContainText(/ready for chat|existing local model/i, { timeout: 10000 });
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect(page.locator('#btn-manual')).toBeVisible();
    await expect(page.getByTestId('starter-pack-card')).toHaveCount(0);
    await expectNoSetupCommandInvoked(page);
  });
});
