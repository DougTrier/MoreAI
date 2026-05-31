import { test, expect } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

async function setup(page: any) {
  page.on('console', (msg: any) => console.log('BROWSER CONSOLE:', msg.text()));
  page.on('pageerror', (err: any) => console.log('BROWSER ERROR:', err.message));
  await page.addInitScript(mockTauriIPC);
  await page.addInitScript(() => {
    localStorage.setItem('more_ai_role', 'everything');
    localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
    localStorage.setItem('ide_first_run_complete', 'true');
    localStorage.setItem('ide_first_agent_complete', 'true');
  });
  await page.goto('/');
}

async function goToTab(page: any, catLabel: string, tabLabel: string) {
  const tab = page.locator('.app-nav-tab', { hasText: tabLabel }).first();
  if (!(await tab.isVisible().catch(() => false))) {
    await page.locator('.app-cat-pill', { hasText: catLabel }).first().click();
  }
  await tab.click();
}

test.describe('App Smoke Tests', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('app launches and shows primary navigation', async ({ page }) => {
    await expect(page.locator('.app-header')).toBeVisible();
    // CAT-14-001: Nav has 7 items: Chat, Build, AI Colosseum, AI Web, Collaborate, Create, Platform
    // (Grow is hidden). Use toBeGreaterThanOrEqual since future tabs may be added.
    const pillCount = await page.locator('.app-cat-pill').count();
    expect(pillCount).toBeGreaterThanOrEqual(7);
  });

  test('can switch between all main tabs', async ({ page }) => {
    // Switch to IDE via Build category
    await goToTab(page, 'Build', 'Write Code');
    await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 5000 });

    // Switch to Metrics via the Platform agents hub
    await goToTab(page, 'Platform', 'Agents LLM/API');
    await page.locator('.agents-hub-card', { hasText: 'Usage & Cost' }).click();
    await expect(page.getByTestId('metrics-workspace')).toBeVisible({ timeout: 10000 });

    // Switch to Settings via Platform category
    await goToTab(page, 'Platform', 'Settings');
    await expect(page.getByTestId('settings-workspace')).toBeVisible({ timeout: 5000 });

    // Switch to AI (Connect AI) via the Platform agents hub
    await goToTab(page, 'Platform', 'Agents LLM/API');
    await page.locator('.agents-hub-card', { hasText: 'Connect AI' }).click();
    await expect(page.getByTestId('model-registry')).toBeVisible({ timeout: 5000 });

    // Switch back to Chat
    await page.locator('.app-cat-pill', { hasText: 'Chat' }).first().click();
    await expect(page.getByTestId('chat-workspace')).toBeVisible({ timeout: 5000 });
  });

  test('AI tab renders and can open Add Model form', async ({ page }) => {
    await goToTab(page, 'Platform', 'Agents LLM/API');
    await page.locator('.agents-hub-card', { hasText: 'Connect AI' }).click();
    await page.click('#btn-add-model');
    await expect(page.locator('.modal-card')).toBeVisible({ timeout: 3000 });
    // Close modal
    await page.locator('.modal-backdrop').pressSequentially('');
    await page.keyboard.press('Escape');
  });

  test('Chat tab renders prompt bar and model bar', async ({ page }) => {
    await expect(page.locator('.chat-prompt-bar')).toBeVisible();
    await expect(page.getByTestId('chat-workspace').locator('.chat-model-bar')).toBeVisible();
  });
});
