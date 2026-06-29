import { expect, test, type Locator, type Page } from '@playwright/test';
import { setupApp } from './helpers';

const SAFE_IDE_MODEL_IDS = [
  'deepseek-v4-pro-openrouter-free',
  'deepseek-v4-flash-openrouter-free',
  'qwen-code-free-openrouter',
  'qwen3-function-pro-ollama-missing',
];

const VIEWPORTS = [
  { label: '1366x768', width: 1366, height: 768 },
  { label: '1600x900', width: 1600, height: 900 },
  { label: '1920x1080', width: 1920, height: 1080 },
  { label: '2560x1080-ultrawide', width: 2560, height: 1080 },
];

async function setupIdeLayoutAudit(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.addInitScript((safeIds) => {
    (window as any).__MORE_AI_E2E_IDE_AUDIT__ = true;
    (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    (window as any).__MORE_AI_E2E_SAFE_MODEL_IDS__ = safeIds;
    localStorage.setItem('ide_mode', 'manual');
    localStorage.setItem('ide_agent_submode', 'agent');
    localStorage.setItem('ide_first_run_complete', 'true');
    localStorage.setItem('ide_first_agent_complete', 'true');
    localStorage.setItem('ide_workspace_path', 'G:\\More AI by Trier OS');
    localStorage.setItem('ide_tool_inspector_open', 'true');
    localStorage.setItem('ide_workspace_health_open', 'true');
    localStorage.setItem('ide_model_band_collapsed', 'false');
    localStorage.setItem('ide_center_view', 'agent');
    localStorage.setItem('ide_local_model_ids', JSON.stringify([]));
    localStorage.setItem('ide_online_model_ids', JSON.stringify(['deepseek-v4-flash-openrouter-free']));
  }, SAFE_IDE_MODEL_IDS);
  await setupApp(page, { waitForWorkspace: false, initialTab: 'ide', appShellTimeoutMs: 120000 });
  await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 120000 });
  await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 120000 });
  await page.locator('.ide-center-view-tab', { hasText: 'Agent' }).click();
  await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
}

async function expectLocatorInsideViewport(page: Page, locator: Locator, label: string) {
  await expect(locator).toBeVisible({ timeout: 10000 });
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box, `${label} should have a bounding box`).not.toBeNull();
  expect(viewport, 'viewport should be available').not.toBeNull();
  expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(0);
  expect(box!.y, `${label} top edge`).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(viewport!.width + 1);
  expect(box!.y + box!.height, `${label} bottom edge`).toBeLessThanOrEqual(viewport!.height + 1);
}

async function expectBoxInsideViewport(page: Page, selector: string) {
  await expectLocatorInsideViewport(page, page.locator(selector).first(), selector);
}

