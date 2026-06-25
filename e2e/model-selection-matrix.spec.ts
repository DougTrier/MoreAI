import { test, expect, type Page, type Locator } from '@playwright/test';
import { navigateByEvent, setupApp } from './helpers';

const MATRIX_MODEL_IDS = {
  ollamaExact: 'matrix-ollama-exact',
  lmStudioHealthy: 'matrix-lmstudio-healthy',
  lmStudioMissing: 'matrix-lmstudio-missing-endpoint',
  vllmHealthy: 'matrix-vllm-healthy',
  reservedBitnet: 'matrix-bitnet-reserved',
  disabled: 'matrix-disabled',
  deprecated: 'matrix-deprecated',
  offline: 'matrix-offline',
  imageOnly: 'matrix-image-only',
  audioOnly: 'matrix-audio-only',
  directFree: 'matrix-direct-free',
  directPaid: 'matrix-direct-paid',
  openRouterFree: 'matrix-openrouter-free',
  testAdapter: 'matrix-test-adapter',
} as const;

const SAFE_NO_MONEY_MODEL_IDS = [
  MATRIX_MODEL_IDS.ollamaExact,
  MATRIX_MODEL_IDS.lmStudioHealthy,
  MATRIX_MODEL_IDS.vllmHealthy,
  MATRIX_MODEL_IDS.directFree,
  MATRIX_MODEL_IDS.openRouterFree,
  MATRIX_MODEL_IDS.testAdapter,
];

function matrixModel(overrides: Record<string, unknown>) {
  const id = String(overrides.id);
  return {
    id,
    display_name: overrides.display_name ?? id,
    provider_type: overrides.provider_type ?? 'ollama',
    source_class: overrides.source_class ?? 'local_llm',
    endpoint_url: overrides.endpoint_url ?? '',
    api_key_ref: overrides.api_key_ref ?? '',
    key_hint: overrides.key_hint ?? '',
    model_name: overrides.model_name ?? id,
    enabled: overrides.enabled ?? true,
    supports_streaming: overrides.supports_streaming ?? true,
    cert_fingerprint: null,
    health_status: overrides.health_status ?? 'online',
    last_seen_at: '2026-06-14T00:00:00Z',
    last_latency_ms: overrides.last_latency_ms ?? 42,
    availability_status: overrides.availability_status ?? 'available',
    deprecated_at: null,
    deprecated_reason: null,
    cost_tier: overrides.cost_tier ?? 'free',
    shareable: false,
    max_context_tokens: overrides.max_context_tokens ?? 8192,
    supports_vision: overrides.supports_vision ?? false,
    pricing_url: overrides.pricing_url ?? null,
    input_cost_per_mtok: overrides.input_cost_per_mtok ?? null,
    output_cost_per_mtok: overrides.output_cost_per_mtok ?? null,
    created_at: '2026-06-14T00:00:00Z',
    updated_at: '2026-06-14T00:00:00Z',
    selection_status: overrides.selection_status ?? 'selectable',
    last_verified_at: '2026-06-14T00:00:00Z',
    effective_context_tokens: overrides.effective_context_tokens ?? 8192,
    context_safety_margin_pct: 15,
    role_badges: overrides.role_badges ?? [],
    use_case_tags: overrides.use_case_tags ?? ['chat'],
    ...overrides,
  };
}

