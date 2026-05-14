// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// AI-1 compliance: server-side model capability profiles fetched from Rust.
// Companion to model_profiler.rs — all inference logic lives there.

import { invoke } from '@tauri-apps/api/core';

export interface ModelCapProfile {
  model_id: string;
  kind: string;           // chat | reasoning | embedding | image_gen | audio | moderation
  is_local: boolean;
  cost_tier: number;      // 0=free, 1–5 escalating
  supports_vision: boolean;
  supports_tools: boolean;
  supports_streaming: boolean;
  context_k: number | null;
  latency_avg_ms: number;
  latency_p95_ms: number;
  reasoning_quality_score: number;
  coding_quality_score: number;
  hallucination_rate: number;
  token_efficiency: number;
  json_reliability_score: number;
  cost_efficiency_score: number;
  context_handling_score: number;
  failure_patterns_json: string;
  acceptance_rate: number;
  sample_count: number;
}

const _cache = new Map<string, ModelCapProfile>();
let _lastFetch = 0;
const CACHE_TTL_MS = 60_000; // 1-minute TTL

/**
 * Refresh the profile cache from Rust. Call this once after the model list
 * loads. Subsequent calls are debounced to once per minute.
 */
export async function refreshProfileCache(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - _lastFetch < CACHE_TTL_MS) return;
  _lastFetch = now;
  try {
    const profiles = await invoke<ModelCapProfile[]>('list_model_cap_profiles');
    for (const p of profiles) {
      _cache.set(p.model_id, p);
    }
  } catch {
    // Non-fatal — callers fall back to frontend heuristics
  }
}

/** Synchronous cache read. Returns null if profile not yet loaded. */
export function getCachedProfile(modelId: string): ModelCapProfile | null {
  return _cache.get(modelId) ?? null;
}

/** Fetch a single profile (may trigger a DB insert if not yet profiled). */
export async function fetchProfile(modelId: string): Promise<ModelCapProfile | null> {
  try {
    const p = await invoke<ModelCapProfile>('get_model_cap_profile', { modelId });
    _cache.set(p.model_id, p);
    return p;
  } catch {
    return null;
  }
}

