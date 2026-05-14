// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Mirrors the Rust infer_capabilities() function in src-tauri/src/commands/models.rs.
// Keep both in sync when adding new providers or model families.

export type ModelKind =
  | 'chat' | 'reasoning' | 'embedding' | 'image_gen' | 'audio' | 'moderation' | 'unknown';

export interface ModelCap {
  kind:      ModelKind;
  vision:    boolean;
  tools:     boolean;
  streaming: boolean;
  contextK:  number | null;
  isLocal:   boolean;
}

// The frontend heuristics (inferCap, inferCost, COST_COLORS) have been removed.
// All capability resolution is now handled by the Rust ModelCapRegistry (Task 4, AI-1 Fix).
// See: src/utils/modelProfileCache.ts


export const KIND_LABEL: Record<ModelKind, string> = {
  chat:       'Chat',
  reasoning:  'Reasoning',
  embedding:  'Embeddings',
  image_gen:  'Image Gen',
  audio:      'Audio',
  moderation: 'Moderation',
  unknown:    'Unknown',
};

/** True if the model can handle text chat (chat or reasoning). */
export function isChatCapable(cap: ModelCap): boolean {
  return cap.kind === 'chat' || cap.kind === 'reasoning';
}



