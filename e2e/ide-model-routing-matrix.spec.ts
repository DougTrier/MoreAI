// e2e/ide-model-routing-matrix.spec.ts
// Proves how selected local/API coding models route through IDE Chat, Agent,
// and Conductor modes without live provider calls.

import { expect, test, type Page } from '@playwright/test';
import { setupApp } from './helpers';

const LOCAL_MODEL_ID = 'test-2';
const API_WORKER_ID = 'deepseek-v4-flash-openrouter-free';
const API_CONDUCTOR_ID = 'deepseek-v4-pro-openrouter-free';
const CHAT_ONLY_MODEL_ID = 'chat-only-review-openrouter-free';
const READ_ONLY_TOOL_ID = 'read-only-tool-openrouter-free';
const MISSING_LOCAL_TOOL_ID = 'qwen3-function-pro-ollama-missing';
const SAFE_IDE_MODEL_IDS = [LOCAL_MODEL_ID, API_WORKER_ID, API_CONDUCTOR_ID, CHAT_ONLY_MODEL_ID, READ_ONLY_TOOL_ID, MISSING_LOCAL_TOOL_ID, 'qwen-code-free-openrouter'];

async function setupRoutingHarness(
  page: Page,
  options: {
    mode: 'manual' | 'conductor';
    submode?: 'chat' | 'agent';
    localIds?: string[];
    onlineIds?: string[];
    conductorId?: string | null;
  },
) {
  await page.addInitScript((safeIds) => {
    (window as any).__MORE_AI_E2E_IDE_AUDIT__ = true;
    (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    (window as any).__MORE_AI_E2E_SAFE_MODEL_IDS__ = safeIds;
    (window as any).__MORE_AI_E2E_INVOKE_LOG__ = [];
  }, SAFE_IDE_MODEL_IDS);
  await setupApp(page, {
    waitForWorkspace: false,
    initialTab: 'ide',
    appShellTimeoutMs: 120000,
    ideMode: options.mode,
    ideAgentSubMode: options.submode ?? 'chat',
    ideLocalModelIds: options.localIds ?? [LOCAL_MODEL_ID],
    ideOnlineModelIds: options.onlineIds ?? [API_WORKER_ID],
    ideConductorModelId: options.conductorId,
  });
  await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 120000 });
  await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 120000 });
}

async function continueGuardedFallbackIfShown(page: Page) {
  const continueButton = page.getByRole('button', { name: /Continue With Guarded Fallback|Continue Read-Only|Test In Agent Mode/i });
  if (await continueButton.isVisible({ timeout: 1500 }).catch(() => false)) {
    await continueButton.click();
  }
}

