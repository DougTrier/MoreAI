// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * models.ts — Model Registry TypeScript Types
 * =============================================
 * Mirror of the Rust ModelRecord, ModelInput, and ConnectionTestResult
 * structs. These types define the contract between Rust commands and
 * React components. Raw API keys are never present in these types —
 * key_hint is the only key-related field returned from the backend.
 */

export type SourceClass =
  | 'local_llm'
  | 'local_image'
  | 'local_video'
  | 'online_api'
  | 'local_api'
  | 'bridge'
  | 'headless_agent'
  | 'p2p_friend_share';

export const SOURCE_CLASS_LABELS: Record<SourceClass, string> = {
  local_llm:        'Local LLM',
  local_image:      'Local Image Generation',
  local_video:      'Local Video Generation',
  online_api:       'Online API',
  local_api:        'Local API',
  bridge:           'Bridge Node',
  headless_agent:   'Headless Agent',
  p2p_friend_share: 'P2P Friend Share',
};

export type ProviderType =
  | 'openai'
  | 'azure_openai'
  | 'deepseek'
  | 'openrouter'
  | 'groq'
  | 'together'
  | 'mistral'
  | 'perplexity'
  | 'xai'
  | 'ollama'
  | 'lm_studio'
  | 'vllm'
  | 'llama_cpp'
  | 'anthropic'
  | 'google'
  | 'bridge'
  | 'test_adapter'
  | 'custom_openai'
  | 'local_diffusion';

export const PROVIDER_LABELS: Record<ProviderType, string> = {
  openai:            'OpenAI',
  azure_openai:      'Azure OpenAI',
  deepseek:          'DeepSeek',
  openrouter:        'OpenRouter',
  groq:              'Groq',
  together:          'Together AI',
  mistral:           'Mistral',
  perplexity:        'Perplexity',
  xai:               'xAI',
  ollama:            'Ollama',
  lm_studio:         'LM Studio',
  vllm:              'vLLM',
  llama_cpp:         'llama.cpp',
  anthropic:         'Anthropic (Claude)',
  google:            'Google (Gemini)',
  bridge:            'Bridge Agent',
  test_adapter:      'Test Adapter',
  custom_openai:     'Custom OpenAI-Compatible',
  local_diffusion:   'Local Diffusion Model',
};

/** Safe model record returned by list_models / create_model / update_model. */
export interface ModelRecord {
  id: string;
  display_name: string;
  provider_type: ProviderType;
  source_class: SourceClass;
  endpoint_url: string;
  api_key_ref: string;   // lookup reference only — never the key
  key_hint: string;      // e.g. "...4f2a" — for display only
  model_name: string;
  enabled: boolean;
  supports_streaming: boolean;
  cert_fingerprint: string | null;
  health_status: string | null;
  last_seen_at: string | null;
  last_latency_ms: number | null;
  cost_tier: string;
  shareable: boolean;
  max_context_tokens: number | null;
  supports_vision: boolean;
  pricing_url: string | null;
  input_cost_per_mtok: number | null;
  output_cost_per_mtok: number | null;
  created_at: string;
  updated_at: string;
  selection_status: 'selectable' | 'hidden' | 'blocked' | 'temporarily_unavailable' | string;
  last_verified_at: string | null;
  effective_context_tokens: number | null;
  context_safety_margin_pct: number | null;
  /**
   * Active role badges earned via Colosseum evaluation (score ≥ current threshold).
   * e.g. ["conductor", "planner"]. Empty array until the model has been evaluated.
   */
  role_badges: string[];
  /** Normalized catalog offering_id — present when this model has been ingested into model_offerings. */
  offering_id?: string | null;
}

/**
 * Input sent to create_model / update_model.
 * api_key exists here only during form submission — cleared immediately after.
 * On update, null means "don't change the stored key".
 */
export interface ModelInput {
  display_name: string;
  provider_type: ProviderType;
  source_class: SourceClass;
  endpoint_url: string;
  api_key: string | null;
  model_name: string;
  enabled: boolean;
  supports_streaming: boolean;
  cert_fingerprint?: string | null;
  cost_tier: string;
  shareable: boolean;
  max_context_tokens: number | null;
}

/** A model returned by the provider's /v1/models endpoint with inferred capabilities. */
export interface ScannedModel {
  id: string;
  kind: 'chat' | 'reasoning' | 'embedding' | 'image_gen' | 'audio' | 'moderation' | 'unknown';
  vision: boolean;
  tools: boolean;
  streaming: boolean;
  context_k: number | null;
  note: string | null;
}

/** Result of a live probe of a single model via chat completions. */
export interface ProbeResult {
  id: string;
  reachable: boolean;
  is_chat: boolean;
  error: string | null;
}

/** Result of test_model_connection. */
export interface ConnectionTestResult {
  model_id: string;
  valid_config: boolean;
  reachable: boolean | null;
  status_code: number | null;
  error: string | null;
}

