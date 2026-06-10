export const COE_GUIDED_ONBOARDING_EVENT = 'coe:guided-onboarding-plan';
export const COE_PENDING_ONBOARDING_SESSION_KEY = 'coe_pending_onboarding_intent';

export const COE_ONBOARDING_READINESS_STATUSES = [
  'not_configured',
  'needs_key',
  'key_saved_not_validated',
  'ready',
  'local_runtime_missing',
  'model_download_required',
  'provider_unavailable',
] as const;

export type CoeOnboardingReadinessStatus = typeof COE_ONBOARDING_READINESS_STATUSES[number];

export const COE_ONBOARDING_READINESS_LABELS: Record<CoeOnboardingReadinessStatus, string> = {
  not_configured: 'Not configured',
  needs_key: 'Needs key',
  key_saved_not_validated: 'Key saved, not validated',
  ready: 'Ready',
  local_runtime_missing: 'Local runtime missing',
  model_download_required: 'Model download required',
  provider_unavailable: 'Provider unavailable',
};

export const COE_ONBOARDING_SETUP_TIERS = [
  'recommended',
  'fast_lightweight',
  'highest_quality_supported',
] as const;

export type CoeOnboardingSetupTier = typeof COE_ONBOARDING_SETUP_TIERS[number];

export type CoeOnboardingCapability =
  | 'chat'
  | 'image'
  | 'video'
  | 'music'
  | 'voice'
  | 'code';

export type CoeOnboardingProviderId =
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'deepseek'
  | 'openrouter'
  | 'ollama'
  | 'llama_cpp_bitnet'
  | 'local_image'
  | 'openai_images'
  | 'stability'
  | 'comfyui'
  | 'local_video'
  | 'online_video'
  | 'local_music'
  | 'online_music'
  | 'dugbee_tts'
  | 'asr_transcription'
  | 'voice_model';

export type CoeOnboardingRequestKind =
  | 'provider_setup'
  | 'capability_setup'
  | 'local_model_recommendation'
  | 'credential_guard';

export interface CoeOnboardingSettingsTarget {
  tab: 'settings' | 'ai' | 'agents' | 'catalog' | 'openrouter' | 'voice' | 'music' | 'piceditor' | 'editor';
  section?: string;
  surfaceLabel: string;
  fieldLabel?: string;
  note: string;
}

export interface CoeOnboardingExternalHandoff {
  providerId: CoeOnboardingProviderId;
  label: string;
  url: string;
  purpose: 'signup' | 'api_key' | 'docs' | 'billing';
  requiresConfirmation: true;
  confirmed: boolean;
  expectedUserAction: string;
  credentialPolicy: string;
}

export interface CoeProviderReadiness {
  providerId: CoeOnboardingProviderId;
  capability: CoeOnboardingCapability;
  status: CoeOnboardingReadinessStatus;
  label: string;
  reason: string;
  settingsTarget: CoeOnboardingSettingsTarget;
  validation: {
    supported: boolean;
    method: string;
    lowCost: boolean;
  };
}

export interface CoeOnboardingRequest {
  kind: CoeOnboardingRequestKind;
  capability: CoeOnboardingCapability;
  providerId?: CoeOnboardingProviderId;
  query: string;
  originalUserIntent: string;
  matchedAlias: string;
  needsHardwareInspection: boolean;
}

export interface CoeHardwareProfile {
  gpuVendor?: string;
  gpuName?: string;
  vramMb?: number;
  ramMb?: number;
  cpuCores?: number;
  diskFreeGb?: number;
  os?: string;
  installedRuntimes?: string[];
  installedModels?: string[];
}

export interface CoeLocalModelChoice {
  id: string;
  label: string;
  capability: CoeOnboardingCapability;
  tier: CoeOnboardingSetupTier;
  minVramMb: number;
  minRamMb: number;
  diskGb: number;
  speed: 'fast' | 'balanced' | 'slow';
  quality: 'starter' | 'good' | 'high' | 'best';
  tradeoff: string;
  runtime: 'ollama' | 'llama.cpp' | 'bitnet' | 'comfyui' | 'local_music' | 'local_voice';
  experimental: boolean;
}

export interface CoeOnboardingSetupChoice {
  tier: CoeOnboardingSetupTier;
  title: string;
  providerId: CoeOnboardingProviderId;
  readinessStatus: CoeOnboardingReadinessStatus;
  estimatedCost: string;
  estimatedDownloadSize?: string;
  risk: string;
  reason: string;
  settingsTarget: CoeOnboardingSettingsTarget;
  localModel?: CoeLocalModelChoice;
}

export interface CoePendingOnboardingIntent {
  id: string;
  originalUserGoal: string;
  requestKind: CoeOnboardingRequestKind;
  capability: CoeOnboardingCapability;
  providerId?: CoeOnboardingProviderId;
  setupPath: string;
  setupStep: 'explain_missing' | 'choose_path' | 'external_handoff' | 'paste_key' | 'validate' | 'download_model' | 'ready_to_resume';
  createdAt: string;
  updatedAt: string;
}

export interface CoeGuidedOnboardingPlan {
  intentLabel: 'coe:onboarding';
  request: CoeOnboardingRequest;
  readiness: CoeProviderReadiness[];
  primaryReadiness: CoeProviderReadiness;
  settingsIsCanonical: true;
  manualOverridePolicy: string;
  response: string;
  speechText: string;
  choices: CoeOnboardingSetupChoice[];
  externalHandoffs: CoeOnboardingExternalHandoff[];
  confirmationGates: string[];
  credentialPolicy: string;
  pendingIntent: CoePendingOnboardingIntent | null;
}

interface CoeProviderDefinition {
  providerId: CoeOnboardingProviderId;
  label: string;
  capabilities: CoeOnboardingCapability[];
  aliases: string[];
  defaultStatus: CoeOnboardingReadinessStatus;
  missingRequirement: string;
  settingsTarget: CoeOnboardingSettingsTarget;
  validation: CoeProviderReadiness['validation'];
  externalHandoffs: CoeOnboardingExternalHandoff[];
  costLabel: string;
}

