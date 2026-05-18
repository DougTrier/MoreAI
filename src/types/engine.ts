// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * engine.ts — Execution Engine Types
 * ====================================
 * Types for the engine inputs and stream events emitted via Tauri.
 */

export interface ContextFile {
  name: string;
  path: string;
  size: number;
  content: string;
}

export interface ImageAttachment {
  media_type: string;  // e.g. "image/png"
  base64_data: string;
}

export interface ExecutePromptInput {
  prompt: string;
  model_ids: string[];
  context_files?: ContextFile[];
  images?: ImageAttachment[];
}

export interface StreamChunkPayload {
  session_id: string;
  model_id: string;
  chunk: string;
  timestamp: string;
}

export interface StreamDonePayload {
  session_id: string;
  model_id: string;
  timestamp: string;
}

export interface StreamErrorPayload {
  session_id: string;
  model_id: string;
  error: string;
  timestamp: string;
}

export interface SessionRecord {
  id: string;
  prompt: string;
  selected_models: string; // JSON array
  context_files: string; // JSON array
  status: string;
  created_at: string;
  governance_hash: string | null;
  governance_files: string | null; // JSON array
  boundary_decision: string | null; // JSON string
}

export interface ConversationRecord {
  conversation_id: string;
  first_prompt: string;
  last_updated: string;
  session_count: number;
  total_cost_usd?: number;
  total_corrections?: number;
  all_first_pass?: boolean;
}

export interface SessionResponseRecord {
  id: string;
  session_id: string;
  model_id: string;
  content: string;
  chunks_received: number;
  status: string;
  error_message: string | null;
  started_at: string;
  completed_at: string | null;
}


export interface SessionStateRow {
  id: string;
  title: string | null;
  session_state: string;
  last_activity_at: string | null;
  closed_at: string | null;
  session_cost_usd: number;
  correction_count: number;
  first_pass: number | null;
  gate_passed: number | null;
  created_at: string;
  governance_hash?: string | null;
  governance_files?: string | null;
  boundary_decision?: string | null;
}