test.describe('IDE world-class layout audit', () => {
  for (const viewport of VIEWPORTS) {
    test(`IDE stays usable at ${viewport.label}`, async ({ page }, testInfo) => {
      await setupIdeLayoutAudit(page, viewport);

      await expect(page.locator('body')).not.toContainText(/Critical UI Fault|ReferenceError|ERR_CONNECTION_REFUSED/i);
      await expect(page.locator('.ide-agent-console')).toContainText('Run Agent');
      await page.locator('.ide-center-view-tab', { hasText: 'Tools' }).click();
      await expect(page.locator('.ide-world-panel-stack')).toContainText('Agent Tools');
      await expect(page.locator('.ide-world-panel-stack')).toContainText('Workspace Health');
      await expect(page.locator('.ide-command-palette-overlay')).toHaveCount(0);

      for (const selector of [
        '[data-testid="ide-workspace"]',
        '.ide-model-band-shell',
        '.ide-world-panel',
        '.ide-main-content',
        '.ide-prompt-panel',
      ]) {
        await expectBoxInsideViewport(page, selector);
      }

      await page.screenshot({
        path: testInfo.outputPath(`ide-world-class-${viewport.label}.png`),
        fullPage: false,
        animations: 'disabled',
        caret: 'hide',
      });
    });
  }

  test('local model picker stays on-screen and treats failed probes as advisory', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.addInitScript((safeIds) => {
      (window as any).__MORE_AI_E2E_LOCAL_STRESS_MODELS__ = true;
      (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
      (window as any).__MORE_AI_E2E_SAFE_MODEL_IDS__ = safeIds;
      localStorage.setItem('ide_mode', 'manual');
      localStorage.setItem('ide_agent_submode', 'agent');
      localStorage.setItem('ide_first_run_complete', 'true');
      localStorage.setItem('ide_first_agent_complete', 'true');
      localStorage.setItem('ide_workspace_path', 'G:\\More AI by Trier OS');
      localStorage.setItem('ide_model_band_collapsed', 'false');
      localStorage.setItem('ide_center_view', 'agent');
      localStorage.setItem('ide_local_model_ids', JSON.stringify([]));
      localStorage.setItem('ide_online_model_ids', JSON.stringify([]));
    }, SAFE_IDE_MODEL_IDS);
    await setupApp(page, {
      waitForWorkspace: false,
      initialTab: 'ide',
      appShellTimeoutMs: 120000,
      ideLocalModelIds: [],
      ideOnlineModelIds: [],
      ideAgentSubMode: 'agent',
    });

    await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 120000 });
    await page.getByRole('button', { name: /^Local$/ }).click();

    const panel = page.locator('.ide-model-bar-popover--fixed.ide-model-bar-popover--online').last();
    await expect(panel).toContainText('Qwen3 4B Function Calling Pro');
    await expectLocatorInsideViewport(page, panel, 'local model picker');
    await expectLocatorInsideViewport(page, panel.locator('.ide-online-popover-header'), 'local model picker header');
    await expectLocatorInsideViewport(page, panel.locator('.ide-model-bar-popover-footer'), 'local model picker footer');

    const failedProbeRow = panel.locator('.ide-online-row', { hasText: 'Qwen3 4B Function Calling Pro' }).first();
    await failedProbeRow.click();
    await expect(panel.locator('.ide-model-bar-popover-footer')).toContainText('1 local model active', { timeout: 5000 });
    await expect(failedProbeRow).toContainText(/Ollama returned HTTP 404/i, { timeout: 5000 });
    await expectLocatorInsideViewport(page, failedProbeRow, 'failed local probe row');

    await panel.locator('.model-select-panel-close').click();
    await expect(page.locator('.local-conflict-banner')).toContainText(/optional background IDE generation probe/i, { timeout: 5000 });
    await expect(page.locator('.ide-model-band-summary')).toContainText(/Qwen3 4B Function Calling Pro|1 selected/i);

    await page.locator('label.ide-agent-perm-label', { hasText: 'Write files' }).locator('input').check();
    await page.getByPlaceholder('Ask the agent to work on this project...').fill('[ide-local-missing-tag-trial] try the selected local model anyway');
    await page.locator('.ide-agent-console .ide-btn-primary', { hasText: /Run Agent/i }).click();

    await expect(page.getByTestId('ide-agent-tool-readiness-warning')).toContainText(/More AI will try this selected local model/i, { timeout: 5000 });
    await expect.poll(async () => {
      const log = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
      return [...log].reverse().find((entry: any) => entry.cmd === 'execute_agent_loop') ?? null;
    }, { timeout: 5000 }).not.toBeNull();
    const agentCall = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) => entry.cmd === 'execute_agent_loop');
    });
    expect(agentCall.args.input.model_id).toBe('qwen3-function-pro-ollama-missing');
    expect(agentCall.args.input.allow_write).toBe(true);

    await page.screenshot({
      path: testInfo.outputPath('ide-local-model-picker-stress.png'),
      fullPage: false,
      animations: 'disabled',
      caret: 'hide',
    });
  });
});
