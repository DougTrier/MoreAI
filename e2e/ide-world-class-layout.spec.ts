import { expect, test, type Page } from '@playwright/test';
import { setupApp } from './helpers';

const SAFE_IDE_MODEL_IDS = [
  'deepseek-v4-pro-openrouter-free',
  'deepseek-v4-flash-openrouter-free',
  'qwen-code-free-openrouter',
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

async function expectBoxInsideViewport(page: Page, selector: string) {
  const locator = page.locator(selector).first();
  await expect(locator).toBeVisible({ timeout: 10000 });
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box, `${selector} should have a bounding box`).not.toBeNull();
  expect(viewport, 'viewport should be available').not.toBeNull();
  expect(box!.x, `${selector} left edge`).toBeGreaterThanOrEqual(0);
  expect(box!.y, `${selector} top edge`).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `${selector} right edge`).toBeLessThanOrEqual(viewport!.width + 1);
  expect(box!.y + box!.height, `${selector} bottom edge`).toBeLessThanOrEqual(viewport!.height + 1);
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
});
