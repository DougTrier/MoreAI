// e2e/ide-release-blockers.spec.ts
// Release-blocker IDE coverage. These tests use the no-money Tauri bridge:
// DeepSeek/OpenRouter rows are test records, not live provider calls.

import { test, expect, type Page } from '@playwright/test';
import { setupApp } from './helpers';

const SAFE_IDE_MODEL_IDS = [
  'test-2',
  'deepseek-v4-pro-openrouter-free',
  'deepseek-v4-flash-openrouter-free',
  'qwen-code-free-openrouter',
];

async function setupIdeAudit(page: Page) {
  await page.addInitScript((safeIds) => {
    (window as any).__MORE_AI_E2E_IDE_AUDIT__ = true;
    (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    (window as any).__MORE_AI_E2E_SAFE_MODEL_IDS__ = safeIds;
    (window as any).__MORE_AI_E2E_CREATED_FILES__ = [];
    (window as any).__MORE_AI_E2E_CMD_APPROVALS__ = [];
  }, SAFE_IDE_MODEL_IDS);
  await setupApp(page, { waitForWorkspace: false, initialTab: 'ide', appShellTimeoutMs: 120000 });
}

async function openIde(page: Page, mode: 'manual' | 'conductor' = 'manual', selectedOnlineIds: string[] = [], autoApply = false) {
  await page.evaluate(({ ideMode, onlineIds, autoApplyFiles }) => {
    localStorage.setItem('ide_mode', ideMode);
    localStorage.setItem('ide_first_run_complete', 'true');
    localStorage.setItem('ide_first_agent_complete', 'true');
    localStorage.setItem('ide_workspace_path', 'G:\\More AI by Trier OS');
    localStorage.setItem('ide_local_model_ids', JSON.stringify([]));
    localStorage.setItem('ide_online_model_ids', JSON.stringify(onlineIds));
    localStorage.setItem('ide_auto_apply', autoApplyFiles ? '1' : '0');
    if (ideMode === 'conductor') {
      localStorage.setItem('ide_conductor_model_id', 'deepseek-v4-pro-openrouter-free');
    } else {
      localStorage.removeItem('ide_conductor_model_id');
      localStorage.setItem('ide_agent_submode', 'chat');
      localStorage.setItem('ide_center_view', 'agent');
    }
  }, { ideMode: mode, onlineIds: selectedOnlineIds, autoApplyFiles: autoApply });
  await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 120000 });
  await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 120000 });
}

async function continueGuardedFallbackIfShown(page: Page) {
  const continueButton = page.getByRole('button', { name: /Continue With Guarded Fallback|Continue Read-Only/i });
  if (await continueButton.isVisible({ timeout: 1000 }).catch(() => false)) {
    await continueButton.click();
  }
}