function externalHandoff(
  providerId: CoeOnboardingProviderId,
  label: string,
  url: string,
  purpose: CoeOnboardingExternalHandoff['purpose'],
  expectedUserAction: string,
): CoeOnboardingExternalHandoff {
  return {
    providerId,
    label,
    url,
    purpose,
    requiresConfirmation: true,
    confirmed: false,
    expectedUserAction,
    credentialPolicy: 'More AI may open the provider page after confirmation, but it must never scrape, store, log, or expose credentials from that external page.',
  };
}

function settingsTarget(
  surfaceLabel: string,
  note: string,
  tab: CoeOnboardingSettingsTarget['tab'] = 'settings',
  section = 'models',
  fieldLabel?: string,
): CoeOnboardingSettingsTarget {
  return { tab, section, surfaceLabel, fieldLabel, note };
}

export const COE_ONBOARDING_PROVIDER_DEFINITIONS: CoeProviderDefinition[] = [
  {
    providerId: 'openai',
    label: 'OpenAI / ChatGPT',
    capabilities: ['chat', 'code'],
    aliases: ['chatgpt', 'chat gpt', 'openai', 'open ai', 'gpt'],
    defaultStatus: 'needs_key',
    missingRequirement: 'OpenAI needs an API key saved through the provider/model settings before More AI can use ChatGPT-style models at cost.',
    settingsTarget: settingsTarget('Settings > Local LLM > AI Model Registry', 'Open the AI Model Registry from Settings and use the OpenAI provider setup/key field.', 'settings', 'models', 'OpenAI API key'),
    validation: { supported: true, method: 'Low-cost provider readiness check against the OpenAI models endpoint when available.', lowCost: true },
    externalHandoffs: [
      externalHandoff('openai', 'OpenAI signup', 'https://platform.openai.com/signup', 'signup', 'Create or sign in to an OpenAI platform account.'),
      externalHandoff('openai', 'OpenAI API keys', 'https://platform.openai.com/api-keys', 'api_key', 'Create an API key, then return to More AI and paste it only into the approved OpenAI key field.'),
    ],
    costLabel: 'OpenAI API usage is metered by your OpenAI account.',
  },
  {
    providerId: 'anthropic',
    label: 'Anthropic / Claude',
    capabilities: ['chat', 'code'],
    aliases: ['claude', 'anthropic', 'sonnet', 'opus', 'haiku'],
    defaultStatus: 'needs_key',
    missingRequirement: 'Claude needs an Anthropic API key saved through the provider/model settings before More AI can route chat or coding work there.',
    settingsTarget: settingsTarget('Settings > Local LLM > AI Model Registry', 'Open the AI Model Registry from Settings and use the Anthropic provider setup/key field.', 'settings', 'models', 'Anthropic API key'),
    validation: { supported: true, method: 'Provider readiness check or curated model activation after the key is stored.', lowCost: true },
    externalHandoffs: [
      externalHandoff('anthropic', 'Anthropic Console', 'https://console.anthropic.com/', 'signup', 'Create or sign in to an Anthropic Console account.'),
      externalHandoff('anthropic', 'Anthropic API keys', 'https://console.anthropic.com/settings/keys', 'api_key', 'Create an API key, then return to More AI and paste it only into the approved Anthropic key field.'),
    ],
    costLabel: 'Anthropic API usage is metered by your Anthropic account.',
  },
  {
    providerId: 'google',
    label: 'Google Gemini',
    capabilities: ['chat', 'code'],
    aliases: ['gemini', 'google ai', 'google ai studio', 'google model'],
    defaultStatus: 'needs_key',
    missingRequirement: 'Gemini needs a Google AI Studio API key saved through the provider/model settings before More AI can route model calls there.',
    settingsTarget: settingsTarget('Settings > Local LLM > AI Model Registry', 'Open the AI Model Registry from Settings and use the Google/Gemini provider setup/key field.', 'settings', 'models', 'Google AI Studio API key'),
    validation: { supported: true, method: 'Low-cost provider readiness check against the Google OpenAI-compatible models endpoint when available.', lowCost: true },
    externalHandoffs: [
      externalHandoff('google', 'Google AI Studio API keys', 'https://aistudio.google.com/apikey', 'api_key', 'Create a Google AI Studio key, then return to More AI and paste it only into the approved Google key field.'),
    ],
    costLabel: 'Gemini API usage follows your Google AI Studio billing and quota.',
  },
  {
    providerId: 'deepseek',
    label: 'DeepSeek',
    capabilities: ['chat', 'code'],
    aliases: ['deepseek', 'deep seek'],
    defaultStatus: 'needs_key',
    missingRequirement: 'DeepSeek needs an API key saved through provider settings before More AI can route calls there.',
    settingsTarget: settingsTarget('Settings > Local LLM > AI Model Registry', 'Open the AI Model Registry from Settings and use the DeepSeek provider setup/key field.', 'settings', 'models', 'DeepSeek API key'),
    validation: { supported: true, method: 'Low-cost provider readiness check against the DeepSeek models endpoint when available.', lowCost: true },
    externalHandoffs: [
      externalHandoff('deepseek', 'DeepSeek Platform', 'https://platform.deepseek.com/', 'signup', 'Create or sign in to a DeepSeek platform account.'),
      externalHandoff('deepseek', 'DeepSeek API keys', 'https://platform.deepseek.com/api_keys', 'api_key', 'Create an API key, then return to More AI and paste it only into the approved DeepSeek key field.'),
    ],
    costLabel: 'DeepSeek API usage is metered by your DeepSeek account.',
  },
  {
    providerId: 'openrouter',
    label: 'OpenRouter',
    capabilities: ['chat', 'code'],
    aliases: ['openrouter', 'open router', 'many models', 'model router'],
    defaultStatus: 'needs_key',
    missingRequirement: 'OpenRouter needs an API key before More AI can use its hosted model catalog.',
    settingsTarget: settingsTarget('OpenRouter Catalog', 'Open the OpenRouter catalog and paste the key only into the approved OpenRouter key field.', 'openrouter', undefined, 'OpenRouter API key'),
    validation: { supported: true, method: 'Provider readiness check against OpenRouter-compatible endpoints when available.', lowCost: true },
    externalHandoffs: [
      externalHandoff('openrouter', 'OpenRouter keys', 'https://openrouter.ai/settings/keys', 'api_key', 'Create an API key, then return to More AI and paste it only into the approved OpenRouter key field.'),
    ],
    costLabel: 'OpenRouter usage is metered by your OpenRouter account.',
  },
  {
    providerId: 'ollama',
    label: 'Ollama local models',
    capabilities: ['chat', 'code'],
    aliases: ['ollama', 'local model', 'local llm', 'run local', 'offline model'],
    defaultStatus: 'local_runtime_missing',
    missingRequirement: 'Ollama must be installed/running and at least one model must be downloaded before local chat or code models are ready.',
    settingsTarget: settingsTarget('Settings > Local LLM', 'Use Settings > Local LLM to install/start Ollama and download a compatible model.', 'settings', 'models', 'Ollama runtime and model'),
    validation: { supported: true, method: 'Local runtime ping plus installed-model scan.', lowCost: true },
    externalHandoffs: [
      externalHandoff('ollama', 'Ollama download', 'https://ollama.com/download', 'docs', 'Install Ollama only after confirming that you want to open the external download page.'),
    ],
    costLabel: 'Local models have no API token cost but use your hardware.',
  },
  {
    providerId: 'llama_cpp_bitnet',
    label: 'llama.cpp / BitNet',
    capabilities: ['chat', 'code'],
    aliases: ['llama.cpp', 'llama cpp', 'bitnet', 'bit net', 'gguf'],
    defaultStatus: 'local_runtime_missing',
    missingRequirement: 'llama.cpp or BitNet needs a local runtime path and compatible model file before it is ready.',
    settingsTarget: settingsTarget('Settings > Local LLM', 'Use Settings > Local LLM or AI Registry to register the runtime and model path.', 'settings', 'models', 'llama.cpp / BitNet runtime and model'),
    validation: { supported: true, method: 'Local runtime and model-file readiness checks where available.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Local models have no API token cost but use your hardware.',
  },
  {
    providerId: 'local_image',
    label: 'Local image generation',
    capabilities: ['image'],
    aliases: ['local image', 'stable diffusion', 'local stable diffusion', 'local image generation'],
    defaultStatus: 'local_runtime_missing',
    missingRequirement: 'Local image generation needs a compatible local image runtime, model weights, and enough VRAM/RAM for the selected workflow.',
    settingsTarget: settingsTarget('Picture Editor / Image Studio', 'Use Picture Editor for image tasks and Settings for local model/runtime setup.', 'piceditor', undefined, 'Local image runtime'),
    validation: { supported: true, method: 'Local runtime ping, model presence, and hardware headroom checks where available.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Local image generation has no API token cost but can use significant GPU memory.',
  },
  {
    providerId: 'openai_images',
    label: 'OpenAI Images',
    capabilities: ['image'],
    aliases: ['openai image', 'chatgpt images', 'gpt image', 'online image generation'],
    defaultStatus: 'needs_key',
    missingRequirement: 'OpenAI image generation needs an OpenAI API key and image-capable route before paid image calls can start.',
    settingsTarget: settingsTarget('Settings > Local LLM > AI Model Registry', 'Use the OpenAI provider key path, then enable an image-capable route.', 'settings', 'models', 'OpenAI API key'),
    validation: { supported: true, method: 'OpenAI key readiness plus image-capability route check where available.', lowCost: true },
    externalHandoffs: [
      externalHandoff('openai_images', 'OpenAI API keys', 'https://platform.openai.com/api-keys', 'api_key', 'Create an API key, then return to More AI and paste it only into the approved OpenAI key field.'),
    ],
    costLabel: 'OpenAI Images may spend API credits per generation.',
  },
  {
    providerId: 'stability',
    label: 'Stability-style image providers',
    capabilities: ['image'],
    aliases: ['stability', 'stable diffusion api', 'stability ai'],
    defaultStatus: 'needs_key',
    missingRequirement: 'Stability-style hosted image generation needs a provider key and an image route before paid image calls can start.',
    settingsTarget: settingsTarget('Provider Matrix / AI Registry', 'Use the provider setup wizard or AI Registry for Stability-style image providers.', 'ai', undefined, 'Stability provider key'),
    validation: { supported: true, method: 'Provider wizard verification where supported.', lowCost: true },
    externalHandoffs: [
      externalHandoff('stability', 'Stability API keys', 'https://platform.stability.ai/account/keys', 'api_key', 'Create an API key, then return to More AI and paste it only into the approved Stability key field.'),
    ],
    costLabel: 'Hosted image generation may spend provider credits.',
  },
  {
    providerId: 'comfyui',
    label: 'ComfyUI-compatible local endpoint',
    capabilities: ['image', 'video'],
    aliases: ['comfyui', 'comfy ui', 'local workflow', 'workflow endpoint'],
    defaultStatus: 'local_runtime_missing',
    missingRequirement: 'ComfyUI needs a local endpoint, compatible workflows, model weights, and enough hardware headroom.',
    settingsTarget: settingsTarget('Picture Editor / Video Editor', 'Register the ComfyUI endpoint through the relevant studio settings when available.', 'piceditor', undefined, 'ComfyUI endpoint'),
    validation: { supported: true, method: 'Local endpoint health check and workflow/model presence check where available.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'ComfyUI runs locally but can require large model downloads.',
  },
  {
    providerId: 'local_video',
    label: 'Local video generation',
    capabilities: ['video'],
    aliases: ['local video', 'local video generation', 'wan video', 'ltx video'],
    defaultStatus: 'local_runtime_missing',
    missingRequirement: 'Local video generation needs a compatible workflow/runtime, model weights, and high VRAM/RAM headroom.',
    settingsTarget: settingsTarget('Video Editor / Video Studio', 'Use Video Editor for video tasks and Settings for local model/runtime setup.', 'editor', undefined, 'Local video runtime'),
    validation: { supported: true, method: 'Local runtime, workflow, model, and hardware headroom checks where available.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Local video generation has no API token cost but can be slow and hardware intensive.',
  },
  {
    providerId: 'online_video',
    label: 'Online video generation',
    capabilities: ['video'],
    aliases: ['online video generation', 'video api', 'hosted video generation'],
    defaultStatus: 'needs_key',
    missingRequirement: 'Online video generation needs a configured provider key and an explicit paid-generation confirmation.',
    settingsTarget: settingsTarget('Provider Matrix / AI Registry', 'Use the provider setup wizard or AI Registry for a supported video provider.', 'ai', undefined, 'Video provider key'),
    validation: { supported: true, method: 'Provider wizard verification where supported.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Hosted video generation often spends credits and may have long-running jobs.',
  },
  {
    providerId: 'local_music',
    label: 'Local music generation',
    capabilities: ['music'],
    aliases: ['local music', 'musicgen', 'ace step', 'local song generation'],
    defaultStatus: 'model_download_required',
    missingRequirement: 'Local music generation needs a supported runtime/model and enough VRAM/RAM for the selected music model.',
    settingsTarget: settingsTarget('Music Studio', 'Use Music Studio and Settings > Local LLM hardware guidance to choose a compatible music model.', 'music', undefined, 'Local music model'),
    validation: { supported: true, method: 'Local music runtime/model presence and hardware headroom checks where available.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Local music generation has no API token cost but uses local GPU/CPU resources.',
  },
  {
    providerId: 'online_music',
    label: 'Online music generation',
    capabilities: ['music'],
    aliases: ['online music', 'music api', 'hosted music generation'],
    defaultStatus: 'needs_key',
    missingRequirement: 'Online music generation needs a configured provider key and paid-generation confirmation when credits may be used.',
    settingsTarget: settingsTarget('Provider Matrix / AI Registry', 'Use the provider setup wizard or AI Registry for a supported music provider.', 'ai', undefined, 'Music provider key'),
    validation: { supported: true, method: 'Provider wizard verification where supported.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Hosted music generation may spend provider credits.',
  },
  {
    providerId: 'dugbee_tts',
    label: 'DugBee TTS',
    capabilities: ['voice'],
    aliases: ['dugbee voice', 'tts', 'text to speech', 'speak replies'],
    defaultStatus: 'local_runtime_missing',
    missingRequirement: 'DugBee TTS needs the local voice service and selected voice model/profile to be available.',
    settingsTarget: settingsTarget('Voice Studio', 'Use Voice Studio to set up DugBee TTS, ASR, transcription, and voice profiles.', 'voice', undefined, 'DugBee TTS voice'),
    validation: { supported: true, method: 'Local TTS service health check and voice-profile readiness check.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Local DugBee TTS has no API token cost.',
  },
  {
    providerId: 'asr_transcription',
    label: 'ASR / Transcription',
    capabilities: ['voice'],
    aliases: ['transcription', 'asr', 'speech to text', 'dictation'],
    defaultStatus: 'model_download_required',
    missingRequirement: 'Transcription needs an ASR model and microphone/audio permission before dictation and document capture are ready.',
    settingsTarget: settingsTarget('Voice Studio', 'Use Voice Studio to configure ASR/transcription models and audio permissions.', 'voice', undefined, 'ASR model'),
    validation: { supported: true, method: 'ASR model presence and microphone/audio pipeline readiness checks where available.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Local transcription has no API token cost.',
  },
  {
    providerId: 'voice_model',
    label: 'Voice model',
    capabilities: ['voice'],
    aliases: ['voice model', 'voice clone', 'rvc', 'voice changer'],
    defaultStatus: 'model_download_required',
    missingRequirement: 'Voice model work needs a compatible local voice model/runtime and explicit permission before processing voice samples.',
    settingsTarget: settingsTarget('Voice Studio', 'Use Voice Studio to configure voice models and consent-sensitive voice processing.', 'voice', undefined, 'Voice model'),
    validation: { supported: true, method: 'Voice runtime/model readiness checks where available.', lowCost: true },
    externalHandoffs: [],
    costLabel: 'Local voice model work can be compute intensive and may create local audio files.',
  },
];

export const COE_ONBOARDING_CONFIRMATION_GATES = [
  'Open external signup/API-key pages only after user confirmation.',
  'Save API keys only after user confirmation and only through approved Settings/onboarding fields.',
  'Download large local models only after showing estimated size and receiving confirmation.',
  'Start paid online generation only after showing likely cost/risk and receiving confirmation.',
];

export const COE_ONBOARDING_CREDENTIAL_POLICY =
  'API keys and provider credentials must be accepted only inside approved Settings/onboarding fields, validated there when possible, and redacted from logs, memory, Debug Context, and reports.';

export const COE_ONBOARDING_MANUAL_OVERRIDE_POLICY =
  'Settings is the canonical manual configuration surface. COE-guided setup must write through the same Settings/provider/model store, and manual settings always override COE recommendations.';

const LOCAL_MODEL_CHOICES: CoeLocalModelChoice[] = [
  {
    id: 'llama-3.2-3b-instruct-q4',
    label: 'Llama 3.2 3B Instruct Q4',
    capability: 'chat',
    tier: 'fast_lightweight',
    minVramMb: 0,
    minRamMb: 8192,
    diskGb: 3,
    speed: 'fast',
    quality: 'starter',
    tradeoff: 'Very responsive and forgiving on smaller systems, but weaker for deep coding or long audits.',
    runtime: 'ollama',
    experimental: false,
  },
  {
    id: 'qwen2.5-7b-instruct-q4',
    label: 'Qwen2.5 7B Instruct Q4',
    capability: 'chat',
    tier: 'recommended',
    minVramMb: 6144,
    minRamMb: 16384,
    diskGb: 6,
    speed: 'balanced',
    quality: 'good',
    tradeoff: 'Good balance for local chat and practical coding help on mid-range GPUs.',
    runtime: 'ollama',
    experimental: false,
  },
  {
    id: 'qwen2.5-coder-14b-q6_k',
    label: 'Qwen2.5 Coder 14B Q6_K',
    capability: 'code',
    tier: 'highest_quality_supported',
    minVramMb: 12288,
    minRamMb: 24576,
    diskGb: 13,
    speed: 'balanced',
    quality: 'high',
    tradeoff: 'Stronger coding and audit behavior, but slower and heavier than 7B models.',
    runtime: 'llama.cpp',
    experimental: false,
  },
  {
    id: 'llama-70b-q4',
    label: '70B local chat model Q4',
    capability: 'chat',
    tier: 'highest_quality_supported',
    minVramMb: 49152,
    minRamMb: 65536,
    diskGb: 45,
    speed: 'slow',
    quality: 'best',
    tradeoff: 'Highest local reasoning tier, but it should not be suggested on smaller machines outside experimental mode.',
    runtime: 'llama.cpp',
    experimental: false,
  },
  {
    id: 'sd15-local-q',
    label: 'Stable Diffusion 1.5 local',
    capability: 'image',
    tier: 'fast_lightweight',
    minVramMb: 6144,
    minRamMb: 16384,
    diskGb: 8,
    speed: 'fast',
    quality: 'starter',
    tradeoff: 'Fast first local images, lower prompt fidelity than newer models.',
    runtime: 'comfyui',
    experimental: false,
  },
  {
    id: 'sdxl-turbo-local',
    label: 'SDXL Turbo local',
    capability: 'image',
    tier: 'recommended',
    minVramMb: 8192,
    minRamMb: 24576,
    diskGb: 14,
    speed: 'balanced',
    quality: 'good',
    tradeoff: 'Better image quality while still fitting many 8 GB GPUs with careful settings.',
    runtime: 'comfyui',
    experimental: false,
  },
  {
    id: 'flux-schnell-q4-local',
    label: 'FLUX Schnell Q4 local',
    capability: 'image',
    tier: 'highest_quality_supported',
    minVramMb: 12288,
    minRamMb: 32768,
    diskGb: 24,
    speed: 'slow',
    quality: 'high',
    tradeoff: 'Higher quality local images, but larger downloads and higher VRAM pressure.',
    runtime: 'comfyui',
    experimental: false,
  },
  {
    id: 'wan-video-1.3b-local',
    label: 'WAN-style 1.3B local video workflow',
    capability: 'video',
    tier: 'recommended',
    minVramMb: 12288,
    minRamMb: 32768,
    diskGb: 25,
    speed: 'slow',
    quality: 'good',
    tradeoff: 'Entry local video option; expect slow renders and workflow tuning.',
    runtime: 'comfyui',
    experimental: false,
  },
  {
    id: 'wan-video-14b-local',
    label: 'WAN-style 14B local video workflow',
    capability: 'video',
    tier: 'highest_quality_supported',
    minVramMb: 24576,
    minRamMb: 65536,
    diskGb: 70,
    speed: 'slow',
    quality: 'best',
    tradeoff: 'Much better video quality, but only for high-VRAM machines.',
    runtime: 'comfyui',
    experimental: false,
  },
  {
    id: 'ace-step-v15-sft',
    label: 'ACE-Step v1.5 SFT',
    capability: 'music',
    tier: 'recommended',
    minVramMb: 8192,
    minRamMb: 24576,
    diskGb: 12,
    speed: 'balanced',
    quality: 'good',
    tradeoff: 'Good local music starting point for 8 GB+ GPUs.',
    runtime: 'local_music',
    experimental: false,
  },
  {
    id: 'ace-step-xl-turbo',
    label: 'ACE-Step XL Turbo',
    capability: 'music',
    tier: 'highest_quality_supported',
    minVramMb: 20480,
    minRamMb: 65536,
    diskGb: 28,
    speed: 'slow',
    quality: 'best',
    tradeoff: 'Higher fidelity local music, but only for large GPUs.',
    runtime: 'local_music',
    experimental: false,
  },
  {
    id: 'whisper-small-local',
    label: 'Whisper Small local ASR',
    capability: 'voice',
    tier: 'fast_lightweight',
    minVramMb: 0,
    minRamMb: 8192,
    diskGb: 2,
    speed: 'fast',
    quality: 'good',
    tradeoff: 'Fast transcription and dictation with modest hardware demands.',
    runtime: 'local_voice',
    experimental: false,
  },
  {
    id: 'xtts-dugbee-local',
    label: 'XTTS DugBee local voice',
    capability: 'voice',
    tier: 'recommended',
    minVramMb: 6144,
    minRamMb: 16384,
    diskGb: 8,
    speed: 'balanced',
    quality: 'high',
    tradeoff: 'Natural local speech, but first response can be slower until the voice server is warm.',
    runtime: 'local_voice',
    experimental: false,
  },
];

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/chat\s*g\s*t\s*p/g, 'chatgpt')
    .replace(/[^a-z0-9.+#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function includesAny(normalized: string, aliases: string[]): string | null {
  for (const alias of aliases) {
    const normalizedAlias = normalizeText(alias);
    if (normalized === normalizedAlias || normalized.includes(normalizedAlias)) return alias;
  }
  return null;
}

function wantsSetup(normalized: string): boolean {
  return /\b(i want|i need|use|enable|activate|connect|add|set up|setup|configure|get|turn on|make .* work|how do i)\b/.test(normalized);
}

function looksLikeNavigationOnly(normalized: string): boolean {
  return /^(take me to|go to|open|show me)\b/.test(normalized) &&
    !/\b(setup|set up|configure|api key|provider|model onboarding|connect)\b/.test(normalized);
}

export function containsPotentialProviderCredential(text: string): boolean {
  return /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/.test(text) ||
    /\bAIza[A-Za-z0-9_-]{20,}\b/.test(text) ||
    /\b(?:api[_ -]?key|token|secret)\s*[:=]\s*["']?[A-Za-z0-9._-]{16,}/i.test(text);
}

export function redactOnboardingSecrets(text: string): string {
  return text
    .replace(/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bAIza[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\b((?:api[_ -]?key|token|secret)\s*[:=]\s*["']?)[A-Za-z0-9._-]{8,}/gi, '$1[REDACTED_API_KEY]');
}

export function classifyGuidedOnboardingRequest(rawText: string): CoeOnboardingRequest | null {
  const originalUserIntent = rawText.trim();
  if (!originalUserIntent) return null;

  const query = redactOnboardingSecrets(originalUserIntent);
  if (containsPotentialProviderCredential(originalUserIntent)) {
    return {
      kind: 'credential_guard',
      capability: 'chat',
      query,
      originalUserIntent: query,
      matchedAlias: 'api key',
      needsHardwareInspection: false,
    };
  }

  const normalized = normalizeText(originalUserIntent);
  if (looksLikeNavigationOnly(normalized)) return null;

  if (/\b(best|recommend|which|what)\b.*\b(local model|model)\b.*\b(run|fit|system|machine|computer|hardware)\b/.test(normalized) ||
      /\bwhat local model\b/.test(normalized)) {
    return {
      kind: 'local_model_recommendation',
      capability: normalized.includes('image') ? 'image' : normalized.includes('music') ? 'music' : normalized.includes('video') ? 'video' : 'chat',
      providerId: 'ollama',
      query,
      originalUserIntent: query,
      matchedAlias: 'local model recommendation',
      needsHardwareInspection: true,
    };
  }

  const localImageAlias = includesAny(normalized, ['local image generation', 'local image', 'stable diffusion', 'comfyui', 'comfy ui']);
  if (localImageAlias && wantsSetup(normalized)) {
    return {
      kind: 'capability_setup',
      capability: 'image',
      providerId: localImageAlias.includes('comfy') ? 'comfyui' : 'local_image',
      query,
      originalUserIntent: query,
      matchedAlias: localImageAlias,
      needsHardwareInspection: true,
    };
  }

  for (const definition of COE_ONBOARDING_PROVIDER_DEFINITIONS) {
    const alias = includesAny(normalized, definition.aliases);
    if (!alias) continue;
    if (!wantsSetup(normalized) && !/^i want /.test(normalized)) continue;
    return {
      kind: 'provider_setup',
      capability: definition.capabilities[0],
      providerId: definition.providerId,
      query,
      originalUserIntent: query,
      matchedAlias: alias,
      needsHardwareInspection: definition.defaultStatus === 'local_runtime_missing' || definition.defaultStatus === 'model_download_required',
    };
  }

  if (/\b(image generation|generate images|make images|create images)\b/.test(normalized) && wantsSetup(normalized)) {
    return {
      kind: 'capability_setup',
      capability: 'image',
      query,
      originalUserIntent: query,
      matchedAlias: 'image generation',
      needsHardwareInspection: true,
    };
  }

  if (/\b(video generation|generate videos|make videos|create videos)\b/.test(normalized) && wantsSetup(normalized)) {
    return {
      kind: 'capability_setup',
      capability: 'video',
      query,
      originalUserIntent: query,
      matchedAlias: 'video generation',
      needsHardwareInspection: true,
    };
  }

  if (/\b(music generation|generate music|make music|song generation)\b/.test(normalized) && wantsSetup(normalized)) {
    return {
      kind: 'capability_setup',
      capability: 'music',
      query,
      originalUserIntent: query,
      matchedAlias: 'music generation',
      needsHardwareInspection: true,
    };
  }

  if (/\b(voice|tts|transcription|dictation|speech to text)\b/.test(normalized) && wantsSetup(normalized)) {
    return {
      kind: 'capability_setup',
      capability: 'voice',
      query,
      originalUserIntent: query,
      matchedAlias: 'voice setup',
      needsHardwareInspection: true,
    };
  }

  return null;
}

export function getProviderDefinition(providerId: CoeOnboardingProviderId): CoeProviderDefinition | null {
  return COE_ONBOARDING_PROVIDER_DEFINITIONS.find((definition) => definition.providerId === providerId) ?? null;
}

export function listProviderDefinitionsForCapability(capability: CoeOnboardingCapability): CoeProviderDefinition[] {
  return COE_ONBOARDING_PROVIDER_DEFINITIONS.filter((definition) => definition.capabilities.includes(capability));
}

export function buildDefaultReadiness(providerId: CoeOnboardingProviderId): CoeProviderReadiness {
  const definition = getProviderDefinition(providerId);
  if (!definition) {
    return {
      providerId,
      capability: 'chat',
      status: 'provider_unavailable',
      label: COE_ONBOARDING_READINESS_LABELS.provider_unavailable,
      reason: 'No onboarding definition exists for this provider yet.',
      settingsTarget: settingsTarget('Settings', 'Manual Settings remains the fallback for unregistered providers.'),
      validation: { supported: false, method: 'No validation path is registered yet.', lowCost: false },
    };
  }
  return {
    providerId,
    capability: definition.capabilities[0],
    status: definition.defaultStatus,
    label: COE_ONBOARDING_READINESS_LABELS[definition.defaultStatus],
    reason: definition.missingRequirement,
    settingsTarget: definition.settingsTarget,
    validation: definition.validation,
  };
}

export function mergeReadiness(
  providerId: CoeOnboardingProviderId,
  observed: Partial<CoeProviderReadiness>[] = [],
): CoeProviderReadiness {
  const base = buildDefaultReadiness(providerId);
  const match = observed.find((item) => item.providerId === providerId);
  if (!match) return base;
  const status = match.status ?? base.status;
  return {
    ...base,
    ...match,
    providerId,
    capability: match.capability ?? base.capability,
    status,
    label: match.label ?? COE_ONBOARDING_READINESS_LABELS[status],
    reason: match.reason ?? base.reason,
    settingsTarget: match.settingsTarget ?? base.settingsTarget,
    validation: match.validation ?? base.validation,
  };
}

export function getReadinessForRequest(
  request: CoeOnboardingRequest,
  observed: Partial<CoeProviderReadiness>[] = [],
): CoeProviderReadiness[] {
  const definitions = request.providerId
    ? [getProviderDefinition(request.providerId)].filter((item): item is CoeProviderDefinition => Boolean(item))
    : listProviderDefinitionsForCapability(request.capability);
  return definitions.map((definition) => mergeReadiness(definition.providerId, observed));
}

function hardwareValue(profile: CoeHardwareProfile | undefined, key: 'vramMb' | 'ramMb' | 'diskFreeGb'): number {
  if (!profile) return 0;
  return Number(profile[key] ?? 0) || 0;
}

function fitsHardware(choice: CoeLocalModelChoice, hardware?: CoeHardwareProfile, allowExperimental = false): boolean {
  if (choice.experimental && !allowExperimental) return false;
  const vramMb = hardwareValue(hardware, 'vramMb');
  const ramMb = hardwareValue(hardware, 'ramMb');
  const diskFreeGb = hardwareValue(hardware, 'diskFreeGb');
  const vramFits = choice.minVramMb === 0 || vramMb >= choice.minVramMb;
  const ramFits = ramMb === 0 || ramMb >= choice.minRamMb;
  const diskFits = diskFreeGb === 0 || diskFreeGb >= choice.diskGb;
  return vramFits && ramFits && diskFits;
}

function sortLocalChoices(choices: CoeLocalModelChoice[]): CoeLocalModelChoice[] {
  const tierRank: Record<CoeOnboardingSetupTier, number> = {
    recommended: 0,
    fast_lightweight: 1,
    highest_quality_supported: 2,
  };
  return [...choices].sort((a, b) =>
    tierRank[a.tier] - tierRank[b.tier] ||
    a.minVramMb - b.minVramMb ||
    a.label.localeCompare(b.label),
  );
}

export function recommendLocalModelChoices(
  capability: CoeOnboardingCapability,
  hardware?: CoeHardwareProfile,
  allowExperimental = false,
): CoeLocalModelChoice[] {
  const candidateCapability = capability === 'code' ? ['code', 'chat'] : [capability];
  const candidates = LOCAL_MODEL_CHOICES.filter((choice) => candidateCapability.includes(choice.capability));
  const safe = candidates.filter((choice) => fitsHardware(choice, hardware, allowExperimental));
  const byTier = COE_ONBOARDING_SETUP_TIERS
    .map((tier) => safe.filter((choice) => choice.tier === tier).sort((a, b) => a.minVramMb - b.minVramMb)[0])
    .filter((choice): choice is CoeLocalModelChoice => Boolean(choice));
  const filled = [...byTier];
  for (const choice of sortLocalChoices(safe)) {
    if (!filled.some((existing) => existing.id === choice.id)) filled.push(choice);
    if (filled.length >= 3) break;
  }
  return filled.slice(0, 3);
}

function choiceFromProvider(definition: CoeProviderDefinition, readiness: CoeProviderReadiness, tier: CoeOnboardingSetupTier): CoeOnboardingSetupChoice {
  const tierLabel = tier === 'recommended' ? 'Recommended' : tier === 'fast_lightweight' ? 'Fast / lightweight' : 'Highest quality supported';
  return {
    tier,
    title: `${tierLabel}: ${definition.label}`,
    providerId: definition.providerId,
    readinessStatus: readiness.status,
    estimatedCost: definition.costLabel,
    risk: definition.externalHandoffs.length > 0 ? 'May use external signup/API pages and provider billing.' : 'Uses local setup only unless you choose an online provider.',
    reason: readiness.reason,
    settingsTarget: readiness.settingsTarget,
  };
}

function localChoiceToSetupChoice(choice: CoeLocalModelChoice, providerId: CoeOnboardingProviderId): CoeOnboardingSetupChoice {
  const tierLabel = choice.tier === 'recommended' ? 'Recommended' : choice.tier === 'fast_lightweight' ? 'Fast / lightweight' : 'Highest quality supported';
  return {
    tier: choice.tier,
    title: `${tierLabel}: ${choice.label}`,
    providerId,
    readinessStatus: 'model_download_required',
    estimatedCost: 'No API token cost; uses local hardware.',
    estimatedDownloadSize: `${choice.diskGb} GB estimated download/storage`,
    risk: choice.experimental ? 'Experimental on this hardware.' : 'Requires confirmation before any large download or GPU-heavy run.',
    reason: choice.tradeoff,
    settingsTarget: getProviderDefinition(providerId)?.settingsTarget ?? settingsTarget('Settings > Local LLM', 'Use Settings to configure local models.'),
    localModel: choice,
  };
}

export function buildOnboardingSetupChoices(
  request: CoeOnboardingRequest,
  readiness: CoeProviderReadiness[],
  hardware?: CoeHardwareProfile,
): CoeOnboardingSetupChoice[] {
  if (request.kind === 'credential_guard') return [];

  if (request.kind === 'local_model_recommendation' || request.needsHardwareInspection) {
    const providerId = request.capability === 'image'
      ? 'local_image'
      : request.capability === 'video'
        ? 'local_video'
        : request.capability === 'music'
          ? 'local_music'
          : request.capability === 'voice'
            ? 'dugbee_tts'
            : 'ollama';
    const localChoices = recommendLocalModelChoices(request.capability, hardware);
    if (localChoices.length > 0) return localChoices.map((choice) => localChoiceToSetupChoice(choice, providerId));
  }

  const definitions = request.providerId
    ? [getProviderDefinition(request.providerId)].filter((item): item is CoeProviderDefinition => Boolean(item))
    : listProviderDefinitionsForCapability(request.capability);
  const byProvider = definitions
    .slice(0, 3)
    .map((definition, index) => choiceFromProvider(
      definition,
      readiness.find((item) => item.providerId === definition.providerId) ?? buildDefaultReadiness(definition.providerId),
      COE_ONBOARDING_SETUP_TIERS[index] ?? 'recommended',
    ));
  return byProvider;
}

function createPendingId(request: CoeOnboardingRequest, now: string): string {
  return `coe-onboarding-${request.capability}-${request.providerId ?? 'capability'}-${Date.parse(now) || Date.now()}`;
}

export function createPendingOnboardingIntent(
  request: CoeOnboardingRequest,
  primaryReadiness: CoeProviderReadiness,
  now = new Date().toISOString(),
): CoePendingOnboardingIntent | null {
  if (request.kind === 'credential_guard') return null;
  return {
    id: createPendingId(request, now),
    originalUserGoal: request.originalUserIntent,
    requestKind: request.kind,
    capability: request.capability,
    providerId: primaryReadiness.providerId,
    setupPath: primaryReadiness.settingsTarget.surfaceLabel,
    setupStep: primaryReadiness.status === 'needs_key'
      ? 'paste_key'
      : primaryReadiness.status === 'model_download_required'
        ? 'download_model'
        : primaryReadiness.status === 'ready'
          ? 'ready_to_resume'
          : 'explain_missing',
    createdAt: now,
    updatedAt: now,
  };
}

export function completePendingOnboardingIntent(
  pending: CoePendingOnboardingIntent,
  succeeded: boolean,
  reason?: string,
  now = new Date().toISOString(),
): { pending: CoePendingOnboardingIntent; response: string; shouldResume: boolean } {
  const nextPending: CoePendingOnboardingIntent = {
    ...pending,
    setupStep: succeeded ? 'ready_to_resume' : pending.setupStep,
    updatedAt: now,
  };
  if (succeeded) {
    return {
      pending: nextPending,
      response: `Setup is ready. Do you want me to continue the original task: "${pending.originalUserGoal}"?`,
      shouldResume: true,
    };
  }
  return {
    pending: nextPending,
    response: `Setup is not ready yet. ${reason ?? 'The required provider, key, runtime, or model is still missing.'} You can continue in ${pending.setupPath}, or use manual Settings.`,
    shouldResume: false,
  };
}

function buildCredentialGuardPlan(request: CoeOnboardingRequest): CoeGuidedOnboardingPlan {
  const primaryReadiness = buildDefaultReadiness('openai');
  const response = [
    'I should not take API keys in chat.',
    'Paste keys only inside the approved Settings/onboarding key field so the secure provider store can save and validate them.',
    'I redacted the key-like text from this turn and will not put it into COE memory, Debug Context, or reports.',
  ].join(' ');
  return {
    intentLabel: 'coe:onboarding',
    request,
    readiness: [primaryReadiness],
    primaryReadiness,
    settingsIsCanonical: true,
    manualOverridePolicy: COE_ONBOARDING_MANUAL_OVERRIDE_POLICY,
    response,
    speechText: response,
    choices: [],
    externalHandoffs: [],
    confirmationGates: COE_ONBOARDING_CONFIRMATION_GATES,
    credentialPolicy: COE_ONBOARDING_CREDENTIAL_POLICY,
    pendingIntent: null,
  };
}

function formatHardwareNote(hardware?: CoeHardwareProfile): string {
  if (!hardware) return 'I will use the saved hardware scan when available before recommending large local models.';
  const parts = [
    hardware.gpuName || hardware.gpuVendor ? `${hardware.gpuName ?? hardware.gpuVendor}` : null,
    hardware.vramMb ? `${Math.round(hardware.vramMb / 1024)} GB VRAM` : null,
    hardware.ramMb ? `${Math.round(hardware.ramMb / 1024)} GB RAM` : null,
    hardware.diskFreeGb ? `${hardware.diskFreeGb} GB free disk` : null,
  ].filter(Boolean);
  return parts.length ? `Hardware considered: ${parts.join(', ')}.` : 'Hardware details are incomplete, so I will stay conservative.';
}

function buildResponse(planInput: {
  request: CoeOnboardingRequest;
  primaryReadiness: CoeProviderReadiness;
  choices: CoeOnboardingSetupChoice[];
  externalHandoffs: CoeOnboardingExternalHandoff[];
  hardware?: CoeHardwareProfile;
}): string {
  const { request, primaryReadiness, choices, externalHandoffs, hardware } = planInput;
  const target = request.providerId ? getProviderDefinition(request.providerId)?.label ?? primaryReadiness.providerId : request.capability;
  const choiceLines = choices.length
    ? choices.map((choice, index) => `${index + 1}. ${choice.title} - ${choice.reason}`).join(' ')
    : 'No safe setup choice is ready yet; use manual Settings for now.';
  const externalNote = externalHandoffs.length
    ? 'I can open the provider page after you confirm, but I will not scrape credentials from it.'
    : 'This path stays inside More AI unless you choose an external download or provider page.';
  const validationNote = primaryReadiness.validation.supported
    ? `After setup, More AI should validate readiness using: ${primaryReadiness.validation.method}`
    : 'Validation is not automated for this provider yet, so Settings should show it as unavailable until a real readiness check exists.';
  return [
    `I can help set up ${target}.`,
    `Current status: ${primaryReadiness.label}. ${primaryReadiness.reason}`,
    COE_ONBOARDING_MANUAL_OVERRIDE_POLICY,
    hardware ? formatHardwareNote(hardware) : request.needsHardwareInspection ? formatHardwareNote(hardware) : '',
    `Setup choices: ${choiceLines}`,
    externalNote,
    validationNote,
    'I will keep your original request pending and ask before continuing once setup is ready.',
  ].filter(Boolean).join(' ');
}

export function buildGuidedOnboardingPlan(
  request: CoeOnboardingRequest,
  options: {
    observedReadiness?: Partial<CoeProviderReadiness>[];
    hardware?: CoeHardwareProfile;
    now?: string;
  } = {},
): CoeGuidedOnboardingPlan {
  if (request.kind === 'credential_guard') return buildCredentialGuardPlan(request);

  const readiness = getReadinessForRequest(request, options.observedReadiness);
  const primaryReadiness = readiness[0] ?? buildDefaultReadiness(request.providerId ?? 'ollama');
  const choices = buildOnboardingSetupChoices(request, readiness, options.hardware);
  const externalHandoffs = (request.providerId
    ? getProviderDefinition(request.providerId)?.externalHandoffs
    : listProviderDefinitionsForCapability(request.capability).flatMap((definition) => definition.externalHandoffs)
  ) ?? [];
  const pendingIntent = createPendingOnboardingIntent(request, primaryReadiness, options.now);
  const response = buildResponse({
    request,
    primaryReadiness,
    choices,
    externalHandoffs,
    hardware: options.hardware,
  });
  return {
    intentLabel: 'coe:onboarding',
    request,
    readiness,
    primaryReadiness,
    settingsIsCanonical: true,
    manualOverridePolicy: COE_ONBOARDING_MANUAL_OVERRIDE_POLICY,
    response,
    speechText: response
      .replace(/https?:\/\/\S+/g, 'the provider page')
      .replace(/\s+/g, ' ')
      .trim(),
    choices,
    externalHandoffs,
    confirmationGates: COE_ONBOARDING_CONFIRMATION_GATES,
    credentialPolicy: COE_ONBOARDING_CREDENTIAL_POLICY,
    pendingIntent,
  };
}
