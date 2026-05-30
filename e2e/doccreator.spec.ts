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

async function goToDocCreator(page: any) {
  await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
  await page.locator('.app-nav-tab', { hasText: 'Doc Creator' }).first().click();
}

test.describe('Doc Creator', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('Doc Creator tab renders without crashing', async ({ page }) => {
    await goToDocCreator(page);
    // Should render some container — look for common element
    await expect(page.locator('body')).not.toContainText('Cannot read properties');
    await expect(page.locator('body')).not.toContainText('Unexpected error');
  });

  test('Doc Creator shows profile selection or creation UI', async ({ page }) => {
    await goToDocCreator(page);
    // The workspace shows profile list or PIN unlock or profile create button
    const hasProfile = await page.locator('text=Create Profile').or(
      page.locator('text=Select Profile')
    ).or(page.locator('text=Unlock Profile')).count();
    expect(hasProfile).toBeGreaterThan(0);
  });

  test('Doc Creator PIN lockout after 3 failed attempts', async ({ page }) => {
    await goToDocCreator(page);
    // This test requires a profile to be present — if none, skip gracefully
    const pinInput = page.locator('input[type="password"], input[placeholder*="PIN"], input[placeholder*="pin"]');
    const hasPinInput = await pinInput.count();
    if (hasPinInput === 0) {
      test.skip(); // No profile exists in test env — test is for regression guard only
      return;
    }
    // Attempt 3 wrong PINs
    for (let i = 0; i < 3; i++) {
      await pinInput.fill('0000');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(200);
    }
    // After 3 failures, should show lockout message
    await expect(page.locator('body')).toContainText(/locked/i);
  });
});
