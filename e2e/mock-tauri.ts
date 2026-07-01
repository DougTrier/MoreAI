// e2e/mock-tauri.ts — Tauri IPC bridge for Playwright tests
type FirstRunE2EProfile =
  | 'no-model'
  | 'existing-ollama'
  | 'existing-lmstudio-gguf'
  | 'existing-hf-gguf'
  | 'no-gpu'
  | 'offline'
  | 'skipped-starter'
  | 'returning-user';
type ProjectContextE2EProfile = 'default' | 'empty' | 'large-edge';

declare global {
  interface Window {
    __TAURI_INTERNALS__: any;
    __TAURI_MOCK_LISTENERS__: any;
    __MORE_AI_E2E_MODEL_MATRIX__?: any[];
    __MORE_AI_E2E_SAFE_MODEL_IDS__?: string[];
    __MORE_AI_E2E_STRICT_NO_MONEY__?: boolean;
    __MORE_AI_E2E_INVOKE_LOG__?: Array<{ cmd: string; args?: any; modelIds: string[]; mocked: boolean }>;
    __MORE_AI_E2E_FIRST_RUN_PROFILE__?: FirstRunE2EProfile;
    __MORE_AI_E2E_IDE_AUDIT__?: boolean;
    __MORE_AI_E2E_CREATED_FILES__?: string[];
    __MORE_AI_E2E_FILE_OPS__?: Array<{ op: string; path?: string; from?: string; to?: string; contentLength?: number }>;
    __MORE_AI_E2E_CMD_APPROVALS__?: Array<{ token: string; approved: boolean }>;
    __MORE_AI_E2E_PENDING_CMD_SESSION__?: { sessionId: string; command: string };
    __MORE_AI_E2E_CONDUCTOR_CALL__?: any;
    __MORE_AI_E2E_PROJECT_CONTEXT__?: any;
    __MORE_AI_E2E_PROJECT_CONTEXT_PROFILE__?: ProjectContextE2EProfile;
    __MORE_AI_E2E_PROJECT_CONTEXT_STRESS_ACTIVE__?: boolean;
    __MORE_AI_E2E_PROJECT_CONTEXT_STRESS_COUNT__?: number;
    __MORE_AI_E2E_RESOURCE_STRESS__?: boolean;
    __MORE_AI_E2E_RESOURCE_STRESS_COUNT__?: number;
    __MORE_AI_E2E_LOCAL_STRESS_MODELS__?: boolean;
    __MORE_AI_E2E_GITHUB_TOKEN_CONFIGURED__?: boolean;
    __MORE_AI_E2E_FIRST_RUN_INSTALLED_MODELS__?: string[];
    __MORE_AI_E2E_FIRST_RUN_LOCAL_ASSETS__?: any[];
    __MORE_AI_E2E_OLLAMA_RUNNING__?: boolean;
    __MORE_AI_E2E_SETUP_DOWNLOAD_HOLD_MS__?: number;
    __MORE_AI_E2E_SETUP_DOWNLOAD_FAIL_ONCE__?: boolean;
    __MORE_AI_E2E_SETUP_CANCELS__?: string[];
  }
}

