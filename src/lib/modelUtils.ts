// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * modelUtils.ts — Shared model display utilities
 * ================================================
 * Route badge logic and source labelling used across Chat, IDE, Voice,
 * Settings, and Catalog. Single source of truth so every surface shows
 * the same route classification.
 */

import { PROVIDER_LABELS } from '../types/models';
import type { ModelRecord } from '../types/models';

// ── Route classification ────────────────────────────────────────────────────

export type ModelRoute = 'direct' | 'openrouter' | 'local' | 'peer';

export interface ModelRouteBadgeInfo {
  route: ModelRoute;
  /** Short label shown on the badge */
  label: string;
  /** CSS modifier class  e.g. "route-badge--direct" */
  cssClass: string;
  /** Tooltip / title text */
  title: string;
}

/**
 * Determine the routing path for a model and return display metadata.
 *
 * Rules (in priority order):
 *  1. Local source classes → Local (free, no token cost)
 *  2. P2P / bridge source classes → Peer
 *  3. openrouter provider_type OR openrouter_api_key api_key_ref → OpenRouter
 *  4. Everything else → Direct (user's own provider API key)
 */
export function getModelRouteInfo(model: ModelRecord): ModelRouteBadgeInfo {
  const sc = model.source_class ?? '';
  if (sc.startsWith('local_') || model.provider_type === 'ollama' ||
      model.provider_type === 'lm_studio' || model.provider_type === 'vllm' ||
      model.provider_type === 'llama_cpp' || model.provider_type === 'local_diffusion') {
    return {
      route: 'local',
      label: 'Local',
      cssClass: 'route-badge--local',
      title: 'Runs on your hardware — no token cost',
    };
  }

  if (sc === 'bridge' || sc === 'p2p_friend_share' || sc === 'headless_agent') {
    return {
      route: 'peer',
      label: 'Peer',
      cssClass: 'route-badge--peer',
      title: 'Routes through a P2P network peer',
    };
  }

  if (model.provider_type === 'openrouter' ||
      model.api_key_ref === 'openrouter_api_key' ||
      model.endpoint_url?.includes('openrouter.ai')) {
    return {
      route: 'openrouter',
      label: 'OpenRouter',
      cssClass: 'route-badge--openrouter',
      title: 'Routes via OpenRouter — provider price plus markup (~10–20%)',
    };
  }

  const providerName = PROVIDER_LABELS[model.provider_type] ?? model.provider_type;
  return {
    route: 'direct',
    label: 'Direct',
    cssClass: 'route-badge--direct',
    title: `Direct to ${providerName} — provider published pricing, your own API key`,
  };
}

/**
 * Return a human-readable source label for an online_api model lane badge.
 * Moved from ChatWorkspace.tsx so all surfaces share the same logic.
 */
export function getApiSourceLabel(model: ModelRecord): string {
  if (model.api_key_ref === 'openrouter_api_key' ||
      model.provider_type === 'openrouter') return 'OpenRouter';
  return PROVIDER_LABELS[model.provider_type] ?? 'API';
}

// ── Context window formatting ───────────────────────────────────────────────