const MODEL_MATRIX = [
  matrixModel({
    id: MATRIX_MODEL_IDS.ollamaExact,
    display_name: 'Ollama my_model:latest',
    provider_type: 'ollama',
    source_class: 'local_llm',
    model_name: 'my_model:latest',
    endpoint_url: '',
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.lmStudioHealthy,
    display_name: 'LM Studio Local GGUF',
    provider_type: 'lm_studio',
    source_class: 'local_llm',
    model_name: 'lm-studio-local.Q4_K_M.gguf',
    endpoint_url: 'http://127.0.0.1:1234/v1',
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.vllmHealthy,
    display_name: 'vLLM Local Server',
    provider_type: 'vllm',
    source_class: 'local_llm',
    model_name: 'vllm-fixture',
    endpoint_url: 'http://127.0.0.1:8000/v1',
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.lmStudioMissing,
    display_name: 'LM Studio Missing Endpoint',
    provider_type: 'lm_studio',
    source_class: 'local_llm',
    model_name: 'missing-endpoint.Q4_K_M.gguf',
    endpoint_url: '',
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.reservedBitnet,
    display_name: 'BitNet Voice Reserved',
    provider_type: 'llama_cpp',
    source_class: 'local_llm',
    model_name: 'bitnet-voice-reserved.gguf',
    endpoint_url: 'http://127.0.0.1:11435',
    selection_status: 'reserved',
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.disabled,
    display_name: 'Disabled Local Model',
    enabled: false,
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.deprecated,
    display_name: 'Deprecated Local Model',
    availability_status: 'deprecated',
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.offline,
    display_name: 'Offline Local Model',
    health_status: 'offline',
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.imageOnly,
    display_name: 'Image Only Diffusion',
    provider_type: 'local_diffusion',
    source_class: 'local_image',
    model_name: 'sdxl-fixture.safetensors',
    use_case_tags: ['image_generation'],
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.audioOnly,
    display_name: 'Audio Only Music Model',
    provider_type: 'custom_openai',
    source_class: 'local_audio',
    model_name: 'musicgen-fixture',
    endpoint_url: 'http://127.0.0.1:7860',
    use_case_tags: ['music_generation', 'audio'],
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.directFree,
    display_name: 'Direct Free API Model',
    provider_type: 'openai',
    source_class: 'online_api',
    model_name: 'gpt-free-fixture',
    endpoint_url: 'https://api.openai.com/v1',
    api_key_ref: 'openai_key',
    key_hint: '...free',
    cost_tier: 'free',
    input_cost_per_mtok: 0,
    output_cost_per_mtok: 0,
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.openRouterFree,
    display_name: 'OpenRouter Free API Model',
    provider_type: 'openrouter',
    source_class: 'online_api',
    model_name: 'openai/gpt-free-fixture:free',
    endpoint_url: 'https://openrouter.ai/api/v1',
    api_key_ref: 'openrouter_key',
    key_hint: '...free',
    cost_tier: 'free',
    input_cost_per_mtok: 0,
    output_cost_per_mtok: 0,
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.directPaid,
    display_name: 'Direct Paid API Model',
    provider_type: 'anthropic',
    source_class: 'online_api',
    model_name: 'claude-paid-fixture',
    endpoint_url: 'https://api.anthropic.com',
    api_key_ref: 'anthropic_key',
    key_hint: '...paid',
    cost_tier: 'paid',
    input_cost_per_mtok: 3,
    output_cost_per_mtok: 15,
  }),
  matrixModel({
    id: MATRIX_MODEL_IDS.testAdapter,
    display_name: 'Test Adapter Chat Model',
    provider_type: 'test_adapter',
    source_class: 'online_api',
    model_name: 'test-adapter-chat',
    endpoint_url: 'mock://models/test-adapter',
    cost_tier: 'free',
  }),
];

function modelRow(scope: Locator, id: string) {
  return scope.locator(`[data-testid="model-list-row"][data-model-id="${id}"]`);
}

function modelBarButton(scope: Locator, label: string) {
  const titlePrefix = label === 'AI Web' ? 'API' : label;
  return scope.locator(`button.model-bar-btn[title^="${titlePrefix}"]`).first();
}

