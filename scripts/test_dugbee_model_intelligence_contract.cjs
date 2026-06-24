#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`OK: ${message}`);
  }
}

function includes(rel, needle, message) {
  const text = read(rel);
  assert(text.includes(needle), message || `${rel} contains ${needle}`);
}

function matches(rel, regex, message) {
  const text = read(rel);
  assert(regex.test(text), message || `${rel} matches ${regex}`);
}

const app = 'src/App.tsx';
const appCss = 'src/App.css';
const ide = 'src/components/IdeWorkspace.tsx';
const css = 'src/components/IdeWorkspace.css';
const settings = 'src/components/SettingsWorkspace.tsx';
const settingsCss = 'src/components/SettingsWorkspace.css';
const taxonomy = 'src/lib/modelCapabilityTaxonomy.ts';
const modelIntentResolver = 'src/lib/dugbeeModelIntentResolver.ts';
const catalogue = 'src-tauri/src/commands/catalogue.rs';
const manifest = 'src-tauri/resources/model_manifest.fallback.json';
const migration = 'src-tauri/migrations/0314_local_model_intelligence.sql';
const migration315 = 'src-tauri/migrations/0315_local_model_certification_model_name.sql';
const migration316 = 'src-tauri/migrations/0316_model_registry_source_coverage.sql';
const registryScopeDoc = 'docs/MODEL_REGISTRY_SCOPE.md';
const lib = 'src-tauri/src/lib.rs';

includes(migration, 'CREATE TABLE IF NOT EXISTS local_model_profiles', 'local model profiles table exists');
includes(migration, 'CREATE TABLE IF NOT EXISTS local_model_capability_facts', 'capability fact table exists');
includes(migration, 'CREATE TABLE IF NOT EXISTS local_model_runtime_certifications', 'runtime certification table exists');
includes(migration, 'CREATE TABLE IF NOT EXISTS local_model_registry_refresh_runs', 'registry refresh run table exists');
includes(migration315, 'ADD COLUMN model_name TEXT', 'runtime certifications store model names through follow-up migration');
includes(migration, 'source_url', 'registry facts carry source URLs');
includes(migration, 'confidence', 'registry facts carry confidence');
includes(migration, 'verifier', 'registry facts carry verifier');
includes(migration, 'deprecation_status', 'registry tracks deprecation status');
includes(migration316, 'CREATE TABLE IF NOT EXISTS model_registry_sources', 'broad registry source coverage table exists');
includes(migration316, 'CREATE TABLE IF NOT EXISTS model_registry_source_models', 'broad registry source model observations table exists');
includes(migration316, 'CREATE TABLE IF NOT EXISTS model_registry_artifacts', 'broad registry artifact facts table exists');
includes(migration316, 'CREATE TABLE IF NOT EXISTS model_registry_capability_dimensions', 'broad registry capability dimensions table exists');
includes(migration316, 'CREATE TABLE IF NOT EXISTS model_registry_capability_observations', 'broad registry capability observations table exists');
includes(migration316, 'CREATE TABLE IF NOT EXISTS model_registry_certification_plans', 'broad registry certification plans table exists');
includes(migration316, 'source-ollama-library', 'registry source list includes Ollama');
includes(migration316, 'source-huggingface-hub', 'registry source list includes Hugging Face');
includes(migration316, 'source-lm-studio-catalog', 'registry source list includes LM Studio');
includes(migration316, 'source-github-releases', 'registry source list includes GitHub releases');
includes(migration316, 'source-bitnet-sources', 'registry source list includes BitNet');
includes(migration316, 'source-openrouter-catalog', 'registry source list includes OpenRouter');
includes(migration316, 'source-more-ai-curated', 'registry source list includes More AI curated releases');
includes(migration316, 'cert-plan-ollama-code-chat-v1', 'certification plans include code chat');
includes(migration316, 'cert-plan-ollama-multi-tools-v1', 'certification plans include multi-tool calling');
includes(migration316, 'cert-plan-ollama-repo-audit-v1', 'certification plans include repository audit');
includes(migration316, 'cert-plan-ollama-swarm-v1', 'certification plans include swarm participation');
includes(registryScopeDoc, 'Complete Means', 'model registry scope defines completeness');
includes(registryScopeDoc, 'Completion Boundary', 'model registry scope defines maintenance boundary');

