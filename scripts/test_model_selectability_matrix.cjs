const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTsModule(relativePath, mocks = {}) {
  const filename = path.join(root, relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  const localRequire = (request) => {
    if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
    return require(request);
  };
  // Run the compiled helper in a tiny CommonJS harness. This keeps the contract
  // bound to the real TypeScript source while staying independent of Vite.
  new Function('require', 'exports', 'module', '__filename', '__dirname', output)(
    localRequire,
    module.exports,
    module,
    filename,
    path.dirname(filename),
  );
  return module.exports;
}

const modelTypes = loadTsModule(path.join('src', 'types', 'models.ts'));
const modelUtils = loadTsModule(path.join('src', 'lib', 'modelUtils.ts'), {
  '../types/models': modelTypes,
});

const {
  compareDirectRoutePreference,
  filterSelectableModels,
  getModelUnavailabilityReason,
  isModelSelectable,
} = modelUtils;

function model(overrides = {}) {
  const id = overrides.id ?? `model-${Math.random().toString(36).slice(2)}`;
  return {
    id,
    display_name: overrides.display_name ?? id,
    provider_type: overrides.provider_type ?? 'ollama',
    source_class: overrides.source_class ?? 'local_llm',
    endpoint_url: overrides.endpoint_url ?? 'http://127.0.0.1:11434',
    api_key_ref: overrides.api_key_ref ?? '',
    key_hint: overrides.key_hint ?? '',
    model_name: overrides.model_name ?? id,
    enabled: overrides.enabled ?? true,
    supports_streaming: overrides.supports_streaming ?? true,
    cert_fingerprint: overrides.cert_fingerprint ?? null,
    health_status: overrides.health_status ?? 'ok',
    last_seen_at: overrides.last_seen_at ?? '2026-06-14T00:00:00Z',
    last_latency_ms: overrides.last_latency_ms ?? 42,
    availability_status: overrides.availability_status ?? 'available',
    deprecated_at: overrides.deprecated_at ?? null,
    deprecated_reason: overrides.deprecated_reason ?? null,
    cost_tier: overrides.cost_tier ?? 'free',
    shareable: overrides.shareable ?? false,
    max_context_tokens: overrides.max_context_tokens ?? 8192,
    supports_vision: overrides.supports_vision ?? false,
    pricing_url: overrides.pricing_url ?? null,
    input_cost_per_mtok: overrides.input_cost_per_mtok ?? null,
    output_cost_per_mtok: overrides.output_cost_per_mtok ?? null,
    created_at: overrides.created_at ?? '2026-06-14T00:00:00Z',
    updated_at: overrides.updated_at ?? '2026-06-14T00:00:00Z',
    selection_status: overrides.selection_status ?? 'selectable',
    last_verified_at: overrides.last_verified_at ?? '2026-06-14T00:00:00Z',
    effective_context_tokens: overrides.effective_context_tokens ?? 8192,
    context_safety_margin_pct: overrides.context_safety_margin_pct ?? 15,
    role_badges: overrides.role_badges ?? [],
    use_case_tags: overrides.use_case_tags ?? ['chat'],
    ...overrides,
  };
}

const localOllama = model({
  id: 'ollama-chat',
  display_name: 'Ollama Chat',
  provider_type: 'ollama',
  source_class: 'local_llm',
  model_name: 'llama3.2:latest',
  endpoint_url: '',
});

const directOpenAi = model({
  id: 'openai-direct',
  display_name: 'OpenAI GPT Direct',
  provider_type: 'openai',
  source_class: 'online_api',
  api_key_ref: 'openai_api_key',
  endpoint_url: 'https://api.openai.com/v1',
  model_name: 'gpt-4.1-mini',
  cost_tier: 'paid',
});

const openRouterDuplicate = model({
  id: 'openrouter-gpt',
  display_name: 'OpenRouter GPT',
  provider_type: 'openrouter',
  source_class: 'online_api',
  api_key_ref: 'openrouter_api_key',
  endpoint_url: 'https://openrouter.ai/api/v1',
  model_name: 'openai/gpt-4.1-mini',
  cost_tier: 'paid',
});

const disabled = model({ id: 'disabled', enabled: false });
const offline = model({ id: 'offline', health_status: 'offline' });
const deprecated = model({ id: 'deprecated', availability_status: 'deprecated' });
const reservedVoice = model({ id: 'reserved-voice', provider_type: 'llama_cpp', endpoint_url: 'http://127.0.0.1:11435', selection_status: 'reserved' });
const missingEndpoint = model({ id: 'lm-studio-missing-endpoint', provider_type: 'lm_studio', endpoint_url: '', model_name: 'local.gguf' });
const imageOnly = model({
  id: 'image-only',
  provider_type: 'local_diffusion',
  source_class: 'local_image',
  model_name: 'sdxl.safetensors',
  use_case_tags: ['image_generation'],
});
const audioOnly = model({
  id: 'audio-only',
  provider_type: 'local_audio',
  source_class: 'local_audio',
  model_name: 'ace-step-music-runtime',
  use_case_tags: ['audio', 'music_generation'],
});
const videoOnly = model({
  id: 'video-only',
  provider_type: 'local_video',
  source_class: 'local_video',
  model_name: 'wan-video-runner',
  use_case_tags: ['video_generation'],
});
const dugbeeTtsReserved = model({
  id: 'dugbee-tts-reserved',
  display_name: 'DugBee Local TTS',
  provider_type: 'llama_cpp',
  source_class: 'local_audio',
  endpoint_url: 'http://127.0.0.1:11436',
  model_name: 'dugbee-local-tts',
  selection_status: 'reserved',
  role_badges: ['DugBee Voice'],
  use_case_tags: ['audio'],
});
const testAdapter = model({
  id: 'test-adapter-chat',
  display_name: 'Test Adapter Chat',
  provider_type: 'test_adapter',
  source_class: 'online_api',
  endpoint_url: 'mock://models/test-adapter',
  model_name: 'test-adapter-chat',
  cost_tier: 'free',
});

const matrix = [
  localOllama,
  directOpenAi,
  openRouterDuplicate,
  disabled,
  offline,
  deprecated,
  reservedVoice,
  missingEndpoint,
  imageOnly,
  audioOnly,
  videoOnly,
  dugbeeTtsReserved,
  testAdapter,
];

const selectableChat = filterSelectableModels(matrix, {
  purpose: 'chat',
  reservedModelIds: ['reserved-by-runtime'],
});
const selectableChatIds = selectableChat.map(m => m.id);

assert.deepEqual(selectableChatIds.sort(), [
  'ollama-chat',
  'openai-direct',
  'openrouter-gpt',
  'test-adapter-chat',
].sort(), 'chat picker should expose only runnable chat rows and preserve route duplicates');

assert.equal(isModelSelectable(disabled, { purpose: 'chat' }), false, 'disabled rows are hidden');
assert.equal(isModelSelectable(offline, { purpose: 'chat' }), false, 'offline rows are hidden');
assert.equal(isModelSelectable(deprecated, { purpose: 'chat' }), false, 'deprecated rows are hidden');
assert.equal(isModelSelectable(reservedVoice, { purpose: 'chat' }), false, 'reserved voice/runtime rows are hidden');
assert.equal(isModelSelectable(dugbeeTtsReserved, { purpose: 'chat' }), false, 'DugBee/TTS reserved rows are hidden from chat pickers');
assert.equal(isModelSelectable(missingEndpoint, { purpose: 'chat' }), false, 'endpoint-less LM Studio rows are hidden from runnable pickers');
assert.equal(isModelSelectable(imageOnly, { purpose: 'chat' }), false, 'wrong-purpose assets are hidden from chat pickers');
assert.equal(isModelSelectable(audioOnly, { purpose: 'chat' }), false, 'audio/music-only assets are hidden from chat pickers');
assert.equal(isModelSelectable(videoOnly, { purpose: 'chat' }), false, 'video-only assets are hidden from chat pickers');

const runtimeReserved = model({ id: 'runtime-reserved' });
assert.equal(
  isModelSelectable(runtimeReserved, { purpose: 'chat', reservedModelIds: ['runtime-reserved'] }),
  false,
  'reservedModelIds option hides active runtime reservations',
);

assert.match(
  getModelUnavailabilityReason(missingEndpoint, { purpose: 'chat' }) ?? '',
  /explicit endpoint/,
  'missing endpoint reason should tell users what to repair',
);

const selectableImageIds = filterSelectableModels(matrix, { purpose: 'image_generation' }).map(m => m.id);
assert.ok(selectableImageIds.includes('image-only'), 'image assets remain visible in image-generation selectors');
assert.ok(!selectableImageIds.includes('ollama-chat'), 'chat-only local LLM rows do not bleed into image selectors');

const selectableAudioIds = filterSelectableModels(matrix, { purpose: 'audio' }).map(m => m.id);
assert.ok(selectableAudioIds.includes('audio-only'), 'audio assets remain visible in audio selectors');
assert.ok(!selectableAudioIds.includes('dugbee-tts-reserved'), 'DugBee/TTS reserved assets stay hidden even from audio selectors');

const selectableVideoIds = filterSelectableModels(matrix, { purpose: 'video_generation' }).map(m => m.id);
assert.deepEqual(selectableVideoIds, ['video-only'], 'video selectors expose video-capable rows without leaking them into chat');

assert.ok(
  selectableChatIds.includes('openai-direct') && selectableChatIds.includes('openrouter-gpt'),
  'direct and OpenRouter copies of the same provider model remain separate route choices',
);
assert.equal(
  compareDirectRoutePreference(directOpenAi, openRouterDuplicate),
  -1,
  'direct route sorts before OpenRouter for comparable model identities',
);

console.log(JSON.stringify({
  selectableChatIds: selectableChatIds.sort(),
  selectableImageIds: selectableImageIds.sort(),
  selectableAudioIds: selectableAudioIds.sort(),
  selectableVideoIds: selectableVideoIds.sort(),
  routePreference: 'direct-before-openrouter',
}, null, 2));
console.log('Model selectability matrix contract passed');