async function installMatrix(page: Page) {
  await page.addInitScript(({ models, safeIds }) => {
    window.__MORE_AI_E2E_MODEL_MATRIX__ = models;
    window.__MORE_AI_E2E_SAFE_MODEL_IDS__ = safeIds;
    window.__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    window.__MORE_AI_E2E_INVOKE_LOG__ = [];
    localStorage.setItem('bee_talk_to_api_model_ids', JSON.stringify([
      'matrix-direct-free',
      'matrix-openrouter-free',
      'matrix-direct-paid',
    ]));
    localStorage.setItem('chat_local_model_ids', JSON.stringify([]));
    localStorage.setItem('chat_online_model_ids', JSON.stringify([]));
    localStorage.removeItem('chat_peer_model_id');
    localStorage.setItem('p2p_local_model_ids', JSON.stringify([]));
    localStorage.setItem('p2p_online_model_ids', JSON.stringify([]));
    localStorage.removeItem('p2p_peer_model_id');
    localStorage.setItem('coe_brain_mode', 'inherit');
    localStorage.setItem('coe_override_active', 'false');
    localStorage.removeItem('coe_brain_id');
  }, { models: MODEL_MATRIX, safeIds: SAFE_NO_MONEY_MODEL_IDS });
}

async function setupMatrixApp(page: Page) {
  await installMatrix(page);
  await setupApp(page, { waitForWorkspace: false });
  await navigateByEvent(page, 'chat');
  await expect(page.locator('.chat-model-bar').first()).toBeVisible({ timeout: 60000 });
}

async function readInvokeLog(page: Page) {
  return page.evaluate(() => window.__MORE_AI_E2E_INVOKE_LOG__ ?? []);
}