includes(taxonomy, 'CANONICAL_MODEL_CAPABILITIES', 'canonical capability vocabulary exists');
includes(taxonomy, 'native_tool_calling', 'taxonomy includes native tool calling');
includes(taxonomy, 'printed_tool_fallback', 'taxonomy includes guarded printed-tool fallback');
includes(taxonomy, 'MODEL_CAPABILITY_BEGINNER_LABELS', 'beginner capability language exists');
includes(taxonomy, 'MODEL_CAPABILITY_SURFACES', 'capabilities map to app surfaces');
includes(taxonomy, 'BEGINNER_HIDDEN_MODEL_TERMS', 'beginner mode has hidden jargon list');
includes(modelIntentResolver, 'resolveDugBeeModelIntentRequirements', 'dedicated model-selection intent resolver exists');
includes(modelIntentResolver, 'taskTypes', 'intent resolver extracts task type requirements');
includes(modelIntentResolver, 'localPreference', 'intent resolver extracts local preference');
includes(modelIntentResolver, 'onlinePreference', 'intent resolver extracts online preference');
includes(modelIntentResolver, 'privacyPreference', 'intent resolver extracts privacy preference');
includes(modelIntentResolver, 'budgetPreference', 'intent resolver extracts budget preference');
includes(modelIntentResolver, 'toolUse', 'intent resolver extracts tool-use requirement');
includes(modelIntentResolver, 'documentUse', 'intent resolver extracts document requirement');
includes(modelIntentResolver, 'codingMode', 'intent resolver extracts coding mode');
includes(modelIntentResolver, 'runtimeAvailability', 'intent resolver extracts runtime availability');

includes(catalogue, 'sync_local_model_intelligence_from_manifest', 'manifest sync into registry is implemented');
includes(catalogue, 'get_ide_model_tool_readiness', 'IDE tool-readiness command exists');
includes(catalogue, 'list_local_model_registry_refresh_runs', 'registry refresh status command exists');
includes(catalogue, 'DugBeeModelRecommendationResponse', 'DugBee structured recommendation response exists');
includes(catalogue, 'DugBeeModelRecommendationRequest', 'DugBee recommendation command accepts structured intent requirements');
includes(catalogue, 'dugbee_recommend_model_cards_for_system', 'DugBee structured recommendation command exists');
includes(catalogue, 'run_local_model_certification', 'local model certification runner command exists');
includes(catalogue, 'verify_catalogue_model_source', 'catalogue installs verify source before download');
includes(catalogue, 'run_model_registry_refresh_jobs', 'safe registry refresh jobs command exists');
includes(catalogue, 'run_ollama_tool_probe', 'certification runner includes exact Ollama tool probe');
includes(catalogue, 'run_ollama_multi_tool_probe', 'certification runner includes multi-tool probe');
includes(catalogue, 'run_ollama_text_contains_probe', 'certification runner includes text capability probes');
includes(catalogue, 'run_llama_cpp_printed_tool_probe', 'certification runner registers llama.cpp/BitNet exact-route probe');
includes(catalogue, 'run_lmstudio_tool_probe', 'certification runner registers LM Studio exact-route probe');
includes(catalogue, 'run_hosted_tool_probe', 'certification runner registers hosted exact-route probe');
includes(catalogue, 'run_ollama_structured_json_probe', 'certification runner includes structured JSON probe');
includes(catalogue, 'select_certified_local_tool_recommendation', 'IDE warning prefers certified local tool models when available');
includes(catalogue, 'Certified Native Tool Agent', 'certified native tool label exists');
includes(catalogue, 'Guarded Tool Fallback', 'guarded fallback label exists');
includes(catalogue, 'Chat Coding', 'chat coding label exists');
includes(catalogue, 'This model can code in chat, but it is not certified to use IDE tools.', 'required IDE warning copy exists');
includes(catalogue, 'local_model_runtime_certifications', 'readiness consumes certification rows');
includes(lib, 'commands::catalogue::get_ide_model_tool_readiness', 'Tauri command is registered');
includes(lib, 'commands::catalogue::dugbee_recommend_model_cards_for_system', 'DugBee card command is registered');
includes(lib, 'commands::catalogue::run_local_model_certification', 'local model certification command is registered');
includes(lib, 'commands::catalogue::verify_catalogue_model_source', 'source verification command is registered');
includes(lib, 'commands::catalogue::run_model_registry_refresh_jobs', 'registry refresh jobs command is registered');
includes(lib, 'commands::hf_download::cancel_hf_model_download', 'Hugging Face cancel command is registered');

