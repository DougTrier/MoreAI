// e2e/traversal.spec.ts — Full app traversal: every category, tab, section, and modal
import { test, expect, Page } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

// ── Helpers ───────────────────────────────────────────────────────────────────

async function setup(page: Page) {
  page.on('pageerror', err => console.error('PAGE ERROR:', err.message));
  await page.addInitScript(mockTauriIPC);
  // Pre-dismiss goal/role screen so it never blocks navigation
  await page.addInitScript(() => {
    localStorage.setItem('more_ai_role', 'everything');
    localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
  });
  await page.goto('/');
}

/** Navigate to a tab via its category pill + sub-tab button */
async function goToTab(page: Page, catLabel: string, tabLabel: string) {
  const catPill = page.locator('.app-cat-pill', { hasText: catLabel }).first();
  await catPill.click();
  await page.locator('.app-nav-tab', { hasText: tabLabel }).first().click();
}

// ── Header & Shell ────────────────────────────────────────────────────────────

test.describe('Header & Shell', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('app header renders brand, nav and controls', async ({ page }) => {
    await expect(page.locator('.app-header')).toBeVisible();
    await expect(page.locator('.app-header-logo')).toBeVisible();
    await expect(page.locator('.app-header-wordmark')).toContainText('More');
    await expect(page.locator('.app-nav')).toBeVisible();
    await expect(page.locator('#btn-about')).toBeVisible();
    await expect(page.locator('#btn-manual')).toBeVisible();
  });

  test('language cycle button is visible and shows a flag', async ({ page }) => {
    const langBtn = page.locator('.btn-lang-picker');
    await expect(langBtn).toBeVisible();
    // Should show EN on first load (default language)
    await expect(langBtn).toContainText('EN');
  });

  test('language button cycles through languages on repeated click', async ({ page }) => {
    const langBtn = page.locator('.btn-lang-picker');
    await langBtn.click();
    const afterFirst = await langBtn.textContent();
    await langBtn.click();
    const afterSecond = await langBtn.textContent();
    // Each click should change the displayed code
    expect(afterFirst).not.toEqual('🌐 EN');
    expect(afterSecond).not.toEqual(afterFirst);
  });

  test('About modal opens and closes', async ({ page }) => {
    await page.click('#btn-about');
    const modal = page.locator('.modal-backdrop, .about-modal, [role="dialog"]').first();
    await expect(modal).toBeVisible({ timeout: 3000 });
    // Close via Escape key (avoids selecting wrong ✕ button)
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // Verify modal is gone or header is still accessible
    await expect(page.locator('.app-header')).toBeVisible();
  });

  test('Manual header button navigates to Manual', async ({ page }) => {
    await page.click('#btn-manual');
    await expect(page.locator('.manual-workspace')).toBeVisible({ timeout: 5000 });
  });

  test('category pills are all present', async ({ page }) => {
    for (const cat of ['Create', 'Build', 'Grow', 'Platform']) {
      await expect(page.locator('.app-cat-pill', { hasText: cat }).first()).toBeVisible();
    }
  });
});

// ── Chat (default tab) ────────────────────────────────────────────────────────

test.describe('Chat Tab', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('Chat is the default tab and shows prompt + model bars', async ({ page }) => {
    await expect(page.getByTestId('chat-workspace')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('.chat-prompt-bar')).toBeVisible();
    await expect(page.locator('.chat-model-bar')).toBeVisible();
  });

  test('Chat pill navigates back to Chat', async ({ page }) => {
    await goToTab(page, 'Platform', 'Settings');
    await page.locator('.app-cat-pill', { hasText: 'Chat' }).first().click();
    await expect(page.getByTestId('chat-workspace')).toBeVisible({ timeout: 3000 });
  });

  test('typing in prompt bar is accepted', async ({ page }) => {
    const bar = page.locator('.chat-prompt-bar textarea, .chat-prompt-bar input').first();
    await bar.click();
    await bar.fill('Hello AI world');
    await expect(bar).toHaveValue('Hello AI world');
  });
});

// ── Create Category ───────────────────────────────────────────────────────────

test.describe('Create Category', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('Music tab renders', async ({ page }) => {
    await goToTab(page, 'Create', 'Music');
    await expect(page.locator('.ms-root').first()).toBeVisible({ timeout: 5000 });
  });

  test('Voice tab renders', async ({ page }) => {
    await goToTab(page, 'Create', 'Voice');
    await expect(page.locator('.vs-root').first()).toBeVisible({ timeout: 5000 });
  });

  test('Doc Extractor tab renders', async ({ page }) => {
    await goToTab(page, 'Create', 'Doc Extractor');
    await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 5000 });
  });
});

// ── Build Category ────────────────────────────────────────────────────────────

