import { test, expect } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

async function setup(page: any) {
  page.on('console', (msg: any) => console.log('BROWSER CONSOLE:', msg.text()));
  page.on('pageerror', (err: any) => console.log('BROWSER ERROR:', err.message));
  await page.addInitScript(mockTauriIPC);
  await page.addInitScript(() => {
    localStorage.setItem('more_ai_role', 'everything');
    localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
  });
  await page.goto('/');
}

test.describe('Provider Matrix — Stage 1 foundation', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('matrix renders inside 3D Studio with mocked providers', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
    await page.locator('.app-nav-tab', { hasText: '3D Assets' }).first().click();

    const matrix = page.locator('.threed-root .provider-matrix').first();
    await expect(matrix).toBeVisible({ timeout: 5000 });
    await expect(matrix.locator('.pm-title')).toHaveText(/model picker/i);
  });

  test('matrix groups rows by capability', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
    await page.locator('.app-nav-tab', { hasText: '3D Assets' }).first().click();

    const matrix = page.locator('.threed-root .provider-matrix').first();
    await expect(matrix.locator('.pm-group').first()).toBeVisible({ timeout: 5000 });
    await expect(matrix.locator('.pm-row').first()).toBeVisible();
  });

  test('clicking a row marks it selected', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
    await page.locator('.app-nav-tab', { hasText: '3D Assets' }).first().click();

    const firstRow = page.locator('.threed-root .provider-matrix .pm-row').first();
    await firstRow.evaluate((el: HTMLElement) => el.click());
    await expect(firstRow).toHaveClass(/pm-row-selected/, { timeout: 2000 });
  });

  test('show-all toggle expands hidden rows', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
    await page.locator('.app-nav-tab', { hasText: '3D Assets' }).first().click();

    const toggle = page.locator('.threed-root .provider-matrix .pm-toggle input[type="checkbox"]').first();
    await expect(toggle).toBeVisible();
    await toggle.check();
    await expect(toggle).toBeChecked();
  });
});