includes(ide, "invoke<IdeModelToolReadiness>('get_ide_model_tool_readiness'", 'IDE checks tool readiness before starting agent loop');
includes(ide, 'ide-agent-tool-readiness-warning', 'IDE warning banner has a test id');
includes(ide, 'Switch to Chat Coding', 'IDE warning offers chat-mode fallback');
includes(ide, 'Continue With Guarded Fallback', 'IDE warning offers intentional guarded fallback');
includes(ide, 'Turn Off Write Files', 'IDE warning can disable write mode');
includes(ide, 'Coding skill is not the same as reliable tool calling', 'IDE model picker copy explains chat coding versus tool agents');
includes(ide, 'ide-agent-model-mode-guidance', 'IDE model mode guidance has a test id');
includes(css, '.ide-tool-readiness-banner', 'IDE warning banner is styled');
includes(css, '.ide-agent-mode-guidance', 'IDE model mode guidance is styled');

includes(settings, 'local-model-detail-mode', 'Local LLM page has beginner/advanced mode switch');
includes(settings, "label: 'Research'", 'Local LLM outcome entry includes Research');
includes(settings, "label: 'Business'", 'Local LLM outcome entry includes Business');
includes(settings, "label: 'General AI'", 'Local LLM outcome entry includes General AI');
includes(settings, 'local-model-profile-modal', 'Local LLM page has model profile modal');
includes(settings, 'Beginner Summary', 'model profile includes beginner summary tab');
includes(settings, 'Advanced Evidence', 'model profile includes advanced evidence tab');
includes(settings, 'Can It Use Tools?', 'model profile explains tool capability evidence');
includes(settings, 'catalogue-certification-status', 'Local LLM cards surface certification status');
includes(settings, 'local-model-registry-refresh-status', 'registry refresh status UI exists');
includes(settings, "invoke<RegistryRefreshJobsResult>('run_model_registry_refresh_jobs')", 'Local LLM auto-refreshes registry sources when online');
includes(settings, "invoke<CatalogueSourceVerificationResult>('verify_catalogue_model_source'", 'Local LLM verifies source before install');
includes(settings, 'confirmModelInstallApproval', 'install path requires explicit approval summary');
includes(settings, 'No download, import, or certification starts unless you approve this prompt.', 'install approval prevents silent starts');
includes(settings, 'runPostInstallRegistryActions', 'install pipeline runs post-install registry and certification actions');
includes(settings, 'modelCanRegisterAfterInstall', 'install pipeline gates surface registration on fit and evidence');
includes(settings, 'cancel_hf_model_download', 'Hugging Face downloads expose cancel support');
includes(settings, 'What would you like help with?', 'beginner setup conversation starts with the required plain-language prompt');
includes(settings, 'local-model-certification-runner', 'Local LLM profile exposes certification runner');
includes(settings, 'Run Certification', 'Local LLM profile has a certification action');
includes(settings, 'No model download or paid API call starts from this action.', 'certification runner approval is explicit and bounded');
includes(settings, 'Unverified tool claim', 'Local LLM does not show unverified native tools as certified');
includes(settingsCss, '.local-model-profile-modal', 'model profile modal is styled');
includes(settingsCss, '.local-model-mode-toggle', 'beginner/advanced toggle is styled');

