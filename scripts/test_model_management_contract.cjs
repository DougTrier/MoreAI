const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const modelListTable = read('src', 'components', 'ModelListTable.tsx');
const modelListTableCss = read('src', 'components', 'ModelListTable.css');
const modelSelect = read('src', 'components', 'ModelSelect.tsx');
const modelSelectCss = read('src', 'components', 'ModelSelect.css');
const chatWorkspace = read('src', 'components', 'ChatWorkspace.tsx');
const chatWorkspaceCss = read('src', 'components', 'ChatWorkspace.css');
const talkToEditModal = read('src', 'components', 'TalkToEditModal.tsx');
const talkToSelector = read('src', 'components', 'TalkToSelector.tsx');
const p2pModelBar = read('src', 'components', 'P2PModelBar.tsx');
const browserWorkspace = read('src', 'components', 'BrowserWorkspace.tsx');
const catalogWorkspace = read('src', 'components', 'CatalogWorkspace.tsx');
const swarmWorkspace = read('src', 'components', 'SwarmModeWorkspace.tsx');
const ideWorkspace = read('src', 'components', 'IdeWorkspace.tsx');
const colosseumWorkspace = read('src', 'components', 'ColosseumWorkspace.tsx');
const colosseumWorkspaceCss = read('src', 'components', 'ColosseumWorkspace.css');
const orchestraWorkspace = read('src', 'components', 'OrchestraModeWorkspace.tsx');
const brainPanel = read('src', 'components', 'BrainPanel.tsx');
const easySwarmLocalButton = read('src', 'components', 'EasySwarmLocalButton.tsx');
const growthWorkspace = read('src', 'components', 'GrowthWorkspace.tsx');
const hardwareBridgePanel = read('src', 'components', 'HardwareBridgePanel.tsx');
const hardwareVisionPanel = read('src', 'components', 'HardwareVisionPanel.tsx');
const knowledgeWorkspace = read('src', 'components', 'KnowledgeWorkspace.tsx');
const legacyProtocolPanel = read('src', 'components', 'LegacyProtocolPanel.tsx');
const pictureEditorWorkspace = read('src', 'components', 'PictureEditorWorkspace.tsx');
const schemaExtractorPanel = read('src', 'components', 'SchemaExtractorPanel.tsx');
const skillBuilderWorkspace = read('src', 'components', 'SkillBuilderWorkspace.tsx');
const skillCompiler = read('src', 'components', 'AgentBuilder', 'SkillCompiler.tsx');
const modelRegistry = read('src', 'components', 'ModelRegistry.tsx');
const modelUtils = read('src', 'lib', 'modelUtils.ts');
const modelTypes = read('src', 'types', 'models.ts');
const packageJson = JSON.parse(read('package.json'));
const modelsCommands = read('src-tauri', 'src', 'commands', 'models.rs');
const firstRunBootstrap = read('src-tauri', 'src', 'commands', 'first_run_bootstrap.rs');
const ollamaCommands = read('src-tauri', 'src', 'commands', 'ollama.rs');
const hfDownloadCommands = read('src-tauri', 'src', 'commands', 'hf_download.rs');
const bitnetServerCommands = read('src-tauri', 'src', 'commands', 'bitnet_server.rs');
const hardwareScanCommands = read('src-tauri', 'src', 'commands', 'hardware_scan.rs');
const tauriLib = read('src-tauri', 'src', 'lib.rs');
const tauriCommandsMod = read('src-tauri', 'src', 'commands', 'mod.rs');
const appTsx = read('src', 'App.tsx');
const appCss = read('src', 'App.css');
const settingsWorkspace = read('src', 'components', 'SettingsWorkspace.tsx');
const e2eMockTauri = read('e2e', 'mock-tauri.ts');
const e2eModelSelectionMatrix = read('e2e', 'model-selection-matrix.spec.ts');

