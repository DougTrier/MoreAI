// e2e/ide-contract-edges.spec.ts
// Focused IDE edge contracts for beginner start, file lifecycle, path handling,
// permission forwarding, and basic no-money performance evidence.

import { expect, test, type Page } from '@playwright/test';
import { setupApp } from './helpers';

const SAFE_IDE_MODEL_IDS = [
  'test-2',
  'deepseek-v4-flash-openrouter-free',
  'deepseek-v4-pro-openrouter-free',
  'qwen-code-free-openrouter',
];

async function setupIdeEdges(
  page: Page,
  options: {
    localIds?: string[];
    onlineIds?: string[];
    subMode?: 'chat' | 'agent';
    autoApply?: boolean;
  } = {},
) {
  page.on('dialog', dialog => dialog.accept());
  await page.addInitScript((safeIds) => {
    (window as any).__MORE_AI_E2E_IDE_AUDIT__ = true;
    (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    (window as any).__MORE_AI_E2E_SAFE_MODEL_IDS__ = safeIds;
    (window as any).__MORE_AI_E2E_CREATED_FILES__ = [];
    (window as any).__MORE_AI_E2E_FILE_OPS__ = [];
    (window as any).__MORE_AI_E2E_CMD_APPROVALS__ = [];
  }, SAFE_IDE_MODEL_IDS);
  await setupApp(page, {
    waitForWorkspace: false,
    initialTab: 'ide',
    appShellTimeoutMs: 120000,
    ideLocalModelIds: options.localIds ?? [],
    ideOnlineModelIds: options.onlineIds ?? [],
    ideMode: 'manual',
    ideAgentSubMode: options.subMode ?? 'chat',
  });
  await page.evaluate((autoApply) => {
    localStorage.setItem('ide_auto_apply', autoApply ? '1' : '0');
    localStorage.setItem('ide_center_view', 'agent');
  }, Boolean(options.autoApply));
  await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 120000 });
  await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 120000 });
}

async function closePickerIfOpen(page: Page) {
  const close = page.locator('.model-select-panel-close').last();
  if (await close.isVisible({ timeout: 1000 }).catch(() => false)) {
    await close.click();
  }
}