export function formatContextTokens(tokens: number | null | undefined): string {
  if (tokens == null) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(0)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

// ── Cost badge CSS class ────────────────────────────────────────────────────

export function costTierClass(tier: string | null | undefined): string {
  switch (tier) {
    case 'free':    return 'chat-online-badge--free';
    case 'cheap':   return 'chat-online-badge--cheap';
    case 'mid':     return 'chat-online-badge--mid';
    case 'premium': return 'chat-online-badge--premium';
    default:        return 'chat-online-badge--unknown';
  }
}

export function getModelBestForSortValue(model: ModelRecord): string {
  const labels: string[] = [];
  const cost = model.input_cost_per_mtok;
  const tier = model.cost_tier;
  const latency = model.last_latency_ms;

  if (latency != null && latency < 900) labels.push('fast');
  if (tier === 'free' || tier === 'cheap' || (cost != null && cost < 1)) labels.push('cheap');
  if (tier === 'mid' || (cost != null && cost >= 1 && cost < 10 && tier !== 'free' && tier !== 'cheap')) {
    labels.push('balanced');
  }
  if (tier === 'premium' || (cost != null && cost >= 10)) labels.push('quality');

  return labels.join('|') || 'unknown';
}

// Use-case filtering --------------------------------------------------------

export type ModelUseCase =
  | 'all'
  | 'chat'
  | 'reasoning'
  | 'code'
  | 'vision'
  | 'image_generation'
  | 'music_generation'
  | 'video_generation'
  | 'embeddings'
  | 'audio'
  | 'tools'
  | 'moderation';

export interface ModelUseCaseOption {
  value: ModelUseCase;
  label: string;
}

export const MODEL_USE_CASE_OPTIONS: ModelUseCaseOption[] = [
  { value: 'all', label: 'All Uses' },
  { value: 'chat', label: 'Chat' },
  { value: 'reasoning', label: 'Reasoning' },
  { value: 'code', label: 'Coding' },
  { value: 'vision', label: 'Vision' },
  { value: 'image_generation', label: 'Image Generation' },
  { value: 'music_generation', label: 'Music Generation' },
  { value: 'video_generation', label: 'Video Generation' },
  { value: 'embeddings', label: 'Embeddings' },
  { value: 'audio', label: 'Audio / Voice' },
  { value: 'tools', label: 'Tool Use' },
  { value: 'moderation', label: 'Moderation' },
];

type UseCaseInput = Partial<Pick<
  ModelRecord,
  | 'display_name'
  | 'model_name'
  | 'supports_vision'
  | 'supports_streaming'
  | 'role_badges'
  | 'use_case_tags'
>> & {
  id?: string | null;
  name?: string | null;
  description?: string | null;
  provider_type?: string | null;
  source_class?: string | null;
  kind?: string | null;
  modality_class?: string | null;
  has_vision?: boolean | null;
  has_video?: boolean | null;
};

export type ModelCapabilityKey = Exclude<ModelUseCase, 'all'>;

export interface ModelCapabilityProfile {
  useCases: ModelCapabilityKey[];
  primaryUseCase: ModelCapabilityKey | null;
  chat: boolean;
  code: boolean;
  reasoning: boolean;
  vision: boolean;
  imageGeneration: boolean;
  embeddings: boolean;
  audio: boolean;
  musicGeneration: boolean;
  videoGeneration: boolean;
  tools: boolean;
  moderation: boolean;
}

export type ModelIdentityInput = Pick<ModelRecord, 'model_name'> & Partial<Pick<
  ModelRecord,
  'provider_type' | 'source_class' | 'endpoint_url' | 'api_key_ref' | 'display_name'
>>;

const USE_CASE_ORDER = MODEL_USE_CASE_OPTIONS
  .map(option => option.value)
  .filter((value): value is Exclude<ModelUseCase, 'all'> => value !== 'all');

function normalizedUseCaseText(input: UseCaseInput): string {
  return [
    input.display_name,
    input.model_name,
    input.name,
    input.id,
    input.description,
    input.provider_type,
    input.source_class,
    input.kind,
    input.modality_class,
    ...(input.role_badges ?? []),
    ...(input.use_case_tags ?? []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function inferModelUseCases(input: UseCaseInput): Exclude<ModelUseCase, 'all'>[] {
  const text = normalizedUseCaseText(input);
  const kind = (input.kind ?? '').toLowerCase();
  const modality = (input.modality_class ?? '').toLowerCase();
  const sourceClass = input.source_class ?? '';
  const cases = new Set<Exclude<ModelUseCase, 'all'>>();

  for (const tag of input.use_case_tags ?? []) {
    const normalized = tag.toLowerCase().replace(/[\s-]+/g, '_');
    if (USE_CASE_ORDER.includes(normalized as Exclude<ModelUseCase, 'all'>)) {
      cases.add(normalized as Exclude<ModelUseCase, 'all'>);
    }
  }

  const isImage = kind === 'image_gen'
    || modality === 'image_gen'
    || sourceClass === 'local_image'
    || input.provider_type === 'local_diffusion'
    || /\b(image|img|picture|photo|dall[-\s]?e|gpt-image|stable diffusion|sdxl|flux|midjourney|imagen|ideogram)\b/.test(text);
  const isVideo = modality === 'video_gen'
    || sourceClass === 'local_video'
    || input.has_video === true
    || /\b(video|movie|sora|veo|wan2?|runway|kling|pika)\b/.test(text);
  const isAudio = kind === 'audio'
    || modality === 'audio_gen'
    || /\b(audio|speech|voice|tts|stt|asr|whisper|transcrib|sound|audioldm)\b/.test(text);
  const isMusic = /\b(music|song|lyrics|melody|suno|udio|musicgen|ace[-\s]?step|riffusion|stable audio)\b/.test(text);

  if (input.supports_vision || input.has_vision || modality === 'multimodal' ||
      /\b(vision|visual|multimodal|vl\b|vqa|ocr|image understanding)\b/.test(text)) {
    cases.add('vision');
  }
  if (isImage) cases.add('image_generation');
  if (isVideo) cases.add('video_generation');
  if (isAudio || isMusic) cases.add('audio');
  if (isMusic) cases.add('music_generation');
  if (kind === 'embedding' || modality === 'embedding' || /\b(embed|embedding|retrieval|rerank|vector)\b/.test(text)) {
    cases.add('embeddings');
  }
  if (kind === 'moderation' || /\b(moderation|safety|guardrail)\b/.test(text)) {
    cases.add('moderation');
  }
  if (/\b(code|coder|coding|programming|developer|codex|starcoder|codegen|code[-\s]?llama|deepseek[-\s]?coder|qwen[^\s]*coder)\b/.test(text)) {
    cases.add('code');
  }
  if (kind === 'reasoning' || /\b(reason|reasoning|thinking|deepthink|r1\b|qwq\b|o1\b|o3\b|o4\b)\b/.test(text)) {
    cases.add('reasoning');
  }
  if (/\b(tool|tools|function calling|function-call|json mode|agentic|computer use)\b/.test(text)) {
    cases.add('tools');
  }

  const isTextGeneration = !isImage && !isVideo && !isAudio && !isMusic &&
    !cases.has('embeddings') && !cases.has('moderation');
  if (kind === 'chat' || kind === 'reasoning' || isTextGeneration ||
      /\b(chat|instruct|assistant|conversation|text)\b/.test(text)) {
    cases.add('chat');
  }

  return USE_CASE_ORDER.filter(value => cases.has(value));
}

export function classifyModelCapabilities(input: UseCaseInput): ModelCapabilityProfile {
  const useCases = inferModelUseCases(input);
  const has = (value: ModelCapabilityKey) => useCases.includes(value);
  return {
    useCases,
    primaryUseCase: useCases[0] ?? null,
    chat: has('chat'),
    code: has('code'),
    reasoning: has('reasoning'),
    vision: has('vision'),
    imageGeneration: has('image_generation'),
    embeddings: has('embeddings'),
    audio: has('audio'),
    musicGeneration: has('music_generation'),
    videoGeneration: has('video_generation'),
    tools: has('tools'),
    moderation: has('moderation'),
  };
}

export function modelMatchesUseCase(input: UseCaseInput, useCase: ModelUseCase): boolean {
  return useCase === 'all' || inferModelUseCases(input).includes(useCase);
}

export function getPrimaryModelUseCaseLabel(input: UseCaseInput): string {
  const first = inferModelUseCases(input)[0];
  return MODEL_USE_CASE_OPTIONS.find(option => option.value === first)?.label ?? 'General';
}

export function getModelUseCaseSortValue(input: UseCaseInput): string {
  const useCases = inferModelUseCases(input);
  return useCases.length === 0 ? 'general' : useCases.join('|');
}

export function getModelUseCaseBadges(input: UseCaseInput): ModelUseCaseOption[] {
  return inferModelUseCases(input)
    .slice(0, 3)
    .map(value => MODEL_USE_CASE_OPTIONS.find(option => option.value === value))
    .filter((option): option is ModelUseCaseOption => Boolean(option));
}

// Route preference and recommendation helpers --------------------------------

export const PREFER_DIRECT_ROUTES_STORAGE_KEY = 'prefer_direct_model_routes';

export function getPreferDirectRoutes(): boolean {
  if (typeof window === 'undefined') return true;
  return window.localStorage.getItem(PREFER_DIRECT_ROUTES_STORAGE_KEY) !== 'false';
}

export function setPreferDirectRoutes(preferDirect: boolean): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(PREFER_DIRECT_ROUTES_STORAGE_KEY, String(preferDirect));
  window.dispatchEvent(new CustomEvent('models:route-preference-changed', {
    detail: { preferDirect },
  }));
}

function comparableModelIdentity(model: ModelRecord): string {
  return model.model_name
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/^(openai|anthropic|google|deepseek|mistral|xai|groq)\//, '')
    .replace(/[:\s]+latest$/, '')
    .replace(/[^a-z0-9]+/g, '');
}

export function compareDirectRoutePreference(
  a: ModelRecord,
  b: ModelRecord,
  preferDirect = getPreferDirectRoutes(),
): number {
  if (!preferDirect) return 0;
  if (comparableModelIdentity(a) !== comparableModelIdentity(b)) return 0;

  const ar = getModelRouteInfo(a).route;
  const br = getModelRouteInfo(b).route;
  if (ar === br) return 0;
  if (ar === 'direct' && br === 'openrouter') return -1;
  if (ar === 'openrouter' && br === 'direct') return 1;
  return 0;
}

export function getRecommendedTier(model: ModelRecord): 'recommended' | 'advanced' | 'browse' {
  const route = getModelRouteInfo(model).route;
  const useCases = inferModelUseCases(model);
  const isGeneralPurpose = useCases.some(value => (
    value === 'chat' || value === 'reasoning' || value === 'code' || value === 'vision'
  ));
  const hasKnownStrength = (model.role_badges ?? []).length > 0 || model.supports_vision || model.max_context_tokens != null;

  if (isGeneralPurpose && hasKnownStrength && route !== 'peer') return 'recommended';
  if (model.cost_tier === 'premium' || useCases.length > 2 || route === 'peer') return 'advanced';
  return 'browse';
}

export function getRecommendedSortValue(model: ModelRecord): number {
  const tier = getRecommendedTier(model);
  if (tier === 'recommended') return 0;
  if (tier === 'advanced') return 1;
  return 2;
}

// Identity normalization ----------------------------------------------------

export function normalizeModelIdentity(input: ModelIdentityInput | string): string {
  const raw = typeof input === 'string' ? input : input.model_name;
  return raw
    .trim()
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/^hf\.co\//, '')
    .replace(/\.(gguf|safetensors|ckpt|bin)$/i, '')
    .replace(/^(openai|anthropic|google|deepseek|mistral|xai|groq|meta-llama|microsoft|qwen|stabilityai|black-forest-labs|lykon)\//, '')
    .replace(/[:\s]+latest$/, '')
    .replace(/[-_\s]+latest$/, '')
    .replace(/[-_\s]+instruct$/, '-instruct')
    .replace(/[-_\s]+chat$/, '-chat')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function getModelIdentityKey(model: ModelIdentityInput, includeRoute = false): string {
  const route = includeRoute
    ? `${model.source_class ?? ''}|${model.provider_type ?? ''}|${model.api_key_ref ?? ''}|${model.endpoint_url ?? ''}`
    : '';
  return `${route}|${normalizeModelIdentity(model)}`;
}

export function dedupeModelsByIdentity(
  models: ModelRecord[],
  includeRoute = false,
): ModelRecord[] {
  const byKey = new Map<string, ModelRecord>();
  for (const model of models) {
    const key = getModelIdentityKey(model, includeRoute);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, model);
      continue;
    }
    const existingRoute = getModelRouteInfo(existing).route;
    const modelRoute = getModelRouteInfo(model).route;
    if (existing.selection_status !== 'selectable' && model.selection_status === 'selectable') {
      byKey.set(key, model);
    } else if (existingRoute === 'openrouter' && modelRoute === 'direct') {
      byKey.set(key, model);
    } else if (!existing.last_verified_at && model.last_verified_at) {
      byKey.set(key, model);
    }
  }
  return Array.from(byKey.values());
}

// Availability filtering ----------------------------------------------------

export interface ModelSelectableOptions {
  /** Some registry/admin surfaces intentionally show offline rows. Pickers should not. */
  allowOffline?: boolean;
  /** Diagnostic/setup surfaces may include deprecated or unavailable rows. Primary pickers should not. */
  allowUnavailable?: boolean;
  /** Restrict the selector to a specific user intent. */
  purpose?: ModelUseCase;
  /** Runtime-reserved model ids, such as the active DugBee voice spokesperson. */
  reservedModelIds?: Set<string> | string[];
}

function requiresExplicitLocalEndpoint(model: ModelRecord): boolean {
  const provider = (model.provider_type ?? '').toLowerCase();
  // Ollama has a product-owned default port path. These OpenAI-compatible local
  // runtimes do not: without an endpoint, selecting them would silently route to
  // the wrong server or fail late during execution.
  return provider === 'lm_studio' || provider === 'llama_cpp' || provider === 'vllm';
}

function hasExplicitEndpoint(model: ModelRecord): boolean {
  return Boolean(model.endpoint_url?.trim());
}

/**
 * True when a model route should be offered as a runnable picker choice.
 *
 * Settings and Catalog may show disabled/blocked rows for management, but Chat,
 * Talk To, IDE, Swarm, and compact selectors should use this helper so provider
 * key removal immediately hides that provider's direct routes.
 */
export function isModelSelectable(
  model: ModelRecord,
  options: ModelSelectableOptions = {},
): boolean {
  if (!model.enabled) return false;
  const selectionStatus = (model.selection_status ?? 'selectable').toLowerCase();
  if (selectionStatus === 'reserved' || selectionStatus === 'occupied') return false;
  if (selectionStatus && selectionStatus !== 'selectable') return false;
  if (options.reservedModelIds) {
    const reserved = options.reservedModelIds instanceof Set
      ? options.reservedModelIds
      : new Set(options.reservedModelIds);
    if (reserved.has(model.id)) return false;
  }
  if (!options.allowUnavailable) {
    const availability = (model.availability_status ?? '').toLowerCase();
    if (availability === 'deprecated' || availability === 'unavailable') return false;
    if (requiresExplicitLocalEndpoint(model) && !hasExplicitEndpoint(model)) return false;
  }
  if (!options.allowOffline && model.health_status === 'offline') return false;
  if (options.purpose && options.purpose !== 'all' && !modelMatchesUseCase(model, options.purpose)) return false;
  return true;
}

export function getModelUnavailabilityReason(
  model: ModelRecord,
  options: ModelSelectableOptions = {},
): string | null {
  if (!model.enabled) return 'This model is disabled.';
  const selectionStatus = (model.selection_status ?? 'selectable').toLowerCase();
  if (selectionStatus && selectionStatus !== 'selectable') {
    if (selectionStatus === 'temporarily_unavailable') return 'This model is temporarily unavailable, usually because of provider rate limits or a runtime that is busy.';
    if (selectionStatus === 'reserved') return 'This model is reserved for another More AI feature right now.';
    if (selectionStatus === 'occupied') return 'This model is already busy with another local job.';
    if (selectionStatus === 'blocked') return 'This model is blocked by its current health or policy status.';
    if (selectionStatus === 'hidden') return 'This model is hidden from primary pickers.';
    return `This model is not selectable right now (${model.selection_status}).`;
  }
  if (options.reservedModelIds) {
    const reserved = options.reservedModelIds instanceof Set
      ? options.reservedModelIds
      : new Set(options.reservedModelIds);
    if (reserved.has(model.id)) return 'This model is reserved for another More AI feature right now.';
  }
  const availability = (model.availability_status ?? '').toLowerCase();
  if (!options.allowUnavailable && availability === 'deprecated') return 'This model is deprecated. Pick the recommended replacement when available.';
  if (!options.allowUnavailable && availability === 'unavailable') return 'This model is unavailable from its provider or local runtime.';
  if (!options.allowUnavailable && requiresExplicitLocalEndpoint(model) && !hasExplicitEndpoint(model)) {
    return 'This local runtime needs an explicit endpoint before it can run.';
  }
  if (!options.allowOffline && model.health_status === 'offline') return 'This model is offline or its required runtime is not reachable.';
  if (options.purpose && options.purpose !== 'all' && !modelMatchesUseCase(model, options.purpose)) {
    return `This model is not classified for ${MODEL_USE_CASE_OPTIONS.find(option => option.value === options.purpose)?.label ?? options.purpose}.`;
  }
  return null;
}

export function filterSelectableModels(
  models: ModelRecord[],
  options?: ModelSelectableOptions,
): ModelRecord[] {
  return dedupeModelsByIdentity(models, true).filter((model) => isModelSelectable(model, options));
}