test.describe('no-money model selection matrix', () => {
  // This matrix deliberately runs serially: every case installs the same
  // no-money Tauri bridge, navigates through the lazy Chat workspace first,
  // and then asserts selector behavior. Parallel cold starts can bottleneck on
  // the same Vite lazy chunk before any model-selection assertion runs.
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {
    await setupMatrixApp(page);
  });

  test('Chat exposes runnable local/free API routes and hides unsafe or wrong-purpose rows', async ({ page }) => {
    const modelBar = page.locator('main .chat-model-bar').first();

    await modelBarButton(modelBar, 'Local').click();
    const localPopup = page.locator('.chat-model-centered-popup', { hasText: 'Local Models' }).last();
    await expect(modelRow(localPopup, MATRIX_MODEL_IDS.ollamaExact)).toBeVisible();
    await expect(modelRow(localPopup, MATRIX_MODEL_IDS.lmStudioHealthy)).toBeVisible();
    await expect(modelRow(localPopup, MATRIX_MODEL_IDS.vllmHealthy)).toBeVisible();

    for (const hiddenId of [
      MATRIX_MODEL_IDS.lmStudioMissing,
      MATRIX_MODEL_IDS.reservedBitnet,
      MATRIX_MODEL_IDS.disabled,
      MATRIX_MODEL_IDS.deprecated,
      MATRIX_MODEL_IDS.offline,
      MATRIX_MODEL_IDS.imageOnly,
      MATRIX_MODEL_IDS.audioOnly,
    ]) {
      await expect(modelRow(localPopup, hiddenId)).toHaveCount(0);
    }

    await modelRow(localPopup, MATRIX_MODEL_IDS.ollamaExact).click();
    await expect(modelRow(localPopup, MATRIX_MODEL_IDS.ollamaExact)).toHaveClass(/chat-online-row--active/);
    await localPopup.locator('.model-select-panel-close').click();
    await expect(localPopup).toBeHidden();

    await modelBarButton(modelBar, 'AI Web').click();
    const apiPopup = page.locator('.chat-online-model-popover', { hasText: 'Add API Models to Chat' }).last();
    await expect(modelRow(apiPopup, MATRIX_MODEL_IDS.directFree)).toBeVisible();
    await expect(modelRow(apiPopup, MATRIX_MODEL_IDS.directPaid)).toBeVisible();
    await expect(modelRow(apiPopup, MATRIX_MODEL_IDS.directFree)).toContainText(/Free|Direct/i);
    await apiPopup.locator('.model-select-panel-close').click();
    await expect(apiPopup).toBeHidden();

    await modelBarButton(modelBar, 'OpenRouter').click();
    const openRouterPopup = page.locator('.chat-online-model-popover', { hasText: 'OpenRouter Models' }).last();
    await expect(modelRow(openRouterPopup, MATRIX_MODEL_IDS.openRouterFree)).toBeVisible();
    await expect(modelRow(openRouterPopup, MATRIX_MODEL_IDS.openRouterFree)).toContainText(/Free|OpenRouter/i);
    await openRouterPopup.locator('.model-select-panel-close').click();
    await expect(openRouterPopup).toBeHidden();

    await page.locator('.chat-prompt-input').fill('Matrix no-money route test');
    await page.locator('.btn-send').click();
    await expect.poll(async () => {
      const log = await readInvokeLog(page);
      return log.filter(entry => entry.cmd === 'execute_prompt').length;
    }).toBeGreaterThan(0);

    const log = await readInvokeLog(page);
    const executed = log.find(entry => entry.cmd === 'execute_prompt');
    expect(executed?.mocked).toBe(true);
    expect(executed?.modelIds).toContain(MATRIX_MODEL_IDS.ollamaExact);
    expect(log.every(entry => entry.mocked)).toBe(true);
  });

  test('Talk To and COE preserve exact Ollama identity while showing configured API choices', async ({ page }) => {
    await page.getByTestId('coe-brain-mode-select').selectOption('inherit');

    await page.getByTestId('talk-to-selector-button').click();
    const menu = page.getByTestId('talk-to-menu');
    await expect(menu.locator('[data-talk-to-id="ollama:my_model%3Alatest"]')).toBeVisible();
    await expect(menu.locator(`[data-talk-to-id="${MATRIX_MODEL_IDS.directFree}"]`)).toBeVisible();
    await expect(menu.locator(`[data-talk-to-id="${MATRIX_MODEL_IDS.openRouterFree}"]`)).toBeVisible();

    await menu.locator('[data-talk-to-id="ollama:my_model%3Alatest"]').click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('bee_talk_to_active'))).toBe('ollama:my_model%3Alatest');
    await expect(page.getByTestId('talk-to-selector-button')).toHaveAttribute('data-active-talk-to-id', 'ollama:my_model%3Alatest');

    await page.getByTestId('coe-brain-mode-select').selectOption('dedicated');
    await expect(page.getByTestId('coe-brain-select')).toContainText('Ollama my_model:latest');
    await page.getByTestId('coe-brain-select').selectOption('ollama:my_model%3Alatest');
    await expect(page.getByTestId('coe-brain-select')).toHaveValue('ollama:my_model%3Alatest');
  });

  test('Colosseum, Orchestra, and Swarm setup controls exclude unsafe defaults', async ({ page }) => {
    await navigateByEvent(page, 'colosseum');
    await expect(page.locator('.colosseum-workspace')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /Start First Match/i }).click();

    const colosseumSelect = page.getByTestId('colosseum-agent-model-select');
    await expect(colosseumSelect).toBeVisible();
    const colosseumOptions = await colosseumSelect.locator('option').evaluateAll(options =>
      options.map(option => ({ value: (option as HTMLOptionElement).value, text: option.textContent ?? '' })),
    );
    expect(colosseumOptions.map(option => option.value)).toEqual(expect.arrayContaining([
      MATRIX_MODEL_IDS.ollamaExact,
      MATRIX_MODEL_IDS.directFree,
      MATRIX_MODEL_IDS.openRouterFree,
    ]));
    for (const blockedId of [MATRIX_MODEL_IDS.lmStudioMissing, MATRIX_MODEL_IDS.reservedBitnet, MATRIX_MODEL_IDS.imageOnly, MATRIX_MODEL_IDS.audioOnly]) {
      expect(colosseumOptions.map(option => option.value)).not.toContain(blockedId);
    }

    await colosseumSelect.selectOption(MATRIX_MODEL_IDS.directFree);
    await page.getByTestId('colosseum-start-match-button').click();
    await expect.poll(async () => {
      const log = await readInvokeLog(page);
      return log.filter(entry => entry.cmd === 'start_colosseum_match').length;
    }).toBe(1);
    let log = await readInvokeLog(page);
    expect(log.find(entry => entry.cmd === 'start_colosseum_match')?.modelIds).toContain(MATRIX_MODEL_IDS.directFree);
    await page.locator('.bj2-header__close').click();
    await expect(page.locator('.col-viewer')).toHaveCount(0);

    await navigateByEvent(page, 'orchestra');
    await page.getByRole('button', { name: /Configure Roles/i }).click();
    await expect(page.locator('.orchestra-model-select').first()).toBeVisible({ timeout: 10000 });
    await page.locator('.orchestra-model-select [data-testid="model-select-trigger"]').first().click();
    const orchestraPanel = page.locator('.ms-panel').last();
    await expect(orchestraPanel.locator(`[data-model-id="${MATRIX_MODEL_IDS.ollamaExact}"]`)).toBeVisible();
    await expect(orchestraPanel.locator(`[data-model-id="${MATRIX_MODEL_IDS.lmStudioMissing}"]`)).toHaveCount(0);
    await expect(orchestraPanel.locator(`[data-model-id="${MATRIX_MODEL_IDS.imageOnly}"]`)).toHaveCount(0);
    await page.keyboard.press('Escape');

    await navigateByEvent(page, 'swarm');
    const swarmWorkspace = page.locator('.swarm-workspace').first();
    await expect(swarmWorkspace).toBeVisible({ timeout: 10000 });
    await swarmWorkspace.locator('[data-testid="model-select-trigger"]').first().click();
    const swarmPanel = page.locator('.ms-panel').last();
    await expect(swarmPanel.locator(`[data-model-id="${MATRIX_MODEL_IDS.directFree}"]`)).toBeVisible();
    await expect(swarmPanel.locator(`[data-model-id="${MATRIX_MODEL_IDS.reservedBitnet}"]`)).toHaveCount(0);

    await page.evaluate(async () => {
      await window.__TAURI_INTERNALS__.invoke('execute_agent_loop', {
        input: { model_id: 'matrix-ollama-exact', prompt: 'safe mocked agent loop', session_id: 'matrix-agent' },
      });
    });
    await expect.poll(async () => {
      log = await readInvokeLog(page);
      return log.some(entry => entry.cmd === 'execute_agent_loop' && entry.modelIds.includes(MATRIX_MODEL_IDS.ollamaExact));
    }).toBe(true);
  });

  test('P2P and Catalog display route-aware local/API model choices without live paid execution', async ({ page }) => {
    await navigateByEvent(page, 'p2p');
    const p2pWorkspace = page.locator('.p2p-workspace-container').first();
    await expect(p2pWorkspace).toBeVisible({ timeout: 10000 });
    await modelBarButton(p2pWorkspace.locator('.chat-model-bar'), 'Local').click();
    await expect(page.locator('.chat-online-row', { hasText: 'Ollama my_model:latest' }).first()).toBeVisible();
    await page.keyboard.press('Escape');

    await navigateByEvent(page, 'catalog');
    const catalog = page.getByTestId('catalog-workspace');
    await expect(catalog).toBeVisible({ timeout: 10000 });
    await expect(catalog).toContainText('Direct Free API Model');
    await expect(catalog).toContainText('OpenRouter Free API Model');

    const blocked = await page.evaluate(async () => {
      try {
        await window.__TAURI_INTERNALS__.invoke('execute_prompt', {
          input: { model_ids: ['matrix-direct-paid'], prompt: 'should be blocked in no-money automation', session_id: 'paid-block' },
        });
        return false;
      } catch {
        return true;
      }
    });
    expect(blocked).toBe(true);
  });
});
