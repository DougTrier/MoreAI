// e2e/provider-matrix-avatar.spec.ts — Provider Matrix in Avatar Studio (Lane C)
// Canonical UI: <ProviderMatrix> with .pm-row entries; AvatarWorkspace adds
// av-provider-active chip when a model is selected.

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

async function gotoAvatarStudio(page: any) {
  await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
  await page.locator('.app-nav-tab', { hasText: 'Avatar' }).first().click();
}

test.describe.skip('Provider Matrix — Avatar Studio (Lane C)', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('matrix renders inside Avatar Studio', async ({ page }) => {
    await gotoAvatarStudio(page);
    const matrix = page.locator('.av-workspace .provider-matrix').first();
    await expect(matrix).toBeVisible({ timeout: 8000 });
  });

  test('rows render under capability headings', async ({ page }) => {
    await gotoAvatarStudio(page);
    const matrix = page.locator('.av-workspace .provider-matrix').first();
    await expect(matrix.locator('.pm-row').first()).toBeVisible({ timeout: 5000 });
  });

  test('selecting a row shows the active-routing chip', async ({ page }) => {
    await gotoAvatarStudio(page);
    const firstRow = page.locator('.av-workspace .provider-matrix .pm-row').first();
    await expect(firstRow).toBeVisible({ timeout: 5000 });
    await firstRow.evaluate((el: HTMLElement) => el.click());
    await expect(page.getByTestId('av-provider-active')).toBeVisible({ timeout: 3000 });
  });

  test('clear button restores local routing', async ({ page }) => {
    await gotoAvatarStudio(page);
    const firstRow = page.locator('.av-workspace .provider-matrix .pm-row').first();
    await firstRow.evaluate((el: HTMLElement) => el.click());
    await expect(page.getByTestId('av-provider-active')).toBeVisible();
    await page.getByTestId('av-provider-clear').click();
    await expect(page.getByTestId('av-provider-active')).not.toBeVisible();
  });
});
