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

test.describe('Email Reputation Workspace', () => {
  test.beforeEach(async ({ page }) => { await setup(page); });

  test('should render Email Reputation workspace and perform basic interactions', async ({ page }) => {
    // Navigate
    await goToTab(page, 'Grow', 'Email Reputation');

    // Check UI renders without crash
    await expect(page.locator('h1:has-text("Email Reputation")')).toBeVisible();

    // Select domain
    await page.click('.dmarc-domain-item:has-text("example.com")');

    // Check Score
    await expect(page.locator('.dmarc-card-value').first()).toHaveText('95');

    // Navigate through tabs
    await page.click('button:has-text("Senders")');
    await expect(page.locator('th:has-text("Vendor")')).toBeVisible();

    await page.locator('.dmarc-tabs button:has-text("Dns")').click();
    await page.click('button:has-text("Inspect Live DNS")');
    await expect(page.locator('.dmarc-dns-code').nth(0)).toHaveText('v=DMARC1; p=none;');

    await page.locator('.dmarc-tabs button:has-text("Recommendations")').click();
    await expect(page.locator('h3:has-text("AI-Generated Remediation Plan")')).toBeVisible();
    await expect(page.locator('.dmarc-panel').filter({ hasText: 'AI-Generated Remediation Plan' }).locator('ol')).toContainText('All good. Keep monitoring.');

    // Click generate DNS
    await page.click('button:has-text("Generate p=quarantine Record")');
    await expect(page.locator('.dmarc-dns-code')).toHaveText(/p=quarantine/);

    await page.locator('.dmarc-tabs button:has-text("Alerts")').click();
    await expect(page.locator('strong:has-text("New IP")')).toBeVisible();

    await page.locator('.dmarc-tabs button:has-text("History")').click();
    await expect(page.locator('h3:has-text("Reputation Score History")')).toBeVisible();
    
    // Open IMAP modal
    await page.locator('.dmarc-tabs button:has-text("Reports")').click();
    await page.click('button:has-text("Connect IMAP Mailbox")');
    await expect(page.locator('h3:has-text("Connect IMAP Mailbox")').first()).toBeVisible();
  });
});


