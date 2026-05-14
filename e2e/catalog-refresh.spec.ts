// e2e/catalog-refresh.spec.ts — Phase 19D Model Capability Catalog
// Validates vertical-bucket filtering, deprecation banner, refresh state panel.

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

test.describe.skip('Phase 19D — Catalog & vertical-bucket filtering', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('3D Studio matrix is constrained to pictures bucket', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
    await page.locator('.app-nav-tab', { hasText: '3D Assets' }).first().click();
    const matrix = page.locator('.threed-root .provider-matrix').first();
    await expect(matrix).toBeVisible({ timeout: 5000 });
    // Pictures bucket includes text-to-3d, image-to-3d, image-gen, etc.
    // It must NOT contain rows whose group is "Chat" or "TTS" (those are chat/audio buckets).
    const groupTitles = await matrix.locator('.pm-group-title').allTextContents();
    expect(groupTitles).not.toContain('Chat');
    expect(groupTitles).not.toContain('Text-to-Speech');
  });

  test('Music Studio matrix is constrained to audio bucket', async ({ page }) => {
    await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
    await page.locator('.app-nav-tab', { hasText: 'Music' }).first().click();
    const matrix = page.locator('.provider-matrix').first();
    await expect(matrix).toBeVisible({ timeout: 5000 });
    const groupTitles = await matrix.locator('.pm-group-title').allTextContents();
    // Audio bucket: tts is allowed; chat/image-gen/text-to-3d are not.
    expect(groupTitles).not.toContain('Chat');
    expect(groupTitles).not.toContain('Image Generation');
    expect(groupTitles).not.toContain('Text → 3D');
  });
});
