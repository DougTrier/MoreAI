import { test, expect } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

async function setup(page: any) {
  await page.addInitScript(mockTauriIPC);
  await page.addInitScript(() => {
    localStorage.setItem('more_ai_role', 'everything');
    localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
  });
  await page.goto('/');
}

async function goToTab(page: any, catLabel: string, tabLabel: string) {
  await page.locator('.app-cat-pill', { hasText: catLabel }).first().click();
  await page.locator('.app-nav-tab', { hasText: tabLabel }).first().click();
}

test.describe('Automated UI Regression Expansion', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('IDE tab renders workspace and context pills', async ({ page }) => {
    await goToTab(page, 'Build', 'Write Code');
    await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('.ide-editor')).toBeVisible();
    await expect(page.locator('.ide-prompt-panel')).toBeVisible();
  });

  test('Metrics tab renders and shows resource advisor', async ({ page }) => {
    await goToTab(page, 'Platform', 'Usage');
    await expect(page.getByTestId('metrics-workspace')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('resource-advisor-panel')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('P2P / Bridge Usage Audit')).toBeVisible({ timeout: 5000 });
  });

  test('Settings tab renders governance state', async ({ page }) => {
    await goToTab(page, 'Platform', 'Settings');
    await expect(page.getByTestId('settings-workspace')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('.settings-nav-item.active')).toContainText('Governance', { timeout: 5000 });
  });

  test('AI tab renders and bridge models exist', async ({ page }) => {
    await goToTab(page, 'Platform', 'Connect AI');
    await expect(page.getByTestId('model-registry')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('.registry-header')).toBeVisible();
    await expect(page.getByRole('button', { name: /generate bridge invite/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /import bridge invite/i })).toBeVisible();

    // Open import modal
    await page.getByRole('button', { name: /import bridge invite/i }).click();
    await expect(page.getByTestId('import-invite-modal')).toBeVisible({ timeout: 3000 });
    await expect(page.getByText('Token Safety Note:')).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('Chat tab renders execution boundaries', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Chat' }).first().click();
    await expect(page.getByTestId('chat-workspace')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('.chat-model-bar')).toBeVisible();
  });

  test('P2P UI Hardening (Phase 8B½) rules', async ({ page }) => {
    await goToTab(page, 'Platform', 'Connect AI');
    await expect(page.getByTestId('model-registry')).toBeVisible({ timeout: 5000 });

    // 1. Generate Invite UI
    await page.getByRole('button', { name: /generate bridge invite/i }).click();
    await page.getByPlaceholder("E.g., Alice's Access").fill('Test Friend');
    await page.getByRole('button', { name: /generate invite/i }).click();
    await expect(page.getByText('Expires in 24h')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: /rotate/i })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // 2. Import Invite UI - malformed rejection
    await page.getByRole('button', { name: /import bridge invite/i }).click();
    await page.getByPlaceholder('bridge://import?endpoint=...').fill('http://bad-scheme');
    await page.getByRole('button', { name: /import connect/i }).click();
    await expect(page.locator('.error-message')).toContainText('Invalid URI scheme', { timeout: 5000 });
    await page.keyboard.press('Escape').catch(() => {});
  });
});
