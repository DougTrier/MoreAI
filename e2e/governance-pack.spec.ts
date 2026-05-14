// e2e/governance-pack.spec.ts — Universal Trier OS Governance Pack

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

test.describe('Universal Trier OS Governance Pack', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('panel renders all 8 files in Settings → Governance', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Platform' }).first().click();
    await page.locator('.app-nav-tab', { hasText: 'Settings' }).first().click();
    await page.locator('.settings-nav-item', { hasText: 'Governance' }).first().click();

    const panel = page.getByTestId('gov-panel');
    await expect(panel).toBeVisible({ timeout: 5000 });
    for (const f of ['MoreAI Governance.md','SECURITY.md','STANDARDS.md','DETERMINISM.md','GATES.md','LICENSING.md','PRIVACY.md','INCIDENT.md']) {
      await expect(page.getByTestId(`gov-file-${f}`)).toBeVisible();
    }
  });

  test('trust posture shows high when all verified', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Platform' }).first().click();
    await page.locator('.app-nav-tab', { hasText: 'Settings' }).first().click();
    await page.locator('.settings-nav-item', { hasText: 'Governance' }).first().click();
    const panel = page.getByTestId('gov-panel');
    await expect(panel).toBeVisible({ timeout: 5000 });
    await expect(panel).toContainText(/Trust posture: high/);
  });
});