export function mockTauriIPC() {
  window.__TAURI_INTERNALS__ = window.__TAURI_INTERNALS__ || {};
  window.__TAURI_MOCK_LISTENERS__ = {};
  const now = () => new Date().toISOString();
  const defaultModels = () => [
    { id: 'test-1', display_name: 'Test Bridge', provider_type: 'bridge', source_class: 'bridge', enabled: true, selection_status: 'selectable', model_name: 'bridge-1', endpoint_url: '', api_key_ref: '', key_hint: '', supports_streaming: true, cert_fingerprint: null, health_status: 'online', last_seen_at: null, last_latency_ms: null, cost_tier: 'free', shareable: false, max_context_tokens: null, supports_vision: false, pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: now(), updated_at: now(), availability_status: 'available', last_verified_at: now(), effective_context_tokens: null, context_safety_margin_pct: null, role_badges: [], use_case_tags: ['chat'] },
    { id: 'test-2', display_name: 'Local Llama', provider_type: 'ollama', source_class: 'local_llm', enabled: true, selection_status: 'selectable', model_name: 'llama-3', endpoint_url: '', api_key_ref: '', key_hint: '', supports_streaming: true, cert_fingerprint: null, health_status: 'online', last_seen_at: null, last_latency_ms: null, cost_tier: 'free', shareable: false, max_context_tokens: null, supports_vision: false, pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: now(), updated_at: now(), availability_status: 'available', last_verified_at: now(), effective_context_tokens: null, context_safety_margin_pct: null, role_badges: [], use_case_tags: ['chat'] },
  ];
  const firstRunProfile = () => window.__MORE_AI_E2E_FIRST_RUN_PROFILE__;
  const e2eModel = (overrides: any) => ({
    id: overrides.id,
    display_name: overrides.display_name,
    provider_type: overrides.provider_type,
    source_class: overrides.source_class ?? 'local_llm',
    enabled: overrides.enabled ?? true,
    selection_status: overrides.selection_status ?? 'selectable',
    model_name: overrides.model_name ?? overrides.id,
    endpoint_url: overrides.endpoint_url ?? '',
    api_key_ref: overrides.api_key_ref ?? '',
    key_hint: overrides.key_hint ?? '',
    supports_streaming: overrides.supports_streaming ?? true,
    cert_fingerprint: null,
    health_status: overrides.health_status ?? 'online',
    last_seen_at: now(),
    last_latency_ms: overrides.last_latency_ms ?? 35,
    cost_tier: overrides.cost_tier ?? 'free',
    shareable: false,
    max_context_tokens: overrides.max_context_tokens ?? 8192,
    supports_vision: overrides.supports_vision ?? false,
    pricing_url: null,
    input_cost_per_mtok: overrides.input_cost_per_mtok ?? 0,
    output_cost_per_mtok: overrides.output_cost_per_mtok ?? 0,
    created_at: now(),
    updated_at: now(),
    availability_status: overrides.availability_status ?? 'available',
    last_verified_at: now(),
    effective_context_tokens: overrides.effective_context_tokens ?? 8192,
    context_safety_margin_pct: 15,
    role_badges: overrides.role_badges ?? ['first-run'],
    use_case_tags: overrides.use_case_tags ?? ['chat'],
  });
  const ideAuditModels = () => [
    e2eModel({
      id: 'test-2',
      display_name: 'Local Llama',
      provider_type: 'ollama',
      source_class: 'local_llm',
      model_name: 'llama-3',
      endpoint_url: 'http://127.0.0.1:11434',
      cost_tier: 'free',
      max_context_tokens: 8_192,
      effective_context_tokens: 7_000,
      role_badges: ['local', 'chat', 'code'],
      use_case_tags: ['chat', 'code'],
    }),
    e2eModel({
      id: 'qwen3-function-pro-ollama-missing',
      display_name: 'Qwen3 4B Function Calling Pro',
      provider_type: 'ollama',
      source_class: 'local_llm',
      model_name: 'Qwen3-4B-Function-Calling-Pro',
      endpoint_url: 'http://127.0.0.1:11434',
      role_badges: ['local', 'code', 'tools'],
      use_case_tags: ['chat', 'code', 'tools'],
    }),
    e2eModel({
      id: 'deepseek-v4-pro-openrouter-free',
      display_name: 'DeepSeek V4 Pro (OpenRouter free)',
      provider_type: 'openrouter',
      source_class: 'online_api',
      model_name: 'deepseek/deepseek-v4-pro:free',
      api_key_ref: 'openrouter_api_key',
      cost_tier: 'free',
      max_context_tokens: 1_000_000,
      effective_context_tokens: 900_000,
      role_badges: ['conductor', 'chat', 'code'],
      use_case_tags: ['chat', 'code', 'reasoning', 'tools'],
    }),
    e2eModel({
      id: 'deepseek-v4-flash-openrouter-free',
      display_name: 'DeepSeek V4 Flash (OpenRouter free)',
      provider_type: 'openrouter',
      source_class: 'online_api',
      model_name: 'deepseek/deepseek-v4-flash:free',
      api_key_ref: 'openrouter_api_key',
      cost_tier: 'free',
      max_context_tokens: 128_000,
      effective_context_tokens: 108_000,
      role_badges: ['chat', 'code'],
      use_case_tags: ['chat', 'code', 'tools'],
    }),
    e2eModel({
      id: 'chat-only-review-openrouter-free',
      display_name: 'Chat Only Review Model (OpenRouter free)',
      provider_type: 'openrouter',
      source_class: 'online_api',
      model_name: 'mock/chat-only-review:free',
      api_key_ref: 'openrouter_api_key',
      cost_tier: 'free',
      max_context_tokens: 32_000,
      effective_context_tokens: 28_000,
      role_badges: ['chat', 'review'],
      use_case_tags: ['chat', 'code'],
    }),
    e2eModel({
      id: 'read-only-tool-openrouter-free',
      display_name: 'Read-Only Tool Model (OpenRouter free)',
      provider_type: 'openrouter',
      source_class: 'online_api',
      model_name: 'mock/read-only-tool:free',
      api_key_ref: 'openrouter_api_key',
      cost_tier: 'free',
      max_context_tokens: 64_000,
      effective_context_tokens: 58_000,
      role_badges: ['tools', 'read-only'],
      use_case_tags: ['chat', 'code', 'tools'],
    }),
    e2eModel({
      id: 'qwen-code-free-openrouter',
      display_name: 'Qwen Code Free (OpenRouter)',
      provider_type: 'openrouter',
      source_class: 'online_api',
      model_name: 'qwen/qwen-2.5-coder-32b-instruct:free',
      api_key_ref: 'openrouter_api_key',
      cost_tier: 'free',
      max_context_tokens: 128_000,
      role_badges: ['chat', 'code'],
      use_case_tags: ['chat', 'code', 'tools'],
    }),
    e2eModel({
      id: 'offline-deprecated-paid-model',
      display_name: 'Offline Deprecated Paid Model',
      provider_type: 'openai',
      source_class: 'online_api',
      model_name: 'paid/offline-deprecated',
      cost_tier: 'premium',
      selection_status: 'deprecated',
      availability_status: 'deprecated',
      health_status: 'offline',
      role_badges: ['chat', 'code'],
      use_case_tags: ['chat', 'code'],
    }),
  ];
  const localStressModels = () => [
    e2eModel({
      id: 'qwen3-function-pro-ollama-missing',
      display_name: 'Qwen3 4B Function Calling Pro',
      provider_type: 'ollama',
      source_class: 'local_llm',
      model_name: 'Qwen3-4B-Function-Calling-Pro',
      endpoint_url: 'http://127.0.0.1:11434',
      role_badges: ['local', 'code', 'tools'],
      use_case_tags: ['chat', 'code', 'tools'],
    }),
    e2eModel({
      id: 'qwen3-function-pro-llamacpp',
      display_name: 'Qwen3 4B Function Calling Pro llama.cpp',
      provider_type: 'llama_cpp',
      source_class: 'local_llm',
      model_name: 'Qwen3-4B-Function-Calling-Pro',
      role_badges: ['local', 'code', 'tools'],
      use_case_tags: ['chat', 'code', 'tools'],
    }),
    e2eModel({
      id: 'qwen3-empty-response',
      display_name: 'Qwen3.5 9b',
      provider_type: 'ollama',
      source_class: 'local_llm',
      model_name: 'qwen3.5:9b',
      endpoint_url: 'http://127.0.0.1:11434',
      role_badges: ['local', 'chat'],
      use_case_tags: ['chat', 'code'],
    }),
    ...Array.from({ length: 18 }, (_, index) => e2eModel({
      id: `stress-local-${index + 1}`,
      display_name: [
        'Phi3 medium',
        'Qwen',
        'Qwen2.5 14b-instruct-q6_K',
        'Qwen2.5 7b-instruct-q6_K',
        'Qwen2.5 Coder 14b',
        'Qwen2.5 Coder 32b',
        'Qwen3 14b',
        'Qwopus3.6 27B Coder MTP Q3 K M',
        'Step3.7 flash mtp BF16',
        'llama 3.2 3b instruct',
        'mmpoj F32',
        'phi 3.5 mini instruct',
        'qwen2.5 coder 7b instruct',
        'qwen3.5 18b a3b reap coding heretic v0.i1 Q4_0',
        'trim 3b',
        'Mistral',
        'Nomic Embed Text',
        'Llava 13b',
      ][index],
      provider_type: index % 4 === 0 ? 'llama_cpp' : 'ollama',
      source_class: 'local_llm',
      model_name: [
        'phi3:medium',
        'qwen:latest',
        'qwen2.5:14b-instruct-q6_K',
        'qwen2.5:7b-instruct-q6_K',
        'qwen2.5-coder:14b',
        'qwen2.5-coder:32b',
        'qwen3:14b',
        'Qwopus3.6-27B-Coder-MTP-Q3_K_M',
        'Step3.7-flash-mtp-BF16',
        'llama-3.2-3b-instruct',
        'mmpoj-F32',
        'phi-3.5-mini-instruct',
        'qwen2.5-coder-7b-instruct',
        'qwen3.5-18b-a3b-reap-coding-heretic-v0.i1-Q4_0',
        'trim:3b',
        'mistral:latest',
        'nomic-embed-text:latest',
        'llava:13b',
      ][index],
      role_badges: ['local', 'chat'],
      use_case_tags: ['chat', 'code'],
    })),
  ];
  const firstRunModels = (profile: FirstRunE2EProfile) => {
    const installed = window.__MORE_AI_E2E_FIRST_RUN_INSTALLED_MODELS__ ?? [];
    const installedRows = installed.map((modelName, index) => e2eModel({
      id: `first-run-installed-${index}`,
      display_name: modelName,
      provider_type: 'ollama',
      model_name: modelName,
      endpoint_url: 'http://127.0.0.1:11434',
      role_badges: ['chat', 'ollama', 'installed'],
      use_case_tags: ['chat', 'code', 'ide'],
    }));
    if (profile === 'existing-ollama' || profile === 'returning-user') {
      return [e2eModel({
        id: 'first-run-ollama-gemma',
        display_name: 'Ollama Gemma 2 9B',
        provider_type: 'ollama',
        model_name: 'gemma2:9b',
        endpoint_url: 'http://127.0.0.1:11434',
        role_badges: ['chat', 'ollama'],
      }), ...installedRows];
    }
    return installedRows;
  };
  const modelRows = () => {
    if (Array.isArray(window.__MORE_AI_E2E_MODEL_MATRIX__)) return window.__MORE_AI_E2E_MODEL_MATRIX__!;
    if (window.__MORE_AI_E2E_LOCAL_STRESS_MODELS__) return localStressModels();
    if (window.__MORE_AI_E2E_IDE_AUDIT__) return ideAuditModels();
    const profile = firstRunProfile();
    if (profile) return firstRunModels(profile);
    return defaultModels();
  };
  const firstRunAsset = (profile: FirstRunE2EProfile) => {
    if (profile === 'existing-lmstudio-gguf') {
      return {
        id: 'lmstudio-gemma-gguf',
        source: 'lm_studio',
        path: 'C:\\Users\\Doug\\.cache\\lm-studio\\models\\gemma-2-9b-it.Q4_K_M.gguf',
        filename: 'gemma-2-9b-it.Q4_K_M.gguf',
        state: 'ready_gguf',
        runtime_target: 'llama_cpp',
        capability: 'chat',
        reason: 'LM Studio model file found and can be imported into More AI.',
        next_action: 'Import GGUF',
        size_bytes: 5_800_000_000,
      };
    }
    if (profile === 'existing-hf-gguf') {
      return {
        id: 'huggingface-bitnet-gguf',
        source: 'huggingface_cache',
        path: 'C:\\Users\\Doug\\.cache\\huggingface\\hub\\models--microsoft--bitnet-b1.58-2B-4T-gguf\\snapshots\\e2e\\BitNet-b1.58-2B-4T-I2_S.gguf',
        filename: 'BitNet-b1.58-2B-4T-I2_S.gguf',
        state: 'ready_gguf',
        runtime_target: 'llama_cpp',
        capability: 'chat',
        reason: 'Hugging Face GGUF cache file found and can be imported into More AI.',
        next_action: 'Import GGUF',
        size_bytes: 1_600_000_000,
      };
    }
    return null;
  };
  const firstRunInventory = (profile: FirstRunE2EProfile) => {
    const asset = firstRunAsset(profile);
    const downloadedAssets = window.__MORE_AI_E2E_FIRST_RUN_LOCAL_ASSETS__ ?? [];
    const assets = [...(asset ? [asset] : []), ...downloadedAssets];
    const hasOllama =
      profile === 'existing-ollama'
      || profile === 'returning-user'
      || (window.__MORE_AI_E2E_FIRST_RUN_INSTALLED_MODELS__?.length ?? 0) > 0;
    return {
      huggingface_cache_model_count: profile === 'existing-hf-gguf' ? 1 : 0,
      more_ai_hf_model_count: 0,
      more_ai_managed_model_count: hasOllama ? 1 : 0,
      comfyui_checkpoint_count: 0,
      lm_studio_folder_model_count: profile === 'existing-lmstudio-gguf' ? 1 : 0,
      lm_studio_live_server_count: 0,
      lm_studio_live_model_count: 0,
      discovered_image_asset_count: 0,
      inventory_state_counts: assets.length ? { ready_gguf: assets.length } : {},
      assets,
      scanned_paths: [
        'C:\\Users\\Doug\\.ollama\\models',
        'C:\\Users\\Doug\\.cache\\huggingface',
        'C:\\Users\\Doug\\.cache\\lm-studio\\models',
      ],
    };
  };
  const firstRunBootstrapStatus = () => {
    // General traversal tests exercise the already-usable app shell. First-run
    // edge cases opt in through __MORE_AI_E2E_FIRST_RUN_PROFILE__; without that
    // explicit profile, keep the test bridge in returning-user mode so generic
    // Chat/Settings assertions are not redirected into the setup wizard.
    const profile = firstRunProfile() ?? 'returning-user';
    const hasRunnable =
      profile === 'existing-ollama'
      || profile === 'returning-user'
      || (window.__MORE_AI_E2E_FIRST_RUN_INSTALLED_MODELS__?.length ?? 0) > 0;
    const hasImportable = profile === 'existing-lmstudio-gguf' || profile === 'existing-hf-gguf';
    return {
      completed: hasRunnable,
      starter_required: !hasRunnable,
      notice: hasRunnable
        ? 'More AI found an existing local model and is ready for chat.'
        : hasImportable
          ? 'More AI found local model files that can be imported before downloading anything.'
          : 'No usable local AI model was found yet.',
      inventory: firstRunInventory(profile),
      actions: hasRunnable ? [] : ['open_settings_local_llm'],
      warnings: profile === 'offline' ? ['Network is offline; use local import or offline export.'] : [],
      starter_pack: {
        required: !hasRunnable,
        message: 'Choose an existing model, CPU-safe starter, full Starter Pack, hosted/API route, or skip for now.',
        ollama: {
          runtime: 'ollama',
          model_name: 'llama3.2:3b-instruct',
          label: 'Ollama Llama 3.2 3B Instruct',
          source: 'ollama',
          size_label: '2 GB',
          reason: 'General local chat starter when Ollama is available.',
          installed: hasRunnable,
          runnable_now: hasRunnable,
        },
        llama_cpp: {
          runtime: 'llama_cpp',
          model_name: 'BitNet-b1.58-2B-4T-I2_S.gguf',
          label: 'BitNet b1.58 2B 4T Instruct',
          source: 'huggingface',
          size_label: '1.6 GB',
          reason: 'CPU-safe instruction-tuned starter for machines without a dedicated GPU.',
          installed: false,
          runnable_now: false,
        },
        next_action: 'Open Settings > Local LLM and choose a setup path.',
      },
    };
  };
  const firstRunCatalogue = () => [
    {
      id: 'first-run-bitnet-chat',
      category: 'Chat Models',
      label: 'BitNet b1.58 2B 4T Instruct',
      description: 'CPU-safe instruction-tuned starter for chat, DugBee, and COE.',
      size_label: '1.6 GB',
      source: 'huggingface',
      hf_repo: 'microsoft/BitNet-b1.58-2B-4T-gguf',
      ollama_name: null,
      downloads: 0,
      last_refreshed: now(),
      pinned: 1,
      runtime_target: 'llama_cpp',
      capability_tags: ['chat', 'assistant', 'cpu'],
      input_modalities: ['text'],
      output_modalities: ['text'],
      download_size_bytes: 1_600_000_000,
      installed_size_bytes: 1_600_000_000,
      minimum_ram_mb: 4096,
      recommended_ram_mb: 8192,
      minimum_vram_mb: 0,
      recommended_vram_mb: 0,
      minimum_disk_gb: 2,
      requires_gpu: false,
      cpu_supported: true,
      best_for: ['chat', 'code', 'ide', 'swarm'],
      quality_tier: 'starter',
      source_url: 'https://huggingface.co/microsoft/BitNet-b1.58-2B-4T-gguf',
      license_notes: 'Model license applies.',
      last_verified_at: now(),
      deprecation_status: 'active',
      recommended_replacement: null,
      refresh_source_url: null,
      manifest_source: 'e2e_first_run',
    },
    {
      id: 'first-run-ollama-chat',
      category: 'Chat Models',
      label: 'Llama 3.2 3B Instruct',
      description: 'Small Ollama starter for general local chat when Ollama is selected.',
      size_label: '2 GB',
      source: 'ollama',
      hf_repo: null,
      ollama_name: 'llama3.2:3b-instruct',
      downloads: 0,
      last_refreshed: now(),
      pinned: 1,
      runtime_target: 'ollama',
      capability_tags: ['chat', 'assistant'],
      input_modalities: ['text'],
      output_modalities: ['text'],
      download_size_bytes: 2_000_000_000,
      installed_size_bytes: 2_000_000_000,
      minimum_ram_mb: 4096,
      recommended_ram_mb: 8192,
      minimum_vram_mb: 0,
      recommended_vram_mb: 4096,
      minimum_disk_gb: 3,
      requires_gpu: false,
      cpu_supported: true,
      best_for: ['chat', 'ide'],
      quality_tier: 'starter',
      source_url: 'https://ollama.com/library/llama3.2',
      license_notes: 'Model license applies.',
      last_verified_at: now(),
      deprecation_status: 'active',
      recommended_replacement: null,
      refresh_source_url: null,
      manifest_source: 'e2e_first_run',
    },
  ];
  const recordInvoke = (cmd: string, args: any, modelIds: string[] = []) => {
    const entry = { cmd, args, modelIds, mocked: true };
    window.__MORE_AI_E2E_INVOKE_LOG__ = window.__MORE_AI_E2E_INVOKE_LOG__ || [];
    window.__MORE_AI_E2E_INVOKE_LOG__!.push(entry);
  };
  const normalizeWorkspaceRelative = (workspaceRoot: string, rawPath: string) => {
    const workspace = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    const raw = String(rawPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (/^[a-zA-Z]:\//.test(raw)) {
      return raw.toLowerCase().startsWith(workspace.toLowerCase() + '/')
        ? raw.slice(workspace.length + 1)
        : raw;
    }
    return raw;
  };
  const leafName = (relPath: string) => relPath.split(/[\\/]/).filter(Boolean).pop() ?? relPath;
  const recordFileOp = (op: string, detail: { path?: string; from?: string; to?: string; contentLength?: number }) => {
    window.__MORE_AI_E2E_FILE_OPS__ = [
      ...(window.__MORE_AI_E2E_FILE_OPS__ ?? []),
      { op, ...detail },
    ];
  };
  const projectContextBaseFixture = () => [
    {
      relative_path: 'README.md',
      content: '# Mock IDE Project\n\nProject overview for context injection.',
      size_bytes: 58,
      truncated: false,
    },
    {
      relative_path: 'package.json',
      content: '{ "scripts": { "dev": "vite", "typecheck": "tsc --noEmit" } }',
      size_bytes: 68,
      truncated: false,
    },
    {
      relative_path: 'src/main.ts',
      content: 'export function bootIdeFixture() { return "ready"; }\n',
      size_bytes: 54,
      truncated: false,
    },
    {
      relative_path: 'docs/architecture.md',
      content: 'Hidden dotfiles, binary files, ignored folders, symlinks, junctions, and permission-denied folders are intentionally skipped by the scanner.',
      size_bytes: 132,
      truncated: true,
    },
  ];
  const projectContextScanFixture = () => {
    const profile = window.__MORE_AI_E2E_PROJECT_CONTEXT_PROFILE__ ?? 'default';
    if (profile === 'empty') return [];
    if (profile === 'large-edge') {
      const generated = Array.from({ length: 64 }, (_, index) => {
        const label = String(index).padStart(3, '0');
        return {
          relative_path: `src/feature-${label}.ts`,
          content: `export const feature${label} = "context-${label}";\n`,
          size_bytes: 52,
          truncated: false,
        };
      });
      return [
        ...projectContextBaseFixture(),
        ...generated,
      ];
    }
    return projectContextBaseFixture();
  };
  const makeProjectContextRecord = (projectPath: string, files = projectContextScanFixture(), summary: string | null = 'Mock approved project context') => ({
    id: `ctx-${Date.now()}`,
    project_path: projectPath,
    version: 1,
    scan_hash: 'mock-scan-hash',
    files,
    summary,
    is_active: true,
    approved_at: now(),
    created_at: now(),
  });
  const strictNoMoney = () => window.__MORE_AI_E2E_STRICT_NO_MONEY__ === true;
  const safeModelIds = () => new Set(window.__MORE_AI_E2E_SAFE_MODEL_IDS__ ?? modelRows().map(m => String(m.id)));
  const extractModelIds = (cmd: string, args: any): string[] => {
    const input = args?.input ?? args ?? {};
    if (Array.isArray(input.model_ids)) return input.model_ids.map(String);
    if (Array.isArray(input.modelIds)) return input.modelIds.map(String);
    if (input.model_id) return [String(input.model_id)];
    if (input.modelId) return [String(input.modelId)];
    if (cmd === 'start_colosseum_match') {
      return [
        input.playerAType === 'agent' ? input.playerAId : null,
        input.playerBType === 'agent' ? input.playerBId : null,
        input.agentRoleId,
      ].filter(Boolean).map(String);
    }
    if (cmd === 'start_swarm_run') {
      const branchIds = Array.isArray(input.branches)
        ? input.branches.map((branch: any) => branch?.model_id).filter(Boolean).map(String)
        : [];
      return [...branchIds, input.conductorModelId, input.verifierModelId].filter(Boolean).map(String);
    }
    if (cmd === 'execute_conductor_session') {
      return [
        input.conductorModelId,
        ...(Array.isArray(input.workerModelIds) ? input.workerModelIds : []),
      ].filter(Boolean).map(String);
    }
    if (cmd === 'prewarm_ollama_model' && input.modelName) {
      const found = modelRows().find(m => m.model_name === input.modelName);
      return found ? [String(found.id)] : [];
    }
    return [];
  };
  const assertNoMoneySafeModels = (cmd: string, args: any) => {
    const ids = extractModelIds(cmd, args);
    recordInvoke(cmd, args, ids);
    if (!strictNoMoney()) return ids;
    const allowed = safeModelIds();
    const blocked = ids.filter(id => !allowed.has(id));
    if (blocked.length > 0) {
      throw new Error(`no-money mock blocked ${cmd} for unsafe model id(s): ${blocked.join(', ')}`);
    }
    return ids;
  };
  const emitPromptStream = (sessionId: string, modelIds: string[], prompt: string) => {
    const wantsPlan = /Swarm Execution Planner|exactly \d+ branches|parallel branches/i.test(prompt);
    const wantsAbsoluteFileApply = /ide-audit-chat-auto-apply-absolute-path/i.test(prompt);
    const wantsEdgeFileApply = /ide-audit-apply-edge-files/i.test(prompt);
    const wantsApplyOverwriteEdges = /ide-audit-apply-overwrite-long-case/i.test(prompt);
    const wantsPackageSetup = /ide-audit-package-setup/i.test(prompt);
    const body = wantsPackageSetup
      ? [
          '[FILE: package.json]',
          '```json',
          '{',
          '  "name": "more-ai-ide-audit-fixture",',
          '  "version": "0.0.0",',
          '  "type": "module",',
          '  "scripts": {',
          '    "dev": "vite",',
          '    "typecheck": "tsc --noEmit"',
          '  },',
          '  "dependencies": {}',
          '}',
          '```',
          '[FILE: src/main.js]',
          '```js',
          'export function start() {',
          '  return "More AI IDE package setup fixture";',
          '}',
          '```',
        ].join('\n')
      : wantsApplyOverwriteEdges
      ? [
          '[FILE: README.md]',
          '```md',
          '# More AI IDE Audit',
          '',
          'Overwrite review proof from the no-money edge harness.',
          '```',
          '[FILE: long-path/segment-a/segment-b/segment-c/segment-d/edge-long-file-name-that-stays-under-windows-limits.md]',
          '```md',
          '# Long path proof',
          '',
          'This file exercises a deep but valid workspace-relative path.',
          '```',
          '[FILE: CaseOnly.md]',
          '```md',
          '# Case-only path proof',
          '',
          'This proposal verifies that the apply flow surfaces a case-only path variant.',
          '```',
        ].join('\n')
      : wantsEdgeFileApply
      ? [
          '[FILE: nested folder/edge file with spaces.html]',
          '```html',
          '<!doctype html><title>Edge File</title><h1>Spaces and folders</h1>',
          '```',
          '[FILE: windows\\path\\separator.txt]',
          '```text',
          'Windows separator path normalized.',
          '```',
          '[FILE: unicode-\u03a9.md]',
          '```md',
          '# Unicode filename proof',
          '```',
        ].join('\n')
      : wantsAbsoluteFileApply
      ? '[FILE: G:\\More AI by Trier OS\\Baseball.html]\n```html\n<!doctype html><title>Baseball</title><h1>Baseball Rules</h1>\n```\n'
      : wantsPlan
      ? JSON.stringify({
          goal: 'Mock safe no-money swarm plan',
          branches: [
            { id: 'research', role: 'researcher', task: 'Inspect the mocked model matrix.' },
            { id: 'verify', role: 'verifier', task: 'Confirm no live paid execution is used.' },
          ],
        })
      : 'Mock no-money response.';
    for (const modelId of modelIds) {
      setTimeout(() => emitMockEvent(`stream:chunk:${sessionId}:${modelId}`, { chunk: body }), 10);
      setTimeout(() => emitMockEvent(`stream:done:${sessionId}:${modelId}`, {}), 25);
    }
  };
  const mockBattleshipState = (afterMove = false) => ({
    phase: 'shooting',
    outcome: 'pending',
    turn_number: afterMove ? 1 : 0,
    is_player_turn: true,
    player_fleet: [
      { name: 'Destroyer', size: 2, positions: ['A1', 'A2'], hits: [], sunk: false },
    ],
    house_fleet: [
      { name: 'Destroyer', size: 2, positions: ['J9', 'J10'], hits: afterMove ? ['J9'] : [], sunk: false },
    ],
    player_shots: afterMove ? { J9: 'hit' } : {},
    house_shots: afterMove ? { B2: 'miss' } : {},
    house_remaining_targets: ['C3', 'D4', 'E5'],
    illegal_moves: 0,
  });
  const mockMonopolyState = () => ({
    players: [
      {
        id: 'player',
        is_cpu: false,
        money: 1500,
        position: 5,
        in_jail: false,
        jail_turns: 0,
        get_out_cards: 0,
        is_bankrupt: false,
        net_worth: 1700,
      },
      {
        id: 'cpu',
        is_cpu: true,
        money: 1420,
        position: 12,
        in_jail: false,
        jail_turns: 0,
        get_out_cards: 0,
        is_bankrupt: false,
        net_worth: 1640,
      },
    ],
    current_player_idx: 0,
    phase: 'pre_roll',
    turn_number: 4,
    last_dice: [3, 4],
    consecutive_doubles: 0,
    owned: [
      { space_idx: 5, owner_idx: 0, houses: 1 },
      { space_idx: 12, owner_idx: 1, houses: 0 },
    ],
    pending_buy_space: null,
    outcome: 'pending',
    log: [
      'You acquired Data Pipeline Alpha.',
      'Computer landed on GPU Cluster.',
      'Your turn: roll to expand the network.',
    ],
    max_turns: 40,
  });
  const mockColosseumState = (args: any) => {
    const game = args?.game ?? (args?.matchType === 'human_cpu' ? 'battleship' : 'blackjack');
    const isBattleship = game === 'battleship';
    const isMonopoly = game === 'monopoly';
    const isBlackjack = game === 'blackjack';
    const isHumanA = args?.playerAType === 'human';
    return {
      match_id: 'mock-colosseum-match',
      game_type: game,
      match_type: args?.matchType ?? (isBattleship ? 'human_cpu' : 'agent_agent'),
      player_a_id: args?.playerAId ?? (isBattleship ? 'player' : 'matrix-ollama-exact'),
      player_a_type: args?.playerAType ?? (isBattleship ? 'human' : 'agent'),
      player_a_name: isHumanA ? 'You' : 'Matrix Safe Agent',
      player_b_id: args?.playerBId ?? (isBattleship || isMonopoly ? 'cpu' : null),
      player_b_name: isBattleship || isMonopoly ? 'Computer' : (args?.playerBId ? 'Matrix Opponent' : 'Dealer'),
      outcome: isBattleship || isMonopoly || isBlackjack ? 'pending' : 'in_progress',
      total_turns: isBattleship && args?.afterMove ? 1 : isMonopoly ? 4 : 0,
      illegal_moves_a: 0,
      state_json: isBattleship
        ? JSON.stringify(mockBattleshipState(Boolean(args?.afterMove)))
        : isMonopoly
          ? JSON.stringify(mockMonopolyState())
          : '{}',
      player_hand: [
        { suit: 'spades', rank: '9', hidden: false },
        { suit: 'hearts', rank: '7', hidden: false },
      ],
      dealer_hand: [{ suit: 'clubs', rank: 'Q', hidden: false }],
      player_value: 16,
      dealer_visible_value: 10,
      phase: isBattleship ? 'shooting' : isMonopoly ? 'pre_roll' : isBlackjack ? 'player_turn' : 'complete',
      legal_actions: isBattleship ? ['J9', 'J10'] : isMonopoly ? ['roll'] : isBlackjack ? ['hit', 'stand', 'double_down'] : [],
      is_complete: isBattleship || isMonopoly || isBlackjack ? false : true,
      is_session_complete: isBattleship || isMonopoly || isBlackjack ? false : true,
      recent_turns: [],
      rounds_total: args?.roundsTotal ?? 1,
      rounds_played: isBattleship || isMonopoly || isBlackjack ? 0 : (args?.roundsTotal ?? 1),
      rounds_won: 0,
      rounds_lost: 0,
      rounds_pushed: isBattleship || isMonopoly || isBlackjack ? 0 : 1,
      win_rate: 0,
      badge_tier: 'none',
      badge_qualified: false,
      agent_role: args?.agentRole ?? null,
      agent_role_id: args?.agentRoleId ?? null,
    };
  };
  const profileForModel = (m: any) => {
    const tags = Array.isArray(m.use_case_tags) ? m.use_case_tags : [];
    const kind = m.source_class === 'local_image' || tags.includes('image_generation')
      ? 'image_gen'
      : m.source_class === 'local_audio' || tags.includes('music_generation') || tags.includes('audio')
        ? 'audio'
        : 'chat';
    return {
      model_id: m.id,
      kind,
      is_local: String(m.source_class ?? '').startsWith('local_') || m.source_class === 'local_api',
      cost_tier: m.cost_tier === 'free' ? 0 : 3,
      supports_vision: Boolean(m.supports_vision),
      supports_tools: false,
      supports_streaming: m.supports_streaming !== false,
      context_k: m.max_context_tokens ? Math.round(m.max_context_tokens / 1000) : null,
      latency_avg_ms: m.last_latency_ms ?? 100,
      latency_p95_ms: m.last_latency_ms ? m.last_latency_ms * 2 : 200,
      reasoning_quality_score: 0.7,
      coding_quality_score: 0.7,
      hallucination_rate: 0.1,
      token_efficiency: 0.8,
      json_reliability_score: 0.8,
      cost_efficiency_score: m.cost_tier === 'free' ? 1 : 0.5,
      context_handling_score: 0.8,
      failure_patterns_json: '[]',
      acceptance_rate: 1,
      sample_count: 1,
    };
  };
  window.__TAURI_INTERNALS__.transformCallback = function(cb: any) {
    const id = Math.floor(Math.random() * 1000000000);
    window.__TAURI_MOCK_LISTENERS__[id] = cb;
    return id;
  };
  window.__TAURI_INTERNALS__.convertFileSrc = function(filePath: string) {
    const raw = String(filePath ?? '');
    if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
    return raw.replace(/\\/g, '/');
  };
  window.__TAURI_INTERNALS__.plugins = window.__TAURI_INTERNALS__.plugins || {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener = function() {};
  const emitMockEvent = (event: string, payload: any) => {
    const listeners = window.__TAURI_MOCK_LISTENERS__[event];
    if (!listeners) return;
    const list = Array.isArray(listeners) ? listeners : [listeners];
    for (const handler of list) {
      if (typeof handler === 'function') handler({ event, payload });
    }
  };

  window.__TAURI_INTERNALS__.invoke = async function(cmd: string, args?: any) {
    switch (cmd) {
      // ── Models / Registry ──────────────────────────────────────────────────
      case 'list_models':
        return modelRows();
      case 'get_model_intelligence':
        return modelRows().map((m, index) => ({
          model_id: m.id,
          model_name: m.display_name,
          source_class: m.source_class,
          provider_type: m.provider_type,
          capability_score: 90 - index,
          cost_score: m.cost_tier === 'free' ? 100 : 40,
          latency_score: 80,
          context_score: 70,
          reliability_score: 95,
          performance_score: 80,
          locality_score: String(m.source_class ?? '').startsWith('local_') ? 100 : 20,
          avg_latency_ms: m.last_latency_ms ?? 100,
          tokens_per_sec: 30,
          success_rate: 98,
          cost_per_1k: m.input_cost_per_mtok ?? 0,
          local_first: String(m.source_class ?? '').startsWith('local_'),
          total_score: 85 - index,
          health_status: m.health_status ?? 'online',
        }));
      case 'get_model_trust_state':
        return {
          version: 1,
          default_policy: { risk_level: 'low', allowed_actions: ['suggest'], can_mark_tasks_complete: false, requires_verifier: false },
          source_class_policies: {},
          model_overrides: {},
        };
      case 'get_all_trust_labels':
        return {};
      case 'list_model_cap_profiles':
        return modelRows().map(profileForModel);
      case 'get_model_cap_profile':
        return profileForModel(modelRows().find(m => m.id === args?.modelId) ?? modelRows()[0]);
      case 'probe_ollama_model_generation':
        if (/Qwen3-4B-Function-Calling-Pro/i.test(String(args?.modelName ?? ''))) {
          return {
            ok: false,
            message: 'Ollama returned HTTP 404 Not Found: {"error":"model \\"Qwen3-4B-Function-Calling-Pro\\" not found"}',
            response_preview: null,
            latency_ms: 18,
          };
        }
        if (/qwen3\.5:9b/i.test(String(args?.modelName ?? ''))) {
          return {
            ok: false,
            message: 'Ollama responded but returned no text.',
            response_preview: '',
            latency_ms: 22,
          };
        }
        return {
          ok: true,
          message: 'Mock local model generation probe passed.',
          response_preview: 'IDE_OK',
          latency_ms: 12,
        };
      case 'get_ide_model_tool_readiness': {
        const model = modelRows().find(m => m.id === args?.modelId) ?? modelRows()[0];
        if (model.id === 'qwen3-function-pro-ollama-missing') {
          return {
            model_id: model.id,
            display_name: model.display_name,
            model_name: model.model_name,
            provider_type: model.provider_type,
            source_class: model.source_class,
            registry_profile_id: `local-profile:${model.id}`,
            mode_label: 'Ollama tag missing',
            ide_tool_mode: 'not_installed',
            tool_calling_status: 'not_installed',
            certification_level: 'not_installed',
            can_start_agent: false,
            can_write: false,
            warning_required: true,
            warning_title: 'Ollama model tag is not installed',
            warning_message: 'More AI has this local model in the registry, but the running Ollama tag lookup cannot confirm the exact tag.',
            evidence_label: 'Mock E2E live tags do not include Qwen3-4B-Function-Calling-Pro.',
            evidence_notes: 'The frontend should keep this model out of the primary Agent Mode role until the exact local tag exists.',
            recommended_local_model: null,
            recommended_online_model: {
              model_id: 'deepseek-v4-pro-openrouter-free',
              label: 'DeepSeek V4 Pro (OpenRouter free)',
              reason: 'Free mocked online route for IDE Agent Mode coverage.',
            },
            fallback_action_label: 'Switch to Chat Coding',
          };
        }
        if (model.id === 'chat-only-review-openrouter-free') {
          return {
            model_id: model.id,
            display_name: model.display_name,
            model_name: model.model_name,
            provider_type: model.provider_type,
            source_class: model.source_class,
            registry_profile_id: null,
            mode_label: 'Chat Coding Only',
            ide_tool_mode: 'chat_only',
            tool_calling_status: 'mock_chat_only',
            certification_level: 'chat_only',
            can_start_agent: false,
            can_write: false,
            warning_required: true,
            warning_title: 'Chat Coding model selected',
            warning_message: 'This model can draft and review code but is not certified for IDE tool calls.',
            evidence_label: 'Mock E2E readiness marks this model as chat-only.',
            evidence_notes: 'It should be routed as a companion when a primary tool agent is available.',
            recommended_local_model: {
              model_id: 'test-2',
              label: 'Local Llama',
              reason: 'Local mocked fallback model for primary Agent Mode coverage.',
            },
            recommended_online_model: {
              model_id: 'deepseek-v4-pro-openrouter-free',
              label: 'DeepSeek V4 Pro (OpenRouter free)',
              reason: 'Free mocked online route for IDE Agent Mode coverage.',
            },
            fallback_action_label: 'Switch to Chat Coding',
          };
        }
        if (model.id === 'read-only-tool-openrouter-free') {
          return {
            model_id: model.id,
            display_name: model.display_name,
            model_name: model.model_name,
            provider_type: model.provider_type,
            source_class: model.source_class,
            registry_profile_id: null,
            mode_label: 'Read-Only Tool Agent',
            ide_tool_mode: 'native_tool_calling',
            tool_calling_status: 'mock_read_only_tools',
            certification_level: 'read_only_tool_agent',
            can_start_agent: true,
            can_write: false,
            warning_required: true,
            warning_title: 'Read-only IDE tool route',
            warning_message: 'This model can use IDE inspection tools but cannot write files in this route.',
            evidence_label: 'Mock E2E readiness allows read-only Agent Mode.',
            evidence_notes: 'Write Files should be downgraded for the primary agent without moving companions out of Chat Coding.',
            recommended_local_model: {
              model_id: 'test-2',
              label: 'Local Llama',
              reason: 'Local mocked fallback model for write-capable Agent Mode coverage.',
            },
            recommended_online_model: {
              model_id: 'deepseek-v4-pro-openrouter-free',
              label: 'DeepSeek V4 Pro (OpenRouter free)',
              reason: 'Free mocked online route for write-capable Agent Mode coverage.',
            },
            fallback_action_label: 'Switch to Chat Coding',
          };
        }
        return {
          model_id: model.id,
          display_name: model.display_name,
          model_name: model.model_name,
          provider_type: model.provider_type,
          source_class: model.source_class,
          registry_profile_id: String(model.source_class ?? '').startsWith('local_') ? `local-profile:${model.id}` : null,
          mode_label: 'Guarded Tool Fallback',
          ide_tool_mode: 'printed_tool_fallback',
          tool_calling_status: 'mock_guarded_fallback',
          certification_level: 'guarded_tool_fallback',
          can_start_agent: true,
          can_write: true,
          warning_required: true,
          warning_title: 'IDE tool certification needed',
          warning_message: 'This E2E model uses the guarded IDE fallback path so no live paid model or unmocked tool call is required.',
          evidence_label: 'Mock E2E readiness allows the guarded IDE fallback route.',
          evidence_notes: 'No-money Playwright harness fixture.',
          recommended_local_model: {
            model_id: 'test-2',
            label: 'Local Llama',
            reason: 'Local mocked fallback model for IDE release-blocker coverage.',
          },
          recommended_online_model: {
            model_id: 'deepseek-v4-pro-openrouter-free',
            label: 'DeepSeek V4 Pro (OpenRouter free)',
            reason: 'Free mocked online route for IDE release-blocker coverage.',
          },
          fallback_action_label: 'Switch to Chat Coding',
        };
      }
      case 'get_model_catalogue':
      case 'list_model_catalogue':
      case 'list_catalogue_models':
        if (firstRunProfile()) return firstRunCatalogue();
        return [];
      case 'create_model':
        return { id: `new-${Date.now()}`, display_name: args?.display_name ?? 'New Model', provider_type: args?.provider_type ?? 'openai', source_class: args?.source_class ?? 'online_api', enabled: true, selection_status: 'selectable', model_name: args?.model_name ?? 'gpt-4o', endpoint_url: args?.endpoint_url ?? '', api_key_ref: '', key_hint: '', supports_streaming: true, cert_fingerprint: null, health_status: null, last_seen_at: null, last_latency_ms: null, cost_tier: 'mid', shareable: false, max_context_tokens: null, supports_vision: false, pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      case 'update_model':
        return { id: args?.id ?? 'upd-1', display_name: args?.display_name ?? 'Updated Model', provider_type: args?.provider_type ?? 'openai', source_class: args?.source_class ?? 'online_api', enabled: true, selection_status: 'selectable', model_name: args?.model_name ?? 'gpt-4o', endpoint_url: args?.endpoint_url ?? '', api_key_ref: '', key_hint: '', supports_streaming: true, cert_fingerprint: null, health_status: null, last_seen_at: null, last_latency_ms: null, cost_tier: 'mid', shareable: false, max_context_tokens: null, supports_vision: false, pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      case 'delete_model':
      case 'remove_model':
        return null;
      case 'test_model_connection':
        assertNoMoneySafeModels(cmd, args);
        return { valid_config: true, reachable: false, error: 'Mock: not connected' };
      case 'probe_models':
      case 'fetch_available_models':
        recordInvoke(cmd, args, []);
        return [];
      case 'list_bitnet_browser_models':
        return [
          {
            id: 'bitnet-b1.58-2b-4t-instruct',
            tag: 'microsoft/BitNet-b1.58-2B-4T-gguf',
            label: 'BitNet b1.58 2B 4T Instruct',
            description: 'CPU-safe instruction-tuned BitNet starter.',
            size_label: '1.6 GB',
            ram_mb: 4096,
            source: 'huggingface',
            local_name: 'BitNet-b1.58-2B-4T-I2_S.gguf',
            category: 'chat',
          },
        ];
      case 'scan_local_bitnet_models':
        return [];
      case 'get_bitnet_engine_status':
        return { installed: true, running: false, model_path: null, port: 11435, version: 'e2e', has_backup: false };
      case 'set_app_config_value':
        return null;

      // ── Chat / Sessions ────────────────────────────────────────────────────
      case 'list_sessions':
      case 'get_sessions':
      case 'list_conversations':
      case 'get_conversations':
        return [];
      case 'evaluate_boundaries':
        return { is_valid: true, errors: [], offending_files: [] };
      case 'execute_prompt':
        {
          const ids = assertNoMoneySafeModels(cmd, args);
          const input = args?.input ?? {};
          const sessionId = input.session_id ?? 'mock-session';
          emitPromptStream(String(sessionId), ids.length ? ids : ['mock-model'], String(input.prompt ?? ''));
          return { session_id: sessionId, stream_id: 'mock-stream' };
        }
      case 'cancel_prompt':
        return null;
      case 'bee_get_response':
        return {
          response: 'Mock DugBee response. I can help with the current screen, navigation, weather, spelling, or setup.',
          intent: 'mock',
          confidence: 0.92,
          source: 'mock',
          navigate_to: null,
        };
      case 'get_negotiation_proposals':
      case 'list_pending_proposals':
        return [];
      case 'get_negotiation_preferences':
        return { max_rounds: 3, auto_accept_threshold: 0.9 };
      case 'bee_log_turn':
      case 'coe_log_turn':
        return null;
      case 'bee_get_history':
      case 'coe_get_session_history':
        return [];
      case 'bee_tts_port':
        return 7874;
      case 'bee_tts_auth_headers':
        return {};
      case 'bee_tts_live_diagnostics_gate':
        return {
          ok: true,
          port: 7874,
          diagnostics_status: 200,
          diagnostics_server: 'online',
          speak_status: 200,
          audio_bytes: 256,
          engine_header: 'Mock Bee TTS',
          script_source: 'source_checkout',
          log_dir: 'C:\\Users\\Doug\\AppData\\Roaming\\com.trieross.more-ai\\logs',
          failure: null,
        };
      case 'mark_frontend_startup_ready':
        (window as any).__moreAiFrontendStartupReadyReport = args?.report ?? null;
        window.dispatchEvent(new CustomEvent('more-ai:frontend-startup-ready', { detail: args?.report ?? null }));
        return null;
      case 'start_bee_tts_server':
      case 'stop_bee_tts_server':
        return null;

      // ── Governance / Settings ──────────────────────────────────────────────
      case 'get_governance_state':
        return { path: '/mock/gov', exists: true, is_valid: true, files: [{ name: 'MoreAI Governance.md', path: '/mock/gov/MoreAI Governance.md', size: 1024, content: 'mock' }], total_size: 1024, hash: 'mock-hash', error_message: null };
      case 'assess_pre_execution_risk':
        return {
          id: 'mock-risk-assessment',
          overall_risk_score: 0.05,
          risk_level: 'low',
          factors: [],
          recommended_action: 'Proceed in mock environment.',
          estimated_cost_usd: 0,
          estimated_duration_secs: 0,
          assessed_at: new Date().toISOString(),
        };
      case 'issue_antigravity_challenge':
        return {
          nonce: `mock-nonce-${String(args?.sessionId ?? 'session')}`,
          antigravity_hash: 'mock-antigravity-hash',
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        };
      case 'validate_antigravity_compliance':
        return { ok: true, message: 'mock antigravity compliance accepted' };
      case 'run_first_run_ai_bootstrap':
        if (firstRunProfile()) {
          return new Promise(resolve => setTimeout(() => resolve(firstRunBootstrapStatus()), 250));
        }
        return firstRunBootstrapStatus();
      case 'is_onboarding_completed':
        if (firstRunProfile()) return firstRunProfile() === 'returning-user';
        return true;
      case 'set_onboarding_completed':
      case 'coe_set_enabled':
      case 'coe_set_active_tab':
      case 'coe_start_session':
      case 'coe_clear_session':
        return null;
      case 'get_autonomy_profile':
        return { profile: 'standard', time_box_minutes: 15, require_approval: false };
      case 'list_autonomy_profiles':
        return [];
      case 'get_performance_settings':
        return { max_concurrent_streams: 4, stream_buffer_ms: 50, gpu_layers: 0, context_length: 4096 };
      case 'get_service_status':
        return {
          ollama:
            firstRunProfile() === 'existing-ollama'
            || firstRunProfile() === 'returning-user'
            || window.__MORE_AI_E2E_OLLAMA_RUNNING__ === true,
          music: false,
          voice: false,
        };
      case 'get_key_hints':
        return {};
      case 'get_provider_key_hints':
        return [];
      case 'list_configured_providers':
        return firstRunProfile() === 'offline'
          ? []
          : [{ name: 'OpenRouter Free Routes', provider_type: 'openrouter' }];
      case 'save_direct_provider_key':
      case 'clear_direct_provider_key':
        return null;
      case 'get_zombie_ports':
        return [];
      case 'check_ollama_running':
        return firstRunProfile() === 'existing-ollama' || firstRunProfile() === 'returning-user' || window.__MORE_AI_E2E_OLLAMA_RUNNING__ === true;
      case 'check_ollama_status':
        if (firstRunProfile()) {
          return firstRunProfile() === 'existing-ollama'
            || firstRunProfile() === 'returning-user'
            || window.__MORE_AI_E2E_OLLAMA_RUNNING__ === true
            ? 'running'
            : 'stopped';
        }
        return false;
      case 'prewarm_ollama_model':
        assertNoMoneySafeModels(cmd, args);
        return null;
      case 'get_hf_token_hint':
        return '';
      case 'list_runtime_dependency_status':
        {
          const profile = firstRunProfile();
          const ollamaRunning = profile === 'existing-ollama' || profile === 'returning-user';
          const dependencies = [
            {
              id: 'ollama_runtime',
              label: 'Ollama Runtime',
              kind: 'chat_runtime',
              category: 'chat',
              ownership_mode: 'managed_external',
              ownership_label: 'Managed external runtime',
              status: ollamaRunning ? 'running' : 'missing',
              installed: ollamaRunning,
              bundled: false,
              managed: true,
              running: ollamaRunning,
              detected_path: ollamaRunning ? 'C:\\Users\\Doug\\AppData\\Local\\Programs\\Ollama\\ollama.exe' : null,
              installer_path: null,
              port: 11434,
              setup_action: 'download_and_install_ollama',
              repair_action: 'launch_ollama',
              required_for: ['chat', 'ide', 'swarm'],
              details: ollamaRunning ? 'Ollama is running and can serve local models.' : 'Ollama is not installed or not running.',
              missing_user_message: ollamaRunning ? 'Ollama is ready.' : 'Install or start Ollama only if you choose the full local Starter Pack.',
              license_notes: 'Ollama and model licenses apply.',
            },
            {
              id: 'llama_cpp_bitnet_runtime',
              label: 'llama.cpp / BitNet Runtime',
              kind: 'chat_runtime',
              category: 'chat',
              ownership_mode: 'bundled',
              ownership_label: 'Bundled CPU-safe runtime',
              status: 'ready',
              installed: true,
              bundled: true,
              managed: true,
              running: false,
              detected_path: 'C:\\Users\\Doug\\AppData\\Local\\More AI by Trier OS\\bitnet_engine',
              installer_path: null,
              port: 11435,
              setup_action: 'ensure_bitnet_engine',
              repair_action: 'ensure_bitnet_engine',
              required_for: ['chat', 'ide', 'swarm'],
              details: 'CPU-safe runtime is ready for imported or downloaded GGUF models.',
              missing_user_message: 'CPU-safe runtime is ready.',
              license_notes: 'Runtime and model licenses apply.',
            },
          ];
          return {
            generated_at: now(),
            manifest_version: 'e2e-first-run',
            manifest_last_updated: '2026-06-14',
            manifest_source: 'e2e_first_run',
            summary: `${dependencies.filter(dep => dep.installed).length} ready, ${dependencies.filter(dep => !dep.installed).length} missing.`,
            installed_count: dependencies.filter(dep => dep.installed).length,
            missing_count: dependencies.filter(dep => !dep.installed).length,
            warning_count: profile === 'offline' ? 1 : 0,
            dependencies,
          };
        }
      case 'score_model_hardware_fit':
        {
          const profile = firstRunProfile();
          const requiresVram = Number(args?.minimumVramMb ?? args?.minimum_vram_mb ?? 0);
          const cpuSupported = args?.cpuSupported ?? args?.cpu_supported ?? true;
          const cpuFirst = profile === 'no-gpu' || profile === 'no-model' || profile === 'offline' || profile === 'skipped-starter';
          const unsupported = cpuFirst && requiresVram > 0 && !cpuSupported;
          return {
            fit: unsupported ? 'unsupported' : cpuFirst ? 'acceptable' : 'good',
            reason: unsupported ? 'This model requires dedicated VRAM.' : cpuFirst ? 'CPU-safe route available.' : 'Dedicated GPU profile has enough room.',
            recommendation: cpuFirst ? 'Start with the llama.cpp / BitNet CPU-safe starter.' : 'Full local Starter Pack is acceptable.',
            hardware_note: cpuFirst ? 'No dedicated GPU was detected in this first-run profile.' : 'E2E GPU profile reports 8 GB VRAM.',
            can_continue: !unsupported,
            prefer_hosted_api: unsupported,
            required_ram_mb: Number(args?.minimumRamMb ?? args?.minimum_ram_mb ?? 4096),
            required_vram_mb: requiresVram,
            required_disk_gb: Number(args?.minimumDiskGb ?? args?.minimum_disk_gb ?? 2),
          };
        }
      case 'verify_catalogue_model_source':
        return {
          model_id: String(args?.modelId ?? 'e2e-model'),
          source_url: 'https://example.test/model',
          status: 'verified',
          status_label: 'Source verified in no-money E2E',
          checked_at: now(),
          license_status: 'recorded',
          checksum_status: 'not_required_for_mock',
          stale_reasons: [],
          can_install: true,
          warnings: [],
        };
      case 'ensure_bitnet_engine':
      case 'download_bitnet_gguf':
      case 'download_and_install_ollama':
      case 'import_gguf_file':
        recordInvoke(cmd, args, []);
        return null;
      case 'launch_ollama':
        recordInvoke(cmd, args, []);
        window.__MORE_AI_E2E_OLLAMA_RUNNING__ = true;
        return null;
      case 'cancel_hf_model_download':
      case 'cancel_ollama_pull':
      case 'cancel_bitnet_gguf_download':
        recordInvoke(cmd, args, []);
        window.__MORE_AI_E2E_SETUP_CANCELS__ = [
          ...(window.__MORE_AI_E2E_SETUP_CANCELS__ ?? []),
          cmd,
        ];
        return null;
      case 'pull_ollama_model':
        {
          recordInvoke(cmd, args, []);
          const modelName = String(args?.modelName ?? 'e2e-ollama-model');
          emitMockEvent('ollama:pull-progress', {
            model: modelName,
            status: 'Pulling model layers',
            total: null,
            completed: null,
            percent: 10,
            done: false,
            error: null,
          });
          const holdMs = Number(window.__MORE_AI_E2E_SETUP_DOWNLOAD_HOLD_MS__ ?? 0);
          if (holdMs > 0) await new Promise(resolve => setTimeout(resolve, holdMs));
          if (window.__MORE_AI_E2E_SETUP_DOWNLOAD_FAIL_ONCE__) {
            window.__MORE_AI_E2E_SETUP_DOWNLOAD_FAIL_ONCE__ = false;
            emitMockEvent('ollama:pull-progress', {
              model: modelName,
              status: 'Pull failed',
              total: null,
              completed: null,
              percent: 10,
              done: false,
              error: 'E2E forced setup download failure',
            });
            throw new Error('E2E forced setup download failure');
          }
          window.__MORE_AI_E2E_FIRST_RUN_INSTALLED_MODELS__ = Array.from(new Set([
            ...(window.__MORE_AI_E2E_FIRST_RUN_INSTALLED_MODELS__ ?? []),
            modelName,
          ]));
          window.__MORE_AI_E2E_OLLAMA_RUNNING__ = true;
          emitMockEvent('ollama:pull-progress', {
            model: modelName,
            status: 'Complete',
            total: null,
            completed: null,
            percent: 100,
            done: true,
            error: null,
          });
          return null;
        }
      case 'download_hf_model':
        {
          recordInvoke(cmd, args, []);
          const repoId = String(args?.repoId ?? 'e2e/model');
          const modelId = String(args?.modelId ?? repoId);
          const repoLeaf = repoId.split('/').filter(Boolean).pop() || modelId;
          emitMockEvent('hf:download_progress', {
            model_id: modelId,
            filename: `${repoLeaf}.gguf`,
            file_index: 1,
            file_count: 1,
            bytes_downloaded: 160_000_000,
            total_bytes: 1_600_000_000,
            percent: 10,
            done: false,
            error: null,
          });
          const holdMs = Number(window.__MORE_AI_E2E_SETUP_DOWNLOAD_HOLD_MS__ ?? 0);
          if (holdMs > 0) await new Promise(resolve => setTimeout(resolve, holdMs));
          if (window.__MORE_AI_E2E_SETUP_DOWNLOAD_FAIL_ONCE__) {
            window.__MORE_AI_E2E_SETUP_DOWNLOAD_FAIL_ONCE__ = false;
            emitMockEvent('hf:download_progress', {
              model_id: modelId,
              filename: `${repoLeaf}.gguf`,
              file_index: 1,
              file_count: 1,
              bytes_downloaded: 160_000_000,
              total_bytes: 1_600_000_000,
              percent: 10,
              done: false,
              error: 'E2E forced setup download failure',
            });
            throw new Error('E2E forced setup download failure');
          }
          window.__MORE_AI_E2E_FIRST_RUN_LOCAL_ASSETS__ = [
            ...(window.__MORE_AI_E2E_FIRST_RUN_LOCAL_ASSETS__ ?? []),
            {
              id: `downloaded-${modelId}`,
              source: 'huggingface_cache',
              path: `C:\\Users\\Doug\\.cache\\huggingface\\hub\\e2e\\${repoLeaf}.gguf`,
              filename: `${repoLeaf}.gguf`,
              state: 'ready_gguf',
              runtime_target: 'llama_cpp',
              capability: 'chat',
              reason: 'Downloaded by the no-money first-run setup smoke.',
              next_action: 'Import GGUF',
              size_bytes: 1_600_000_000,
            },
          ];
          emitMockEvent('hf:download_progress', {
            model_id: modelId,
            filename: `${repoLeaf}.gguf`,
            file_index: 1,
            file_count: 1,
            bytes_downloaded: 1_600_000_000,
            total_bytes: 1_600_000_000,
            percent: 100,
            done: true,
            error: null,
          });
          return null;
        }

      // ── Metrics ────────────────────────────────────────────────────────────
      case 'get_metrics_dashboard':
        return { total_executions: 0, success_rate: 100.0, avg_latency_ms: 0, total_tokens_est: 0, executions_over_time: [], source_class_breakdown: [], latency_stats: { p50_ms: 0, p90_ms: 0, p99_ms: 0 }, top_models: [], status_breakdown: [], recent_executions: [], p2p_usage: [], recent_timeline: [] };
      case 'get_total_calibration_cost':
        return 0;
      case 'get_calibration_scores':
        return [];
      case 'get_resource_suggestions':
      case 'dismiss_suggestion':
        return null;
      case 'get_vram_detail':
      case 'list_gpu_adapters':
        if (firstRunProfile() === 'existing-ollama' || firstRunProfile() === 'returning-user') {
          return [{ name: 'NVIDIA E2E GPU', dedicated_mb: 8192, source: 'e2e' }];
        }
        return [];
      case 'get_gpu_preference':
        return 0;
      case 'get_concurrency_limits':
        return { local: 2, cloud: 4 };
      case 'get_vram_budget':
        return 12;
      case 'get_service_registry':
        return [];
      case 'get_job_queue':
        return [];

      // ── Bridge ─────────────────────────────────────────────────────────────
      case 'generate_bridge_invite':
        return `bridge://import?endpoint=${encodeURIComponent(args?.endpoint ?? '')}&fingerprint=mock&name=mock&token=mock`;
      case 'import_bridge_invite':
        return { id: 'mocked-bridge-1', display_name: 'Mocked Friend Bridge', provider_type: 'bridge', source_class: 'bridge', endpoint_url: 'https://mock.local:8443', model_name: 'local_llm', enabled: true, supports_streaming: true, key_hint: 'mock' };
      case 'revoke_bridge_pairing':
      case 'remove_bridge_node':
        return null;
      case 'list_bridge_nodes':
        return [];
      case 'get_local_bridge_status':
      case 'get_bridge_status':
        return { running: false, port: null, api_key: null, url: null, pid: null, enabled: false };
      case 'test_bridge_connection':
        return { reachable: false, version: null, latency_ms: 0, error: 'Mock: not connected' };
      case 'stop_local_bridge':
        return null;

      // ── Music ──────────────────────────────────────────────────────────────
      case 'get_music_service_config':
      case 'get_musicgen_config':
        return null;
      case 'list_sound_styles':
        return [];
      case 'list_loras':
        return [];
      case 'ensure_musicgen_server':
      case 'restart_music_server':
        return null;
      case 'check_model_cached':
        return false;

      // ── Voice ──────────────────────────────────────────────────────────────
      case 'list_voice_profiles':
      case 'list_trained_voice_models':
        return [];
      case 'get_voice_service_config':
        return null;
      case 'list_cached_vocal_models':
      case 'list_asset_packs':
      case 'list_pack_assets':
        return [];

      // ── Workflows / Pipelines ──────────────────────────────────────────────
      case 'list_workflows':
      case 'get_workflow_state':
      case 'get_worker_registry':
      case 'list_workflow_runs':
        return [];
      case 'list_pipeline_definitions':
      case 'list_pipeline_runs':
      case 'list_all_pipeline_runs':
      case 'list_app_executions':
        return [];

      // ── Skills ─────────────────────────────────────────────────────────────
      case 'list_skills':
      case 'get_skill_list':
        return [];

      // ── Orchestra / Swarm ──────────────────────────────────────────────────
      case 'get_orchestra_roles':
        if (strictNoMoney()) {
          return [
            { role: 'planner', model_id: null, model_name: null },
            { role: 'implementer', model_id: null, model_name: null },
            { role: 'verifier', model_id: null, model_name: null },
          ];
        }
        return [];
      case 'get_orchestra_runs':
      case 'get_orchestra_steps':
      case 'list_orchestra_runs':
        return [];
      case 'get_swarm_runs':
      case 'list_swarm_runs':
      case 'list_swarm_presets':
        return [];
      case 'get_swarm_templates':
        return [
          {
            id: 'mock-safe-review',
            name: 'Safe Review',
            description: 'Mock no-money template for release traversal.',
            lanes_json: JSON.stringify([
              { id: 'review', role: 'reviewer', task: 'Inspect the reachable surface.' },
              { id: 'verify', role: 'verifier', task: 'Confirm the next action is visible.' },
            ]),
            created_at: now(),
          },
        ];
      case 'check_local_swarm_config':
        return { available: false, model: null };

      // ── Scheduler ─────────────────────────────────────────────────────────
      case 'list_scheduled_jobs':
      case 'get_scheduled_jobs':
      case 'list_scheduled_runs':
        return [];
      case 'get_scheduler_state':
        return [];

      // ── Execution Intelligence ─────────────────────────────────────────────
      case 'list_execution_runs':
      case 'get_execution_runs':
      case 'list_execution_profiles':
      case 'get_provenance_tree':
      case 'get_run_steps':
      case 'list_simulation_reports':
      case 'list_security_reports':
      case 'list_reasoning_patterns':
      case 'list_skill_runs':
        return [];

      // ── Unified Agent ──────────────────────────────────────────────────────
      case 'list_intent_plans':
      case 'get_intent_plans':
      case 'get_intent_log':
      case 'get_model_suggestions':
      case 'get_ai_digest':
        return [];
      case 'list_shared_assets':
        return [];

      // ── Knowledge / Translation / Growth ──────────────────────────────────
      case 'list_knowledge_collections':
      case 'get_knowledge_collections':
        return [];
      case 'get_translation_state':
      case 'list_translation_packs':
      case 'list_available_packs':
      case 'list_installed_packs':
      case 'get_translation_history':
        return [];
      case 'list_growth_campaigns':
      case 'get_social_accounts':
      case 'get_social_posts':
      case 'get_style_profiles':
        return [];

      // ── External Apps / Multi-App ──────────────────────────────────────────
      case 'list_external_apps':
      case 'get_external_apps':
        return [];

      // ── MCP ────────────────────────────────────────────────────────────────
      case 'list_mcp_connections':
      case 'get_mcp_connections':
      case 'list_mcp_tools':
        return [];

      // ── Email Reputation ───────────────────────────────────────────────────
      case 'ensure_dmarc_server':
        return true;
      case 'list_domains':
        return [{ id: 'mock-dom-1', domain: 'example.com', active: true }];
      case 'get_domain_dashboard':
        return { health_score: 95, dmarc_pass_rate: 0.985, spf_alignment_rate: 0.991, dkim_alignment_rate: 0.988, policy_p: 'none', known_senders: 10, unknown_senders: 2, suspicious_senders: 1 };
      case 'get_domain_reports':
        return [{ id: 'rep-1', source_ip: '198.51.100.1', volume: 50, dmarc_pass: true, spf_pass: true, dkim_pass: true }];
      case 'get_domain_sources':
        return [{ id: 'src-1', source_ip: '198.51.100.1', is_authorized: true, vendor_name: 'Mock Vendor' }];
      case 'get_domain_alerts':
        return [{ id: 'alert-1', alert_type: 'New IP', message: 'Unknown IP seen', severity: 'warning' }];
      case 'get_domain_dns_history':
        return [{ id: 'hist-1', snapshot_at: '2026-05-01', dmarc_record: 'v=DMARC1; p=none;', spf_record: 'v=spf1 ~all' }];
      case 'check_domain_dns':
        return { dmarc_record: 'v=DMARC1; p=none;', spf_record: 'v=spf1 ~all', spf_lookup_depth: 2 };
      case 'list_domain_summaries':
        return [{ id: 'sum-1', remediation_plan: 'All good. Keep monitoring.' }];
      case 'generate_dns_recommendation':
        return 'v=DMARC1; p=quarantine; rua=mailto:test@example.com;';
      case 'add_domain':
        return 'd2';
      case 'remove_domain':
      case 'authorize_source':
      case 'seed_demo_data':
      case 'upload_rua_files':
      case 'generate_domain_summary':
        return null;
      case 'get_domain_records':
        return [];
      case 'get_domain_summaries':
        return [{ id: 'sum1', domain_id: args?.domainId ?? 'd1', ai_summary: 'All good. Keep monitoring.', period_start: '2026-04-01', period_end: '2026-04-30', created_at: new Date().toISOString() }];

      // ── OpenRouter ─────────────────────────────────────────────────────────
      case 'get_openrouter_state':
      case 'get_openrouter_key_hint':
        return null;
      case 'list_openrouter_models':
      case 'get_added_openrouter_models':
      case 'get_openrouter_catalog':
        return [];
      case 'list_local_ollama_models':
        return [];

      // ── Adversary ─────────────────────────────────────────────────────────
      case 'list_adversary_runs':
      case 'get_adversary_runs':
        return [];

      // ── Writing ────────────────────────────────────────────────────────────
      case 'list_writing_projects':
      case 'get_synthesis_templates':
        return [];
      case 'save_writing_document':
        return '/tmp/doc.md';

      // ── Hardware / Industrial ──────────────────────────────────────────────
      case 'list_detected_devices':
      case 'list_generated_drivers':
      case 'list_hardware_parts':
      case 'list_hardware_schemas':
      case 'list_protocol_adapters':
      case 'list_revival_sessions':
      case 'list_synthesized_apps':
        return [];

      // ── Social / Developer Context ─────────────────────────────────────────
      case 'scan_project_files':
        recordInvoke(cmd, args, []);
        if (window.__MORE_AI_E2E_RESOURCE_STRESS__) {
          window.__MORE_AI_E2E_PROJECT_CONTEXT_STRESS_COUNT__ = (window.__MORE_AI_E2E_PROJECT_CONTEXT_STRESS_COUNT__ ?? 0) + 1;
          window.__MORE_AI_E2E_PROJECT_CONTEXT_STRESS_ACTIVE__ = true;
          try {
            await new Promise(resolve => setTimeout(resolve, 600));
          } finally {
            window.__MORE_AI_E2E_PROJECT_CONTEXT_STRESS_ACTIVE__ = false;
          }
        }
        return projectContextScanFixture();
      case 'save_project_context': {
        recordInvoke(cmd, args, []);
        const ctx = makeProjectContextRecord(
          args?.projectPath ?? 'G:\\More AI by Trier OS',
          Array.isArray(args?.files) ? args.files : projectContextScanFixture(),
          args?.summary ?? null,
        );
        window.__MORE_AI_E2E_PROJECT_CONTEXT__ = ctx;
        return ctx;
      }
      case 'get_active_project_context':
        recordInvoke(cmd, args, []);
        return window.__MORE_AI_E2E_PROJECT_CONTEXT__ ?? null;
      case 'list_project_context_versions': {
        recordInvoke(cmd, args, []);
        const active = window.__MORE_AI_E2E_PROJECT_CONTEXT__
          ?? makeProjectContextRecord(args?.projectPath ?? 'G:\\More AI by Trier OS');
        return [
          active,
          {
            ...active,
            id: 'ctx-previous',
            version: Math.max(1, Number(active.version ?? 1) - 1),
            is_active: false,
            approved_at: new Date(Date.now() - 60_000).toISOString(),
            created_at: new Date(Date.now() - 60_000).toISOString(),
            summary: 'Previous mock context version',
          },
        ];
      }
      case 'deactivate_project_context':
        recordInvoke(cmd, args, []);
        window.__MORE_AI_E2E_PROJECT_CONTEXT__ = undefined;
        return null;
      case 'activate_project_context_version': {
        recordInvoke(cmd, args, []);
        const ctx = makeProjectContextRecord(args?.projectPath ?? 'G:\\More AI by Trier OS');
        window.__MORE_AI_E2E_PROJECT_CONTEXT__ = { ...ctx, id: args?.id ?? ctx.id, summary: 'Restored mock context version' };
        return null;
      }
      case 'list_users':
      case 'list_audit_entries':
      case 'get_sessions_by_state':
      case 'get_conversation_sessions':
      case 'get_session_responses':
        return [];

      // ── Provider Matrix (music only) ───────────────────────────────────────
      case 'list_provider_matrix':
        if (args?.studioId === 'music') return [
          { model_id: 'stable-audio-2', display_name: 'Stable Audio 2.0', provider: 'stability_audio', backend: 'hosted', capability: 'music-gen', status: 'verified', last_verified_at: '2026-05-05T00:00:00Z', pricing: { input: '0.09', output: null, unit: 'generation' }, quality_strengths: null, setup_required: false },
          { model_id: 'tts-1', display_name: 'TTS-1', provider: 'openai_tts', backend: 'hosted', capability: 'tts', status: 'verified', last_verified_at: '2026-05-05T00:00:00Z', pricing: { input: '0.015', output: null, unit: '1k_chars' }, quality_strengths: null, setup_required: false },
        ];
        return [];
      case 'get_setup_wizard':
        return {
          id: args?.provider ?? 'openai',
          display_name: args?.provider ?? 'OpenAI',
          homepage: 'https://example.com',
          pricing_page: 'https://example.com/pricing',
          pricing_verified_at: '2026-06-07',
          free_tier: 'Mock free tier',
          quality_strengths: 'Mock provider setup for deterministic E2E tests.',
          setup_steps: [
            { kind: 'external_link', title: 'Create or open account', url: 'https://example.com', note: 'Mock setup step.' },
            { kind: 'paste_token', title: 'Paste API key', field_label: 'API Key', field_placeholder: 'Paste test key', model_id: `${args?.provider ?? 'openai'}_global` },
            { kind: 'verify', title: 'Verify key', deep: false },
            { kind: 'done', title: 'Done' },
          ],
        };
      case 'verify_provider_key':
        return { provider: args?.provider ?? '', key_valid: true, models_total: 3, models_verified: 3, models_denied: 0, models_tier_required: 0, models_deprecated: 0, models_errored: 0, error_message: null };
      case 'store_key':
        return null;

      // ── Governance Pack ────────────────────────────────────────────────────
      case 'verify_governance':
        return {
          pack_version: '1.0.0',
          trust_posture: 'high',
          files: [
            { file_name: 'MoreAI Governance.md', status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'SECURITY.md',    status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'STANDARDS.md',   status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'DETERMINISM.md', status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'GATES.md',       status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'LICENSING.md',   status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'PRIVACY.md',     status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'INCIDENT.md',    status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
          ],
          last_checked_at: new Date().toISOString(),
        };
      case 'get_governance_audit':
        return [];
      case 'get_trust_posture':
        return 'high';
      case 'get_governance_folder_path':
        return 'C:\\Users\\MockUser\\.more_ai';
      case 'open_external_url':
        recordInvoke(cmd, args, []);
        return null;
      case 'open_governance_folder':
      case 'restore_governance_to_default':
      case 'restore_governance_file':
      case 'opt_out_governance_file':
        return null;

      // ── Folder watcher + clean mode ────────────────────────────────────────
      case 'list_folder_watchers':
        return [];
      case 'list_watcher_logs':
        return [];
      case 'get_clean_mode_config':
        return { enabled: false, hide_branding: false, minimal_ui: false };

      // ── Copilot ────────────────────────────────────────────────────────────
      case 'copilot_is_available':
        return false;
      case 'execute_copilot_single_turn':
        return { content: 'Mock copilot response', finish_reason: 'stop' };

      // ── Object-returning commands with sensible defaults ───────────────────
      case 'get_knowledge_stats':
        return { file_count: 0, word_count: 0, last_indexed_at: null };
      case 'get_active_project_context':
        return null;
      case 'get_location_profile':
        return null;
      case 'get_location_profile_storage_path':
        return 'C:\\Users\\MockUser\\AppData\\Local\\More AI by Trier OS\\location_profile.json';
      case 'get_audit_stats':
        return {
          total_entries: 0,
          chain_head_position: 0,
          chain_head_hash: 'mock000000',
          last_updated: now(),
          by_type: {},
        };
      case 'verify_audit_chain':
        return {
          total_entries: 0,
          chain_valid: true,
          first_broken_link: null,
          tamper_evidence: [],
        };
      case 'get_db_maintenance_stats':
        return {
          more_ai_db_mb: 0,
          score_db_mb: 0,
          keys_db_mb: 0,
          provenance_db_mb: 0,
          memory_db_mb: 0,
          last_maintenance_at: 'never',
        };
      case 'get_key_store_health':
        return { available: true, status: 'ok', degradedReason: null };
      case 'get_database_health_report':
        return {
          generatedAt: now(),
          appDataDir: 'C:\\Users\\MockUser\\AppData\\Local\\More AI by Trier OS',
          overallStatus: 'ok',
          keyStoreProcessState: { available: true, status: 'ok', degradedReason: null },
          databases: [
            {
              id: 'more_ai',
              fileName: 'more_ai.db',
              role: 'Main registry',
              status: 'ok',
              fatalToStartup: true,
              primaryPath: 'C:\\Users\\MockUser\\AppData\\Local\\More AI by Trier OS\\more_ai.db',
              activePath: 'C:\\Users\\MockUser\\AppData\\Local\\More AI by Trier OS\\more_ai.db',
              activeRecovery: false,
              expectedPrimaryJournal: 'C:\\Users\\MockUser\\AppData\\Local\\More AI by Trier OS\\more_ai.db-wal',
              expectedRecoveryJournal: '',
              primaryFile: { path: 'more_ai.db', exists: true, bytes: 0, modifiedAt: now(), readonly: false },
              walFile: { path: 'more_ai.db-wal', exists: false, bytes: 0, modifiedAt: null, readonly: false },
              shmFile: { path: 'more_ai.db-shm', exists: false, bytes: 0, modifiedAt: null, readonly: false },
              recoveryFile: { path: 'more_ai.recovery.db', exists: false, bytes: 0, modifiedAt: null, readonly: false },
              journalMode: 'wal',
              quickCheck: { ok: true, skipped: false, detail: 'Mock quick check passed.' },
              writeProbe: { ok: true, skipped: false, detail: 'Mock write probe passed.' },
              likelyCause: null,
            },
          ],
          recoveryFiles: [],
          startupLogTail: [],
          lastStartupDbSignal: null,
          recommendations: [],
        };
      case 'get_value_ledger_summary':
        return {
          total_spend_usd: 0,
          tasks_completed: 0,
          tasks_abandoned: 0,
          first_pass_rate: 0,
          corrections: 0,
          gate_passes: 0,
          gate_failures: 0,
          models: [],
        };
      case 'get_compression_summary':
        return {
          alltime_tokens_saved: 0,
          avg_ratio: 0,
          alltime_cost_saved: 0,
        };
      case 'get_configured_platforms':
        return [];
      case 'get_quality_gate_config':
        return { enabled: false, min_score: 0.7 };
      case 'get_sharing_policy':
        return { mode: 'local' };
      case 'get_simulation_preference':
        return { trigger_level: 'always', min_cost_threshold_usd: 0.1, updated_at: now() };
      case 'get_user_progression':
        return { level: 1, xp: 0 };
      case 'get_recommended_stack':
        return { models: [] };
      case 'get_pipeline_definition':
      case 'get_workflow_run':
      case 'get_swarm_run':
      case 'get_security_report':
      case 'get_device_profile':
        return null;
      case 'get_live_resource_snapshot':
        if (window.__MORE_AI_E2E_RESOURCE_STRESS__) {
          recordInvoke(cmd, args, []);
          window.__MORE_AI_E2E_RESOURCE_STRESS_COUNT__ = (window.__MORE_AI_E2E_RESOURCE_STRESS_COUNT__ ?? 0) + 1;
          return {
            vram_used_mb: 15360,
            vram_total_mb: 16384,
            vram_available_mb: 1024,
            ram_used_mb: 90112,
            ram_total_mb: 98304,
            cpu_pct: 94,
            active_agents: 2,
            throttle_active: true,
            throttle_reason: 'E2E stress: CPU, context scanner, and local model execution are under load.',
          };
        }
        return {
          vram_used_mb: 2048,
          vram_total_mb: 16384,
          vram_available_mb: 14336,
          ram_used_mb: 32768,
          ram_total_mb: 98304,
          cpu_pct: 18,
          active_agents: 1,
          throttle_active: false,
          throttle_reason: null,
        };
      case 'get_confidence_score':
        return 0;
      case 'get_extract_progress':
      case 'get_train_progress':
      case 'get_training_progress':
        return null;
      case 'diff_workflow_runs':
        return { added: [], removed: [], changed: [] };
      case 'ingest_document':
        return null;

      // ── Proactive / Connector ──────────────────────────────────────────────
      case 'emit_proactive_suggestion':
        return null;
      case 'check_all_ports':
        return [];
      case 'get_pending_proposals':
      case 'get_trusted_peers':
        return [];

      // ── Daily Briefing ─────────────────────────────────────────────────────
      case 'get_journal_entries':
        return [];
      case 'list_briefing_history':
        return [];

      // â”€â”€ DugBee / Talk-To Header â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'dugbee_get_talk_to_list':
        if (strictNoMoney()) {
          return [
            { id: 'dugbee_local', label: 'DugBee Local TTS', group: 'dugbee', icon: '🐝', available: true, recommended: true, hint: 'Built-in DugBee voice and skills', cost_class: 'free', offline: false },
            { id: 'bitnet', label: 'BitNet Reception Desk', group: 'local', icon: '⚡', available: true, recommended: false, hint: 'Bundled CPU-safe reception brain', cost_class: 'free', offline: false },
            { id: 'ollama:my_model%3Alatest', label: 'Ollama my_model:latest', group: 'local', icon: '🦙', available: true, recommended: true, hint: 'Exact-name Ollama model fixture', cost_class: 'free', offline: false },
          ];
        }
        return [
          { id: 'dugbee_local', label: 'DugBee Local TTS', group: 'dugbee', icon: '🐝', requires_key: false, status: 'ready', available: true, recommended: true, hint: 'Built-in DugBee voice and skills', cost_class: 'free', offline: false },
          { id: 'openai_api', label: 'OpenAI - gpt-5.5', group: 'api', icon: '🤖', requires_key: true, status: 'ready', available: true, recommended: false, hint: 'Direct provider route', cost_class: 'metered', offline: false },
          { id: 'bitnet', label: 'BitNet Reception Desk', group: 'local', icon: '⚡', requires_key: false, status: 'ready', available: true, recommended: false, hint: 'Bundled CPU-safe reception brain', cost_class: 'free', offline: false },
        ];
      case 'dugbee_brain_get_state':
        return { active_brain_id: 'bitnet', active_brain_label: 'BitNet Reception Desk', session_active: true, auto_escalate: true, threshold: 0.65 };
      case 'dugbee_brain_release_session':
      case 'dugbee_brain_set_default':
      case 'dugbee_brain_set_auto_escalate':
      case 'dugbee_start_local_brain':
        return null;
      case 'dugbee_ping_brain':
        return true;

      // ── Projects ───────────────────────────────────────────────────────────
      case 'list_projects':
        return [];

      // Video Editor
      case 'ensure_ffmpeg_available':
        return null;
      case 'list_recordings':
      case 'list_video_plugins':
        return [];

      // Playbooks
      case 'list_playbooks':
        return [];
      case 'compile_playbook_yaml':
        return {
          manifest: { name: 'Mock Playbook', version: '1.0', description: null, steps: [] },
          plan: {
            plan_id: 'mock-plan',
            steps: [],
            execution_waves: [],
            parallelism_degree: 0,
            estimated_critical_path_steps: 0,
            fused_step_count: 0,
          },
          checksum: 'mock-checksum',
          warnings: [],
        };
      case 'save_playbook':
        return {
          id: 'mock-playbook',
          name: args?.name ?? 'Mock Playbook',
          version: '1.0',
          description: args?.description ?? null,
          yaml_content: args?.yamlContent ?? '',
          checksum: 'mock-checksum',
          is_optimized: false,
          original_id: null,
          created_at: now(),
          updated_at: now(),
        };
      case 'analyze_playbook_for_optimization':
        return {
          playbook_id: args?.playbookId ?? 'mock-playbook',
          parallelizable_pairs: [],
          proposal_id: null,
          optimized_yaml: null,
          run_count: 0,
          message: 'No optimization opportunities found in the mock harness.',
        };
      case 'get_playbook_runs':
        return [];
      case 'delete_playbook':
        return null;

      // ── Content Pipeline ───────────────────────────────────────────────────
      case 'get_content_pipelines':
        return [];

      // ── File system ───────────────────────────────────────────────────────
      case 'read_dir': {
        const workspaceRoot = args?.workspacePath ?? 'G:\\More AI by Trier OS';
        const created = window.__MORE_AI_E2E_CREATED_FILES__ ?? [];
        return [
          { name: 'src', path: `${args?.workspacePath ?? 'G:\\More AI by Trier OS'}\\src`, is_dir: true, size: null },
          { name: 'README.md', path: `${args?.workspacePath ?? 'G:\\More AI by Trier OS'}\\README.md`, is_dir: false, size: 1024 },
          { name: 'package.json', path: `${args?.workspacePath ?? 'G:\\More AI by Trier OS'}\\package.json`, is_dir: false, size: 2048 },
          ...created.map(relPath => ({
            name: leafName(relPath),
            path: `${workspaceRoot}\\${relPath.replace(/\//g, '\\')}`,
            is_dir: false,
            size: 1024,
          })),
        ];
      }
      case 'collect_workspace_context':
        return [
          {
            name: 'README.md',
            path: `${args?.workspacePath ?? 'G:\\More AI by Trier OS'}\\README.md`,
            size: 1024,
            content: '# More AI IDE Audit\n\nThis markdown file exists so Playwright can verify the preview pane.\n',
          },
          {
            name: 'package.json',
            path: `${args?.workspacePath ?? 'G:\\More AI by Trier OS'}\\package.json`,
            size: 2048,
            content: '{ "name": "tauri-app", "version": "1.0.9", "scripts": { "typecheck": "tsc --noEmit" } }',
          },
          {
            name: 'IdeWorkspace.tsx',
            path: `${args?.workspacePath ?? 'G:\\More AI by Trier OS'}\\src\\components\\IdeWorkspace.tsx`,
            size: 4096,
            content: 'export const phase15Mock = true;\\nexport function IdeWorkspace() { return null; }\\n',
          },
        ];
      case 'read_file_content': {
        const targetPath = String(args?.path ?? args?.filePath ?? args?.relativePath ?? '');
        if (/README\.md$/i.test(targetPath)) {
          return '# More AI IDE Audit\n\nThis markdown file exists so Playwright can verify the preview pane.\n';
        }
        if (/package\.json$/i.test(targetPath)) {
          return '{\n  "name": "tauri-app",\n  "version": "1.0.9"\n}\n';
        }
        if ((window.__MORE_AI_E2E_CREATED_FILES__ ?? []).some(rel => targetPath.replace(/\\/g, '/').endsWith(rel))) {
          return `Mock content for ${leafName(targetPath)}\n`;
        }
        return 'export const phase15Mock = true;\n';
      }
      case 'write_file_content': {
        const workspaceRoot = args?.workspacePath ?? 'G:\\More AI by Trier OS';
        const targetPath = String(args?.relativePath ?? args?.targetPath ?? '');
        if (/^[a-zA-Z]:[\\/]/.test(targetPath) || targetPath.startsWith('\\\\')) {
          throw new Error(`Security violation: expected a workspace-relative file path, got ${targetPath}`);
        }
        const rel = normalizeWorkspaceRelative(workspaceRoot, targetPath);
        if (rel) {
          window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set([
            ...(window.__MORE_AI_E2E_CREATED_FILES__ ?? []),
            rel,
          ]));
          recordFileOp('write_file_content', { path: rel, contentLength: String(args?.content ?? '').length });
        }
        return null;
      }
      case 'delete_file': {
        const workspaceRoot = args?.workspacePath ?? 'G:\\More AI by Trier OS';
        const rel = normalizeWorkspaceRelative(workspaceRoot, String(args?.targetPath ?? args?.path ?? ''));
        window.__MORE_AI_E2E_CREATED_FILES__ = (window.__MORE_AI_E2E_CREATED_FILES__ ?? [])
          .filter(item => item !== rel && leafName(item) !== leafName(rel));
        recordFileOp('delete_file', { path: rel });
        return null;
      }
      case 'rename_file': {
        const workspaceRoot = args?.workspacePath ?? 'G:\\More AI by Trier OS';
        const from = normalizeWorkspaceRelative(workspaceRoot, String(args?.fromPath ?? args?.path ?? ''));
        const parent = from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : '';
        const to = `${parent}${String(args?.newName ?? leafName(from))}`;
        const created = window.__MORE_AI_E2E_CREATED_FILES__ ?? [];
        window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set(
          created.map(item => (item === from || leafName(item) === leafName(from)) ? to : item),
        ));
        recordFileOp('rename_file', { from, to });
        return `${workspaceRoot}\\${to.replace(/\//g, '\\')}`;
      }
      case 'copy_file': {
        const workspaceRoot = args?.workspacePath ?? 'G:\\More AI by Trier OS';
        const from = normalizeWorkspaceRelative(workspaceRoot, String(args?.fromPath ?? args?.path ?? ''));
        const to = normalizeWorkspaceRelative(workspaceRoot, String(args?.toPath ?? args?.targetPath ?? ''));
        if (to) {
          window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set([
            ...(window.__MORE_AI_E2E_CREATED_FILES__ ?? []),
            to,
          ]));
        }
        recordFileOp('copy_file', { from, to });
        return `${workspaceRoot}\\${to.replace(/\//g, '\\')}`;
      }
      case 'move_file': {
        const workspaceRoot = args?.workspacePath ?? 'G:\\More AI by Trier OS';
        const from = normalizeWorkspaceRelative(workspaceRoot, String(args?.fromPath ?? args?.path ?? ''));
        const to = normalizeWorkspaceRelative(workspaceRoot, String(args?.toPath ?? args?.targetPath ?? ''));
        const created = window.__MORE_AI_E2E_CREATED_FILES__ ?? [];
        window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set(
          created.map(item => (item === from || leafName(item) === leafName(from)) ? to : item),
        ));
        recordFileOp('move_file', { from, to });
        return `${workspaceRoot}\\${to.replace(/\//g, '\\')}`;
      }
      case 'create_folder':
      case 'delete_folder': {
        const workspaceRoot = args?.workspacePath ?? 'G:\\More AI by Trier OS';
        const rel = normalizeWorkspaceRelative(workspaceRoot, String(args?.targetPath ?? args?.relativePath ?? ''));
        recordFileOp(cmd, { path: rel });
        return null;
      }
      case 'list_workspace_tree':
        return 'src/\nREADME.md\npackage.json\n';
      case 'execute_terminal_command_session':
        return `mock terminal output for: ${args?.command ?? ''}`;
      case 'cancel_terminal_command':
      case 'kernel_cancel_all_sessions':
        recordInvoke(cmd, args, []);
        return cmd === 'kernel_cancel_all_sessions' ? 1 : null;
      case 'git_install_status':
        return {
          installed: true,
          executable_path: 'C:\\Program Files\\Git\\cmd\\git.exe',
          version: 'git version 2.54.0.windows.1',
          setup_hint: 'Git is ready in the no-money IDE audit harness.',
        };
      case 'get_git_status':
        return {
          is_repo: true,
          branch: 'codex-remediation',
          uncommitted_changes: true,
          dirty_count: 1,
          staged_count: 0,
          unstaged_count: 1,
          untracked_count: 0,
          conflict_count: 0,
          changed_files: [
            {
              path: 'src/components/IdeWorkspace.tsx',
              index_status: ' ',
              worktree_status: 'M',
              bucket: 'unstaged',
            },
          ],
        };
      case 'git_get_local_identity':
        return {
          user_name: 'MoreAI',
          user_email: 'more-ai-agent@example.local',
        };
      case 'git_set_local_identity':
        return 'Saved local Git identity';
      case 'git_init_repo':
        return 'Initialized empty Git repository';
      case 'git_ensure_starter_gitignore':
        return 'Starter .gitignore is ready';
      case 'git_create_local_backup_commit':
        return 'c81e90c Initial-backup';
      case 'git_tool_availability':
        return {
          git_installed: true,
          git_path: 'C:\\Program Files\\Git\\cmd\\git.exe',
          ssh_installed: true,
          gh_installed: false,
          credential_helper: 'manager-core',
        };
      case 'git_remote_status':
        return {
          remotes: [{
            name: 'origin',
            fetch_url: 'https://github.com/DougTrier/MoreAI.git',
            push_url: 'https://github.com/DougTrier/MoreAI.git',
            host: 'github.com',
            owner_repo: 'DougTrier/MoreAI',
            kind: 'github',
          }],
          upstream_branch: 'origin/codex-remediation',
          ahead: 1,
          behind: 0,
          has_remote: true,
        };
      case 'git_push_preflight':
        return {
          safe: true,
          warnings: [],
          blocked_paths: [],
          oversized_paths: [],
        };
      case 'git_set_remote':
        return `Saved remote ${args?.remoteName ?? 'origin'}`;
      case 'git_fetch_remote':
        return `Fetched ${args?.remoteName ?? 'origin'}`;
      case 'git_pull_current':
        return 'Already up to date.';
      case 'git_push_current':
        return 'Pushed current branch in no-money audit harness.';
      case 'git_github_token_status':
        return {
          configured: Boolean(window.__MORE_AI_E2E_GITHUB_TOKEN_CONFIGURED__),
          key_hint: window.__MORE_AI_E2E_GITHUB_TOKEN_CONFIGURED__ ? 'ghp_...mock' : null,
          key_store_available: true,
          setup_hint: window.__MORE_AI_E2E_GITHUB_TOKEN_CONFIGURED__
            ? 'Mock GitHub token is saved in the test key store.'
            : 'No GitHub token saved in the test key store.',
        };
      case 'git_store_github_token':
        window.__MORE_AI_E2E_GITHUB_TOKEN_CONFIGURED__ = true;
        return {
          configured: true,
          key_hint: 'ghp_...mock',
          key_store_available: true,
          setup_hint: 'Mock GitHub token saved in encrypted keys.db.',
        };
      case 'git_clear_github_token':
        window.__MORE_AI_E2E_GITHUB_TOKEN_CONFIGURED__ = false;
        return {
          configured: false,
          key_hint: null,
          key_store_available: true,
          setup_hint: 'Mock GitHub token removed.',
        };
      case 'git_create_github_pull_request':
        recordInvoke(cmd, args, []);
        return {
          url: 'https://github.com/DougTrier/MoreAI/pull/999',
          number: 999,
          owner_repo: 'DougTrier/MoreAI',
          head_branch: args?.headBranch ?? 'codex-remediation',
          base_branch: args?.baseBranch ?? 'main',
        };
      case 'git_list_branches':
        return [
          { name: 'codex-remediation', current: true },
          { name: 'main', current: false },
        ];
      case 'git_file_diff':
        return 'diff --git a/src/components/IdeWorkspace.tsx b/src/components/IdeWorkspace.tsx\\n+export const phase15Mock = true;\\n';
      case 'git_stage_file':
        return `Staged ${args?.path ?? 'file'}`;
      case 'git_unstage_file':
        return `Unstaged ${args?.path ?? 'file'}`;
      case 'git_discard_file':
        return `Discarded ${args?.path ?? 'file'}`;
      case 'git_commit_staged':
        return '70df27d39c50b12a23db4b05a4a076a8f23f0a73';
      case 'git_switch_branch':
        return `Switched to ${args?.branch ?? 'branch'}`;
      case 'git_create_branch':
        return `Created ${args?.branch ?? 'branch'}`;
      case 'list_session_tools':
        return [];
      case 'revoke_session_tool':
      case 'test_session_tool':
        return cmd === 'test_session_tool' ? 'mock session tool passed' : null;
      case 'auto_start_lsp':
      case 'index_workspace':
      case 'set_approved_orchestrate_workspace':
      case 'create_philosophy_template':
      case 'add_to_workspace':
        return null;
      case 'execute_agent_loop': {
        const input = args?.input ?? {};
        const modelId = String(input.model_id ?? '');
        const prompt = String(input.prompt ?? '');
        assertNoMoneySafeModels(cmd, args);
        const knownModelIds = new Set(modelRows().map(m => String(m.id)));
        if (!strictNoMoney() && modelId && !knownModelIds.has(modelId)) {
          throw new Error(`model not found: ${modelId}`);
        }
        if (input.allow_write && /c:\\windows\\|windows\\evil\.exe/i.test(prompt)) {
          throw new Error('Rejected by workspace scope boundary.');
        }
        const sessionId = args?.input?.session_id ?? 'agent_mock';
        if (/ide-audit-lifecycle-tools/i.test(prompt)) {
          const modelName = modelRows().find(m => String(m.id) === modelId)?.display_name ?? 'Mock IDE Tool Agent';
          const toolSteps = [
            {
              tool: 'write_file',
              input: { path: 'lifecycle/source.md', content: '# Lifecycle source\n' },
              result: 'Wrote lifecycle/source.md',
              op: { op: 'write_file', path: 'lifecycle/source.md', contentLength: 19 },
            },
            {
              tool: 'read_file',
              input: { path: 'lifecycle/source.md' },
              result: 'Read lifecycle/source.md',
              op: { op: 'read_file', path: 'lifecycle/source.md' },
            },
            {
              tool: 'write_file',
              input: { path: 'lifecycle/source.md', content: '# Lifecycle source\n\nUpdated.\n' },
              result: 'Updated lifecycle/source.md',
              op: { op: 'write_file', path: 'lifecycle/source.md', contentLength: 29 },
            },
            {
              tool: 'copy_file',
              input: { from_path: 'lifecycle/source.md', to_path: 'lifecycle/source-copy.md' },
              result: 'Copied lifecycle/source.md to lifecycle/source-copy.md',
              op: { op: 'copy_file', from: 'lifecycle/source.md', to: 'lifecycle/source-copy.md' },
            },
            {
              tool: 'move_file',
              input: { from_path: 'lifecycle/source-copy.md', to_path: 'lifecycle/moved-source.md' },
              result: 'Moved lifecycle/source-copy.md to lifecycle/moved-source.md',
              op: { op: 'move_file', from: 'lifecycle/source-copy.md', to: 'lifecycle/moved-source.md' },
            },
            {
              tool: 'rename_file',
              input: { from_path: 'lifecycle/source.md', new_name: 'SOURCE.md' },
              result: 'Renamed lifecycle/source.md to lifecycle/SOURCE.md',
              op: { op: 'rename_file', from: 'lifecycle/source.md', to: 'lifecycle/SOURCE.md' },
            },
            {
              tool: 'delete_file',
              input: { path: 'lifecycle/moved-source.md' },
              result: 'Deleted lifecycle/moved-source.md',
              op: { op: 'delete_file', path: 'lifecycle/moved-source.md' },
            },
          ];
          setTimeout(() => emitMockEvent('agent:text_chunk', {
            session_id: sessionId,
            model_id: modelId,
            model_name: modelName,
            text: `${modelName} is exercising the governed file lifecycle tools. `,
          }), 20);
          toolSteps.forEach((step, index) => {
            const callId = `mock-lifecycle-${index + 1}`;
            setTimeout(() => emitMockEvent('agent:tool_call', {
              session_id: sessionId,
              call_id: callId,
              tool_name: step.tool,
              tool_input_json: JSON.stringify(step.input),
              model_id: modelId,
              model_name: modelName,
            }), 50 + index * 35);
            setTimeout(() => {
              recordFileOp(step.op.op, step.op);
              if (step.tool === 'write_file') {
                window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set([
                  ...(window.__MORE_AI_E2E_CREATED_FILES__ ?? []),
                  String((step.input as any).path),
                ]));
              } else if (step.tool === 'copy_file') {
                window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set([
                  ...(window.__MORE_AI_E2E_CREATED_FILES__ ?? []),
                  String((step.input as any).to_path),
                ]));
              } else if (step.tool === 'move_file') {
                const fromPath = String((step.input as any).from_path);
                const toPath = String((step.input as any).to_path);
                window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set(
                  (window.__MORE_AI_E2E_CREATED_FILES__ ?? []).map(item => item === fromPath ? toPath : item),
                ));
              } else if (step.tool === 'rename_file') {
                const fromPath = String((step.input as any).from_path);
                const parent = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : '';
                const toPath = `${parent}${String((step.input as any).new_name)}`;
                window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set(
                  (window.__MORE_AI_E2E_CREATED_FILES__ ?? []).map(item => item === fromPath ? toPath : item),
                ));
              } else if (step.tool === 'delete_file') {
                const path = String((step.input as any).path);
                window.__MORE_AI_E2E_CREATED_FILES__ = (window.__MORE_AI_E2E_CREATED_FILES__ ?? [])
                  .filter(item => item !== path);
              }
              emitMockEvent('agent:tool_result', {
                session_id: sessionId,
                call_id: callId,
                result_preview: step.result,
                truncated: false,
                is_error: false,
                model_id: modelId,
                model_name: modelName,
              });
            }, 70 + index * 35);
          });
          setTimeout(() => emitMockEvent('agent:done', {
            session_id: sessionId,
            tool_calls_made: toolSteps.length,
            turns_made: 1,
            total_input_tokens: 120,
            total_output_tokens: 40,
            model_id: modelId,
            model_name: modelName,
          }), 100 + toolSteps.length * 35);
          return null;
        }
        if (/ide-audit-command-approval/i.test(prompt)) {
          const command = 'npm run typecheck';
          window.__MORE_AI_E2E_PENDING_CMD_SESSION__ = { sessionId, command };
          setTimeout(() => emitMockEvent('agent:text_chunk', {
            session_id: sessionId,
            text: 'Preparing to run a governed command. ',
          }), 20);
          setTimeout(() => emitMockEvent('agent:cmd_approval_required', {
            session_id: sessionId,
            command,
            reason: 'Mock policy requires approval for build/test commands.',
            approval_token: 'mock-command-token',
          }), 40);
          return null;
        }
        if (/ide-audit-write-file/i.test(prompt)) {
          const callId = 'mock-write-file-1';
          const fileName = 'cow-pacman.html';
          setTimeout(() => emitMockEvent('agent:text_chunk', {
            session_id: sessionId,
            text: 'Writing a small verified file. ',
          }), 20);
          setTimeout(() => emitMockEvent('agent:tool_call', {
            session_id: sessionId,
            call_id: callId,
            tool_name: 'write_file',
            tool_input_json: JSON.stringify({ path: fileName, content: '<!doctype html><title>Cow PacMan</title>' }),
          }), 40);
          setTimeout(() => {
            window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set([
              ...(window.__MORE_AI_E2E_CREATED_FILES__ ?? []),
              fileName,
            ]));
            emitMockEvent('agent:tool_result', {
              session_id: sessionId,
              call_id: callId,
              result_preview: `Wrote ${fileName}`,
              truncated: false,
              is_error: false,
            });
          }, 80);
          setTimeout(() => emitMockEvent('agent:done', {
            session_id: sessionId,
            tool_calls_made: 1,
            turns_made: 1,
            total_input_tokens: 64,
            total_output_tokens: 28,
          }), 140);
          return null;
        }
        if (/ide-audit-partial-error-after-write/i.test(prompt)) {
          const callId = 'mock-write-file-before-error';
          const fileName = 'Golf.html';
          setTimeout(() => emitMockEvent('agent:text_chunk', {
            session_id: sessionId,
            text: 'Writing the requested file before validating the final response. ',
          }), 20);
          setTimeout(() => emitMockEvent('agent:tool_call', {
            session_id: sessionId,
            call_id: callId,
            tool_name: 'write_file',
            tool_input_json: JSON.stringify({ path: fileName, content: '<!doctype html><title>Golf</title>' }),
          }), 40);
          setTimeout(() => {
            window.__MORE_AI_E2E_CREATED_FILES__ = Array.from(new Set([
              ...(window.__MORE_AI_E2E_CREATED_FILES__ ?? []),
              fileName,
            ]));
            emitMockEvent('agent:tool_result', {
              session_id: sessionId,
              call_id: callId,
              result_preview: `Wrote ${fileName}`,
              truncated: false,
              is_error: false,
            });
          }, 80);
          setTimeout(() => emitMockEvent('agent:error', {
            session_id: sessionId,
            message: 'Ollama native chat HTTP 400 Bad Request: Value looks like object, but cannot find closing symbol',
          }), 130);
          return null;
        }
        if (/routing-matrix-agent-plain-html/i.test(prompt)) {
          setTimeout(() => emitMockEvent('agent:text_chunk', {
            session_id: sessionId,
            text:
              'I will create the requested page.\n\n' +
              '```html\n' +
              '<!DOCTYPE html>\n' +
              '<html lang="en">\n' +
              '<head><meta charset="UTF-8"><title>Basketball</title></head>\n' +
              '<body><main><h1>Basketball Rules</h1><p>A polished basketball guide.</p></main></body>\n' +
              '</html>\n' +
              '```\n',
          }), 20);
          setTimeout(() => emitMockEvent('agent:done', {
            session_id: sessionId,
            tool_calls_made: 0,
            turns_made: 1,
            total_input_tokens: 80,
            total_output_tokens: 120,
          }), 80);
          return null;
        }
        setTimeout(() => emitMockEvent('agent:text_chunk', {
          session_id: sessionId,
          text: 'Mock agent started and is waiting for a safe checkpoint. ',
        }), 50);
        if (!String(args?.input?.prompt ?? '').includes('[phase15 hold]')) {
          setTimeout(() => emitMockEvent('agent:done', {
            session_id: sessionId,
            tool_calls_made: 0,
            turns_made: 1,
            total_input_tokens: 20,
            total_output_tokens: 12,
          }), 150);
        }
        return null;
      }
      case 'respond_to_cmd_approval': {
        const token = String(args?.token ?? '');
        const approved = Boolean(args?.approved);
        window.__MORE_AI_E2E_CMD_APPROVALS__ = [
          ...(window.__MORE_AI_E2E_CMD_APPROVALS__ ?? []),
          { token, approved },
        ];
        const pending = window.__MORE_AI_E2E_PENDING_CMD_SESSION__;
        if (approved && pending) {
          const callId = 'mock-run-command-1';
          setTimeout(() => emitMockEvent('agent:tool_call', {
            session_id: pending.sessionId,
            call_id: callId,
            tool_name: 'run_command',
            tool_input_json: JSON.stringify({ command: pending.command }),
          }), 10);
          setTimeout(() => emitMockEvent('agent:tool_result', {
            session_id: pending.sessionId,
            call_id: callId,
            result_preview: 'Command approved and completed in the no-money IDE audit harness.',
            truncated: false,
            is_error: false,
          }), 40);
          setTimeout(() => emitMockEvent('agent:text_chunk', {
            session_id: pending.sessionId,
            text: 'Command approved and completed. ',
          }), 50);
          setTimeout(() => emitMockEvent('agent:done', {
            session_id: pending.sessionId,
            tool_calls_made: 1,
            turns_made: 1,
            total_input_tokens: 80,
            total_output_tokens: 20,
          }), 80);
        }
        window.__MORE_AI_E2E_PENDING_CMD_SESSION__ = undefined;
        return null;
      }
      case 'respond_to_write_confirm':
      case 'respond_to_tool_approval':
        return null;
      case 'execute_conductor_session':
        assertNoMoneySafeModels(cmd, args);
        window.__MORE_AI_E2E_CONDUCTOR_CALL__ = args;
        return {
          session_id: 'mock-conductor-session',
          plan: JSON.stringify({
            assignments: (args?.workerModelIds ?? []).map((model_id: string, index: number) => ({
              model_id,
              directive: `Verify IDE route ${index + 1} without live spend.`,
            })),
            synthesis_goal: 'Produce a verified IDE audit summary.',
          }),
          worker_results: (args?.workerModelIds ?? []).map((model_id: string) => ({
            session_id: `mock-conductor-worker-${model_id}`,
            model_id,
            model_name: modelRows().find(m => m.id === model_id)?.display_name ?? model_id,
            directive: 'Verify IDE wiring.',
            output: 'No-money full-tooling worker completed its assigned IDE audit route with a read, safe command, and file refresh proof.',
            status: 'completed',
            cost_usd: 0,
            latency_ms: 12,
            tool_calls_made: 3,
            turns_made: 1,
            files_modified: ['cow-pacman.html'],
            key_findings: ['Full-tooling worker path exercised in no-money harness.'],
            error: null,
          })),
          audit_verdict: 'No-money orchestrator audit accepted the full-tooling worker evidence.',
          audit_accepted: true,
          repair_results: [],
          synthesis: 'No-money Conductor synthesis completed after full-tooling worker execution and audit-out check.',
          total_cost_usd: 0,
          status: 'completed',
        };
      case 'cancel_agent_loop':
        recordInvoke(cmd, args, []);
        return null;
      case 'inject_agent_message':
        return null;
      case 'get_model_domain_profile':
      case 'get_project_personality':
      case 'get_latest_retrospective':
      case 'get_active_project_context':
        return null;
      case 'get_sync_history':
      case 'get_working_memory':
      case 'list_long_term_lessons':
      case 'list_peer_messages':
        return [];
      case 'check_pending_outcomes':
        return null;
      case 'webview_get_status':
        return { current_url: '', title: 'AI WebView Home', is_loading: false, is_https: false, permission_ceiling: 'read_only', control_state: 'user_control', browser_window_created: false };
      case 'webview_get_page_text':
        return { url: 'https://example.com', title: 'Example', text: 'Example visible page text for COE inspection.', word_count: 8 };
      case 'webview_execute_script':
        return 'ok';
      case 'webview_navigate':
      case 'webview_go_back':
      case 'webview_go_forward':
      case 'webview_reload':
        return { current_url: args?.url ?? 'https://example.com', title: 'Example', is_loading: false, is_https: true, permission_ceiling: 'read_only', control_state: 'user_control', browser_window_created: true };
      case 'chat_music_server':
        return '[Verse 1]\nMock lyric line one\nMock lyric line two';
      case 'generate_lyrics_music_server':
        return '[Verse 1]\nMock generated lyrics';
      case 'generate_music':
        return { mp3: 'mock.mp3', wav: null, score: 0.9 };
      case 'get_generation_log':
        return '';
      case 'list_model_offerings':
      case 'list_provider_accounts':
      case 'list_routes':
      case 'list_vendors':
        return [];
      case 'list_colosseum_matches':
        return [];
      case 'list_agent_capability_cards':
        return [];
      case 'list_colosseum_games':
        return [
          { id: 'battleship', name: 'Battleship', icon: '⚓', tier: 1, primary_cognitive: 'spatial search and memory', drift_signal: 'repeats fired coordinates or abandons hit streaks', match_count: 0, is_builtin: true },
          { id: 'blackjack', name: 'Blackjack', icon: '🂡', tier: 1, primary_cognitive: 'arithmetic, probability, risk calibration', drift_signal: 'strategy drift under repeated hands', match_count: 0, is_builtin: true },
          { id: 'monopoly', name: 'Monopoly', icon: '🏘️', tier: 1, primary_cognitive: 'resource planning, delayed reward, negotiation', drift_signal: 'overpays for weak assets or misses compounding advantages', match_count: 0, is_builtin: true },
        ];
      case 'get_arena_stats':
        return { total_matches: 0, agent_agent_matches: 0, human_agent_matches: 0, human_human_matches: 0, models_calibrated: 0, games_with_data: [] };
      case 'get_due_gauntlet_schedules':
      case 'list_gauntlet_schedules':
        return [];
      case 'start_colosseum_match':
        assertNoMoneySafeModels(cmd, args);
        return mockColosseumState(args ?? {});
      case 'run_next_turn':
      case 'deal_next_round':
      case 'get_match_display_state':
        return mockColosseumState(args ?? {});
      case 'submit_human_move':
        recordInvoke(cmd, args, []);
        return mockColosseumState({ game: 'battleship', matchType: 'human_cpu', playerAId: 'player', playerAType: 'human', playerBId: 'cpu', afterMove: true });
      case 'start_swarm_run':
        assertNoMoneySafeModels(cmd, args);
        return 'mock-swarm-run';
      case 'record_branch_output':
      case 'complete_swarm_run':
      case 'abort_swarm_run':
      case 'set_orchestra_role':
      case 'add_orchestra_step':
      case 'complete_orchestra_run':
      case 'create_orchestra_run':
        return null;
      case 'plugin:dialog|open':
        return '/mock/folder';
      case 'plugin:fs|read_file':
        return new Uint8Array(0);

      // ── Event system ──────────────────────────────────────────────────────
      case 'plugin:event|listen':
        window.__TAURI_MOCK_LISTENERS__[args?.event] = window.__TAURI_MOCK_LISTENERS__[args?.event] || [];
        window.__TAURI_MOCK_LISTENERS__[args?.event].push(window.__TAURI_MOCK_LISTENERS__[args?.handler]);
        return 1;
      case 'plugin:event|unlisten':
        return null;

      // ── Catch-all: throw so component .catch() handlers activate ──────────
      default:
        throw new Error(`mock: unhandled invoke command '${cmd}'`);
    }
  };

  window.__TAURI_INTERNALS__.listen = async function(event: string, handler: any) {
    window.__TAURI_MOCK_LISTENERS__[event] = window.__TAURI_MOCK_LISTENERS__[event] || [];
    window.__TAURI_MOCK_LISTENERS__[event].push(handler);
    return async function() {};
  };

  setInterval(function() {
    const listeners = window.__TAURI_MOCK_LISTENERS__['telemetry:update'];
    if (listeners) {
      listeners.forEach(function(h: any) {
        if (typeof h === 'function') h({
          payload: {
            cpu_usage: 45.0, cpu_temp: null,
            memory_used_mb: 500, memory_total_mb: 16000,
            gpu_vram_kb: null, gpu_temperature: null,
            active_streams: 0, model_throughputs: [],
            recommendations: ['High CPU usage detected. Consider pausing background apps.'],
          },
        });
      });
    }
  }, 1000);
}
