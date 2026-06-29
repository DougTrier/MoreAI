import { test, expect } from '@playwright/test';
import { goToTab as goToCurrentTab, setupApp } from './helpers';

async function setup(page: any) {
  await setupApp(page);
}

async function goToTab(page: any, catLabel: string, tabLabel: string) {
  await goToCurrentTab(page, catLabel, tabLabel);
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

  test('Chat composer keeps Chat placeholder after visiting Video Editor', async ({ page }) => {
    await goToTab(page, 'Create', 'Video Editor');
    await expect(page.getByRole('heading', { name: 'Session Editor' })).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: /export video/i })).toBeVisible();

    await page.locator('.app-cat-pill', { hasText: 'Chat' }).first().click();
    await expect(page.getByTestId('chat-workspace')).toBeVisible({ timeout: 5000 });
    const composer = page.locator('.chat-prompt-input');
    await expect(composer).toHaveAttribute('placeholder', /Type your message/i);
    await expect(composer).not.toHaveAttribute('placeholder', /video/i);
  });

  test('Header model labels and support affordances remain discoverable', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect(page.getByTestId('coe-command-bar')).toBeVisible();
    await expect(page.getByTestId('coe-context-chip')).toHaveAttribute('title', /Context:/);
    await expect(page.getByTestId('coe-voice-chip')).toHaveAttribute('title', /DugBee Voice/i);
    await expect(page.getByTestId('talk-to-selector-button')).toHaveAttribute('title', /TALK TO:/);

    await page.getByTestId('coe-info-button').click();
    await expect(page.getByTestId('coe-info-modal')).toBeVisible({ timeout: 3000 });
    await page.getByTestId('coe-info-modal').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByTestId('coe-info-modal')).toHaveCount(0);

    await page.locator('#btn-about').click();
    await expect(page.getByRole('dialog', { name: /About More AI/i })).toBeVisible({ timeout: 3000 });
    await expect(page.locator('#about-link-coffee')).toBeVisible();
    await expect(page.locator('#about-link-github-sponsors')).toBeVisible();
  });

  test('Settings Local LLM and Colosseum touched layouts render at 1080p', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });

    await goToTab(page, 'Platform', 'Settings');
    await page.locator('.settings-nav-item', { hasText: 'Local LLM' }).click();
    await expect(page.getByTestId('settings-local-llm')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('model-setup-center')).toBeVisible();
    const localLlmWidth = await page.getByTestId('settings-local-llm').evaluate(el => el.getBoundingClientRect().width);
    expect(localLlmWidth).toBeGreaterThan(900);
    const runtimeGrid = page.getByTestId('local-llm-runtime-grid');
    await expect(runtimeGrid).toBeVisible();
    const runtimeColumnBoxes = await page
      .locator('[data-testid="local-llm-runtime-grid"] > .local-llm-runtime-column')
      .evaluateAll(els => els.map(el => {
        const rect = el.getBoundingClientRect();
        return { y: rect.y, width: rect.width };
      }));
    expect(runtimeColumnBoxes).toHaveLength(2);
    expect(Math.abs(runtimeColumnBoxes[0].y - runtimeColumnBoxes[1].y)).toBeLessThan(4);
    expect(runtimeColumnBoxes[0].width).toBeGreaterThan(300);
    expect(runtimeColumnBoxes[1].width).toBeGreaterThan(300);

    await page.locator('.app-cat-pill', { hasText: 'AI Colosseum' }).first().click();
    await expect(page.getByText('Put your AI agents to the test - see which ones think, adapt, and win under real pressure')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: /CALIBRATION/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /SIMULATION/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /EXECUTION/ })).toBeVisible();
    const firstGame = page.locator('.col-game-card').first();
    await expect(firstGame).toBeVisible();
    const firstGameBox = await firstGame.boundingBox();
    expect(firstGameBox?.y ?? 9999).toBeLessThan(900);
  });

  test('Build Playbooks renders without missing mock command noise', async ({ page }) => {
    await goToTab(page, 'Build', 'Playbooks');
    await expect(page.locator('.pb-yaml-editor')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/mock: unhandled invoke command 'list_playbooks'/i)).toHaveCount(0);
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
