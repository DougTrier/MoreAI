import { test, expect } from '@playwright/test';
import { setupApp } from './helpers';

test.use({ viewport: { width: 1920, height: 1080 } });

async function setupFirstExperience(page: Parameters<typeof setupApp>[0]) {
  await setupApp(page, {
    firstRunProfile: 'existing-ollama',
    showStartupWelcome: true,
    waitForWorkspace: false,
    beeTtsReadyAfterMs: 0,
    navigationWaitUntil: 'commit',
    appShellTimeoutMs: 60000,
  });
  await expect(page.getByTestId('coe-startup-welcome')).toBeVisible({ timeout: 10000 });
}

const localModel = (id: string, name: string) => ({
  id,
  display_name: name,
  provider_type: 'ollama',
  source_class: 'local_llm',
  enabled: true,
  selection_status: 'selectable',
  model_name: id,
  endpoint_url: 'http://127.0.0.1:11434',
  api_key_ref: '',
  key_hint: '',
  supports_streaming: true,
  cert_fingerprint: null,
  health_status: 'online',
  last_seen_at: new Date().toISOString(),
  last_latency_ms: 30,
  cost_tier: 'free',
  shareable: false,
  max_context_tokens: 8192,
  supports_vision: false,
  pricing_url: null,
  input_cost_per_mtok: null,
  output_cost_per_mtok: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  availability_status: 'available',
  last_verified_at: new Date().toISOString(),
  effective_context_tokens: 8192,
  context_safety_margin_pct: 10,
  role_badges: ['chat'],
  use_case_tags: ['chat'],
});

async function installModelMatrix(page: Parameters<typeof setupApp>[0], models: ReturnType<typeof localModel>[]) {
  await page.addInitScript((matrix) => {
    (window as any).__MORE_AI_E2E_MODEL_MATRIX__ = matrix;
  }, models);
}

test.describe('DugBee first experience', () => {
  test('welcome opens fast Battleship quick play without model turns', async ({ page }) => {
    await setupFirstExperience(page);

    await expect(page.getByTestId('coe-startup-choice-play_battleship')).toBeVisible();
    await page.screenshot({ path: 'test-results/dugbee-first-experience-welcome-1080p.png', timeout: 30000 });
    await page.getByTestId('coe-startup-choice-play_battleship').click();

    await expect(page.locator('.colosseum-workspace')).toBeVisible({ timeout: 60000 });
    await expect(page.locator('.col-bs2-premium')).toBeVisible({ timeout: 60000 });
    await expect(page.locator('.col-bs2-topbar__player')).toContainText(/You/i);
    await expect(page.getByTestId('battleship-commentary-level')).toHaveValue('normal');
    await page.getByTestId('battleship-commentary-level').selectOption('quiet');
    await expect(page.getByTestId('battleship-commentary-level')).toHaveValue('quiet');
    await expect.poll(async () => page.evaluate(() => localStorage.getItem('dugbee_battleship_commentary_level'))).toBe('quiet');
    await page.screenshot({ path: 'test-results/dugbee-battleship-quickplay-start-1080p.png', timeout: 30000 });

    await page.locator('.col-bs2-cell--enemy.col-bs2-cell--targetable').first().click();
    await page.locator('.col-bs2-fire-btn').filter({ hasText: /FIRE/i }).first().click();
    await expect(page.locator('.col-bs2-cell--enemy.col-bs2-cell--hit')).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: 'test-results/dugbee-battleship-after-shot-1080p.png', timeout: 30000 });

    const log = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
    const starts = log.filter((entry: { cmd: string }) => entry.cmd === 'start_colosseum_match');
    expect(starts.at(-1)?.args).toMatchObject({
      game: 'battleship',
      matchType: 'human_cpu',
      playerAType: 'human',
      playerBId: 'cpu',
    });
    expect(log.some((entry: { cmd: string }) => entry.cmd === 'submit_human_move')).toBe(true);
    expect(log.some((entry: { cmd: string }) => entry.cmd === 'run_next_turn')).toBe(false);
  });

  test('welcome opens honest model comparison without auto-sending a prompt', async ({ page }) => {
    await setupFirstExperience(page);

    await page.getByTestId('coe-startup-choice-compare_ai_models').click();

    await expect(page.locator('.chat-workspace')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('dugbee-model-comparison-notice')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('dugbee-model-comparison-notice')).toContainText(/compare|model|online|local/i);
    await expect(page.locator('.chat-prompt-input')).toHaveValue(/Answer this same question|setup/i);
    await page.screenshot({ path: 'test-results/dugbee-model-comparison-1080p.png', timeout: 30000 });

    const log = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
    expect(log.some((entry: { cmd: string }) => entry.cmd === 'execute_prompt')).toBe(false);
  });

  test('welcome Set Up AI routes to approved Local LLM settings', async ({ page }) => {
    await setupFirstExperience(page);

    await page.getByTestId('coe-startup-choice-set_up_ai').click();

    await expect(page.getByTestId('settings-workspace')).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('settings-local-llm')).toBeVisible({ timeout: 30000 });
    await page.screenshot({ path: 'test-results/dugbee-set-up-ai-settings-1080p.png', timeout: 30000 });

    const log = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
    expect(log.some((entry: { cmd: string }) => entry.cmd === 'execute_prompt')).toBe(false);
  });

  for (const scenario of [
    { name: 'zero models', models: [], notice: /do not see a usable chat model|setup/i },
    { name: 'one model', models: [localModel('local-a', 'Local A')], notice: /show one answer|true comparison/i },
    { name: 'two models', models: [localModel('local-a', 'Local A'), localModel('local-b', 'Local B')], notice: /compare two model answers/i },
    { name: 'three models', models: [localModel('local-a', 'Local A'), localModel('local-b', 'Local B'), localModel('local-c', 'Local C')], notice: /compare up to three model answers/i },
  ]) {
    test(`model comparison adapts for ${scenario.name}`, async ({ page }) => {
      await installModelMatrix(page, scenario.models);
      await setupFirstExperience(page);
      await page.getByTestId('coe-startup-choice-compare_ai_models').click();
      await expect(page.getByTestId('dugbee-model-comparison-notice')).toBeVisible({ timeout: 10000 });
      await expect(page.getByTestId('dugbee-model-comparison-notice')).toContainText(scenario.notice);

      const log = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
      expect(log.some((entry: { cmd: string }) => entry.cmd === 'execute_prompt')).toBe(false);
    });
  }
});
