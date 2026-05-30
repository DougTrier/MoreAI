import { test, expect } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

async function setup(page: any) {
  page.on('console', (msg: any) => console.log('BROWSER:', msg.text()));
  await page.addInitScript(mockTauriIPC);
  await page.addInitScript(() => {
    localStorage.setItem('more_ai_role', 'everything');
    localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
  });
  await page.goto('/');
}

async function goToPictureEditor(page: any) {
  await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
  await page.locator('.app-nav-tab', { hasText: 'Picture Editor' }).first().click();
}

test.describe('Picture Editor', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('Picture Editor tab renders without crashing', async ({ page }) => {
    await goToPictureEditor(page);
    await expect(page.locator('body')).not.toContainText('Cannot read properties');
    await expect(page.locator('body')).not.toContainText('Unexpected error');
  });

  test('Picture Editor shows canvas or import prompt', async ({ page }) => {
    await goToPictureEditor(page);
    // Should have some canvas or toolbar or import button
    const hasUI = await page.locator('canvas').or(
      page.locator('[class*="piceditor"], [class*="canvas"], [class*="toolbar"]')
    ).or(page.locator('text=Import Image').or(page.locator('text=Open Image'))).count();
    expect(hasUI).toBeGreaterThan(0);
  });

  test('Picture Editor drawing tool buttons present', async ({ page }) => {
    await goToPictureEditor(page);
    // The editor has tool buttons — pencil/brush, shapes, text, arrow
    const toolBtns = page.locator('button[title], [class*="tool"]');
    const count = await toolBtns.count();
    // There should be at least a few tool controls
    expect(count).toBeGreaterThan(0);
  });
});