test.describe('IDE edge contracts', () => {
  test.describe.configure({ mode: 'serial', timeout: 180000 });

  test('shows one beginner Start Coding path before models are selected', async ({ page }) => {
    await setupIdeEdges(page, { localIds: [], onlineIds: [], subMode: 'agent' });

    const startCard = page.getByTestId('ide-start-coding-card');
    await expect(startCard).toBeVisible({ timeout: 5000 });
    await expect(startCard).toContainText('Start Coding');

    await startCard.getByRole('button', { name: 'Choose Local Model' }).click();
    await expect(page.locator('.ide-model-bar-popover')).toContainText(/Local Models|DeepSeek|Qwen|Llama/i, { timeout: 5000 });
    await closePickerIfOpen(page);

    await startCard.getByRole('button', { name: 'Choose API Model' }).click();
    await expect(page.locator('.ide-model-bar-popover')).toContainText(/Online API|DeepSeek|OpenAI|OpenRouter/i, { timeout: 5000 });
    await closePickerIfOpen(page);
  });

  test('applies edge file proposals with nested paths, spaces, separators, and Unicode names', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-flash-openrouter-free'],
      subMode: 'chat',
      autoApply: false,
    });

    await page.getByRole('textbox', { name: 'Chat Coding prompt for draft code assistance' })
      .fill('[ide-audit-apply-edge-files] create edge file proposals');
    await page.locator('.ide-agent-console .ide-btn-primary', { hasText: /^Send$/ }).click();

    await expect(page.locator('.ide-pending-writes--center')).toContainText('edge file with spaces.html', { timeout: 5000 });
    await expect(page.locator('.ide-pending-writes--center')).toContainText('separator.txt');
    await expect(page.locator('.ide-pending-writes--center')).toContainText('unicode-');
    await page.getByRole('button', { name: /Apply all 3 pending file writes/i }).click();

    const ops = await expect.poll(async () => page.evaluate(() => (window as any).__MORE_AI_E2E_FILE_OPS__ ?? []), {
      timeout: 5000,
    }).toHaveLength(3);
    void ops;

    const paths = await page.evaluate(() => ((window as any).__MORE_AI_E2E_FILE_OPS__ ?? []).map((op: any) => op.path));
    expect(paths).toContain('nested folder/edge file with spaces.html');
    expect(paths).toContain('windows/path/separator.txt');
    expect(paths).toContain('unicode-Ω.md');
    await expect(page.locator('.ide-tree')).toContainText('edge file with spaces.html', { timeout: 5000 });
  });

  test('applies overwrite, long path, and case-only path proposals', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-flash-openrouter-free'],
      subMode: 'chat',
      autoApply: false,
    });
    await page.evaluate(() => {
      (window as any).__MORE_AI_E2E_CREATED_FILES__ = ['caseonly.md'];
    });

    await page.getByRole('textbox', { name: 'Chat Coding prompt for draft code assistance' })
      .fill('[ide-audit-apply-overwrite-long-case] create overwrite and path edge proposals');
    await page.locator('.ide-agent-console .ide-btn-primary', { hasText: /^Send$/ }).click();

    await expect(page.locator('.ide-pending-writes--center')).toContainText('README.md', { timeout: 5000 });
    await expect(page.locator('.ide-pending-writes--center')).toContainText('edge-long-file-name-that-stays-under-windows-limits.md');
    await expect(page.locator('.ide-pending-writes--center')).toContainText('CaseOnly.md');
    await page.getByRole('button', { name: /Apply all 3 pending file writes/i }).click();

    await expect.poll(async () => page.evaluate(() => (window as any).__MORE_AI_E2E_FILE_OPS__ ?? []), {
      timeout: 5000,
    }).toHaveLength(3);

    const paths = await page.evaluate(() => ((window as any).__MORE_AI_E2E_FILE_OPS__ ?? []).map((op: any) => op.path));
    expect(paths).toContain('README.md');
    expect(paths).toContain('long-path/segment-a/segment-b/segment-c/segment-d/edge-long-file-name-that-stays-under-windows-limits.md');
    expect(paths).toContain('CaseOnly.md');
  });

  test('applies package setup proposals including package.json creation', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-flash-openrouter-free'],
      subMode: 'chat',
      autoApply: false,
    });

    await page.getByRole('textbox', { name: 'Chat Coding prompt for draft code assistance' })
      .fill('[ide-audit-package-setup] create a minimal Vite package setup');
    await page.locator('.ide-agent-console .ide-btn-primary', { hasText: /^Send$/ }).click();

    await expect(page.locator('.ide-pending-writes--center')).toContainText('package.json', { timeout: 5000 });
    await expect(page.locator('.ide-pending-writes--center')).toContainText('src/main.js');
    await page.getByRole('button', { name: /Apply all 2 pending file writes/i }).click();

    await expect.poll(async () => page.evaluate(() => (window as any).__MORE_AI_E2E_FILE_OPS__ ?? []), {
      timeout: 5000,
    }).toHaveLength(2);

    const ops = await page.evaluate(() => (window as any).__MORE_AI_E2E_FILE_OPS__ ?? []);
    expect(ops).toEqual(expect.arrayContaining([
      expect.objectContaining({ op: 'write_file_content', path: 'package.json' }),
      expect.objectContaining({ op: 'write_file_content', path: 'src/main.js' }),
    ]));
    await expect(page.locator('.ide-tree')).toContainText('package.json', { timeout: 5000 });
  });

  test('runs create, rename, and delete through governed file lifecycle UI', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-flash-openrouter-free'],
      subMode: 'agent',
    });

    await page.locator('button[title="New file at workspace root"]').click();
    await page.locator('.ide-overlay-input').fill('lifecycle file.md');
    await page.locator('.ide-overlay-actions button', { hasText: 'Create' }).click();
    await expect(page.locator('.ide-tree')).toContainText('lifecycle file.md', { timeout: 5000 });

    await page.locator('.ide-tree-item.file', { hasText: 'lifecycle file.md' }).click({ button: 'right' });
    await page.locator('.ide-context-menu-item', { hasText: 'Rename' }).click();
    await page.locator('.ide-overlay-input').fill('lifecycle renamed.md');
    await page.locator('.ide-overlay-actions button', { hasText: 'Rename' }).click();
    await expect(page.locator('.ide-tree')).toContainText('lifecycle renamed.md', { timeout: 5000 });

    await page.locator('.ide-tree-item.file', { hasText: 'lifecycle renamed.md' }).click({ button: 'right' });
    await page.locator('.ide-context-menu-item', { hasText: 'Delete' }).click();
    await expect(page.locator('.ide-tree')).not.toContainText('lifecycle renamed.md', { timeout: 5000 });

    const opNames = await page.evaluate(() => ((window as any).__MORE_AI_E2E_FILE_OPS__ ?? []).map((op: any) => op.op));
    expect(opNames).toEqual(expect.arrayContaining(['write_file_content', 'rename_file', 'delete_file']));
  });

  test('surfaces governed read, update, copy, move, rename, and delete tool calls', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-pro-openrouter-free'],
      subMode: 'agent',
    });

    await page.locator('label.ide-agent-perm-label', { hasText: 'Write files' }).locator('input').setChecked(true);
    await page.getByRole('textbox', { name: 'Agent Mode prompt for workspace tool execution' })
      .fill('[ide-audit-lifecycle-tools] exercise file lifecycle tool calls');
    await page.getByRole('button', { name: /Run Agent/i }).click();

    await expect(page.locator('.ide-agent-console')).toContainText('7 tool calls', { timeout: 5000 });
    for (const toolName of ['write_file', 'read_file', 'copy_file', 'move_file', 'rename_file', 'delete_file']) {
      await expect(page.locator('.ide-agent-console')).toContainText(toolName);
    }

    const ops = await page.evaluate(() => (window as any).__MORE_AI_E2E_FILE_OPS__ ?? []);
    expect(ops.map((op: any) => op.op)).toEqual(expect.arrayContaining([
      'write_file',
      'read_file',
      'copy_file',
      'move_file',
      'rename_file',
      'delete_file',
    ]));
    expect(ops.some((op: any) => op.op === 'write_file' && op.path === 'lifecycle/source.md' && op.contentLength > 19)).toBe(true);
    expect(ops).toContainEqual(expect.objectContaining({
      op: 'rename_file',
      from: 'lifecycle/source.md',
      to: 'lifecycle/SOURCE.md',
    }));
  });

  test('forwards Write Files, Run Commands, and Auto-Approve permission combinations', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-pro-openrouter-free'],
      subMode: 'agent',
    });

    await page.locator('.ide-agent-submode-bar .ide-mode-btn', { hasText: /Agent/i }).click();
    const combos = [
      { write: false, terminal: false, auto: false },
      { write: true, terminal: false, auto: false },
      { write: false, terminal: true, auto: false },
      { write: true, terminal: true, auto: true },
    ];

    for (let i = 0; i < combos.length; i += 1) {
      const combo = combos[i];
      await page.locator('label.ide-agent-perm-label', { hasText: 'Write files' }).locator('input').setChecked(combo.write);
      await page.locator('label.ide-agent-perm-label', { hasText: 'Run commands' }).locator('input').setChecked(combo.terminal);
      await page.locator('label.ide-agent-perm-label', { hasText: 'Auto-approve cmds' }).locator('input').setChecked(combo.auto);
      await page.getByRole('textbox', { name: 'Agent Mode prompt for workspace tool execution' }).fill(`[ide-permission-matrix-${i}]`);

      const before = await page.evaluate(() =>
        ((window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []).filter((entry: any) => entry.cmd === 'execute_agent_loop').length,
      );
      await page.getByRole('button', { name: /Run Agent/i }).click();
      await expect.poll(async () =>
        ((await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [])) as any[])
          .filter(entry => entry.cmd === 'execute_agent_loop').length,
      { timeout: 5000 }).toBeGreaterThan(before);

      const last = await page.evaluate(() => {
        const calls = ((window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []).filter((entry: any) => entry.cmd === 'execute_agent_loop');
        return calls[calls.length - 1]?.args?.input;
      });
      expect(last.allow_write).toBe(combo.write);
      expect(last.allow_terminal).toBe(combo.terminal);
      expect(last.auto_approve_commands).toBe(combo.auto);
      await expect(page.locator('.ide-agent-console')).toContainText(/Done|Mock agent/i, { timeout: 5000 });
    }
  });

  test('scans, approves, histories, and deactivates Project Context', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-flash-openrouter-free'],
      subMode: 'agent',
    });

    await page.locator('button', { hasText: 'Context' }).first().click();
    await expect(page.locator('.pctx-overlay')).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: /Scan Project Files/i }).click();
    await expect(page.locator('.pctx-panel')).toContainText('4 files found', { timeout: 5000 });
    await expect(page.locator('.pctx-panel')).toContainText('README.md');
    await expect(page.locator('.pctx-panel')).toContainText('package.json');
    await expect(page.locator('.pctx-panel')).toContainText('src/main.ts');
    await expect(page.locator('.pctx-panel')).toContainText('docs/architecture.md');
    await expect(page.locator('.pctx-panel')).not.toContainText('.env');
    await expect(page.locator('.pctx-panel')).not.toContainText('node_modules');
    await expect(page.locator('.pctx-panel')).not.toContainText('binary.png');

    await page.locator('.pctx-file-header', { hasText: 'README.md' }).click();
    await expect(page.locator('.pctx-file-preview')).toContainText('Project overview for context injection');
    await page.locator('.pctx-summary-input').fill('Approved context from edge sweep.');
    await page.getByRole('button', { name: /Approve.*Inject/i }).click();
    await expect(page.locator('.pctx-panel')).toContainText('Active', { timeout: 5000 });
    await expect(page.locator('.pctx-panel')).toContainText('4 files');
    await expect(page.locator('.pctx-panel')).toContainText('Approved context from edge sweep.');

    await page.locator('.pctx-panel').getByRole('button', { name: /History/i }).click();
    await expect(page.locator('.pctx-panel')).toContainText('Version History', { timeout: 5000 });
    await expect(page.locator('.pctx-panel')).toContainText('Restore');

    await page.locator('.pctx-panel').getByRole('button', { name: /Deactivate/i }).click();
    await expect(page.locator('.pctx-panel')).toContainText(/Scan Project Files/i, { timeout: 5000 });
  });

  test('handles Project Context empty and large edge scan profiles safely', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-flash-openrouter-free'],
      subMode: 'agent',
    });

    await page.evaluate(() => {
      (window as any).__MORE_AI_E2E_PROJECT_CONTEXT_PROFILE__ = 'empty';
    });
    await page.locator('button', { hasText: 'Context' }).first().click();
    await expect(page.locator('.pctx-overlay')).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: /Scan Project Files/i }).click();
    await expect(page.locator('.pctx-panel')).toContainText(/No project context files found/i, { timeout: 5000 });

    await page.evaluate(() => {
      (window as any).__MORE_AI_E2E_PROJECT_CONTEXT_PROFILE__ = 'large-edge';
    });
    await page.getByRole('button', { name: /Scan Project Files/i }).click();
    await expect(page.locator('.pctx-panel')).toContainText('68 files found', { timeout: 5000 });
    await expect(page.locator('.pctx-panel')).toContainText('src/feature-063.ts');
    await expect(page.locator('.pctx-panel')).toContainText('docs/architecture.md');
    await expect(page.locator('.pctx-panel')).not.toContainText('.env');
    await expect(page.locator('.pctx-panel')).not.toContainText('node_modules');
    await expect(page.locator('.pctx-panel')).not.toContainText('binary.png');
    await expect(page.locator('.pctx-panel')).not.toContainText('linked-outside.md');
    await expect(page.locator('.pctx-panel')).not.toContainText('junction-vendor');
    await expect(page.locator('.pctx-panel')).not.toContainText('secret-permission-denied.md');

    await page.locator('.pctx-close').click();
    await expect(page.locator('.pctx-overlay')).toBeHidden({ timeout: 5000 });
  });

  test('keeps Project Context keyboard focus inside the modal drawer', async ({ page }) => {
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-flash-openrouter-free'],
      subMode: 'agent',
    });

    await page.locator('button', { hasText: 'Context' }).first().click();
    const dialog = page.getByRole('dialog', { name: /Project Context/i });
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await expect(dialog).toBeFocused({ timeout: 5000 });

    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Close project context panel' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: /Scan Project Files/i })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(page.locator('.pctx-overlay')).toBeHidden({ timeout: 5000 });
  });

  test('captures basic IDE performance signals for the no-money harness', async ({ page }, testInfo) => {
    const start = performance.now();
    await setupIdeEdges(page, {
      onlineIds: ['deepseek-v4-flash-openrouter-free'],
      subMode: 'agent',
    });
    const afterLoad = performance.now();

    const fileTreeStart = performance.now();
    await expect(page.locator('.ide-tree')).toContainText('README.md', { timeout: 5000 });
    const afterFileTree = performance.now();

    const terminalStart = performance.now();
    await page.locator('.ide-terminal-input').fill('echo IDE_PERF');
    await page.locator('.ide-terminal-run-btn').click();
    await expect(page.locator('.ide-terminal-log')).toContainText('mock terminal output for: echo IDE_PERF', { timeout: 5000 });
    const afterTerminal = performance.now();

    const contextStart = performance.now();
    await page.locator('button', { hasText: 'Context' }).first().click();
    await expect(page.locator('body')).toContainText(/Project Context|Scan Project Files/i, { timeout: 5000 });
    const afterContext = performance.now();
    const projectContextScanStart = performance.now();
    await page.getByRole('button', { name: /Scan Project Files/i }).click();
    await expect(page.locator('.pctx-panel')).toContainText('4 files found', { timeout: 5000 });
    const afterProjectContextScan = performance.now();
    await page.locator('.pctx-close').click();
    await expect(page.locator('.pctx-overlay')).toBeHidden({ timeout: 5000 });

    const agentStart = performance.now();
    await page.getByRole('textbox', { name: 'Agent Mode prompt for workspace tool execution' }).fill('[ide-performance-signal] report ready');
    await page.getByRole('button', { name: /Run Agent/i }).click();
    await expect(page.locator('.ide-agent-console')).toContainText(/Done|Mock agent/i, { timeout: 5000 });
    const afterAgent = performance.now();

    const metrics = {
      ideLoadMs: Math.round(afterLoad - start),
      fileTreeRenderMs: Math.round(afterFileTree - fileTreeStart),
      terminalLatencyMs: Math.round(afterTerminal - terminalStart),
      contextMenuMs: Math.round(afterContext - contextStart),
      projectContextScanMs: Math.round(afterProjectContextScan - projectContextScanStart),
      agentPromptMs: Math.round(afterAgent - agentStart),
    };
    await testInfo.attach('ide-performance-signals.json', {
      body: JSON.stringify(metrics, null, 2),
      contentType: 'application/json',
    });
    expect(metrics.ideLoadMs).toBeLessThan(120000);
    expect(metrics.fileTreeRenderMs).toBeLessThan(15000);
    expect(metrics.terminalLatencyMs).toBeLessThan(15000);
    expect(metrics.contextMenuMs).toBeLessThan(15000);
    expect(metrics.projectContextScanMs).toBeLessThan(15000);
    expect(metrics.agentPromptMs).toBeLessThan(15000);
  });
});