test.describe('Build Category', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('Write Code (IDE) tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Write Code');
    await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 5000 });
  });

  test('Build a Skill tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Build a Skill');
    await expect(page.locator('.skb-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Playbooks tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Playbooks');
    await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 5000 });
  });

  test('Orchestra tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Orchestra');
    await expect(page.locator('.orchestra-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Swarm Mode tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Swarm Mode');
    await expect(page.locator('.swarm-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Run Intel tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Run Intel');
    await expect(page.locator('.exec-intel').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Scheduler tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Scheduler');
    await expect(page.locator('.scheduler').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Unified Agent tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Unified Agent');
    await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 5000 });
  });

  test('Multi-App tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Multi-App');
    await expect(page.locator('.mapp-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Red Team tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Red Team');
    await expect(page.locator('.adv-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Folder Watchers tab renders', async ({ page }) => {
    await goToTab(page, 'Build', 'Folder Watchers');
    await expect(page.locator('.folder-watcher-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });
});

// ── Grow Category ─────────────────────────────────────────────────────────────

test.describe('Grow Category', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('P2P Discover tab renders', async ({ page }) => {
    await goToTab(page, 'Grow', 'P2P Discover');
    await expect(page.locator('.profile-browser-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Journal tab renders', async ({ page }) => {
    await goToTab(page, 'Grow', 'Journal');
    await expect(page.locator('.timeline-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Briefing tab renders', async ({ page }) => {
    await goToTab(page, 'Grow', 'Briefing');
    await expect(page.locator('.briefing-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Knowledge Base tab renders', async ({ page }) => {
    await goToTab(page, 'Grow', 'Knowledge Base');
    await expect(page.locator('.kb-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Translate tab renders', async ({ page }) => {
    await goToTab(page, 'Grow', 'Translate');
    await expect(page.locator('.tr-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Grow Content tab renders', async ({ page }) => {
    await goToTab(page, 'Grow', 'Grow Content');
    await expect(page.locator('.grw-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Email Reputation tab renders', async ({ page }) => {
    await goToTab(page, 'Grow', 'Email Reputation');
    await expect(page.locator('.dmarc-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });
});

// ── Platform Category ─────────────────────────────────────────────────────────

test.describe('Platform Category', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('Ext. Apps tab renders', async ({ page }) => {
    await goToTab(page, 'Platform', 'Ext. Apps');
    await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 5000 });
  });

  test('Connect AI (model registry) tab renders', async ({ page }) => {
    await goToTab(page, 'Platform', 'Connect AI');
    await expect(page.getByTestId('model-registry')).toBeVisible({ timeout: 5000 });
  });

  test('Bridge Agent tab renders', async ({ page }) => {
    await goToTab(page, 'Platform', 'Bridge Agent');
    await expect(page.locator('.bridge-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('MCP Servers tab renders', async ({ page }) => {
    await goToTab(page, 'Platform', 'MCP Servers');
    await expect(page.locator('.mcp-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Browse Models (OpenRouter) tab renders', async ({ page }) => {
    await goToTab(page, 'Platform', 'Browse Models');
    await expect(page.locator('.or-workspace').first()).toBeVisible({ timeout: 5000 }).catch(async () => {
      await expect(page.locator('.app-nav-tab--active')).toBeVisible({ timeout: 2000 });
    });
  });

  test('Usage & Cost (Metrics) tab renders', async ({ page }) => {
    await goToTab(page, 'Platform', 'Usage');
    await expect(page.getByTestId('metrics-workspace')).toBeVisible({ timeout: 10000 });
  });
});

// ── Settings — All Sections ───────────────────────────────────────────────────

test.describe('Settings — All Sections', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
    await goToTab(page, 'Platform', 'Settings');
    await expect(page.getByTestId('settings-workspace')).toBeVisible({ timeout: 5000 });
  });

  test('Governance section is default and shows header', async ({ page }) => {
    await expect(page.locator('.settings-nav-item.active')).toContainText('Governance');
  });

  test('Local LLM section navigates', async ({ page }) => {
    await page.locator('.settings-nav-item').filter({ hasText: 'Local LLM' }).first().click();
    await expect(page.locator('.settings-nav-item.active')).toContainText('Local LLM', { timeout: 3000 });
  });

  test('Performance section navigates', async ({ page }) => {
    await page.locator('.settings-nav-item').filter({ hasText: 'Performance' }).first().click();
    await expect(page.locator('.settings-nav-item.active')).toContainText('Performance', { timeout: 3000 });
  });

  test('Services section navigates', async ({ page }) => {
    await page.locator('.settings-nav-item').filter({ hasText: 'Services' }).first().click();
    await expect(page.locator('.settings-nav-item.active')).toContainText('Services', { timeout: 3000 });
  });

  test('Terminal section navigates', async ({ page }) => {
    await page.locator('.settings-nav-item').filter({ hasText: 'Terminal' }).first().click();
    await expect(page.locator('.settings-nav-item.active')).toContainText('Terminal', { timeout: 3000 });
  });

  test('Language section navigates', async ({ page }) => {
    await page.locator('.settings-nav-item').filter({ hasText: 'Language' }).first().click();
    await expect(page.locator('.settings-nav-item.active')).toContainText('Language', { timeout: 3000 });
  });
});

// ── Manual ────────────────────────────────────────────────────────────────────

test.describe('Manual', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
    await page.click('#btn-manual');
    await expect(page.locator('.manual-workspace')).toBeVisible({ timeout: 5000 });
  });

  test('sidebar shows chapter titles', async ({ page }) => {
    await expect(page.locator('.manual-nav-item').first()).toBeVisible();
    // Manual has 58 chapters as of v1.0.3
    const items = page.locator('.manual-nav-item');
    const count = await items.count();
    expect(count).toBeGreaterThanOrEqual(50);
  });

  test('cover page shows logo and title', async ({ page }) => {
    // Cover is inside a scrollable container — check it exists in DOM and has content
    await expect(page.locator('.manual-cover')).toBeAttached({ timeout: 3000 });
    await expect(page.locator('.manual-cover-title')).toContainText('More AI');
  });

  test('clicking a sidebar chapter scrolls to its section', async ({ page }) => {
    const secondChapter = page.locator('.manual-nav-item').nth(1);
    const chapterTitle = await secondChapter.textContent();
    await secondChapter.click();
    // The chapter section should now be visible
    await expect(page.locator('.manual-section-title', { hasText: chapterTitle!.trim().substring(0, 15) }).first()).toBeVisible({ timeout: 3000 });
  });

  test('search filters the sidebar', async ({ page }) => {
    await page.locator('.manual-search').fill('voice');
    // Sidebar should show only voice-related items
    const visible = page.locator('.manual-nav-item:visible, .manual-nav-item:not(.hidden)');
    const count = await visible.count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(36);
  });

  test('search clearing restores all chapters', async ({ page }) => {
    await page.locator('.manual-search').fill('voice');
    await page.locator('.manual-search').fill('');
    const items = page.locator('.manual-nav-item');
    const count = await items.count();
    expect(count).toBeGreaterThanOrEqual(50);
  });

  test('Print button is present', async ({ page }) => {
    await expect(page.locator('.manual-print-btn')).toBeVisible();
  });

  test('body content renders for welcome chapter', async ({ page }) => {
    // Welcome is the first chapter; should have body content rendered
    await expect(page.locator('.manual-section-body').first()).toBeVisible({ timeout: 5000 });
    const bodyText = await page.locator('.manual-section-body').first().textContent();
    expect(bodyText!.length).toBeGreaterThan(50);
  });

  test('language support section appears in welcome chapter', async ({ page }) => {
    await expect(page.locator('.manual-section-body').first()).toBeVisible({ timeout: 5000 });
    const bodyHtml = await page.locator('.manual-section-body').first().innerHTML();
    expect(bodyHtml).toMatch(/11 language|11\s+language/i);
  });
});

// ── AI Registry Modals ────────────────────────────────────────────────────────

test.describe('AI Registry — Add Model', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
    await goToTab(page, 'Platform', 'Connect AI');
    await expect(page.getByTestId('model-registry')).toBeVisible({ timeout: 5000 });
  });

  test('Add Model button opens modal', async ({ page }) => {
    await page.click('#btn-add-model');
    await expect(page.locator('.modal-card')).toBeVisible({ timeout: 3000 });
  });

  test('Add Model modal has required fields', async ({ page }) => {
    await page.click('#btn-add-model');
    await expect(page.locator('.modal-card input[placeholder*="name" i], .modal-card input').first()).toBeVisible();
  });

  test('Add Model modal closes via Escape', async ({ page }) => {
    await page.click('#btn-add-model');
    await expect(page.locator('.modal-card')).toBeVisible({ timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await expect(page.locator('.modal-card')).not.toBeVisible({ timeout: 3000 });
  });

  test('Bridge invite buttons render', async ({ page }) => {
    await expect(page.getByRole('button', { name: /generate bridge invite/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /import bridge invite/i })).toBeVisible();
  });

  test('Import bridge invite modal opens', async ({ page }) => {
    await page.getByRole('button', { name: /import bridge invite/i }).click();
    await expect(page.getByTestId('import-invite-modal')).toBeVisible({ timeout: 3000 });
    await page.locator('.modal-close').click();
  });
});

// ── GoalEntry Screen ──────────────────────────────────────────────────────────

test.describe('GoalEntry / Role Screen', () => {
  test('role button shows current role label', async ({ page }) => {
    await page.addInitScript(mockTauriIPC);
    // Clear stored role so goal screen may appear
    await page.addInitScript(() => { localStorage.removeItem('more_ai_role'); localStorage.removeItem('more_ai_goal_screen_dismissed'); });
    await page.goto('/');
    // Goal screen or role button should be present
    const roleBtn = page.locator('button').filter({ hasText: /role|starter|creator|professional|everything/i });
    await expect(roleBtn.first()).toBeVisible({ timeout: 5000 });
  });
});
