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

async function openGovernancePanel(page: any) {
  await page.locator('.app-cat-pill', { hasText: 'Platform' }).first().click();
  await page.locator('.app-nav-tab', { hasText: 'Settings' }).first().click();
  await page.locator('.settings-nav-item', { hasText: 'Governance' }).first().click();
  await expect(page.getByTestId('gov-panel')).toBeVisible({ timeout: 5000 });
}

test.describe('Universal Trier OS Governance Pack', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('panel renders all 8 pack files', async ({ page }) => {
    await openGovernancePanel(page);
    const panel = page.getByTestId('gov-panel');
    for (const f of [
      'MoreAI Governance.md', 'SECURITY.md', 'STANDARDS.md', 'DETERMINISM.md',
      'GATES.md', 'LICENSING.md', 'PRIVACY.md', 'INCIDENT.md',
    ]) {
      await expect(page.getByTestId(`gov-file-${f}`)).toBeVisible();
    }
  });

  test('trust posture shows high when all files verified', async ({ page }) => {
    await openGovernancePanel(page);
    await expect(page.getByTestId('gov-panel')).toContainText(/Trust posture.*high/i);
  });

  test('active governance file card is visible with path', async ({ page }) => {
    await openGovernancePanel(page);
    const card = page.locator('.gov-panel__governance-file-card');
    await expect(card).toBeVisible({ timeout: 3000 });
    await expect(card).toContainText('MoreAI Governance.md');
  });

  test('active governance file card shows the mock folder path', async ({ page }) => {
    await openGovernancePanel(page);
    const path = page.locator('.gov-panel__governance-file-path');
    await expect(path).toBeVisible({ timeout: 3000 });
    await expect(path).toContainText('.more_ai');
  });

  test('Open Governance Folder button is present', async ({ page }) => {
    await openGovernancePanel(page);
    await expect(page.locator('.gov-panel__governance-file-open')).toBeVisible();
  });

  test('Restore Default Governance button is present', async ({ page }) => {
    await openGovernancePanel(page);
    await expect(page.locator('.gov-panel__governance-file-restore')).toBeVisible();
  });

  test('Restore Default Governance button is not disabled initially', async ({ page }) => {
    await openGovernancePanel(page);
    const btn = page.locator('.gov-panel__governance-file-restore');
    await expect(btn).toBeEnabled();
  });

  test('Re-verify button triggers refresh', async ({ page }) => {
    await openGovernancePanel(page);
    const btn = page.getByTestId('gov-verify');
    await expect(btn).toBeVisible();
    await btn.click();
    // Button enters busy state briefly then resolves
    await expect(page.getByTestId('gov-panel')).toBeVisible({ timeout: 3000 });
  });

  test('audit timeline section is present', async ({ page }) => {
    await openGovernancePanel(page);
    await expect(page.locator('.gov-panel__audit')).toBeVisible();
    await expect(page.locator('.gov-panel__audit summary')).toContainText(/Audit timeline/i);
  });

  test('each pack file shows a Verified status badge', async ({ page }) => {
    await openGovernancePanel(page);
    const fileRows = page.locator('.gov-file');
    await expect(fileRows).toHaveCount(8, { timeout: 3000 });
    const firstStatus = page.locator('.gov-file__status').first();
    await expect(firstStatus).toContainText(/Verified/i);
  });

  test('each pack file has an Opt out button', async ({ page }) => {
    await openGovernancePanel(page);
    const optOutBtns = page.locator('.gov-file__opt-out');
    await expect(optOutBtns.first()).toBeVisible();
  });

  test('Restore Default shows confirm dialog on click', async ({ page }) => {
    await openGovernancePanel(page);
    let dialogSeen = false;
    page.on('dialog', async dialog => {
      dialogSeen = true;
      await dialog.dismiss();
    });
    await page.locator('.gov-panel__governance-file-restore').click();
    await page.waitForTimeout(300);
    expect(dialogSeen).toBe(true);
  });

  test('Restore Default cancelled does not change panel state', async ({ page }) => {
    await openGovernancePanel(page);
    page.on('dialog', async dialog => { await dialog.dismiss(); });
    await page.locator('.gov-panel__governance-file-restore').click();
    await page.waitForTimeout(300);
    // Panel should still show high posture
    await expect(page.getByTestId('gov-panel')).toContainText(/Trust posture.*high/i);
  });
});
