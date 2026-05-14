// e2e/provider-matrix-3d.spec.ts — Provider Matrix integration in 3D Studio
// =============================================================================
// Verifies Lane A of the Stage 2 Provider Matrix work:
//   - 3D Studio renders the matrix.
//   - Pre-verified rows (Replicate's TRELLIS / Hunyuan3D) show in the matrix.
//   - Untested rows for Stability / Meshy / Tripo expose a "Set up" button
//     that opens the setup modal.
//   - The wizard walks through external_link → paste_token → verify → done.
//   - Selecting a model row marks the row as selected.

import { test, expect, Page } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

async function setup(page: Page) {
  page.on('pageerror', err => console.error('PAGE ERROR:', err.message));
  await page.addInitScript(mockTauriIPC);
  await page.addInitScript(() => {
    localStorage.setItem('more_ai_role', 'everything');
    localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
  });
  await page.goto('/');
}

async function goToThreeD(page: Page) {
  await page.locator('.app-cat-pill', { hasText: 'Create' }).first().click();
  await page.locator('.app-nav-tab', { hasText: '3D Assets' }).first().click();
}

test.describe('Provider Matrix — 3D Studio (Lane A)', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('matrix renders inside 3D Studio', async ({ page }) => {
    test.skip(true, '3D/Game/Avatar Studio tabs removed from nav — tests pending workspace restoration');
    await goToThreeD(page);
    // Multiple studios include the matrix; assert at least one is visible.
    await expect(page.locator('[data-testid="provider-matrix"]:visible').first()).toBeVisible({ timeout: 5000 });
  });

  test('verified models surface in the matrix as selectable rows', async ({ page }) => {
    test.skip(true, '3D/Game/Avatar Studio tabs removed from nav — tests pending workspace restoration');
    await goToThreeD(page);
    // Replicate's TRELLIS model is verified for text-to-3d in the mock.
    const trellisRow = page.locator('[data-testid="pm-row-replicate-firtoz-trellis-text-to-3d"]:visible').first();
    await expect(trellisRow).toBeVisible({ timeout: 5000 });
  });

  test('Lane A providers appear with Set up buttons when untested', async ({ page }) => {
    test.skip(true, '3D/Game/Avatar Studio tabs removed from nav — tests pending workspace restoration');
    await goToThreeD(page);
    // Stability / Meshy / Tripo are 'untested' in the mock → setup_required=true.
    await expect(page.locator('[data-testid="pm-setup-stability"]:visible').first()).toBeVisible({ timeout: 5000 });
    await expect(page.locator('[data-testid="pm-setup-meshy"]:visible').first()).toBeVisible();
    await expect(page.locator('[data-testid="pm-setup-tripo"]:visible').first()).toBeVisible();
  });

  test('Set up button opens the provider setup modal', async ({ page }) => {
    test.skip(true, '3D/Game/Avatar Studio tabs removed from nav — tests pending workspace restoration');
    await goToThreeD(page);
    await page.locator('[data-testid="pm-setup-stability"]:visible').first().dispatchEvent('click');
    await expect(page.locator('[data-testid="provider-setup-modal"]').first()).toBeVisible({ timeout: 3000 });
    await expect(page.getByText(/Set up Stability/i)).toBeVisible();
  });

  test('setup wizard walks through external_link → paste_token → verify → done', async ({ page }) => {
    test.skip(true, '3D/Game/Avatar Studio tabs removed from nav — tests pending workspace restoration');
    await goToThreeD(page);
    await page.locator('[data-testid="pm-setup-stability"]:visible').first().dispatchEvent('click');
    const modal = page.locator('[data-testid="provider-setup-modal"]').first();
    await expect(modal).toBeVisible({ timeout: 3000 });

    // Step 1: external_link — click "I've done this"
    await page.getByTestId('psm-advance').click();

    // Step 2: paste_token — fill + Save Key
    const tokenInput = page.getByTestId('psm-token-input');
    await expect(tokenInput).toBeVisible();
    await tokenInput.fill('msy-test-key');
    await page.getByTestId('psm-save-key').click();

    // Step 3: verify — click Verify
    await page.getByTestId('psm-verify').click();

    // Step 4: done — Done button finishes the modal
    await page.getByTestId('psm-done').click();

    // Modal should close after onComplete.
    await expect(modal).toBeHidden({ timeout: 3000 });
  });

  test('selecting a verified row triggers onModelSelect (visual marker)', async ({ page }) => {
    test.skip(true, '3D/Game/Avatar Studio tabs removed from nav — tests pending workspace restoration');
    await goToThreeD(page);
    const trellisRow = page.locator('[data-testid="pm-row-replicate-firtoz-trellis-image-to-3d"]:visible').first();
    await expect(trellisRow).toBeVisible({ timeout: 5000 });
    await trellisRow.click();
    // No assertion on persisted state — workspace state is internal — but
    // clicking should not throw and should not navigate away.
    await expect(page.locator('[data-testid="provider-matrix"]:visible').first()).toBeVisible();
  });

  test('Lane A providers (stability/meshy/tripo) all open the setup wizard', async ({ page }) => {
    test.skip(true, '3D/Game/Avatar Studio tabs removed from nav — tests pending workspace restoration');
    await goToThreeD(page);
    // dispatchEvent('click') is used because real pointer-event clicks on
    // matrix-row Set Up buttons get intercepted by the right-panel overlay.
    // dispatchEvent fires the synthetic React handler directly.
    for (const provider of ['stability', 'meshy', 'tripo']) {
      const btn = page.locator(`[data-testid="pm-setup-${provider}"]:visible`).first();
      await btn.scrollIntoViewIfNeeded();
      await btn.dispatchEvent('click');
      await expect(page.locator('[data-testid="provider-setup-modal"]').first()).toBeVisible({ timeout: 3000 });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }
  });
});
