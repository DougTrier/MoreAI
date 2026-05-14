// e2e/provider-matrix-game.spec.ts — Provider Matrix in Game Studio (Lane B)
// Canonical UI: <ProviderMatrix> renders capability-grouped tables with .pm-row entries.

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

async function gotoGameStudio(page: any) {
  await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
  await page.locator('.app-nav-tab', { hasText: 'Game Studio' }).first().click();
  await expect(page.getByTestId('game-workspace')).toBeVisible({ timeout: 10000 });
}

test.describe.skip('Provider Matrix — Game Studio (Lane B)', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('matrix renders inside Game Studio', async ({ page }) => {
    await gotoGameStudio(page);
    const matrix = page.locator('[data-testid="game-workspace"] .provider-matrix').first();
    await expect(matrix).toBeVisible({ timeout: 5000 });
    await expect(matrix.locator('.pm-title')).toHaveText(/model picker/i);
  });

  test('rows render under capability headings', async ({ page }) => {
    await gotoGameStudio(page);
    const matrix = page.locator('[data-testid="game-workspace"] .provider-matrix').first();
    await expect(matrix.locator('.pm-row').first()).toBeVisible({ timeout: 5000 });
  });

  test('clicking a row shows the routing chip with clear button', async ({ page }) => {
    await gotoGameStudio(page);
    const matrix = page.locator('[data-testid="game-workspace"] .provider-matrix').first();
    const firstRow = matrix.locator('.pm-row').first();
    await firstRow.evaluate((el: HTMLElement) => el.click());
    await expect(page.getByTestId('gm-selected-hint')).toBeVisible({ timeout: 2000 });
    const clearBtn = page.getByTestId('gm-clear-provider');
    await expect(clearBtn).toBeVisible();
    await clearBtn.click();
    await expect(page.getByTestId('gm-selected-hint')).not.toBeVisible();
  });
});
