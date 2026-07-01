// e2e/ide-complete-audit.spec.ts
// Broad IDE audit traversal. Uses the no-money Tauri bridge and mocked local
// commands so this never calls live providers or writes real project files.

import { expect, test, type Page } from '@playwright/test';
import { setupApp } from './helpers';

const SAFE_IDE_MODEL_IDS = [
  'test-2',
  'deepseek-v4-pro-openrouter-free',
  'deepseek-v4-flash-openrouter-free',
  'qwen-code-free-openrouter',
];

async function setupIdeCompleteAudit(page: Page) {
  page.on('dialog', dialog => dialog.accept());
  await page.addInitScript((safeIds) => {
    (window as any).__MORE_AI_E2E_IDE_AUDIT__ = true;
    (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    (window as any).__MORE_AI_E2E_SAFE_MODEL_IDS__ = safeIds;
    (window as any).__MORE_AI_E2E_CREATED_FILES__ = [];
    (window as any).__MORE_AI_E2E_CMD_APPROVALS__ = [];
    localStorage.setItem('ide_mode', 'manual');
    localStorage.setItem('ide_agent_submode', 'agent');
    localStorage.setItem('ide_first_run_complete', 'true');
    localStorage.setItem('ide_first_agent_complete', 'true');
    localStorage.setItem('ide_workspace_path', 'G:\\More AI by Trier OS');
    localStorage.setItem('ide_local_model_ids', JSON.stringify([]));
    localStorage.setItem('ide_online_model_ids', JSON.stringify(['deepseek-v4-flash-openrouter-free']));
    localStorage.setItem('ide_tool_inspector_open', 'true');
    localStorage.setItem('ide_workspace_health_open', 'true');
  }, SAFE_IDE_MODEL_IDS);
  await setupApp(page, { waitForWorkspace: false, initialTab: 'ide', appShellTimeoutMs: 120000 });
  await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 120000 });
  await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 120000 });
}

async function closePopover(page: Page) {
  const close = page.locator('.model-select-panel-close').last();
  if (await close.isVisible({ timeout: 1000 }).catch(() => false)) {
    await close.click();
  }
}