test.describe('IDE release blockers', () => {
  test.describe.configure({ mode: 'serial', timeout: 180000 });

  test('Conductor assigns only selectable no-money workers and dispatches full-tooling session', async ({ page }) => {
    await setupIdeAudit(page);
    await openIde(page, 'conductor');

    const conductorSelect = page.locator('.ide-conductor-selector-select');
    await expect(conductorSelect).toBeVisible({ timeout: 5000 });
    await conductorSelect.selectOption('deepseek-v4-pro-openrouter-free');

    await page.getByRole('button', { name: /Assign Team/i }).click();
    await expect(page.locator('body')).toContainText(/DeepSeek V4 Flash|Qwen Code Free/i, { timeout: 5000 });

    await page.locator('.ide-prompt-textarea').fill('Run the no-money IDE audit route through Conductor.');
    await page.locator('aside.ide-prompt-panel button', { hasText: /^Send$/ }).last().click();

    await expect(page.locator('body')).toContainText(/Conductor Plan/i, { timeout: 5000 });
    const callJson = await expect.poll(async () => page.evaluate(() => JSON.stringify((window as any).__MORE_AI_E2E_CONDUCTOR_CALL__ ?? null)), {
      timeout: 5000,
    }).not.toBe('null');
    void callJson;

    const call = await page.evaluate(() => (window as any).__MORE_AI_E2E_CONDUCTOR_CALL__);
    expect(call.conductorModelId).toBe('deepseek-v4-pro-openrouter-free');
    expect(call.workerModelIds).toContain('deepseek-v4-flash-openrouter-free');
    expect(call.workerModelIds).not.toContain('offline-deprecated-paid-model');
    expect(call.allowWrite).toBe(false);
    expect(call.allowTerminal).toBe(false);
    expect(call.maxDepth).toBe(5);
    await expect(page.locator('body')).toContainText(/Audit Verdict/i);
    await expect(page.locator('body')).toContainText(/No-money orchestrator audit accepted/i);
    await expect(page.locator('body')).toContainText(/full-tooling worker execution/i);
  });

  test('Agent run_command approval is visible, on-screen, and resumes after approval', async ({ page }) => {
    await setupIdeAudit(page);
    await openIde(page, 'manual');

    await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Run commands' }).locator('input').check();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Auto-approve cmds' }).locator('input').uncheck();

    await page.locator('.ide-prompt-textarea').fill('[ide-audit-command-approval] run the safe test command');
    await page.getByRole('button', { name: /Run Agent/i }).click();
    await continueGuardedFallbackIfShown(page);

    const dialog = page.getByTestId('ide-command-approval-dialog');
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await expect(dialog).toContainText(/npm run typecheck/i);

    const box = await dialog.boundingBox();
    const viewport = page.viewportSize();
    expect(box).not.toBeNull();
    expect(viewport).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);

    await page.getByRole('button', { name: /Allow/i }).click();
    await expect(page.locator('body')).toContainText(/Command approved and completed/i, { timeout: 5000 });
    const approvals = await page.evaluate(() => (window as any).__MORE_AI_E2E_CMD_APPROVALS__);
    expect(approvals).toEqual([{ token: 'mock-command-token', approved: true }]);
  });

  test('Agent auto-approve cmds suppresses run_command prompt and resumes', async ({ page }) => {
    await setupIdeAudit(page);
    await openIde(page, 'manual');

    await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Run commands' }).locator('input').check();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Auto-approve cmds' }).locator('input').check();

    await page.locator('.ide-prompt-textarea').fill('[ide-audit-command-approval] run the safe test command');
    await page.getByRole('button', { name: /Run Agent/i }).click();
    await continueGuardedFallbackIfShown(page);

    await page.waitForTimeout(250);
    await expect(page.getByTestId('ide-command-approval-dialog')).toHaveCount(0);
    await expect(page.locator('body')).toContainText(/Command approved and completed/i, { timeout: 5000 });

    const approvals = await page.evaluate(() => (window as any).__MORE_AI_E2E_CMD_APPROVALS__);
    expect(approvals).toEqual([{ token: 'mock-command-token', approved: true }]);
  });

  test('Agent write_file result refreshes the IDE file explorer', async ({ page }) => {
    await setupIdeAudit(page);
    await openIde(page, 'manual');

    await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Write files' }).locator('input').check();

    await page.locator('.ide-prompt-textarea').fill('[ide-audit-write-file] create the cow PacMan file');
    await page.getByRole('button', { name: /Run Agent/i }).click();
    await continueGuardedFallbackIfShown(page);

    await expect(page.locator('.ide-tree')).toContainText('cow-pacman.html', { timeout: 5000 });
    const createdFiles = await page.evaluate(() => (window as any).__MORE_AI_E2E_CREATED_FILES__);
    expect(createdFiles).toContain('cow-pacman.html');
  });

  test('Chat Coding auto-apply normalizes absolute workspace paths before marking applied', async ({ page }) => {
    await setupIdeAudit(page);
    await openIde(page, 'manual', ['deepseek-v4-flash-openrouter-free'], true);

    await page.locator('.ide-center-view-tab', { hasText: 'Agent' }).click();
    await page.locator('.ide-agent-console .ide-prompt-textarea').fill('[ide-audit-chat-auto-apply-absolute-path] create the baseball page');
    await page.locator('.ide-agent-console .ide-btn-primary', { hasText: /^Send$/ }).click();

    await expect.poll(async () => {
      const log = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
      return log.filter((entry: any) => entry.cmd === 'execute_prompt').length;
    }, { timeout: 5000 }).toBeGreaterThan(0);

    await expect(page.locator('.ide-tree')).toContainText('Baseball.html', { timeout: 5000 });
    await expect(page.locator('.ide-pending-writes--center')).toContainText('Baseball.html', { timeout: 5000 });
    await expect(page.locator('.ide-pending-writes--center')).toContainText(/Applied/i, { timeout: 5000 });
    await expect(page.locator('.ide-pending-writes--center')).not.toContainText(/Security violation|could not write/i);

    const createdFiles = await page.evaluate(() => (window as any).__MORE_AI_E2E_CREATED_FILES__);
    expect(createdFiles).toContain('Baseball.html');
  });

  test('Agent write_file success followed by model response error is recoverable, not failed', async ({ page }) => {
    await setupIdeAudit(page);
    await openIde(page, 'manual');

    await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
    await page.locator('.ide-center-view-tab', { hasText: 'Agent' }).click();
    await page.locator('label.ide-agent-perm-label', { hasText: 'Write files' }).locator('input').check();

    await page.getByPlaceholder('Ask the agent to work on this project...').fill('[ide-audit-partial-error-after-write] create Golf.html then simulate a malformed final response');
    await page.locator('.ide-agent-console .ide-btn-primary', { hasText: /Run Agent/i }).click();
    await continueGuardedFallbackIfShown(page);

    await expect(page.locator('.ide-tree')).toContainText('Golf.html', { timeout: 5000 });
    await expect(page.locator('.ide-agent-run-notice')).toContainText(/Agent wrote 1 file/i, { timeout: 5000 });
    await expect(page.locator('.ide-agent-run-notice')).toContainText(/recoverable model response issue/i);
    await expect(page.locator('.ide-agent-run-notice')).not.toContainText(/Agent failed/i);
    await expect(page.getByRole('button', { name: /Use Chat Coding/i })).toBeHidden();
  });

  test('Hard Stop cancels an active long-running agent run', async ({ page }) => {
    await setupIdeAudit(page);
    await openIde(page, 'manual');

    await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
    await page.locator('.ide-prompt-textarea').fill('[phase15 hold] start a long-running IDE agent route');
    await page.getByRole('button', { name: /Run Agent/i }).click();
    await continueGuardedFallbackIfShown(page);

    const hardStop = page.getByTestId('ide-hard-stop-all');
    await expect(hardStop).toBeEnabled({ timeout: 5000 });
    await hardStop.click();

    await expect(page.locator('body')).toContainText(/Hard Stop sent to 1 active agent session/i, { timeout: 5000 });
    await expect(hardStop).toBeDisabled({ timeout: 5000 });
    const invokeLog = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
    expect(JSON.stringify(invokeLog)).toContain('kernel_cancel_all_sessions');
    expect(JSON.stringify(invokeLog)).toContain('cancel_agent_loop');
  });
});