async function latestInvoke(page: Page, command: string) {
  return await expect.poll(async () => {
    const log = await page.evaluate(() => (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? []);
    return [...log].reverse().find((entry: any) => entry.cmd === command) ?? null;
  }, { timeout: 10000 }).not.toBeNull();
}

test.describe('IDE local/API model routing matrix', () => {
  test.describe.configure({ timeout: 120000 });

  test('Manual Chat Coding routes selected local and API models together', async ({ page }) => {
    await setupRoutingHarness(page, {
      mode: 'manual',
      submode: 'chat',
      localIds: [LOCAL_MODEL_ID],
      onlineIds: [API_WORKER_ID],
      conductorId: null,
    });

    await expect(page.getByTestId('ide-routing-note')).toContainText(/Chat Coding will send this prompt to all 2 selected models/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/Local Llama/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/DeepSeek V4 Flash/i);

    await page.locator('.ide-prompt-textarea').fill('[routing-matrix-chat] answer with one tiny code suggestion');
    await page.locator('.ide-agent-console .ide-btn-primary', { hasText: /^Send$/ }).click();

    await latestInvoke(page, 'execute_prompt');
    const call = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) => entry.cmd === 'execute_prompt');
    });
    expect(call.modelIds).toEqual([LOCAL_MODEL_ID, API_WORKER_ID]);
    expect(call.args.input.model_ids).toEqual([LOCAL_MODEL_ID, API_WORKER_ID]);
  });

  test('Manual Agent Coding runs one primary tool agent plus Chat Coding companions', async ({ page }) => {
    await setupRoutingHarness(page, {
      mode: 'manual',
      submode: 'agent',
      localIds: [LOCAL_MODEL_ID],
      onlineIds: [API_WORKER_ID],
      conductorId: null,
    });

    await expect(page.getByTestId('ide-routing-note')).toContainText(/Agent Mode uses one primary Printed Tool Fallback/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/Other selected models run as Chat Coding companions/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/Use Conductor to run a coordinated multi-tool-agent swarm/i);

    await page.locator('.ide-prompt-textarea').fill('[routing-matrix-agent] inspect one file without writing');
    await page.getByRole('button', { name: /Run Agent/i }).last().click();
    await continueGuardedFallbackIfShown(page);

    await latestInvoke(page, 'execute_agent_loop');
    await latestInvoke(page, 'execute_prompt');
    const call = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) => entry.cmd === 'execute_agent_loop');
    });
    expect(call.modelIds).toEqual([LOCAL_MODEL_ID]);
    expect(call.args.input.model_id).toBe(LOCAL_MODEL_ID);
    const companionCall = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) =>
        entry.cmd === 'execute_prompt'
        && String(entry.args?.input?.prompt ?? '').includes('Chat Coding companion')
      );
    });
    expect(companionCall.modelIds).toEqual([API_WORKER_ID]);
    expect(companionCall.args.input.model_ids).toEqual([API_WORKER_ID]);
    expect(companionCall.args.input.prompt).toContain('Primary tool agent: Local Llama');
  });

  test('Manual Agent Coding saves plain-text file output when a local model skips tool calls', async ({ page }) => {
    await setupRoutingHarness(page, {
      mode: 'manual',
      submode: 'agent',
      localIds: [LOCAL_MODEL_ID],
      onlineIds: [],
      conductorId: null,
    });

    const writeFiles = page.getByLabel(/Write files/i);
    if (!(await writeFiles.isChecked().catch(() => true))) {
      await writeFiles.check();
    }

    await page.locator('.ide-prompt-textarea').fill('[routing-matrix-agent-plain-html] Make a Basketball.html file with a polished basketball rules page.');
    await page.getByRole('button', { name: /Run Agent/i }).last().click();
    await continueGuardedFallbackIfShown(page);

    await latestInvoke(page, 'execute_agent_loop');
    await expect.poll(async () => {
      const files = await page.evaluate(() => (window as any).__MORE_AI_E2E_CREATED_FILES__ ?? []);
      return files.includes('Basketball.html');
    }, { timeout: 10000 }).toBe(true);

    await expect(page.getByText(/saved 1 file from the response/i)).toBeVisible({ timeout: 10000 });
  });

  test('Manual Agent Coding moves a non-tool model to Chat Coding companion', async ({ page }) => {
    await setupRoutingHarness(page, {
      mode: 'manual',
      submode: 'agent',
      localIds: [LOCAL_MODEL_ID],
      onlineIds: [CHAT_ONLY_MODEL_ID],
      conductorId: null,
    });

    await expect(page.getByTestId('ide-routing-note')).toContainText(/Chat Coding Companion/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/Chat Only Review Model/i);

    await page.locator('.ide-prompt-textarea').fill('[routing-matrix-chat-only-agent] inspect one file without writing');
    await page.getByRole('button', { name: /Run Agent/i }).last().click();
    await continueGuardedFallbackIfShown(page);

    await latestInvoke(page, 'execute_agent_loop');
    await latestInvoke(page, 'execute_prompt');
    const agentCall = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) => entry.cmd === 'execute_agent_loop');
    });
    expect(agentCall.modelIds).toEqual([LOCAL_MODEL_ID]);
    expect(agentCall.args.input.model_id).toBe(LOCAL_MODEL_ID);
    const companionCall = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) =>
        entry.cmd === 'execute_prompt'
        && String(entry.args?.input?.prompt ?? '').includes('Chat Coding companion')
      );
    });
    expect(companionCall.modelIds).toEqual([CHAT_ONLY_MODEL_ID]);
    expect(companionCall.args.input.model_ids).toEqual([CHAT_ONLY_MODEL_ID]);
    expect(companionCall.args.input.prompt).toContain('You cannot call IDE tools');
  });

  test('Manual Agent Coding does not let a first-selected chat-only model block a later tool agent', async ({ page }) => {
    await setupRoutingHarness(page, {
      mode: 'manual',
      submode: 'agent',
      localIds: [CHAT_ONLY_MODEL_ID],
      onlineIds: [API_WORKER_ID],
      conductorId: null,
    });

    await expect(page.getByTestId('ide-routing-note')).toContainText(/DeepSeek V4 Flash.*Primary Printed Tool Fallback/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/Chat Only Review Model.*Chat Coding Companion/i);

    await page.locator('.ide-prompt-textarea').fill('[routing-matrix-chat-only-first] inspect one file without writing');
    await page.getByRole('button', { name: /Run Agent/i }).last().click();
    await expect(page.getByRole('button', { name: /Switch to Chat Coding/i })).toBeHidden();
    await continueGuardedFallbackIfShown(page);

    await latestInvoke(page, 'execute_agent_loop');
    await latestInvoke(page, 'execute_prompt');
    const agentCall = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) => entry.cmd === 'execute_agent_loop');
    });
    expect(agentCall.modelIds).toEqual([API_WORKER_ID]);
    expect(agentCall.args.input.model_id).toBe(API_WORKER_ID);
    const companionCall = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) =>
        entry.cmd === 'execute_prompt'
        && String(entry.args?.input?.prompt ?? '').includes('Chat Coding companion')
      );
    });
    expect(companionCall.modelIds).toEqual([CHAT_ONLY_MODEL_ID]);
  });

  test('Manual Agent Coding starts read-only tool primary with chat companions when Write Files is on', async ({ page }) => {
    await setupRoutingHarness(page, {
      mode: 'manual',
      submode: 'agent',
      localIds: [CHAT_ONLY_MODEL_ID],
      onlineIds: [READ_ONLY_TOOL_ID],
      conductorId: null,
    });

    await page.getByLabel(/Write files/i).check();
    await page.locator('.ide-prompt-textarea').fill('[routing-matrix-read-only-primary] inspect one file with chat review');
    await page.getByRole('button', { name: /Run Agent/i }).last().click();
    await expect(page.getByRole('button', { name: /Switch to Chat Coding/i })).toBeHidden();
    await expect(page.getByRole('button', { name: /Start Read-Only Tool Agent/i })).toBeHidden();

    await latestInvoke(page, 'execute_agent_loop');
    await latestInvoke(page, 'execute_prompt');
    const agentCall = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) => entry.cmd === 'execute_agent_loop');
    });
    expect(agentCall.modelIds).toEqual([READ_ONLY_TOOL_ID]);
    expect(agentCall.args.input.model_id).toBe(READ_ONLY_TOOL_ID);
    expect(agentCall.args.input.allow_write).toBe(false);
    const companionCall = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) =>
        entry.cmd === 'execute_prompt'
        && String(entry.args?.input?.prompt ?? '').includes('Chat Coding companion')
      );
    });
    expect(companionCall.modelIds).toEqual([CHAT_ONLY_MODEL_ID]);
  });

  test('Manual Agent Coding does not promote a missing local tag to primary tool agent', async ({ page }) => {
    await setupRoutingHarness(page, {
      mode: 'manual',
      submode: 'agent',
      localIds: [MISSING_LOCAL_TOOL_ID],
      onlineIds: [CHAT_ONLY_MODEL_ID],
      conductorId: null,
    });

    await expect(page.getByTestId('ide-routing-note')).toContainText(/Agent Mode needs one runnable tool agent/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/Qwen3 4B Function Calling Pro.*Chat Coding Companion/i);

    await page.locator('.ide-prompt-textarea').fill('[routing-matrix-missing-local] inspect one file without writing');
    await page.getByRole('button', { name: /Run Agent/i }).last().click();

    await expect(page.getByText(/No selected model can start Agent Mode/i).first()).toBeVisible({ timeout: 10000 });
    const agentCallCount = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return log.filter((entry: any) => entry.cmd === 'execute_agent_loop').length;
    });
    expect(agentCallCount).toBe(0);
  });

  test('Conductor routes selected local and API workers as a tool swarm', async ({ page }) => {
    await setupRoutingHarness(page, {
      mode: 'conductor',
      localIds: [LOCAL_MODEL_ID],
      onlineIds: [API_WORKER_ID],
      conductorId: API_CONDUCTOR_ID,
    });

    await expect(page.getByTestId('ide-routing-note')).toContainText(/Conductor will coordinate 2 selected workers/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/Local Llama/i);
    await expect(page.getByTestId('ide-routing-note')).toContainText(/DeepSeek V4 Flash/i);

    await page.locator('.ide-agent-console .ide-prompt-textarea').fill('[routing-matrix-conductor] coordinate local and API workers on a tiny audit');
    await page.getByRole('button', { name: /Send Conductor prompt/i }).last().click();

    await latestInvoke(page, 'execute_conductor_session');
    const call = await page.evaluate(() => {
      const log = (window as any).__MORE_AI_E2E_INVOKE_LOG__ ?? [];
      return [...log].reverse().find((entry: any) => entry.cmd === 'execute_conductor_session');
    });
    expect(call.args.conductorModelId).toBe(API_CONDUCTOR_ID);
    expect(call.args.workerModelIds).toContain(LOCAL_MODEL_ID);
    expect(call.args.workerModelIds).toContain(API_WORKER_ID);
  });
});