test.describe('IDE complete audit traversal', () => {
  test('walks core IDE functions without live provider calls', async ({ page }) => {
    test.setTimeout(180000);
    await setupIdeCompleteAudit(page);

    await expect(page.locator('body')).not.toContainText(/ERR_CONNECTION_REFUSED|ReferenceError|Critical UI Fault/i);
    await expect(page.getByTestId('ide-workspace')).toContainText('LLM Coding Model');

    await page.locator('.ide-model-band-toggle').click();
    await expect(page.locator('.ide-model-bar')).toHaveCount(0);
    await page.locator('.ide-model-band-toggle').click();
    await expect(page.locator('.ide-model-bar')).toBeVisible();

    await page.getByRole('button', { name: /Online API/i }).click();
    await expect(page.locator('.ide-model-bar-popover')).toContainText('DeepSeek V4 Flash');
    await page.locator('.ide-online-row', { hasText: 'Qwen Code Free' }).click();
    await closePopover(page);

    await page.getByRole('button', { name: /OpenRouter/i }).click();
    await expect(page.locator('.ide-model-bar-popover')).toContainText('OpenRouter');
    await closePopover(page);

    await page.locator('.ide-model-band-command-btn').click();
    await expect(page.locator('.ide-command-palette')).toContainText('IDE Command Palette');
    await expect(page.locator('.ide-command-palette')).toContainText('Open Tools');
    await page.keyboard.press('Escape');
    await expect(page.locator('.ide-command-palette-overlay')).toHaveCount(0);
    await page.locator('.ide-model-band-command-btn').click();
    await expect(page.locator('.ide-command-palette')).toContainText('IDE Command Palette');
    await page.getByLabel('Close command palette').click();
    await expect(page.locator('.ide-command-palette-overlay')).toHaveCount(0);

    await page.locator('.ide-center-view-tab', { hasText: 'Editor' }).click();
    await page.locator('.ide-tree-item.file[title$="README.md"]').click();
    await expect(page.locator('.ide-editor-tabs')).toContainText('README.md');
    await page.locator('button[title="Toggle Markdown preview"]').click();
    await page.locator('button[title="Toggle Markdown preview"]').click();
    await page.locator('button[title="Toggle Monaco minimap"]').click();
    await page.locator('button[title="Toggle opt-in Monaco inline autocomplete ghost text"]').click();

    await page.locator('button[title="New file at workspace root"]').click();
    await page.locator('.ide-overlay-input').fill('audit-created-from-playwright.md');
    await page.locator('.ide-overlay-actions button', { hasText: 'Create' }).click();
    await expect.poll(async () => page.evaluate(() => (window as any).__MORE_AI_E2E_CREATED_FILES__ ?? []))
      .toContain('audit-created-from-playwright.md');

    await page.locator('.ide-center-view-tab', { hasText: 'Agent' }).click();
    await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
    await expect(page.locator('.ide-agent-console')).toContainText('Run Agent');
    const idleHardStop = page.locator('.ide-agent-console .ide-btn-hard-stop', { hasText: 'Hard Stop All' });
    await expect(idleHardStop).toBeVisible();
    await expect(idleHardStop).toBeDisabled();
    await page.locator('.ide-center-view-tab', { hasText: 'Tools' }).click();
    await expect(page.locator('.ide-world-panel-stack')).toContainText('Git');
    await expect(page.locator('.ide-world-panel-stack')).toContainText('Search / Replace');
    await page.locator('.ide-center-view-tab', { hasText: 'Plugins' }).click();
    await expect(page.locator('.ide-plugins-page')).toContainText(/Workspace Packages|Trust/);
    await page.locator('.ide-center-view-tab', { hasText: 'Editor' }).click();

    await page.locator('.ide-terminal-input').fill('echo IDE_AUDIT');
    await page.locator('.ide-terminal-run-btn').click();
    await expect(page.locator('.ide-terminal-log')).toContainText('mock terminal output for: echo IDE_AUDIT', { timeout: 5000 });
    await page.locator('.ide-terminal-mini-btn[title="Clear terminal transcript"]').click();
    await expect(page.locator('.ide-terminal-log')).toContainText('Terminal ready.');

    await page.locator('.ide-terminal-tab', { hasText: 'Inbox' }).click();
    await page.locator('.ide-inbox-textarea').fill('Audit directive from Playwright');
    await page.locator('.ide-inbox-send-btn').click();
    await expect(page.locator('.ide-inbox-send-btn')).toContainText(/Sent/i);

    await page.locator('.ide-center-view-tab', { hasText: 'Tools' }).click();
    await page.getByPlaceholder('Find in workspace').fill('phase15Mock');
    await page.getByPlaceholder('Replace with').fill('phase15Covered');
    await page.locator('.ide-search-panel button', { hasText: 'Search' }).click();
    await expect(page.locator('.ide-search-results')).toContainText('IdeWorkspace.tsx');
    await page.locator('.ide-search-result-row button', { hasText: 'Preview' }).first().click();
    await expect(page.locator('.ide-replace-preview')).toContainText('phase15Covered');

    await page.locator('.ide-world-panel', { hasText: 'Git' }).locator('button', { hasText: /^Refresh$/ }).click();
    await expect(page.locator('.ide-world-panel', { hasText: 'Git' })).toContainText('codex-remediation');
    await page.locator('.ide-world-panel', { hasText: 'Git' }).locator('button', { hasText: 'Diff' }).first().click();
    await expect(page.locator('.ide-world-panel', { hasText: 'Git' })).toContainText('Diff loaded');

    await page.locator('.ide-center-view-tab', { hasText: 'Source' }).click();
    const sourcePage = page.locator('.ide-tools-page--source-only');
    await expect(sourcePage).toContainText('Source Control');
    await expect(sourcePage).toContainText('Git ready');
    await expect(sourcePage).toContainText('Remote / GitHub');
    await expect(sourcePage).toContainText('Push preflight clean');
    await expect(sourcePage).toContainText('GitHub PR');
    await expect(page.getByLabel('GitHub token for pull request creation')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create PR' })).toBeDisabled();
    await page.getByLabel('GitHub token for pull request creation').fill('ghp_mock_no_money_token');
    await page.getByRole('button', { name: 'Save Token' }).click();
    await expect(sourcePage).toContainText('GitHub token saved', { timeout: 5000 });
    await expect(page.getByRole('button', { name: 'Create PR' })).toBeEnabled();
    await page.getByLabel('GitHub pull request title').fill('No-money IDE audit PR');
    await page.getByLabel('GitHub pull request description').fill('Created by the no-money IDE sweep.');
    await page.getByRole('button', { name: 'Create PR' }).click();
    await expect(sourcePage).toContainText('Created PR #999', { timeout: 5000 });

    await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Write files' }).locator('input').check();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Run commands' }).locator('input').check();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Auto-approve cmds' }).locator('input').check();
    await expect(page.locator('.ide-agent-perms')).toContainText('WRITE MODE');

    await page.getByRole('button', { name: /Conductor/i }).click();
    await expect(page.locator('body')).toContainText('Conductor');
    await page.getByTestId('ide-conductor-clear-project').click();
    await expect(page.locator('body')).toContainText(/Conductor|Manual/);

    const invokeLog = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
    expect(JSON.stringify(invokeLog)).not.toMatch(/paid\/offline-deprecated|live_paid/i);
  });
});