assert.match(modelListTable, /displayMode\?: 'compact' \| 'full'/);
assert.match(modelListTable, /data-testid="model-list-row"/);
assert.match(modelListTable, /data-model-id=\{model\.id\}/);
assert.match(modelListTable, /data-model-name=\{model\.display_name\}/);
assert.match(modelListTable, /model-list-table-wrap--\$\{displayMode\}/);
for (const column of ['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'test', 'active']) {
  assert.ok(modelListTable.includes(`'${column}'`), `Shared model table missing column: ${column}`);
}
assert.match(modelListTable, /chat-online-th--sortable/);
assert.match(modelListTable, /<ModelRouteBadge model=\{model\}/);
assert.match(modelListTable, /getModelUseCaseBadges\(model\)/);
assert.match(modelListTableCss, /model-list-table-wrap--compact/);

assert.match(modelUtils, /export function isModelSelectable\(/);
assert.match(modelUtils, /export function normalizeModelIdentity/);
assert.match(modelUtils, /export function getModelIdentityKey/);
assert.match(modelUtils, /export function dedupeModelsByIdentity/);
assert.match(modelUtils, /export function classifyModelCapabilities/);
assert.match(modelUtils, /export function getModelUnavailabilityReason/);
assert.match(modelUtils, /selectionStatus && selectionStatus !== 'selectable'/);
assert.match(modelUtils, /selectionStatus === 'reserved'/);
assert.match(modelUtils, /selectionStatus === 'occupied'/);
assert.match(modelUtils, /model\.health_status === 'offline'/);
assert.match(modelUtils, /availability === 'deprecated'/);
assert.match(modelUtils, /reservedModelIds/);
assert.match(modelUtils, /requiresExplicitLocalEndpoint/);
assert.match(modelUtils, /This local runtime needs an explicit endpoint before it can run/);
assert.match(modelUtils, /export function filterSelectableModels\(/);
assert.match(modelUtils, /dedupeModelsByIdentity\(models, true\)\.filter/);
assert.match(modelUtils, /export const MODEL_USE_CASE_OPTIONS/);
assert.match(modelUtils, /Image Generation/);
assert.match(modelUtils, /Music Generation/);
assert.match(modelUtils, /export const PREFER_DIRECT_ROUTES_STORAGE_KEY/);
assert.match(modelUtils, /export function compareDirectRoutePreference/);
assert.match(modelUtils, /export function getRecommendedTier/);
assert.match(modelUtils, /export function getRecommendedSortValue/);

assert.match(modelSelect, /MODEL_USE_CASE_OPTIONS/);
assert.match(modelSelect, /data-testid="model-select"/);
assert.match(modelSelect, /data-testid="model-select-trigger"/);
assert.match(modelSelect, /data-testid="model-select-option"/);
assert.match(modelSelect, /data-model-id=\{m\.id\}/);
assert.match(modelSelectCss, /\.ms-panel[\s\S]*z-index:\s*2147483000/);
assert.match(modelSelect, /dedupeModelsByIdentity\(\[\.\.\.models, \.\.\.peerModels\], true\)/);
assert.match(modelSelect, /modelMatchesUseCase\(m, purpose\)/);
assert.match(modelSelect, /isModelSelectable\(m, \{ purpose \}\)/);
assert.match(modelSelect, /compareDirectRoutePreference\(a, b\)/);
assert.match(modelSelect, /getModelRouteInfo\(m\)/);
assert.match(modelSelect, /routeInfo\.label\} route/);

for (const [label, source] of [
  ['ChatWorkspace', chatWorkspace],
  ['TalkToEditModal', talkToEditModal],
  ['CatalogWorkspace', catalogWorkspace],
  ['SwarmModeWorkspace', swarmWorkspace],
  ['IdeWorkspace', ideWorkspace],
]) {
  assert.match(source, /models:updated/, `${label} should refresh after model/provider changes`);
}

assert.match(chatWorkspace, /filterSelectableModels/);
assert.match(chatWorkspaceCss, /\.chat-model-centered-popup[\s\S]*z-index:\s*2147483100/);
assert.match(chatWorkspace, /zIndex:\s*2147483090/);
assert.match(chatWorkspace, /title="OpenRouter .*access 200\+ models through a single API key"/);
assert.match(p2pModelBar, /zIndex:\s*2147483100/);
assert.match(chatWorkspace, /const chatSelectableModels = filterSelectableModels\(models, \{ purpose: 'chat' \}\)/);
assert.match(chatWorkspace, /const modelPool = modelsRef\.current\.length \? modelsRef\.current : models/);
assert.match(chatWorkspace, /filterSelectableModels\(modelPool, \{ purpose: 'chat' \}\)/);
assert.match(chatWorkspace, /const selectableLocalModels = filterSelectableModels\(localModels, \{ purpose: 'all' \}\)/);
assert.match(chatWorkspace, /const chatCapableLocalModels = localModelsForCategory\(selectableLocalModels, 'chat'\)/);
assert.match(chatWorkspace, /hiddenNonChatLocalCount/);
assert.match(chatWorkspace, /local non-chat model/);
assert.match(talkToEditModal, /filterSelectableModels\(all\)/);
assert.match(talkToSelector, /isModelSelectable\(m\)/);
assert.match(talkToSelector, /data-testid="talk-to-selector-button"/);
assert.match(talkToSelector, /data-testid="talk-to-menu"/);
assert.match(talkToSelector, /data-testid="talk-to-option"/);
assert.match(talkToSelector, /data-talk-to-id=/);
assert.match(talkToSelector, /import ModelRouteBadge from '\.\/ModelRouteBadge'/);
assert.match(talkToSelector, /model\?: ModelRecord/);
assert.match(talkToSelector, /<ModelRouteBadge model=\{e\.model\} \/>/);
assert.match(talkToSelector, /route-badge--direct/);
assert.match(talkToSelector, /activeEntry\?\.label/);
assert.match(talkToSelector, /const select = useCallback\(async \(entry: TalkToEntry\)/);
assert.match(talkToSelector, /dugbee_brain_set_default/);
assert.match(talkToSelector, /data\.find\(e => e\.id === DUGBEE_LOCAL_TALK_TO_ID \|\| e\.group === 'dugbee'\) \?\? data\.find\(e => e\.group === 'local'\)/);
assert.match(talkToSelector, /coeActive && coeBrainMode === 'dedicated' && coeBrainId !== entry\.id/);
assert.match(talkToSelector, /setCoeBrainId\(entry\.id\)/);
assert.match(talkToSelector, /writeStorage\(COE_BRAIN_ID_KEY, entry\.id\)/);
assert.match(catalogWorkspace, /!myShowDisabled && !isModelSelectable\(m\)/);
assert.match(catalogWorkspace, /data-testid="catalog-workspace"/);
assert.match(swarmWorkspace, /filterSelectableModels\(await invoke<ModelRecord\[\]>\('list_models'\)\)/);
assert.match(swarmWorkspace, /<ModelSelect/);

assert.match(ideWorkspace, /filterSelectableModels\(models\)/);
assert.match(ideWorkspace, /getModelRouteInfo/);
assert.match(ideWorkspace, /type OnlineSortCol = 'name' \| 'route' \| 'context' \| 'cost' \| 'latency' \| 'instances'/);
assert.match(ideWorkspace, /const sortedOpenRouterModels = \[\.\.\.openRouterModels\]\.sort\(compareIdeOnlineModels\)/);
assert.match(ideWorkspace, /<ModelRouteBadge model=\{m\} \/>/);
assert.match(ideWorkspace, /Output \$\/M/);
assert.match(ideWorkspace, /ideModelCostValue = \(model: ModelRecord\)/);
assert.match(ideWorkspace, /ideInstanceSortValue = \(model: ModelRecord\)/);

assert.match(colosseumWorkspace, /filterSelectableModels\(allModels, \{ purpose: 'chat' \}\)/);
assert.match(colosseumWorkspace, /data-testid="colosseum-agent-model-select"/);
assert.match(colosseumWorkspace, /data-testid="colosseum-start-match-button"/);
assert.match(colosseumWorkspaceCss, /\.col-viewer[\s\S]*z-index:\s*2147483200/);
assert.match(colosseumWorkspace, /filterSelectableModels\(m\.value, \{ purpose: 'chat' \}\)/);
assert.match(colosseumWorkspace, /setPlayerAId\(current =>/);
assert.match(colosseumWorkspace, /setAgentRoleModelId\(current =>/);
assert.match(orchestraWorkspace, /filterSelectableModels\(m, \{ purpose: 'chat' \}\)/);
assert.match(browserWorkspace, /filterSelectableModels\(res, \{ purpose: 'chat' \}\)/);
assert.match(brainPanel, /filterSelectableModels\(ms, \{ purpose: 'chat' \}\)/);
assert.match(easySwarmLocalButton, /filterSelectableModels\(allModels, \{ purpose: 'chat' \}\)/);
assert.match(growthWorkspace, /filterSelectableModels\(all, \{ purpose: 'chat' \}\)/);
assert.match(hardwareBridgePanel, /filterSelectableModels\(m, \{ purpose: 'chat' \}\)/);
assert.match(hardwareVisionPanel, /filterSelectableModels\(all, \{ purpose: 'vision' \}\)/);
assert.match(knowledgeWorkspace, /filterSelectableModels\(all, \{ purpose: 'chat' \}\)/);
assert.match(legacyProtocolPanel, /filterSelectableModels\(all, \{ purpose: 'chat' \}\)/);
assert.match(pictureEditorWorkspace, /isModelSelectable\(model, \{ purpose: 'image_generation' \}\)/);
assert.match(schemaExtractorPanel, /filterSelectableModels\(all, \{ purpose: 'chat' \}\)/);
assert.match(skillBuilderWorkspace, /filterSelectableModels\(ms, \{ purpose: 'chat' \}\)/);
assert.match(skillCompiler, /filterSelectableModels\(all, \{ purpose: 'chat' \}\)/);
assert.equal(packageJson.scripts['test:model-selectability'], 'node scripts/test_model_selectability_matrix.cjs');
assert.equal(packageJson.scripts['e2e:model-selection'], 'playwright test e2e/model-selection-matrix.spec.ts');
assert.match(e2eMockTauri, /__MORE_AI_E2E_STRICT_NO_MONEY__/);
assert.match(e2eMockTauri, /case 'issue_antigravity_challenge':/);
assert.match(e2eModelSelectionMatrix, /SAFE_NO_MONEY_MODEL_IDS/);

for (const [label, source] of [
  ['App.tsx', appTsx],
  ['ModelListTable.tsx', modelListTable],
  ['ModelSelect.tsx', modelSelect],
  ['ChatWorkspace.tsx', chatWorkspace],
  ['TalkToSelector.tsx', talkToSelector],
  ['CatalogWorkspace.tsx', catalogWorkspace],
  ['SwarmModeWorkspace.tsx', swarmWorkspace],
  ['IdeWorkspace.tsx', ideWorkspace],
  ['ColosseumWorkspace.tsx', colosseumWorkspace],
  ['OrchestraModeWorkspace.tsx', orchestraWorkspace],
  ['models.rs', modelsCommands],
  ['first_run_bootstrap.rs', firstRunBootstrap],
]) {
  assert.doesNotMatch(source, /__MORE_AI_E2E_/, `${label} must not contain E2E-only mock globals used by Playwright.`);
}

assert.match(modelRegistry, /<ModelRouteBadge model=\{model\}/);
assert.match(modelRegistry, /model\.pricing_checked_at \?\? model\.pricing_updated_at/);
assert.match(modelRegistry, /href=\{model\.pricing_source_url\}/);
assert.match(modelRegistry, /model\.sunset_date/);
assert.match(modelRegistry, /model\.replacement_model_id/);
assert.match(modelRegistry, /models:updated/);

assert.match(modelTypes, /use_case_tags\?: string\[\] \| null/);
assert.match(modelTypes, /\| 'local_audio'/);
assert.match(modelTypes, /local_audio:\s+'Local Audio\/Music Generation'/);
assert.match(modelTypes, /sunset_date\?: string \| null/);
assert.match(modelTypes, /replacement_model_id\?: string \| null/);
assert.match(modelTypes, /pricing_source_url\?: string \| null/);
assert.match(modelTypes, /pricing_checked_at\?: string \| null/);

assert.match(modelsCommands, /pub pricing_source_url: Option<String>/);
assert.match(modelsCommands, /pub pricing_checked_at: Option<String>/);
assert.match(modelsCommands, /pub fn provider_pricing_url\(provider_type: &str\)/);
assert.match(modelsCommands, /pub async fn apply_known_pricing_bulk_force/);

assert.match(firstRunBootstrap, /pub async fn run_first_run_ai_bootstrap/);
assert.match(firstRunBootstrap, /list_local_ollama_models\(\)/);
assert.match(firstRunBootstrap, /scan_local_bitnet_models\(\)/);
assert.match(firstRunBootstrap, /enforce_bitnet_routing/);
assert.match(firstRunBootstrap, /LocalRuntimeInventory/);
assert.match(firstRunBootstrap, /LocalInventoryAsset/);
assert.match(firstRunBootstrap, /inventory_state_counts/);
assert.match(firstRunBootstrap, /ready_gguf/);
assert.match(firstRunBootstrap, /inventory_only/);
assert.match(firstRunBootstrap, /needs_runtime/);
assert.match(firstRunBootstrap, /scan_local_runtime_inventory/);
assert.match(firstRunBootstrap, /collect_inventory_assets/);
assert.match(firstRunBootstrap, /huggingface_cache_model_count/);
assert.match(firstRunBootstrap, /comfyui_checkpoint_count/);
assert.match(firstRunBootstrap, /lm_studio_folder_model_count/);
assert.match(firstRunBootstrap, /probe_lm_studio_servers/);
assert.match(firstRunBootstrap, /parse_netstat_listening_ports/);
assert.match(firstRunBootstrap, /parse_tasklist_process_names/);
assert.match(firstRunBootstrap, /upsert_lm_studio_model/);
assert.match(firstRunBootstrap, /lm_studio_live_server_count/);
assert.match(firstRunBootstrap, /StarterPackPlan/);
assert.match(firstRunBootstrap, /choose_ollama_starter/);
assert.match(firstRunBootstrap, /choose_llama_cpp_starter/);
assert.match(firstRunBootstrap, /first_run_bootstrap:status/);
assert.match(ollamaCommands, /pub async fn cancel_ollama_pull/);
assert.match(ollamaCommands, /OLLAMA_PULL_CANCEL_REQUESTS/);
assert.match(hfDownloadCommands, /pub async fn cancel_bitnet_gguf_download/);
assert.match(hfDownloadCommands, /BITNET_GGUF_CANCEL_REQUESTS/);
assert.match(bitnetServerCommands, /LARGE_CPP_GPU_THRESHOLD_B:\s*f32\s*=\s*8\.0/);
assert.match(bitnetServerCommands, /build_llama_cpp_launch_profile/);
assert.match(bitnetServerCommands, /append_llama_cpp_offload_args/);
assert.match(bitnetServerCommands, /--n-gpu-layers/);
assert.match(bitnetServerCommands, /LLAMA_CPP_GPU_OFFLOAD_LAYERS/);
assert.match(bitnetServerCommands, /read_gpu_info\(\)/);
assert.match(bitnetServerCommands, /is_cuda_llama_cpp_asset/);
assert.match(bitnetServerCommands, /is_cuda_runtime_llama_cpp_asset/);
assert.match(bitnetServerCommands, /Downloading CUDA runtime/);
assert.match(bitnetServerCommands, /Installing CUDA-enabled llama\.cpp engine/);
assert.match(hardwareScanCommands, /pub struct ModelHardwareFitRequest/);
assert.match(hardwareScanCommands, /pub struct ModelHardwareFitResult/);
assert.match(hardwareScanCommands, /pub struct SharedHardwareProfile/);
assert.match(hardwareScanCommands, /pub async fn get_shared_hardware_profile/);
assert.match(hardwareScanCommands, /pub async fn score_model_hardware_fit/);
assert.match(hardwareScanCommands, /fn score_fit/);
assert.match(hardwareScanCommands, /good \| acceptable \| risky \| unsupported/);
assert.match(tauriCommandsMod, /pub mod first_run_bootstrap/);
assert.match(tauriLib, /commands::first_run_bootstrap::run_first_run_ai_bootstrap/);
assert.match(tauriLib, /commands::ollama::cancel_ollama_pull/);
assert.match(tauriLib, /commands::hf_download::cancel_bitnet_gguf_download/);
assert.match(tauriLib, /commands::hardware_scan::score_model_hardware_fit/);
assert.match(tauriLib, /commands::hardware_scan::get_shared_hardware_profile/);
assert.match(appTsx, /run_first_run_ai_bootstrap/);
assert.match(appTsx, /firstRunBootstrapNotice/);
assert.match(appTsx, /data-testid="first-run-bootstrap-banner"/);
assert.match(appCss, /\.first-run-bootstrap-banner/);
assert.match(settingsWorkspace, /run_first_run_ai_bootstrap/);
assert.match(settingsWorkspace, /data-testid="starter-pack-card"/);
assert.match(settingsWorkspace, /data-testid="starter-pack-tracks"/);
assert.match(settingsWorkspace, /Voice assets/);
assert.match(settingsWorkspace, /Local AI models/);
assert.match(settingsWorkspace, /data-testid="starter-pack-voice-repair"/);
assert.match(settingsWorkspace, /data-testid="starter-pack-retry"/);
assert.match(settingsWorkspace, /start_bee_tts_server/);
assert.match(settingsWorkspace, /dugbee_discover_brains/);
assert.match(settingsWorkspace, /local model or API key later for the best experience/);
assert.match(settingsWorkspace, /Download Starter Pack/);
assert.match(settingsWorkspace, /Skip For Now/);
assert.match(settingsWorkspace, /Cancel Setup/);
assert.match(settingsWorkspace, /cancel_ollama_pull/);
assert.match(settingsWorkspace, /cancel_bitnet_gguf_download/);
assert.match(settingsWorkspace, /Scan found/);
assert.match(settingsWorkspace, /first-run-inventory-states/);
assert.match(settingsWorkspace, /first-run-inventory-assets/);
assert.match(settingsWorkspace, /bootstrapStatus\.inventory\.comfyui_checkpoint_count/);
assert.match(settingsWorkspace, /lm_studio_live_server_count/);
assert.match(settingsWorkspace, /pull_ollama_model/);
assert.match(settingsWorkspace, /download_bitnet_gguf/);
assert.match(settingsWorkspace, /score_model_hardware_fit/);
assert.match(settingsWorkspace, /confirmHardwareFit/);
assert.match(settingsWorkspace, /CATEGORY_SOURCE_CLASS/);
assert.match(settingsWorkspace, /'Music Generation': 'local_audio'/);
assert.match(settingsWorkspace, /category === 'Music Generation' \? 'local_audio'/);
assert.match(settingsWorkspace, /Hardware Fit Warning/);

console.log('Model management contract passed');