includes(app, 'normalizeDugBeeModelIntentText', 'DugBee model intent normalization exists');
includes(app, 'resolveDugBeeModelIntentRequirements(text)', 'DugBee recommendation route consumes the structured intent resolver');
includes(app, "invoke<DugBeeModelRecommendationResponse>('dugbee_recommend_model_cards_for_system'", 'DugBee direct answer fetches structured recommendation cards');
includes(app, 'request: action.requirements', 'DugBee direct answer passes structured requirements to the native recommendation command');
includes(app, 'dugbee-model-recommendation-cards', 'DugBee renders structured recommendation cards');
includes(app, 'Yes / Install', 'DugBee recommendation offers Yes / Install');
includes(app, 'Show Details', 'DugBee recommendation offers Show Details');
includes(app, 'Compare Options', 'DugBee recommendation offers Compare Options');
includes(app, 'Use Online Instead', 'DugBee recommendation offers Use Online Instead');
includes(app, 'Use Local Instead', 'DugBee recommendation offers Use Local Instead');
includes(appCss, '.dugbee-model-recommendations', 'DugBee recommendation cards are styled');
matches(app, /queen\|quinn\|q win/, 'speech aliases for Qwen are handled');
matches(app, /queue win\|cue win/, 'additional speech aliases for Qwen are handled');
matches(app, /oh llama\|o llama\|oh lama\|o lama\|olama\|ollama/, 'speech aliases for Ollama are handled');
matches(app, /deep seat\|deep sick/, 'speech aliases for DeepSeek are handled');
matches(app, /cloud\|clawed\|claud\|clod/, 'speech aliases for Claude are handled');
matches(app, /chat gpt\|chat gp t/, 'speech aliases for ChatGPT are handled');
matches(modelIntentResolver, /smart one\|free one\|good one\|coding ai/, 'non-technical model request phrases are handled');
matches(modelIntentResolver, /help with excel\|something for work/, 'work/document outcome phrases are handled');
matches(modelIntentResolver, /best brain\|best assistant/, 'assistant phrasing maps to model-selection intent');
matches(app, /best agent for my computer/, 'DugBee recognizes best-agent-for-my-computer phrasing');
matches(app, /best ai for my computer/, 'DugBee recognizes best-AI-for-my-computer phrasing');
matches(app, /best local llm/, 'DugBee recognizes best local LLM phrasing');
matches(app, /best llm for my system/, 'DugBee recognizes best LLM for my system phrasing');
includes(catalogue, 'Local picks for this computer:', 'DugBee recommendation answer includes local options');
includes(catalogue, 'Online LLM options:', 'DugBee recommendation answer includes online options');
includes(catalogue, 'score_model_hardware_fit_for_profile', 'local recommendations use hardware-fit scoring');
includes(catalogue, 'recommended_local_model', 'IDE warning returns a local model recommendation');
includes(catalogue, 'recommended_online_model', 'IDE warning returns an online model recommendation');

includes(manifest, '"id": "qwen2.5-coder-7b"', 'Qwen coder family is in manifest');
includes(manifest, '"tool_calling_status": "source_reported_unverified"', 'Qwen is not native-certified');
includes(manifest, "Doug's qwen2.5-coder:14b IDE run showed the local route could fail tool use", 'Qwen regression note is preserved');
includes(manifest, '"id": "deepseek-coder-v2-16b"', 'DeepSeek coder family is in manifest');
includes(manifest, '"tool_calling_status": "fallback"', 'DeepSeek is marked fallback, not native-certified');
includes(manifest, '"printed_tool_fallback"', 'printed-tool fallback evidence exists');

const en = read('src/i18n/en.json');
assert(en.includes('"agent.triggerBtn": "Tell it what you want"'), 'Tell it what you want English string is clean');
const mojibakeMarkers = [
  String.fromCharCode(0x00C3),
  String.fromCharCode(0x00C2),
  String.fromCharCode(0x00E2),
];
const visibleUiFiles = [
  app,
  ide,
  settings,
  'src/components/BeeStrip.tsx',
  'src/components/ModelRegistry.tsx',
  'src/components/CatalogWorkspace.tsx',
  'src/components/VoiceControlCenter.tsx',
  'src/components/VoiceWorkspace.tsx',
  'src/lib/dugbeeWake.ts',
  'src/i18n/en.json',
];
for (const rel of visibleUiFiles) {
  const text = read(rel);
  const hit = mojibakeMarkers.find(marker => text.includes(marker));
  assert(!hit, `${rel} does not contain common mojibake markers`);
}

if (process.exitCode) {
  process.exit(process.exitCode);
}
