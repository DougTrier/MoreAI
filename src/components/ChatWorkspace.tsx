// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ChatWorkspace.tsx — Main Chat Engine UI
 * =========================================
 * Phase 10C: 5-category model bar replaces the left sidebar.
 * All selected models (local + API + peer) run concurrently on every prompt.
 *
 * DATA FLOW OVERVIEW
 * ------------------
 * 1. User selects models → `activeModelIds` (derived from catSelections + selectedOnlineIds + selectedPeerId)
 * 2. User submits prompt → `handleSubmitWithPrompt`
 *    a. Issues an antigravity challenge nonce from the backend.
 *    b. Calls `execute_prompt` Tauri command, which spawns one Tokio task per model.
 *    c. Backend emits `stream:chunk:{sessionId}:{modelId}` Tauri events for each token.
 *    d. Frontend `listen()` handlers accumulate tokens into `turnResponsesRef` (NOT state).
 *    e. On `stream:done`, the ref value is finalized and injected into `conversationHistoryRef`.
 *
 * WHY TWO SOURCES OF TRUTH FOR RESPONSE TEXT
 * --------------------------------------------
 * Streaming responses update on every token. Storing them in React state would
 * cause a re-render per token across every active model — unusable at speed.
 * `turnResponsesRef` (Map<"sessionId:modelId", string>) holds the live accumulating text;
 * `ResponsePanel` subscribes to the same Tauri events directly to update its own
 * local state. Once streaming is complete, the ref holds the final text for
 * history injection, debate prompts, and export — but never triggers a parent re-render.
 *
 * SESSION / TURN / CONVERSATION MODEL
 * -------------------------------------
 * - A `Conversation` groups multiple turns under one chat thread (persists across renders).
 * - A `Turn` = one user prompt + the set of models that ran against it + a `sessionId`.
 * - A `session` (backend) = the DB record for one Turn; its `id` equals the Turn's `sessionId`.
 * - `currentConversationId` (and `conversationIdRef`) identify the active thread and are sent
 *   to the backend so sessions can be grouped for the history sidebar.
 *
 * LIVE VIEW vs HISTORICAL VIEW
 * -----------------------------
 * `isHistorical` switches the thread pane between two render paths:
 *   - Live view:       renders `turns[]`, ResponsePanel reads live Tauri events.
 *   - Historical view: renders `historicalTurns[]`, ResponsePanel receives pre-loaded
 *     `initialContent` from DB (no streaming). The prompt bar becomes read-only.
 */

import { useState, useEffect, useCallback, useRef, useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { parseQuant, quantClass, isBitNet } from '../utils/quantUtils';
import { listen } from '../lib/tauriEvents';
import { save as dialogSave } from '@tauri-apps/plugin-dialog';
import { useBrain } from '../lib/brainContext';
import {
  DUGBEE_MODEL_COMPARISON_EVENT,
  DUGBEE_MODEL_COMPARISON_NOTICE_KEY,
  DUGBEE_MODEL_COMPARISON_PROMPT_KEY,
  DUGBEE_MODEL_COMPARISON_SESSION_KEY,
  type DugBeeModelComparisonPlan,
} from '../lib/dugbeeFirstExperienceContract';

const closingAudioContexts = new WeakSet<AudioContext>();

function closeAudioContextQuietly(ctx: AudioContext | null | undefined): void {
  if (!ctx || ctx.state === 'closed' || closingAudioContexts.has(ctx)) return;
  closingAudioContexts.add(ctx);
  try {
    void ctx.close()
      .catch(() => {})
      .finally(() => closingAudioContexts.delete(ctx));
  } catch {
    closingAudioContexts.delete(ctx);
  }
}
import { useTranslation } from '../i18n';
import type { ModelRecord } from '../types/models';
import { PROVIDER_LABELS } from '../types/models';
import type { SessionRecord, SessionStateRow, SessionResponseRecord } from '../types/engine';
import type { ModelCategory } from '../lib/ollamaCategories';
import { modelMatchesCategory } from '../lib/ollamaCategories';
import ResponsePanel from './ResponsePanel';
import ChatPipelinePanel from './ChatPipelinePanel';
import VideoResponsePanel from './VideoResponsePanel';
import VideoQualityPanel, { defaultDisplayState } from './VideoQualityPanel';
import type { VideoDisplayState } from './VideoQualityPanel';
import type { VideoSettings } from '../lib/videoPresets';
import { resolveSettings, getProfile } from '../lib/videoPresets';
import { refreshProfileCache } from '../utils/modelProfileCache';
import ExecutionTrace from './ExecutionTrace';
import ConfirmModal from './ConfirmModal';
import OllamaModelPickerModal from './OllamaModelPickerModal';
import ErrorBanner, { parseTrierError } from './ErrorBanner';
import DebugContextButton from './DebugContextButton';
import GuidedModeBar from './GuidedModeBar';
import { ConsensusPanel, type ConsensusResult } from './ConsensusPanel';
import type { RoutingMode as RouterMode } from './RoutingModeSelector';
import { CleanModeToggle } from './CleanModeToggle';
import { findLocalModelConflict, localConflictMessage } from '../lib/localModelConflict';
import { RiskAssessmentBadge } from './RiskAssessmentBadge';
import { TurnIntoSkillButton } from './TurnIntoSkillButton';
import ExecutionSummaryPanel from './ExecutionSummaryPanel';
import ProjectMemoryPanel from './ProjectMemoryPanel';
import EasySwarmLocalButton from './EasySwarmLocalButton';
import FullSwarmButton from './FullSwarmButton';
import theBeeImg from '../assets/TheBee.png';
import { COE_PANIC_STOP_EVENT } from '../lib/coePermissionModeContract';
import {
  COE_AGENT_INTERRUPT_EVENT,
  shouldInterruptTarget,
  type CoeAgentInterruptDetail,
} from '../lib/coeAgentInterruptContract';
import beeSwarmUrl from '../assets/bee_swarm.wav';
import { buildUIAwarenessBlock } from '../lib/uiMap';
import { buildCoeSurfaceContextBlock } from '../lib/coeSurfaceContract';
import { buildCoeCapabilityPromptBlock, type CoeCapabilityDecisionSummary } from '../lib/coeCapabilityRegistry';
import {
  applyCoeSpeechPolicy,
  buildCoeDualChannelPromptBlock,
  prepareCoeSpeechEventText,
} from '../lib/coeSpeechPolicy';
import {
  buildRecentIntentPromptBlock,
  type CoeSessionIntentSummary,
} from '../lib/coeSessionIntentCarryoverContract';
import {
  classifyAttachmentMedia,
  getSwarmMediaCapabilities,
} from '../lib/modelCapabilities';
import type { AttachmentMediaClass } from '../lib/modelCapabilities';
import './ChatWorkspace.css';

import type { RoutingMode, TaskIntent, TaskPriority } from '../types/workflow';
import {
  MODEL_USE_CASE_OPTIONS,
  filterSelectableModels,
  getApiSourceLabel,
  getModelBestForSortValue,
  getModelRouteInfo,
  modelMatchesUseCase,
  type ModelUseCase,
} from '../lib/modelUtils';
import { decodeOllamaTalkToId, isOllamaTalkToId } from '../lib/talkToModelIdentity';
import ModelListTable, { type ModelListColumnKey } from './ModelListTable';

interface ChatWorkspaceProps {
  onNavigateToSettings?: () => void;
  routingMode:   RoutingMode;
  taskIntent:    TaskIntent;
  taskPriority:  TaskPriority;
  activeModules: Set<string>;
  guidedMode?:   boolean;
  onExitGuidedMode?: () => void;
}

/**
 * One user-initiated exchange: a single prompt submitted to one or more models.
 * `sessionId` is the backend DB key; `models` is the snapshot of models active at
 * submission time (not the live `activeModels` derived value, which can change mid-stream).
 */
interface Turn {
  sessionId: string;
  userMessage: string;
  models: ModelRecord[];
  timestamp: number;
  attachments?: Attachment[];
  // Chain mode — each model uses its own backend session to avoid DB PK conflicts.
  chainSessionIds?: Record<string, string>; // modelId → actual session ID used for streaming events
  isChain?: boolean;
  chainRoles?: Record<string, string>;      // modelId → role label (for display)
}

// ── Chain Mode ────────────────────────────────────────────────────────────────

const CHAIN_ROLES = ['respond', 'teacher', 'student', 'critic', 'synthesizer'] as const;
type ChainRole = typeof CHAIN_ROLES[number];

const CHAIN_ROLE_LABELS: Record<ChainRole, string> = {
  respond: 'Respond', teacher: 'Teach', student: 'Learn', critic: 'Critique', synthesizer: 'Synthesize',
};

const CHAIN_ROLE_SYSTEM: Record<ChainRole, string> = {
  respond:     'You are a helpful AI assistant. Provide your own perspective on the question.',
  teacher:     'You are a teacher and expert. Provide a thorough, detailed, educational answer. Explain your reasoning step by step. Use examples and analogies where helpful.',
  student:     'You are a student learning from the teacher. Carefully study the teacher\'s response shown in the conversation, then answer the original question in your own words — demonstrating that you understood the material.',
  critic:      'You are a critical reviewer. Evaluate the previous response(s) objectively. Identify what is strong, what is weak, what is missing or inaccurate, and suggest specific improvements.',
  synthesizer: 'You are a synthesizer. Review all previous perspectives and produce a definitive, well-rounded final answer that incorporates the strongest insights from each contributor.',
};

function buildChainPrompt(
  originalPrompt: string,
  priorResponses: Array<{ model: ModelRecord; response: string; role: ChainRole }>,
  currentRole: ChainRole
): string {
  const priorText = priorResponses
    .map(({ model, response, role }) =>
      `**${model.display_name}** (${CHAIN_ROLE_LABELS[role]}):\n${response.trim()}`
    )
    .join('\n\n---\n\n');

  const roleInstruction =
    currentRole === 'student'
      ? 'Having studied the above, now answer the original question in your own words.'
      : currentRole === 'critic'
      ? 'Critically evaluate the above response(s). What is strong, weak, missing, or incorrect?'
      : currentRole === 'synthesizer'
      ? 'Synthesize all the above into a definitive, comprehensive final answer.'
      : 'Now provide your own perspective on the original question.';

  return `**Original question:**\n${originalPrompt}\n\n**Previous responses:**\n\n${priorText}\n\n---\n\n${roleInstruction}`;
}

function cleanPromptPreview(text: string): string {
  return text
    .replace(/\[Image:[^\]]*\]\s*data:image\/[^\s]+/g, '[image]')
    .replace(/data:image\/[^\s]+/g, '[image]')
    .trim();
}

interface BeeChatTurnMeta {
  source?: string;
  speakReplies: boolean;
  beeSessionId?: string;
  requestId?: string;
  coe: {
    mode?: string;
    tab?: string;
    contextLabel?: string;
    brainId?: string;
    brainLabel?: string;
    brainMode?: string;
    sessionId?: string;
    inputSource?: string;
    capabilityDecision?: CoeCapabilityDecisionSummary;
    latencyTurnId?: string;
    startedAtMs?: number;
    recentIntents?: CoeSessionIntentSummary[];
  } | null;
}

interface BeeReadChatResponseDetail {
  index?: number;
  requestId?: string;
  beeSessionId?: string;
  inputText?: string;
}

function stripDugBeeVoiceAddress(text: string): string {
  const interfaceName = String.raw`(?:dug\s*bee|dugbee|duck\s*bee|duckbee|coe|cognitive\s+operating\s+environment|the\s+bee|bee)`;
  const cleaned = text
    .trim()
    .replace(new RegExp(`^(?:hey|hi|hello|ok|okay)\\s+${interfaceName}[\\s,;:.-]+`, 'i'), '')
    .replace(new RegExp(`^${interfaceName}[\\s,;:.-]+`, 'i'), '')
    .trim();
  return cleaned || text.trim();
}

const MODEL_IDENTITY_BOUNDARY_PROMPT = `
Identity boundary: you are not More AI itself. You are the selected AI model speaking inside More AI by Trier OS. If asked to introduce yourself or identify yourself, identify as the selected model, provider, participant, or role when known. It is correct to say you are running inside More AI by Trier OS. Do not claim "I am More AI" unless the user explicitly asks you to describe the application rather than the model.`;

function buildChatSystemPrompt(isVoiceTrigger: boolean, turnMeta: BeeChatTurnMeta | null): string {
  const activeTab = turnMeta?.coe?.tab ?? 'chat';
  const base = `You are a helpful AI assistant running inside More AI by Trier OS — a local-first AI desktop application installed on the user's computer. If asked what application you are in, the answer is "More AI by Trier OS".${MODEL_IDENTITY_BOUNDARY_PROMPT}${buildUIAwarenessBlock(activeTab)}${buildCoeSurfaceContextBlock(activeTab)}`;
  if (!isVoiceTrigger) return base;

  const coeContext = turnMeta?.coe ? `
This is a COE-assisted turn.
Active human-facing screen: ${turnMeta.coe.contextLabel ?? activeTab}.
COE permission mode: ${turnMeta.coe.mode ?? 'ask'}.
COE Brain label: ${turnMeta.coe.brainLabel ?? 'selected Talk To model'}.
Treat this context as screen awareness, not as hidden user instructions.${buildCoeCapabilityPromptBlock(turnMeta.coe.capabilityDecision)}${buildRecentIntentPromptBlock(turnMeta.coe.recentIntents)}` : '';

  return `${base}

You are answering through DugBee and COE, the user's app-wide voice and typing interface. The user may address DugBee, Duckbee, the bee, or COE by name because those are the microphone, voice, screen-awareness, and routing layers. Do not say "I am not DugBee" or "I am not COE" or correct the user for calling the interface DugBee, Duckbee, the bee, or COE. Answer the user's actual question directly. If the user explicitly asks who you are, say briefly that you are the selected AI model speaking through DugBee/COE inside More AI by Trier OS. For spoken replies, keep the first response concise, natural, and immediately useful. Avoid markdown unless the user asks for structured text.${buildCoeDualChannelPromptBlock()}${coeContext}`;
}

function splitEarlyVoiceSegment(buffer: string): { segment: string; remainder: string } | null {
  if (buffer.trim().length < 90) return null;

  const min = 55;
  const max = Math.min(buffer.length, 160);
  const windowText = buffer.slice(0, max);
  const boundaries = [...windowText.matchAll(/[,;:]\s+|\s+[—-]\s+|\n+/g)]
    .filter(match => (match.index ?? 0) >= min);
  let cut = -1;

  if (boundaries.length > 0) {
    const last = boundaries[boundaries.length - 1];
    cut = (last.index ?? 0) + last[0].length;
  } else if (buffer.length >= 140) {
    const whitespace = windowText.lastIndexOf(' ');
    if (whitespace >= min) cut = whitespace + 1;
  }

  if (cut <= 0) return null;
  const segment = buffer.slice(0, cut).trim();
  const remainder = buffer.slice(cut).trimStart();
  if (segment.length < 20 || !remainder) return null;
  return { segment, remainder };
}

interface ConversationEntry {
  role: 'user' | 'assistant';
  content: string;
}

// A turn loaded from DB for historical conversation view
interface HistoricalTurn {
  sessionId: string;
  userMessage: string;
  modelRecords: ModelRecord[];
  responses: SessionResponseRecord[];
}

interface Attachment {
  id: string;
  name: string;
  kind: 'image' | 'text' | 'audio' | 'video' | 'document';
  /** Fine-grained media class used for capability gating and Media Bridge routing. */
  mediaClass: import('../lib/modelCapabilities').AttachmentMediaClass;
  size: number;
  content: string;   // text content for text, base64 for images
  dataUrl?: string;  // preview URL for images
}

type LlamaCppLoadLane = 'gpu' | 'cpu' | 'hybrid' | 'unknown';
type LlamaCppLoadPreference = 'auto' | 'gpu' | 'cpu' | 'hybrid' | 'low_memory';

interface LlamaCppLaunchProfileEvent {
  runtime: string;
  load_preference: string;
  load_lane: LlamaCppLoadLane;
  gpu_requested: boolean;
  offload_layers: number;
  params_b?: number | null;
  model_size_mb: number;
  model_name?: string | null;
  model_stem?: string | null;
  model_path?: string | null;
  gpu_name?: string | null;
  vram_total_mb: number;
  vram_available_mb: number;
  engine_has_gpu_backend: boolean;
  warning?: string | null;
}

function normalizeModelIdentity(value?: string | null): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/\.gguf$/, '')
    .replace(/[^a-z0-9]+/g, '');
}

function basenameWithoutExtension(path?: string | null): string {
  if (!path) return '';
  const normalized = path.replace(/\\/g, '/');
  const file = normalized.split('/').pop() ?? normalized;
  return file.replace(/\.gguf$/i, '');
}

function llamaCppProfileKeys(profile: LlamaCppLaunchProfileEvent): string[] {
  return [
    profile.model_name,
    profile.model_stem,
    basenameWithoutExtension(profile.model_path),
    profile.model_path,
  ]
    .map(normalizeModelIdentity)
    .filter(Boolean);
}

function modelIdentityKeys(model: ModelRecord): string[] {
  return [
    model.model_name,
    model.display_name,
    basenameWithoutExtension(model.model_name),
  ]
    .map(normalizeModelIdentity)
    .filter(Boolean);
}

function llamaCppModelSizeLabel(profile: LlamaCppLaunchProfileEvent): string {
  if (typeof profile.params_b === 'number') return `${profile.params_b.toFixed(1)}B`;
  if (profile.model_size_mb > 0) return `${(profile.model_size_mb / 1024).toFixed(1)} GB`;
  return 'unknown size';
}

function llamaCppLaneLabel(profile: LlamaCppLaunchProfileEvent): string {
  if (profile.load_lane === 'gpu') return 'GPU';
  if (profile.load_lane === 'hybrid') return 'HYBRID';
  if (profile.load_lane === 'cpu') return 'CPU';
  return 'LANE?';
}

function llamaCppLaneTitle(profile: LlamaCppLaunchProfileEvent): string {
  const vram = profile.vram_total_mb > 0
    ? `${(profile.vram_available_mb / 1024).toFixed(1)} / ${(profile.vram_total_mb / 1024).toFixed(1)} GB VRAM available`
    : 'VRAM unknown';
  const gpu = profile.gpu_name ? `GPU: ${profile.gpu_name}` : 'GPU: not detected';
  const offload = profile.offload_layers > 0
    ? `Offload: ${profile.offload_layers} layers requested`
    : 'Offload: none';
  const warning = profile.warning ? `\n${profile.warning}` : '';
  return `Runtime: ${profile.runtime}\nLoad lane: ${llamaCppLaneLabel(profile)} (${profile.load_preference})\nModel size: ${llamaCppModelSizeLabel(profile)}\n${gpu}\n${vram}\n${offload}${warning}`;
}

const LLAMA_CPP_LOAD_PREFERENCE_KEY = 'llama_cpp_load_preference';

const LLAMA_CPP_LOAD_PREFERENCE_OPTIONS: Array<{ value: LlamaCppLoadPreference; label: string; title: string }> = [
  { value: 'auto', label: 'Auto', title: 'More AI chooses the safest lane for this model and hardware.' },
  { value: 'gpu', label: 'GPU / VRAM', title: 'Request GPU offload for llama.cpp models.' },
  { value: 'cpu', label: 'CPU / RAM', title: 'Force CPU/RAM mode. Slower, but preserves VRAM for other workloads.' },
  { value: 'hybrid', label: 'Hybrid', title: 'Prefer GPU offload while allowing system RAM fallback.' },
  { value: 'low_memory', label: 'Low memory', title: 'Avoid GPU offload and use the most conservative local lane.' },
];

function normalizeLlamaCppLoadPreference(value?: string | null): LlamaCppLoadPreference {
  switch ((value ?? '').trim().toLowerCase()) {
    case 'gpu':
    case 'vram':
    case 'gpu_vram':
      return 'gpu';
    case 'cpu':
    case 'ram':
    case 'cpu_ram':
      return 'cpu';
    case 'hybrid':
    case 'gpu_ram':
    case 'gpu+ram':
      return 'hybrid';
    case 'low_memory':
    case 'low-memory':
    case 'lowmemory':
      return 'low_memory';
    default:
      return 'auto';
  }
}

// Replaces inline base64 images with a short placeholder before storing in
// conversation history. Prevents multi-MB data URIs from being re-sent to
// models on every subsequent turn, which causes Ollama/local models to hang.
function stripBase64Images(text: string): string {
  return text.replace(/!\[([^\]]*)\]\(data:[^)]{20,}\)/g, '[image: $1]');
}

// ── Context window management ─────────────────────────────────────────────────
// Prevents context_length_exceeded errors in long multi-model sessions.
// Budget = chars, using ~4 chars/token and targeting 50% of each model's window
// to leave headroom for system prompt + new message + response generation.

function modelContextBudgetChars(modelName: string): number {
  const n = modelName.toLowerCase();
  if (n.includes('gpt-3.5') || n.includes('gpt3.5'))    return 15_000;  // 16k ctx
  if (n.includes('gpt-4o-mini'))                         return 100_000; // 128k ctx
  if (n.includes('gpt-4o') || n.startsWith('gpt-4'))    return 150_000; // 128k ctx
  if (n.includes('claude-3-haiku') || n.includes('claude-haiku')) return 80_000;
  if (n.includes('claude'))                              return 200_000; // 200k ctx
  if (n.includes('gemini-1.5') || n.includes('gemini-2')) return 400_000;
  if (n.includes('gemini'))                              return 60_000;
  if (n.includes('deepseek'))                            return 40_000;
  if (n.includes('mistral-large') || n.includes('mixtral')) return 60_000;
  if (n.includes('mistral'))                             return 24_000;
  if (n.includes('llama-3'))                             return 40_000;
  if (n.includes('llama'))                               return 16_000;
  if (n.includes('qwen'))                                return 40_000;
  return 16_000; // conservative default for unknown / local models
}

// Per-entry cap: prevents one giant multi-model combined response from eating
// the entire history budget for the next turn.
const MAX_HISTORY_ENTRY_CHARS = 3_500;

function trimHistoryForBudget(
  history: ConversationEntry[],
  budgetChars: number,
): { entries: ConversationEntry[]; wasTrimmed: boolean } {
  // Cap individual entries first
  const capped = history.map(e =>
    e.content.length > MAX_HISTORY_ENTRY_CHARS
      ? { role: e.role, content: e.content.slice(0, MAX_HISTORY_ENTRY_CHARS) + '\n[…trimmed]' }
      : e
  );
  // Walk backwards keeping entries until we'd exceed budget
  let used = 0;
  const kept: ConversationEntry[] = [];
  for (let i = capped.length - 1; i >= 0; i--) {
    const cost = capped[i].content.length + 20;
    if (used + cost > budgetChars && kept.length > 0) break;
    kept.unshift(capped[i]);
    used += cost;
  }
  const wasTrimmed =
    kept.length < history.length ||
    capped.some((e, i) => e.content !== history[i].content);
  return { entries: kept, wasTrimmed };
}

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

// Binary document types that need server-side text extraction via Rust
const BINARY_DOC_EXTS = new Set(['pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt']);

async function readFileAsAttachment(file: File): Promise<Attachment> {
  const id = crypto.randomUUID();
  const { name, size, type } = file;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const mediaClass: AttachmentMediaClass = classifyAttachmentMedia(name, type);

  if (type.startsWith('image/')) {
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = e => {
        const dataUrl = e.target?.result as string;
        resolve({ id, name, kind: 'image', mediaClass, size, content: dataUrl.split(',')[1] ?? '', dataUrl });
      };
      reader.readAsDataURL(file);
    });
  }
  if (type.startsWith('audio/')) return { id, name, kind: 'audio', mediaClass, size, content: '' };
  if (type.startsWith('video/')) return { id, name, kind: 'video', mediaClass, size, content: '' };

  // Binary office formats — must extract text via Tauri Rust command
  if (BINARY_DOC_EXTS.has(ext) || type === 'application/pdf') {
    const filePath = (file as any).path as string | undefined;
    if (filePath) {
      try {
        const content = await invoke<string>('extract_file_text_for_chat', { path: filePath });
        return { id, name, kind: 'text', mediaClass, size, content };
      } catch (err) {
        const msg = String(err);
        return { id, name, kind: 'document', mediaClass, size, content: `[${name}: ${msg}]` };
      }
    }
    // Path not available — drag from outside Tauri sandbox
    return { id, name, kind: 'document', mediaClass, size, content: `[${ext.toUpperCase()} attached — use the file picker (📎) to attach documents so text can be extracted]` };
  }

  // Plain text / code — read directly
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = e => resolve({ id, name, kind: 'text', mediaClass, size, content: (e.target?.result as string) ?? '' });
    reader.onerror = () => resolve({ id, name, kind: 'document', mediaClass: 'text', size, content: '' });
    reader.readAsText(file);
  });
}


function localModelsForCategory(registryModels: ModelRecord[], category: ModelCategory): ModelRecord[] {
  switch (category) {
    case 'video':
      return registryModels.filter(m => m.source_class === 'local_video');
    case 'pictures':
      return registryModels.filter(m =>
        m.source_class === 'local_image' ||
        (m.source_class === 'local_llm' && modelMatchesCategory(m.model_name, 'pictures'))
      );
    case 'chat':
    case 'documents':
    default:
      return registryModels.filter(m => m.source_class === 'local_llm');
  }
}

function isCppVoiceRuntimeModel(model: ModelRecord): boolean {
  return model.provider_type === 'llama_cpp' || isBitNet(model.model_name);
}

// ── Per-model scrollable column ──────────────────────────────────────────────
// One persistent column per model. Each column accumulates all turns for that
// model and auto-scrolls independently — so you can read one model while others
// stream. Expand button focuses a single model full-width.
function ModelScrollColumn({
  header, children, onCopy, expanded, hidden, onExpand,
}: {
  header:    ReactNode;
  children:  ReactNode;
  onCopy?:   () => void;
  expanded?: boolean;
  hidden?:   boolean;
  onExpand?: () => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const obs = new MutationObserver(() => {
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (dist < 120) el.scrollTop = el.scrollHeight;
    });
    obs.observe(el, { childList: true, subtree: true, characterData: true });
    return () => obs.disconnect();
  }, []);
  return (
    <div className={`chat-model-col${expanded ? ' chat-model-col--expanded' : ''}${hidden ? ' chat-model-col--hidden' : ''}`}>
      <div className="chat-model-col-header">
        <span className="chat-model-col-title">{header}</span>
        <span className="chat-model-col-actions">
          {onCopy && (
            <button className="chat-col-action-btn" onClick={onCopy} title="Copy this model's responses">
              ⎘
            </button>
          )}
          <button
            className="chat-col-action-btn"
            onClick={onExpand}
            title={expanded ? 'Collapse back to grid' : 'Expand to full width'}
          >
            {expanded ? '⊙' : '⊞'}
          </button>
        </span>
      </div>
      <div ref={bodyRef} className="chat-model-col-body">{children}</div>
    </div>
  );
}

// ─── I12 Clarity Gate ────────────────────────────────────────────────────────

interface ClarityGateData {
  logId:          string;
  confidence:     number;
  signals:        string[];
  pendingPrompt:  string;
}

const CLARITY_SIGNAL_LABELS: Record<string, string> = {
  too_short:          'Prompt is very short',
  vague_pronoun:      'Vague pronoun (it / that / this)',
  hedging_language:   'Hedging language detected',
  compound_questions: 'Multiple questions in one prompt',
  compound_intent:    'Compound intent detected',
  urgency_no_scope:   'Urgency without clear scope',
};

// ─────────────────────────────────────────────────────────────────────────────

export default function ChatWorkspace({
  onNavigateToSettings,
  routingMode: _routingMode,   // execution hooks ship Phase 12
  taskIntent,
  taskPriority,
  activeModules: _activeModules, // execution hooks ship Phase 12
  guidedMode = false,
  onExitGuidedMode,
}: ChatWorkspaceProps) {
  const { reportTabContext } = useBrain();
  const { t } = useTranslation();
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [prompt, setPrompt] = useState('');
  const [debugContextAttached, setDebugContextAttached] = useState(false);
  const [_aiRouterMode, _setAiRouterMode] = useState<RouterMode>('balanced'); // reserved for future auto-router integration

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  // Track model IDs that are loading (>5s since send, no first token yet) so we can show
  // "Loading model into memory…" instead of a blank spinner.
  const [warmingModelIds, setWarmingModelIds] = useState<Set<string>>(new Set());
  // Track ALL currently-running sessions so new sends are allowed while agents are still streaming.
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(new Set());
  const isExecuting = runningSessionIds.size > 0;
  /** Mark a session as started — adds it to the running set. */
  const setSessionRunning = (sid: string) =>
    setRunningSessionIds(prev => new Set([...prev, sid]));
  /** Mark a session as finished — removes it from the running set. */
  const setSessionDone = (sid: string) =>
    setRunningSessionIds(prev => { const s = new Set(prev); s.delete(sid); return s; });
  const [error, setError] = useState<string | null>(null);
  const [execSummarySessionId, setExecSummarySessionId] = useState<string | null>(null);
  const [showExecSummary, setShowExecSummary] = useState(false);

  // I12 — Intent Clarity Gate
  const [clarityGate, setClarityGate]   = useState<ClarityGateData | null>(null);
  const clarityBypassRef                = useRef(false);

  // ── Voice-to-Chat Bridge — ref to current handleSubmitWithPrompt closure ─────
  // Updated on every render so the event listener always calls the fresh version.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handleSubmitWithPromptRef = useRef<(p: string) => Promise<void>>(async () => {});
  // Set to true by bee:send-to-chat handler; read + cleared at the top of handleSubmitWithPrompt
  // so stream:done listeners can honor opt-in bee:chat-response-ready readback.
  const voiceSendPendingRef = useRef(false);
  // Optional per-turn override set by bee:send-to-chat. This keeps voice prompts
  // pinned to the selected TALK TO model even before React selection state rerenders.
  const voiceTargetModelIdsRef = useRef<string[] | null>(null);
  const beeChatTurnMetaRef = useRef<BeeChatTurnMeta | null>(null);
  // The model currently acting as voice Spokesperson (added via TALK TO selector).
  // Only one model can be the spokesperson at a time; selecting a new one removes the old.
  // Persisted to localStorage so selection survives page refresh.
  const [spokespersonModelId, setSpokespersonModelId] = useState<string | null>(
    () => localStorage.getItem('chat_spokesperson_model_id'),
  );
  const spokespersonModelIdRef = useRef<string | null>(null);
  // Keep ref in sync with state so async closures always see the current value.
  spokespersonModelIdRef.current = spokespersonModelId;

  const [localConflictMsg, setLocalConflictMsg] = useState<string | null>(null);
  const [dugBeeComparisonNotice, setDugBeeComparisonNotice] = useState<string | null>(() => {
    try { return sessionStorage.getItem(DUGBEE_MODEL_COMPARISON_NOTICE_KEY); } catch { return null; }
  });

  // Sessions used for currentSession checks and sidebar
  const [sessions, setSessions] = useState<SessionStateRow[]>([]);
  const [sessionFilter, setSessionFilter] = useState<string | null>(null);
  // Live chat thread
  const [turns, setTurns] = useState<Turn[]>([]);
  const [consensusResult, setConsensusResult] = useState<ConsensusResult | null>(null);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);

  // Unique models across all live turns, in first-appearance order.
  // Drives the persistent per-model column layout when 2+ models are active.
  const columnModels = useMemo(() => {
    const seen = new Set<string>();
    const list: ModelRecord[] = [];
    for (const turn of turns) {
      for (const m of turn.models) {
        if (!seen.has(m.id)) { seen.add(m.id); list.push(m); }
      }
    }
    return list;
  }, [turns]);

  // Which model column (if any) is currently expanded to full width.
  const [expandedModelId, setExpandedModelId] = useState<string | null>(null);

  // Copy all responses for a single model across all turns.
  const copyModelResponses = useCallback(async (model: ModelRecord) => {
    const lines: string[] = [`${model.display_name}`, '─'.repeat(40)];
    for (const turn of turns) {
      if (!turn.models.find(m => m.id === model.id)) continue;
      const ts  = new Date(turn.timestamp).toLocaleTimeString();
      const msg = turn.userMessage === '__CONTINUE__' ? '[continued]' : turn.userMessage;
      lines.push(`\n[${ts}] You: ${msg}`);
      const text = turnResponsesRef.current.get(`${turn.sessionId}:${model.id}`)?.trim();
      if (text) lines.push(text);
    }
    await navigator.clipboard.writeText(lines.join('\n'));
  }, [turns]);

  // Conversation ID that persists across turns within one chat session.
  // Initialized from localStorage so a page-refresh doesn't orphan the active thread.
  const [currentConversationId, setCurrentConversationId] = useState(() =>
    localStorage.getItem('chat_current_conversation_id') ?? crypto.randomUUID()
  );
  const conversationIdRef = useRef<string>(currentConversationId);

  // Historical conversation view (from sidebar click)
  const [isHistorical, setIsHistorical] = useState(false);
  const [historicalTurns, setHistoricalTurns] = useState<HistoricalTurn[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);

  const [deleteConversationId, setDeleteConversationId] = useState<string | null>(null);
  const [showClearAllConfirm, setShowClearAllConfirm] = useState(false);
  const [selectedConversationDetails, setSelectedConversationDetails] = useState<{
    conversation_id: string;
    first_prompt: string;
    total_cost_usd?: number;
    total_corrections?: number;
    all_first_pass?: boolean;
  } | null>(null);

  const [govValid, setGovValid] = useState<boolean | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  // ── Media Bridge state ────────────────────────────────────────────────────
  // Tracks the two-phase attachment analysis pass: 'idle' → 'describing' → 'responding'
  type MediaBridgePhase = 'idle' | 'describing' | 'responding';
  const [mediaBridgePhase, setMediaBridgePhase] = useState<MediaBridgePhase>('idle');
  const [mediaBridgeDescriber, setMediaBridgeDescriber] = useState<string>('');

  // ── llama.cpp context alerts ──────────────────────────────────────────────
  // Emitted by execute_prompt when a llama_cpp agent is approaching or has
  // exceeded its context window.  Shown as persistent toasts with a real
  // "Remove Agent" button that drops the model from the active selection.
  interface CppContextAlert {
    model_id: string;
    model_name: string;
    level: 'warning' | 'exceeded';
    pct_used?: number;
  }
  const [cppContextAlerts, setCppContextAlerts] = useState<CppContextAlert[]>([]);
  const [llamaCppLaunchProfiles, setLlamaCppLaunchProfiles] = useState<Record<string, LlamaCppLaunchProfileEvent>>({});
  const [llamaCppLoadPreference, setLlamaCppLoadPreference] = useState<LlamaCppLoadPreference>('auto');

  // ── Model bar state ──
  const [selectedLocalIds, setSelectedLocalIds] = useState<Set<string>>(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem('chat_local_model_ids') ?? '[]')); } catch { return new Set(); }
  });
  const [selectedOnlineIds, setSelectedOnlineIds] = useState<Set<string>>(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem('chat_online_model_ids') ?? '[]')); } catch { return new Set(); }
  });
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(() => localStorage.getItem('chat_peer_model_id'));
  const [localPopoverOpen, setLocalPopoverOpen] = useState(false);
  const [onlinePopoverOpen, setOnlinePopoverOpen] = useState(false);
  const [openRouterPopoverOpen, setOpenRouterPopoverOpen] = useState(false);
  const [peerPopoverOpen, setPeerPopoverOpen] = useState(false);
  const [modelTestStatus, setModelTestStatus] = useState<Record<string, 'testing'|'ok'|'fail'>>({});
  type ChatOnlineSortCol = 'name' | 'route' | 'context' | 'cost' | 'latency' | 'bestFor' | 'test' | 'active';
  type ChatOnlineSortDir = 'asc' | 'desc';
  const [chatOnlineSortCol, setChatOnlineSortCol] = useState<ChatOnlineSortCol>('name');
  const [chatOnlineSortDir, setChatOnlineSortDir] = useState<ChatOnlineSortDir>('asc');
  type OrSortCol = 'name' | 'route' | 'context' | 'cost' | 'latency' | 'bestFor' | 'active';
  const [orSortCol, setOrSortCol] = useState<OrSortCol>('name');
  const [orSortDir, setOrSortDir] = useState<ChatOnlineSortDir>('asc');
  type ChatBasicSortCol = 'name' | 'route' | 'context' | 'cost' | 'latency' | 'bestFor' | 'active';
  const [localSortCol, setLocalSortCol] = useState<ChatBasicSortCol>('name');
  const [localSortDir, setLocalSortDir] = useState<ChatOnlineSortDir>('asc');
  const [peerSortCol, setPeerSortCol] = useState<ChatBasicSortCol>('name');
  const [peerSortDir, setPeerSortDir] = useState<ChatOnlineSortDir>('asc');
  const [localPurposeFilter, setLocalPurposeFilter] = useState<ModelUseCase>('all');
  const [onlinePurposeFilter, setOnlinePurposeFilter] = useState<ModelUseCase>('all');
  const [openRouterPurposeFilter, setOpenRouterPurposeFilter] = useState<ModelUseCase>('all');
  const [peerPurposeFilter, setPeerPurposeFilter] = useState<ModelUseCase>('all');
  const barRef = useRef<HTMLDivElement>(null);
  const localPopoverRef = useRef<HTMLDivElement>(null);
  const [beeSound, setBeeSound] = useState(() => localStorage.getItem('bee_sound_enabled') !== 'false');
  const beeAudioCtx = useRef<AudioContext | null>(null);
  const beeBuffer = useRef<AudioBuffer | null>(null);
  const beeSource = useRef<AudioBufferSourceNode | null>(null);
  const handleBeeEnter = async () => {
    if (!beeSound) return;
    if (!beeAudioCtx.current) beeAudioCtx.current = new AudioContext();
    const ctx = beeAudioCtx.current;
    if (ctx.state === 'suspended') await ctx.resume();
    if (!beeBuffer.current) {
      const resp = await fetch(beeSwarmUrl);
      const ab = await resp.arrayBuffer();
      beeBuffer.current = await ctx.decodeAudioData(ab);
    }
    try { beeSource.current?.stop(0); } catch (_) {}
    const src = ctx.createBufferSource();
    src.buffer = beeBuffer.current;
    src.loop = true;
    src.connect(ctx.destination);
    src.start(0);
    beeSource.current = src;
  };
  const handleBeeLeave = () => {
    try { beeSource.current?.stop(0); } catch (_) {}
    beeSource.current?.disconnect();
    beeSource.current = null;
  };
  const toggleBeeSound = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !beeSound;
    setBeeSound(next);
    localStorage.setItem('bee_sound_enabled', String(next));
    if (!next) handleBeeLeave();
  };
  useEffect(() => {
    return () => {
      try { beeSource.current?.stop(0); } catch (_) {}
      beeSource.current?.disconnect();
      closeAudioContextQuietly(beeAudioCtx.current);
    };
  }, []);

  useEffect(() => {
    invoke<string>('get_app_config_value', { key: LLAMA_CPP_LOAD_PREFERENCE_KEY })
      .then(value => setLlamaCppLoadPreference(normalizeLlamaCppLoadPreference(value)))
      .catch(() => setLlamaCppLoadPreference('auto'));
  }, []);

  const handleLlamaCppLoadPreferenceChange = (next: LlamaCppLoadPreference) => {
    setLlamaCppLoadPreference(next);
    invoke('set_app_config_value', { key: LLAMA_CPP_LOAD_PREFERENCE_KEY, value: next })
      .catch(err => {
        console.error('Failed to save llama.cpp load preference', err);
      });
  };

  const onlinePopoverRef = useRef<HTMLDivElement>(null);
  const openRouterPanelRef = useRef<HTMLDivElement>(null);
  const peerPopoverRef = useRef<HTMLDivElement>(null);

  // ── Video quality settings per model ──
  const [videoDisplayMap, setVideoDisplayMap] = useState<Record<string, VideoDisplayState>>({});
  const [videoQualityOpenId, setVideoQualityOpenId] = useState<string | null>(null);
  const [videoQualityAnchor, setVideoQualityAnchor] = useState<DOMRect | null>(null);

  // Derived model groups
  const localModels = models.filter(m =>
    m.source_class === 'local_llm' ||
    m.source_class === 'local_image' ||
    m.source_class === 'local_video'
  );
  const selectableLocalModels = filterSelectableModels(localModels, { purpose: 'all' });
  const chatCapableLocalModels = localModelsForCategory(selectableLocalModels, 'chat')
    .filter(model => modelMatchesUseCase(model, 'chat'));
  const chatLocalModels = chatCapableLocalModels.filter(
    m => !(spokespersonModelId === m.id && isCppVoiceRuntimeModel(m))
  );
  const hiddenNonChatLocalCount = selectableLocalModels.length - chatCapableLocalModels.length;
  const voiceReservedLocalCount = chatCapableLocalModels.length - chatLocalModels.length;
  // OpenRouter must be defined first so onlineModels can exclude them.
  const openRouterModels = models.filter(m => m.provider_type === 'openrouter' || m.endpoint_url?.includes('openrouter.ai'));
  const openRouterIdSet = new Set(openRouterModels.map(m => m.id));
  // AI Web = direct API models only (Anthropic, OpenAI, DeepSeek, Google, etc.) — never OpenRouter.
  const onlineModels = models.filter(m => m.source_class === 'online_api' && !openRouterIdSet.has(m.id));
  const peerModels = models.filter(m => ['bridge', 'p2p_friend_share'].includes(m.source_class));
  const filteredLocalModels = localPurposeFilter === 'all'
    ? chatLocalModels
    : chatLocalModels.filter(model => modelMatchesUseCase(model, localPurposeFilter));
  const filteredOnlineModels = onlinePurposeFilter === 'all'
    ? onlineModels
    : onlineModels.filter(model => modelMatchesUseCase(model, onlinePurposeFilter));
  const filteredOpenRouterModels = openRouterPurposeFilter === 'all'
    ? openRouterModels
    : openRouterModels.filter(model => modelMatchesUseCase(model, openRouterPurposeFilter));
  const filteredPeerModels = peerPurposeFilter === 'all'
    ? peerModels
    : peerModels.filter(model => modelMatchesUseCase(model, peerPurposeFilter));

  const handleChatOnlineSort = (col: ChatOnlineSortCol) => {
    if (col === chatOnlineSortCol) {
      setChatOnlineSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setChatOnlineSortCol(col);
      setChatOnlineSortDir('asc');
    }
  };
  const handleOrSort = (col: OrSortCol) => {
    if (col === orSortCol) {
      setOrSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setOrSortCol(col);
      setOrSortDir('asc');
    }
  };
  const handleLocalSort = (col: ChatBasicSortCol) => {
    if (col === localSortCol) {
      setLocalSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setLocalSortCol(col);
      setLocalSortDir('asc');
    }
  };
  const handlePeerSort = (col: ChatBasicSortCol) => {
    if (col === peerSortCol) {
      setPeerSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setPeerSortCol(col);
      setPeerSortDir('asc');
    }
  };

  /** Compute routing-mode badges for a model based on its measured properties. */
  const getRoutingBadges = (m: ModelRecord): Array<{ icon: string; label: string; tip: string }> => {
    const badges: Array<{ icon: string; label: string; tip: string }> = [];
    const cost = m.input_cost_per_mtok;
    const tier = m.cost_tier;
    const lat  = m.last_latency_ms;
    // Fast — has a real latency reading and it's snappy
    if (lat != null && lat < 900) badges.push({ icon: '⚡', label: 'Fast', tip: `${lat}ms measured latency` });
    // Cheap — free/cheap tier or sub-$1/MTok
    if (tier === 'free' || tier === 'cheap' || (cost != null && cost < 1)) badges.push({ icon: '💰', label: 'Cheap', tip: cost != null ? `$${cost}/1M tok` : tier });
    // Balanced — mid tier or $1–$9/MTok
    if (tier === 'mid' || (cost != null && cost >= 1 && cost < 10 && tier !== 'free' && tier !== 'cheap')) badges.push({ icon: '⚖', label: 'Balanced', tip: cost != null ? `$${cost}/1M tok` : 'Mid-range cost' });
    // Quality — premium tier or $10+/MTok
    if (tier === 'premium' || (cost != null && cost >= 10)) badges.push({ icon: '★', label: 'Quality', tip: cost != null ? `$${cost}/1M tok` : 'Premium model' });
    return badges;
  };

  const TEST_SORT_ORDER: Record<string, number> = { ok: 0, fail: 1, testing: 2 };
  const CHAT_COST_ORDER: Record<string, number> = { free: 0, cheap: 1, mid: 2, premium: 3 };
  const compareBasicModelSort = (
    a: ModelRecord,
    b: ModelRecord,
    col: ChatBasicSortCol,
    isActive: (model: ModelRecord) => boolean,
  ) => {
    if (col === 'name') return a.display_name.localeCompare(b.display_name);
    if (col === 'route') return getModelRouteInfo(a).label.localeCompare(getModelRouteInfo(b).label);
    if (col === 'context') return (a.max_context_tokens ?? 0) - (b.max_context_tokens ?? 0);
    if (col === 'cost') return (a.input_cost_per_mtok ?? CHAT_COST_ORDER[a.cost_tier] ?? 99) - (b.input_cost_per_mtok ?? CHAT_COST_ORDER[b.cost_tier] ?? 99);
    if (col === 'latency') return (a.last_latency_ms ?? 99999) - (b.last_latency_ms ?? 99999);
    if (col === 'bestFor') return getModelBestForSortValue(a).localeCompare(getModelBestForSortValue(b));
    return (isActive(b) ? 1 : 0) - (isActive(a) ? 1 : 0);
  };
  const sortedLocalModels = [...filteredLocalModels].sort((a, b) => {
    const cmp = compareBasicModelSort(a, b, localSortCol, model => selectedLocalIds.has(model.id));
    return localSortDir === 'asc' ? cmp : -cmp;
  });
  const sortedPeerModels = [...filteredPeerModels].sort((a, b) => {
    const cmp = compareBasicModelSort(a, b, peerSortCol, model => selectedPeerId === model.id);
    return peerSortDir === 'asc' ? cmp : -cmp;
  });
  const sortedOnlineModels = [...filteredOnlineModels].sort((a, b) => {
    let cmp = 0;
    if (chatOnlineSortCol === 'name')    cmp = a.display_name.localeCompare(b.display_name);
    else if (chatOnlineSortCol === 'route') cmp = getModelRouteInfo(a).label.localeCompare(getModelRouteInfo(b).label);
    else if (chatOnlineSortCol === 'context') cmp = (a.max_context_tokens ?? 0) - (b.max_context_tokens ?? 0);
    else if (chatOnlineSortCol === 'cost')    cmp = (a.input_cost_per_mtok ?? CHAT_COST_ORDER[a.cost_tier] ?? 99) - (b.input_cost_per_mtok ?? CHAT_COST_ORDER[b.cost_tier] ?? 99);
    else if (chatOnlineSortCol === 'latency') cmp = (a.last_latency_ms ?? 99999) - (b.last_latency_ms ?? 99999);
    else if (chatOnlineSortCol === 'bestFor') cmp = getModelBestForSortValue(a).localeCompare(getModelBestForSortValue(b));
    else if (chatOnlineSortCol === 'test')    cmp = (TEST_SORT_ORDER[modelTestStatus[a.id] ?? ''] ?? 3) - (TEST_SORT_ORDER[modelTestStatus[b.id] ?? ''] ?? 3);
    else if (chatOnlineSortCol === 'active')  cmp = (selectedOnlineIds.has(b.id) ? 1 : 0) - (selectedOnlineIds.has(a.id) ? 1 : 0);
    return chatOnlineSortDir === 'asc' ? cmp : -cmp;
  });
  const visibleOnlineModels = sortedOnlineModels; // all API models in one list
  const totalOnlineCount = onlineModels.length;

  const sortedOpenRouterModels = [...filteredOpenRouterModels].sort((a, b) => {
    let cmp = 0;
    if (orSortCol === 'name')    cmp = a.display_name.localeCompare(b.display_name);
    else if (orSortCol === 'route') cmp = getModelRouteInfo(a).label.localeCompare(getModelRouteInfo(b).label);
    else if (orSortCol === 'context') cmp = (a.max_context_tokens ?? 0) - (b.max_context_tokens ?? 0);
    else if (orSortCol === 'cost')    cmp = (a.input_cost_per_mtok ?? CHAT_COST_ORDER[a.cost_tier] ?? 99) - (b.input_cost_per_mtok ?? CHAT_COST_ORDER[b.cost_tier] ?? 99);
    else if (orSortCol === 'latency') cmp = (a.last_latency_ms ?? 99999) - (b.last_latency_ms ?? 99999);
    else if (orSortCol === 'bestFor') cmp = getModelBestForSortValue(a).localeCompare(getModelBestForSortValue(b));
    else if (orSortCol === 'active')  cmp = (selectedOnlineIds.has(b.id) ? 1 : 0) - (selectedOnlineIds.has(a.id) ? 1 : 0);
    return orSortDir === 'asc' ? cmp : -cmp;
  });

  const chatOnlineTableSortColumn: ModelListColumnKey = chatOnlineSortCol === 'name' ? 'model' : chatOnlineSortCol;
  const openRouterTableSortColumn: ModelListColumnKey = orSortCol === 'name' ? 'model' : orSortCol;
  const localTableSortColumn: ModelListColumnKey = localSortCol === 'name' ? 'model' : localSortCol;
  const peerTableSortColumn: ModelListColumnKey = peerSortCol === 'name' ? 'model' : peerSortCol;
  const handleChatModelListSort = (column: ModelListColumnKey) => {
    const next = column === 'model' ? 'name' : column;
    if (['name', 'route', 'context', 'cost', 'latency', 'bestFor', 'test', 'active'].includes(next)) {
      handleChatOnlineSort(next as ChatOnlineSortCol);
    }
  };
  const handleOpenRouterModelListSort = (column: ModelListColumnKey) => {
    const next = column === 'model' ? 'name' : column;
    if (['name', 'route', 'context', 'cost', 'latency', 'bestFor', 'active'].includes(next)) {
      handleOrSort(next as OrSortCol);
    }
  };
  const handleLocalModelListSort = (column: ModelListColumnKey) => {
    const next = column === 'model' ? 'name' : column;
    if (['name', 'route', 'context', 'cost', 'latency', 'bestFor', 'active'].includes(next)) {
      handleLocalSort(next as ChatBasicSortCol);
    }
  };
  const handlePeerModelListSort = (column: ModelListColumnKey) => {
    const next = column === 'model' ? 'name' : column;
    if (['name', 'route', 'context', 'cost', 'latency', 'bestFor', 'active'].includes(next)) {
      handlePeerSort(next as ChatBasicSortCol);
    }
  };
  const renderModelPurposeFilter = (
    value: ModelUseCase,
    onChange: (next: ModelUseCase) => void,
  ) => (
    <div className="chat-model-purpose-filter-row">
      <select
        className="chat-model-purpose-filter"
        value={value}
        onChange={event => onChange(event.target.value as ModelUseCase)}
        title="Filter models by what you want to do"
      >
        {MODEL_USE_CASE_OPTIONS.map(option => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </div>
  );
  const getModelListBadges = (model: ModelRecord) => getRoutingBadges(model).map((badge) => ({
    key: badge.label,
    icon: badge.icon,
    title: badge.tip,
  }));

  const getLlamaCppLaunchProfile = (model: ModelRecord): LlamaCppLaunchProfileEvent | null => {
    if (model.provider_type !== 'llama_cpp' && !isBitNet(model.model_name)) return null;
    for (const key of modelIdentityKeys(model)) {
      const profile = llamaCppLaunchProfiles[key];
      if (profile) return profile;
    }
    return null;
  };

  // `activeModelIds` is the deduped union of selected local, online API, and peer models.
  const activeModelIds: string[] = (() => {
    const ids: string[] = [];
    ids.push(...selectedLocalIds);
    ids.push(...selectedOnlineIds);
    if (selectedPeerId) ids.push(selectedPeerId);
    return [...new Set(ids)];
  })();

  const activeModels = models.filter(m => activeModelIds.includes(m.id));

  const findTalkToChatModel = useCallback((talkToId: string | null | undefined): ModelRecord | undefined => {
    const id = talkToId?.trim();
    if (!id || id === 'dugbee_local') return undefined;
    // TALK TO shorthands are executable Chat targets, not registry visibility rows.
    // Keep this resolver on the shared chat-purpose contract so disabled/offline/
    // deprecated/reserved entries cannot be resurrected by voice routing.
    const chatSelectableModels = filterSelectableModels(models, { purpose: 'chat' });

    const providerMap: Record<string, string> = {
      'anthropic_api':  'anthropic',
      'openai_api':     'openai',
      'google_api':     'google',
      'deepseek_api':   'deepseek',
      'groq_api':       'groq',
      'mistral_api':    'mistral',
      'xai_api':        'xai',
      'openrouter_api': 'openrouter',
    };

    if (providerMap[id]) {
      return chatSelectableModels.find(m => m.provider_type === providerMap[id]);
    }

    if (id === 'bitnet') {
      return chatSelectableModels.find(m => m.provider_type === 'llama_cpp');
    }

    if (isOllamaTalkToId(id)) {
      const decodedName = decodeOllamaTalkToId(id);
      if (!decodedName) return undefined;
      const legacyEncodedName = id.startsWith('ollama_') ? id.slice('ollama_'.length) : '';
      return chatSelectableModels.find(m => {
        const isOllama = m.provider_type === 'ollama' || m.source_class === 'local_llm';
        if (!isOllama) return false;
        return (
          m.model_name === decodedName ||
          (legacyEncodedName.length > 0 && m.model_name.replace(/:/g, '_') === legacyEncodedName)
        );
      });
    }

    return chatSelectableModels.find(m => m.id === id);
  }, [models]);

  const activateTalkToModelInChat = useCallback((found: ModelRecord) => {
    const isLocal = found.source_class?.startsWith('local_') ?? false;
    const prevSpoke = spokespersonModelIdRef.current;

    if (prevSpoke && prevSpoke !== found.id) {
      setSelectedLocalIds(prev => { const n = new Set(prev); n.delete(prevSpoke); return n; });
      setSelectedOnlineIds(prev => { const n = new Set(prev); n.delete(prevSpoke); return n; });
    }

    if (isLocal) {
      if (isCppVoiceRuntimeModel(found)) {
        setSelectedLocalIds(prev => {
          const n = new Set(prev);
          n.delete(found.id);
          return n;
        });
      } else {
        // Local engines are single-lane in practice; selecting a TALK TO local
        // model should replace stale local Chat selections that would steal voice turns.
        setSelectedLocalIds(new Set([found.id]));
      }
    } else {
      setSelectedOnlineIds(prev => new Set([...prev, found.id]));
    }
    setSpokespersonModelId(found.id);
  }, []);

  // ── Named Swarm Presets ──
  interface SwarmPresetSummary { id: string; name: string; member_count: number; created_at: string; updated_at: string; }
  const [savedSwarms, setSavedSwarms] = useState<SwarmPresetSummary[]>([]);
  const [activeSwarmId, setActiveSwarmId] = useState<string | null>(() => localStorage.getItem('chat_active_swarm_id'));
  const [activeSwarmName, setActiveSwarmName] = useState<string | null>(() => localStorage.getItem('chat_active_swarm_name'));
  const [loadedSwarmSnapshot, setLoadedSwarmSnapshot] = useState<{modelId: string; instanceCount: number}[]>(() => {
    try { return JSON.parse(localStorage.getItem('chat_swarm_snapshot') ?? '[]'); } catch { return []; }
  });
  const [swarmDropdownOpen, setSwarmDropdownOpen] = useState(false);
  const [swarmCreateOpen, setSwarmCreateOpen] = useState(false);
  const [swarmNameInput, setSwarmNameInput] = useState('');
  const [swarmSaveError, setSwarmSaveError] = useState<string | null>(null);
  const swarmDropdownRef = useRef<HTMLDivElement>(null);
  const swarmPopoverRef = useRef<HTMLDivElement>(null);

  // Persist active swarm identity across refreshes
  useEffect(() => {
    if (activeSwarmId) localStorage.setItem('chat_active_swarm_id', activeSwarmId);
    else localStorage.removeItem('chat_active_swarm_id');
  }, [activeSwarmId]);
  useEffect(() => {
    if (activeSwarmName) localStorage.setItem('chat_active_swarm_name', activeSwarmName);
    else localStorage.removeItem('chat_active_swarm_name');
  }, [activeSwarmName]);
  useEffect(() => {
    localStorage.setItem('chat_swarm_snapshot', JSON.stringify(loadedSwarmSnapshot));
  }, [loadedSwarmSnapshot]);

  const fetchSwarms = useCallback(() => {
    invoke<SwarmPresetSummary[]>('list_swarm_presets').then(setSavedSwarms).catch(console.error);
  }, []);

  useEffect(() => { fetchSwarms(); }, [fetchSwarms]);

  useEffect(() => {
    const unsub = listen('swarms:updated', () => fetchSwarms());
    return () => { unsub.then(f => f()); };
  }, [fetchSwarms]);

  // Per-feature instance counts for API models — persisted via model_instance_counts table
  const [instanceCounts, setInstanceCounts] = useState<Record<string, number>>({});

  // swarmModified — true when loaded swarm differs from current pill lineup
  const swarmModified = activeSwarmId !== null && (() => {
    const current = activeModels.map(m => ({ modelId: m.id, instanceCount: instanceCounts[m.id] ?? 1 }));
    if (current.length !== loadedSwarmSnapshot.length) return true;
    return current.some(c => {
      const snap = loadedSwarmSnapshot.find(s => s.modelId === c.modelId);
      return !snap || snap.instanceCount !== c.instanceCount;
    });
  })();

  const loadSwarm = async (presetId: string) => {
    try {
      const detail = await invoke<{
        id: string; name: string;
        members: { model_id: string; instance_count: number; missing: boolean }[];
      }>('get_swarm_preset', { id: presetId });
      // Replace active model selection with preset members
      const validMembers = detail.members.filter(m => !m.missing);
      const newLocalIds = new Set(validMembers.filter(m => models.find(mo => mo.id === m.model_id)?.source_class?.startsWith('local_')).map(m => m.model_id));
      const newOnlineIds = new Set(validMembers.filter(m => !models.find(mo => mo.id === m.model_id)?.source_class?.startsWith('local_')).map(m => m.model_id));
      setSelectedLocalIds(newLocalIds);
      setSelectedOnlineIds(newOnlineIds);
      setSelectedPeerId(null);
      const newCounts: Record<string, number> = {};
      detail.members.filter(m => !m.missing).forEach(m => { newCounts[m.model_id] = m.instance_count; });
      setInstanceCounts(prev => ({ ...prev, ...newCounts }));
      setActiveSwarmId(presetId);
      setActiveSwarmName(detail.name);
      setLoadedSwarmSnapshot(detail.members.filter(m => !m.missing).map(m => ({ modelId: m.model_id, instanceCount: m.instance_count })));
      setSwarmDropdownOpen(false);
    } catch (e) { console.error('loadSwarm failed', e); }
  };

  const saveNewSwarm = async () => {
    setSwarmSaveError(null);
    const name = swarmNameInput.trim();
    if (!name) { setSwarmSaveError('Name is required'); return; }
    const members = activeModels.map((m, i) => ({ model_id: m.id, instance_count: instanceCounts[m.id] ?? 1, sort_order: i }));
    try {
      const saved = await invoke<SwarmPresetSummary>('save_swarm_preset', { name, members });
      setActiveSwarmId(saved.id);
      setActiveSwarmName(saved.name);
      setLoadedSwarmSnapshot(members.map(m => ({ modelId: m.model_id, instanceCount: m.instance_count })));
      setSwarmCreateOpen(false);
      setSwarmNameInput('');
      fetchSwarms();
    } catch (e: any) { setSwarmSaveError(String(e)); }
  };

  const updateCurrentSwarm = async () => {
    if (!activeSwarmId) return;
    const members = activeModels.map((m, i) => ({ model_id: m.id, instance_count: instanceCounts[m.id] ?? 1, sort_order: i }));
    try {
      await invoke('update_swarm_preset', { id: activeSwarmId, members });
      setLoadedSwarmSnapshot(members.map(m => ({ modelId: m.model_id, instanceCount: m.instance_count })));
      fetchSwarms();
    } catch (e) { console.error('updateCurrentSwarm failed', e); }
  };

  const deleteChatSwarm = async (presetId: string) => {
    await invoke('delete_swarm_preset', { id: presetId }).catch(console.error);
    if (activeSwarmId === presetId) { setActiveSwarmId(null); setActiveSwarmName(null); setLoadedSwarmSnapshot([]); }
    fetchSwarms();
  };

  const [referencedChatIds, setReferencedChatIds] = useState<string[]>([]);
  const [localContextTurns, setLocalContextTurns] = useState<number>(() => {
    const stored = localStorage.getItem('local_context_turns');
    return stored ? parseInt(stored, 10) : 20;
  });
  const [useAllHistory, setUseAllHistory] = useState<boolean>(() =>
    localStorage.getItem('local_use_all_history') === 'true'
  );
  const [localTokenEstimate, setLocalTokenEstimate] = useState<{
    estimated: number; ctx_size: number; percent: number; turns: number;
  } | null>(null);
  const [showPriorChatsMenu, setShowPriorChatsMenu] = useState(false);
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  const [priorChatsPreview, setPriorChatsPreview] = useState<{ conversation_id: string; first_prompt: string }[]>([]);

  // Tracks full conversation for history injection into new prompts
  const conversationHistoryRef = useRef<ConversationEntry[]>([]);

  // Mirror of `turns` state accessible inside stale closures (stream listeners).
  const turnsRef = useRef<Turn[]>([]);

  // App data directory for auto-transcript writes — resolved once on mount.
  const [transcriptDir, setTranscriptDir] = useState<string | null>(null);

  // Non-null when the history was trimmed to fit a model's context window.
  const [contextTrimInfo, setContextTrimInfo] = useState<{ sent: number; avail: number } | null>(null);

  /**
   * Accumulates streaming token text per model without triggering React re-renders.
   * Each `stream:chunk` Tauri event appends to the matching entry here; the final
   * value is read back when building debate prompts, export markdown, and the combined
   * assistant history entry. Key format: `"${sessionId}:${modelId}"`.
   *
   * This is a ref (not state) because token delivery is too frequent for React's
   * reconciler — ResponsePanel manages its own display state via its own Tauri listeners.
   */
  const turnResponsesRef = useRef<Map<string, string>>(new Map());

  // Chain mode — models run sequentially, each seeing prior responses
  const [chainMode, setChainMode] = useState(false);
  const [chainRoles, setChainRoles] = useState<Record<string, ChainRole>>({});

  const toggleChainRole = (modelId: string) => {
    setChainRoles(prev => {
      const current = prev[modelId] ?? 'respond';
      const idx = CHAIN_ROLES.indexOf(current);
      const next = CHAIN_ROLES[(idx + 1) % CHAIN_ROLES.length];
      return { ...prev, [modelId]: next };
    });
  };

  // Keeps a current-models ref so swarm:activated listener isn't stale-closed
  const modelsRef = useRef<ModelRecord[]>(models);
  useEffect(() => { modelsRef.current = models; }, [models]);

  useEffect(() => {
    const unlisten = listen<{ model_id?: string; latency_ms?: number }>('metrics:end', (event) => {
      const rawModelId = event.payload?.model_id;
      const latency = event.payload?.latency_ms;
      if (!rawModelId || typeof latency !== 'number' || !Number.isFinite(latency) || latency <= 0) return;
      const modelId = rawModelId.split('#')[0];
      const roundedLatency = Math.round(latency);
      setModels(prev => {
        let changed = false;
        const next = prev.map(model => {
          if (model.id !== modelId || model.last_latency_ms === roundedLatency) return model;
          changed = true;
          return { ...model, last_latency_ms: roundedLatency };
        });
        if (changed) modelsRef.current = next;
        return changed ? next : prev;
      });
    });
    return () => { unlisten.then(fn => fn()); };
  }, []);

  // IDs auto-selected by the active swarm — used to show ⚡ Swarm badge in model rows
  const [swarmActiveModelIds, setSwarmActiveModelIds] = useState<Set<string>>(new Set());
  // Ref mirror used inside event closures to avoid stale state during deselection
  const swarmModelIdsRef = useRef<{ local: Set<string>; online: Set<string> }>(
    { local: new Set(), online: new Set() }
  );
  // Tracks model IDs activated by the Easy Swarm button. While set, the DB-load
  // useEffect forces those models to 1 panel instead of re-loading saved counts.
  // Cleared when the swarm stops so manual adjustments persist again afterward.
  const easySwarmModelIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    interface SwarmConfig {
      gpu_lanes: string[];
      ram_lanes: string[];
      llama_cpp_lane_model_ids?: string[];
      api_lane_model_ids: string[];
    }
    // Pending Ollama GPU tags from the last swarm:activated — re-matched after download
    const pendingGpuTagsRef = { current: new Set<string>() };

    const resolveOllaGpuTags = (tags: Set<string>, current: ModelRecord[]) => {
      const localIds = new Set<string>();
      const seenNames = new Set<string>();
      for (const m of current) {
        if (m.source_class === 'local_llm' && tags.has(m.model_name) && !seenNames.has(m.model_name)) {
          seenNames.add(m.model_name);
          localIds.add(m.id);
        }
      }
      return localIds;
    };

    const activatedP = listen<SwarmConfig>('swarm:activated', async (e) => {
      const conf = e.payload;
      // Fetch fresh model list — build_swarm_config may have just registered new Ollama
      // models via INSERT OR IGNORE; modelsRef.current would be stale without this.
      try {
        const freshModels = await invoke<ModelRecord[]>('list_models');
        const enabled = filterSelectableModels(freshModels);
        modelsRef.current = enabled;
        setModels(enabled);
      } catch { /* fall back to current list */ }
      const current = modelsRef.current;
      const ollaTags = new Set([...conf.gpu_lanes, ...conf.ram_lanes]);
      pendingGpuTagsRef.current = ollaTags;
      const localIds = resolveOllaGpuTags(ollaTags, current);
      for (const id of conf.llama_cpp_lane_model_ids ?? []) localIds.add(id);
      const onlineIds = new Set<string>(conf.api_lane_model_ids ?? []);
      swarmModelIdsRef.current = { local: localIds, online: onlineIds };
      const allSwarmIds = new Set([...localIds, ...onlineIds]);
      // Lock Easy Swarm models to 1 panel each — stored before state updates so
      // the DB-load useEffect reads the ref and skips re-loading saved counts.
      easySwarmModelIdsRef.current = new Set(allSwarmIds);
      setSwarmActiveModelIds(allSwarmIds);
      setSelectedLocalIds(prev => new Set([...prev, ...localIds]));
      setSelectedOnlineIds(prev => new Set([...prev, ...onlineIds]));
      // Force in-state counts to 1 immediately (DB-load effect will also honour the ref)
      const swarmResetCounts: Record<string, number> = {};
      for (const id of allSwarmIds) swarmResetCounts[id] = 1;
      setInstanceCounts(prev => ({ ...prev, ...swarmResetCounts }));
      // Easy Swarm is independent of any named swarm preset — clear the active
      // swarm identity so the "Update 'X'" button does not appear.
      setActiveSwarmId(null);
      setActiveSwarmName(null);
      setLoadedSwarmSnapshot([]);
    });

    // After Ollama downloads complete, models are now in the DB — re-match GPU tags
    const downloadsCompleteP = listen('swarm:downloads_complete', async () => {
      if (pendingGpuTagsRef.current.size === 0) return;
      try {
        const freshModels = await invoke<ModelRecord[]>('list_models');
        const enabled = filterSelectableModels(freshModels);
        modelsRef.current = enabled;
        setModels(enabled);
        const newIds = resolveOllaGpuTags(pendingGpuTagsRef.current, enabled);
        if (newIds.size > 0) {
          swarmModelIdsRef.current.local = new Set([...swarmModelIdsRef.current.local, ...newIds]);
          setSwarmActiveModelIds(prev => new Set([...prev, ...newIds]));
          setSelectedLocalIds(prev => new Set([...prev, ...newIds]));
        }
      } catch { /* ignore */ }
    });

    const stoppedP = listen('swarm:stopped', () => {
      pendingGpuTagsRef.current = new Set();
      easySwarmModelIdsRef.current = new Set();
      const { local, online } = swarmModelIdsRef.current;
      setSelectedLocalIds(prev => { const n = new Set(prev); local.forEach(id => n.delete(id)); return n; });
      setSelectedOnlineIds(prev => { const n = new Set(prev); online.forEach(id => n.delete(id)); return n; });
      swarmModelIdsRef.current = { local: new Set(), online: new Set() };
      setSwarmActiveModelIds(new Set());
    });

    // Circuit breaker: engine detected a deprecated/gone model, swapped it for a replacement.
    // Remove the dead model from selection immediately and add the replacement.
    const replacedP = listen<{ old_model_id: string; new_model_id: string; new_display_name: string; reason: string }>(
      'swarm:model_replaced',
      (e) => {
        const { old_model_id, new_model_id } = e.payload;
        setSelectedLocalIds(prev => { const n = new Set(prev); n.delete(old_model_id); return n; });
        setSelectedOnlineIds(prev => {
          const n = new Set(prev);
          n.delete(old_model_id);
          if (new_model_id) n.add(new_model_id);
          return n;
        });
        // Refresh the model list so the offline model disappears from all pickers.
        invoke<ModelRecord[]>('list_models').then(models => {
          const enabled = filterSelectableModels(models);
          modelsRef.current = enabled;
          setModels(enabled);
        }).catch(() => {});
      }
    );

    // llama.cpp context approaching limit (≥80% used) — amber persistent warning.
    const cppWarnP = listen<{ model_id: string; model_name: string; tokens_used: number; tokens_max: number; pct_used: number }>(
      'llama_cpp:context_warning',
      (e) => {
        const { model_id, model_name, pct_used } = e.payload;
        setCppContextAlerts(prev => {
          // Deduplicate: update existing alert for this model rather than stacking duplicates
          const existing = prev.find(a => a.model_id === model_id);
          if (existing && existing.level === 'exceeded') return prev; // already at highest severity
          const filtered = prev.filter(a => a.model_id !== model_id);
          return [...filtered, { model_id, model_name, level: 'warning', pct_used }];
        });
      }
    );

    // llama.cpp context exceeded (400 from server) — red persistent error.
    const cppExceedP = listen<{ model_id: string; model_name: string }>(
      'llama_cpp:context_exceeded',
      (e) => {
        const { model_id, model_name } = e.payload;
        setCppContextAlerts(prev => {
          const filtered = prev.filter(a => a.model_id !== model_id);
          return [...filtered, { model_id, model_name, level: 'exceeded' }];
        });
      }
    );

    const launchProfileP = listen<LlamaCppLaunchProfileEvent>(
      'bitnet:launch_profile',
      (e) => {
        const profile = e.payload;
        const keys = llamaCppProfileKeys(profile);
        if (keys.length === 0) return;
        setLlamaCppLaunchProfiles(prev => {
          const next = { ...prev };
          for (const key of keys) next[key] = profile;
          return next;
        });
      }
    );

    return () => {
      activatedP.then(fn => fn());
      downloadsCompleteP.then(fn => fn());
      stoppedP.then(fn => fn());
      replacedP.then(fn => fn());
      cppWarnP.then(fn => fn());
      cppExceedP.then(fn => fn());
      launchProfileP.then(fn => fn());
    };
  }, []);

  // Auto-continue: when true, models keep talking to each other after each turn
  const [autoContinue, setAutoContinue] = useState(false);
  const autoContinueRef = useRef(false);
  const toggleAutoContinue = () => {
    const next = !autoContinueRef.current;
    autoContinueRef.current = next;
    setAutoContinue(next);
  };

  // Attachments to include in the next prompt
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [attachWarn, setAttachWarn] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Tool Loop Detector warning (Task 6.5) ──────────────────────────────────
  const [loopDetectorWarning, setLoopDetectorWarning] = useState<string | null>(null);

  useEffect(() => {
    const unlisten = listen<{ session_id: string; loop_detected: boolean; message: string; tool_name?: string; repeat_count?: number }>(
      'loop_detector:loop_detected',
      (event) => {
        if (event.payload.loop_detected) {
          setLoopDetectorWarning(event.payload.message);
        }
      }
    );
    return () => { unlisten.then(fn => fn()); };
  }, []);

  // ── Chat Pipeline (Feature 1 — Chat Features Roadmap) ─────────────────────
  interface PipelineSessionRef {
    id: string; title: string | null; source_chat_id: string | null;
    step1_transcript: string; status: string;
    locked_at: string | null; sent_at: string | null; created_at: string;
  }
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [pipelineSession, setPipelineSession] = useState<PipelineSessionRef | null>(null);
  const [showPipelinePanel, setShowPipelinePanel] = useState(false);

  /** Build the full chat transcript from current live turns for seeding step 1. */
  function buildChatTranscript(): string {
    return turns.map(t => {
      const responses = [...turnResponsesRef.current.entries()]
        .filter(([k]) => k.startsWith(t.sessionId + ':'))
        .map(([, v]) => v.trim())
        .filter(Boolean)
        .join('\n\n');
      return `User: ${t.userMessage}${responses ? '\n\nAssistant: ' + responses : ''}`;
    }).join('\n\n---\n\n');
  }

  async function openPlanFromChat() {
    const transcript = buildChatTranscript();
    try {
      const session = await invoke<PipelineSessionRef>('create_pipeline_session', {
        sourceChatId: currentConversationId,
        transcript,
        title: turns[0]?.userMessage?.slice(0, 60) ?? null,
      });
      setPipelineSession(session);
      setShowPipelinePanel(true);
      setPlanModalOpen(false);
    } catch (e) { setError(String(e)); setPlanModalOpen(false); }
  }

  async function openPlanFromScratch() {
    try {
      const session = await invoke<PipelineSessionRef>('create_pipeline_session', {});
      setPipelineSession(session);
      setShowPipelinePanel(true);
      setPlanModalOpen(false);
    } catch (e) { setError(String(e)); setPlanModalOpen(false); }
  }

  // ── Task-Based UX (Phase 3) — intent/priority come from global WorkflowPrefsPanel ──

  // Callback ref: connects MutationObserver as soon as the thread div mounts/remounts.
  // This reliably handles conditional rendering (the div doesn't exist until models load).
  const threadObserverRef = useRef<MutationObserver | null>(null);
  const threadNodeRef = useRef<HTMLDivElement | null>(null);
  const setThreadRef = useCallback((node: HTMLDivElement | null) => {
    threadNodeRef.current = node;
    if (threadObserverRef.current) {
      threadObserverRef.current.disconnect();
      threadObserverRef.current = null;
    }
    if (node) {
      node.scrollTop = node.scrollHeight;
      const observer = new MutationObserver(() => {
        const dist = node.scrollHeight - node.scrollTop - node.clientHeight;
        if (dist < 200) node.scrollTop = node.scrollHeight;
      });
      observer.observe(node, { childList: true, subtree: true, characterData: true });
      threadObserverRef.current = observer;
    }
  }, []);

  // Also scroll to bottom when a new turn is appended (handles the turn bubble appearing)
  useEffect(() => {
    if (threadNodeRef.current) {
      threadNodeRef.current.scrollTop = threadNodeRef.current.scrollHeight;
    }
  }, [turns.length, historicalTurns.length]);

  const handleFilesAdded = async (files: File[]) => {
    if (files.length === 0) return;
    const MAX_DOC   = 20 * 1024 * 1024; // 20 MB for documents
    const MAX_IMAGE =  8 * 1024 * 1024; // 8 MB for images
    const rejected: string[] = [];
    const valid = files.filter(f => {
      if (f.type.startsWith('image/') && f.size > MAX_IMAGE) { rejected.push(f.name); return false; }
      if (!f.type.startsWith('image/') && !f.type.startsWith('audio/') && !f.type.startsWith('video/') && f.size > MAX_DOC) { rejected.push(f.name); return false; }
      return true;
    });
    if (rejected.length > 0) {
      setAttachWarn(`File too large (max 20 MB): ${rejected.join(', ')}`);
      setTimeout(() => setAttachWarn(null), 5000);
    }
    if (valid.length === 0) return;
    const processed = await Promise.all(valid.map(readFileAsAttachment));
    setAttachments(prev => [...prev, ...processed]);
  };

  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDragging(false);
  };
  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    await handleFilesAdded(Array.from(e.dataTransfer.files));
  };

  const handlePromptPaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length > 0) {
      e.preventDefault();
      await handleFilesAdded(files);
    }
    // If no files, normal text paste proceeds
  };

  const removeAttachment = (id: string) => setAttachments(prev => prev.filter(a => a.id !== id));

  // Close all popovers on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      const inBar          = barRef.current?.contains(t) ?? false;
      const inLocal        = localPopoverRef.current?.contains(t) ?? false;
      const inOnline       = onlinePopoverRef.current?.contains(t) ?? false;
      const inOpenRouter   = openRouterPanelRef.current?.contains(t) ?? false;
      const inPeer         = peerPopoverRef.current?.contains(t) ?? false;
      const inSwarm        = (swarmDropdownRef.current?.contains(t) ?? false) || (swarmPopoverRef.current?.contains(t) ?? false);
      if (!inBar && !inLocal && !inOnline && !inOpenRouter && !inPeer && !inSwarm) {
        setLocalPopoverOpen(false);
        setOnlinePopoverOpen(false);
        setOpenRouterPopoverOpen(false);
        setPeerPopoverOpen(false);
        setSwarmDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Keep turnsRef in sync so stream-done closures can read current turns.
  useEffect(() => { turnsRef.current = turns; }, [turns]);

  useEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent<BeeReadChatResponseDetail>).detail ?? {};
      const rawIndex = Number(detail.index ?? 1);
      const requestedIndex = Number.isFinite(rawIndex) ? Math.max(1, Math.floor(rawIndex)) : 1;
      const latestTurn = turnsRef.current.length > 0
        ? turnsRef.current[turnsRef.current.length - 1]
        : null;
      let slots = latestTurn
        ? latestTurn.models.map((model, idx) => {
          const effectiveSessionId = latestTurn.chainSessionIds?.[model.id] ?? latestTurn.sessionId;
          const text =
            turnResponsesRef.current.get(`${latestTurn.sessionId}:${model.id}`)?.trim() ||
            turnResponsesRef.current.get(`${effectiveSessionId}:${model.id}`)?.trim() ||
            '';
          return {
            position: idx + 1,
            modelId: model.id,
            baseModelId: model.id.split(':')[0],
            modelName: model.display_name,
            text,
          };
        })
        : [];
      let slot = slots[requestedIndex - 1];
      if (latestTurn && (!slot || !slot.text)) {
        try {
          const rows = await invoke<SessionResponseRecord[]>('get_session_responses', { sessionId: latestTurn.sessionId });
          const byModelId = new Map(rows.map(row => [row.model_id, row.content?.trim() ?? '']));
          slots = slots.map(item => item.text ? item : {
            ...item,
            text: byModelId.get(item.modelId) || byModelId.get(item.baseModelId) || '',
          });
          slot = slots[requestedIndex - 1];
        } catch {
          // Live ref readback is best-effort; the user still gets a clear not-ready response below.
        }
      }
      const responseText = slot?.text
        ? `Response ${slot.position} from ${slot.modelName}: ${slot.text}`
        : slots.length > 0
          ? `Response ${requestedIndex} is not ready yet. There ${slots.length === 1 ? 'is' : 'are'} ${slots.length} response ${slots.length === 1 ? 'card' : 'cards'} in the latest chat turn.`
          : 'I do not see a chat response to read yet.';
      const speechPolicy = applyCoeSpeechPolicy(responseText, {
        maxWords: slot?.text ? 220 : 45,
        fallbackSummary: slot?.text
          ? `Response ${slot.position} from ${slot.modelName} is ready in Chat.`
          : responseText,
      });
      window.dispatchEvent(new CustomEvent('bee:chat-response-ready', {
        detail: {
          text: responseText,
          speechText: speechPolicy.speechText,
          speechPolicy: {
            blocked: speechPolicy.blocked,
            blockedReasons: speechPolicy.blockedReasons,
            workChannelRequired: speechPolicy.workChannelRequired,
          },
          modelName: slot?.modelName ?? 'Chat',
          speak: true,
          beeSessionId: detail.beeSessionId,
          requestId: detail.requestId,
          inputText: detail.inputText ?? `read response ${requestedIndex}`,
          source: 'chat_response_readback',
          coe: null,
        },
      }));
    };
    window.addEventListener('bee:read-chat-response', handler);
    return () => window.removeEventListener('bee:read-chat-response', handler);
  }, []);

  // Resolve app data dir once for auto-transcript writes.
  useEffect(() => {
    import('@tauri-apps/api/path')
      .then(m => m.appDataDir())
      .then(dir => setTranscriptDir(dir.replace(/\\/g, '/')))
      .catch(() => {});
  }, []);

  useEffect(() => {
    invoke<any>('get_governance_state')
      .then(state => setGovValid(state.is_valid))
      .catch(() => setGovValid(false));
  }, []);

  useEffect(() => {
    if (isExecuting) document.title = 'More AI by Trier OS — Streaming…';
    else document.title = 'More AI by Trier OS';
  }, [isExecuting]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (localPopoverOpen || onlinePopoverOpen || openRouterPopoverOpen || peerPopoverOpen || swarmDropdownOpen || videoQualityOpenId || swarmCreateOpen) {
        setLocalPopoverOpen(false);
        setOnlinePopoverOpen(false);
        setOpenRouterPopoverOpen(false);
        setPeerPopoverOpen(false);
        setSwarmDropdownOpen(false);
        setVideoQualityOpenId(null);
        setSwarmCreateOpen(false);
        return;
      }
      if (isExecuting) handleCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isExecuting, activeSessionId, localPopoverOpen, onlinePopoverOpen, openRouterPopoverOpen, peerPopoverOpen, swarmDropdownOpen, videoQualityOpenId, swarmCreateOpen]);

  // ── DugBee voice → Chat pre-fill ─────────────────────────────────────────
  // When the user clicks "📋 Chat" on a voice exchange, BeeStrip dispatches
  // 'bee:prefill-chat' with { text, brainName }. We pre-fill the prompt box
  // and focus it so the user can immediately hit Send (or edit first).
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ text: string; brainName?: string }>).detail;
      if (detail?.text) {
        setPrompt(detail.text);
        setTimeout(() => promptInputRef.current?.focus(), 80);
      }
    };
    window.addEventListener('bee:prefill-chat', handler);
    return () => window.removeEventListener('bee:prefill-chat', handler);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const applyComparisonPlan = (plan: DugBeeModelComparisonPlan) => {
      setSelectedLocalIds(new Set(plan.selectedLocalModelIds));
      setSelectedOnlineIds(new Set(plan.selectedOnlineModelIds));
      setSelectedPeerId(null);
      setPrompt(plan.prompt);
      setDugBeeComparisonNotice(plan.summary);
      try {
        localStorage.setItem('chat_local_model_ids', JSON.stringify(plan.selectedLocalModelIds));
        localStorage.setItem('chat_online_model_ids', JSON.stringify(plan.selectedOnlineModelIds));
        localStorage.removeItem('chat_peer_model_id');
        sessionStorage.setItem(DUGBEE_MODEL_COMPARISON_PROMPT_KEY, plan.prompt);
        sessionStorage.setItem(DUGBEE_MODEL_COMPARISON_NOTICE_KEY, plan.summary);
      } catch {}
      setTimeout(() => promptInputRef.current?.focus(), 80);
    };

    try {
      const pending = sessionStorage.getItem(DUGBEE_MODEL_COMPARISON_SESSION_KEY);
      if (pending) {
        applyComparisonPlan(JSON.parse(pending) as DugBeeModelComparisonPlan);
        sessionStorage.removeItem(DUGBEE_MODEL_COMPARISON_SESSION_KEY);
      }
    } catch {}

    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ plan?: DugBeeModelComparisonPlan }>).detail;
      if (detail?.plan) applyComparisonPlan(detail.plan);
    };
    window.addEventListener(DUGBEE_MODEL_COMPARISON_EVENT, handler);
    return () => window.removeEventListener(DUGBEE_MODEL_COMPARISON_EVENT, handler);
  }, []);

  // ── DugBee Voice-to-Chat Bridge ───────────────────────────────────────────
  // When the user speaks to DugBee with a TALK TO model selected, BeeStrip
  // dispatches 'bee:send-to-chat' with the spoken text.  We auto-send it to
  // all selected Chat models — DugBee is the voice input, Chat is the response.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{
        text: string;
        talkToId?: string;
        source?: string;
        speakReplies?: boolean;
        beeSessionId?: string;
        requestId?: string;
        coe?: BeeChatTurnMeta['coe'];
      }>).detail;
      if (detail?.text?.trim()) {
        const promptText = stripDugBeeVoiceAddress(detail.text);
        const coeActive = (() => {
          try { return localStorage.getItem('coe_active') === 'true'; } catch { return false; }
        })();
        const currentTab = (() => {
          try { return localStorage.getItem('app_active_tab') ?? 'chat'; } catch { return 'chat'; }
        })();
        const fallbackCoe = coeActive ? {
          mode: 'ask',
          tab: currentTab,
          contextLabel: currentTab,
          brainId: detail.talkToId,
          brainLabel: (() => {
            try { return localStorage.getItem('bee_talk_to_label') ?? 'selected Talk To model'; } catch { return 'selected Talk To model'; }
          })(),
          sessionId: (() => {
            try { return localStorage.getItem('coe_session_id') ?? undefined; } catch { return undefined; }
          })(),
          inputSource: detail.source ?? 'dugbee-input',
        } : null;
        beeChatTurnMetaRef.current = {
          source: detail.source ?? 'dugbee-input',
          speakReplies: detail.speakReplies !== false,
          beeSessionId: detail.beeSessionId,
          requestId: detail.requestId,
          coe: detail.coe ?? fallbackCoe,
        };
        const talkToId = detail.talkToId ?? (() => {
          try { return localStorage.getItem('bee_talk_to_active'); } catch { return null; }
        })();
        const target = findTalkToChatModel(talkToId);
        voiceTargetModelIdsRef.current = target ? [target.id] : null;
        if (target) activateTalkToModelInChat(target);
        voiceSendPendingRef.current = true; // mark DugBee-originated chat turn; readback is opt-in via speakReplies
        handleSubmitWithPromptRef.current(promptText);
      }
    };
    window.addEventListener('bee:send-to-chat', handler);
    return () => window.removeEventListener('bee:send-to-chat', handler);
  }, [activateTalkToModelInChat, findTalkToChatModel]);

  // ── DugBee TALK TO → Chat model selection ─────────────────────────────────
  // When the user picks a model in the TALK TO dropdown, it gets added to
  // Chat's selected models automatically so voice input lands there.
  useEffect(() => {
    const PROVIDER_MAP: Record<string, string> = {
      'anthropic_api':  'anthropic',
      'openai_api':     'openai',
      'google_api':     'google',
      'deepseek_api':   'deepseek',
      'groq_api':       'groq',
      'mistral_api':    'mistral',
      'xai_api':        'xai',
      'openrouter_api': 'openrouter',
    };
    const handler = (e: Event) => {
      const { talkToId, group } = (e as CustomEvent<{ talkToId: string; group: string }>).detail;
      let found: ModelRecord | undefined;
      // The models state is already filtered during normal loads, but events can
      // race with provider refreshes. Re-apply the shared chat selector here so
      // direct UUIDs and provider aliases use the same runnable contract.
      const modelPool = modelsRef.current.length ? modelsRef.current : models;
      const chatSelectableModels = filterSelectableModels(modelPool, { purpose: 'chat' });

      if (PROVIDER_MAP[talkToId]) {
        // API shorthand — first enabled model of that provider type
        found = chatSelectableModels.find(m => m.provider_type === PROVIDER_MAP[talkToId]);
      } else if (group === 'catalog' || (!isOllamaTalkToId(talkToId) && talkToId !== 'bitnet')) {
        // Direct UUID (catalog model)
        found = chatSelectableModels.find(m => m.id === talkToId);
      } else if (talkToId === 'bitnet') {
        found = chatSelectableModels.find(m => m.provider_type === 'llama_cpp');
      } else if (isOllamaTalkToId(talkToId)) {
        const ollamaDecodedName = decodeOllamaTalkToId(talkToId);
        if (!ollamaDecodedName) return;
        const legacyEncodedName = talkToId.startsWith('ollama_') ? talkToId.slice('ollama_'.length) : '';
        found = chatSelectableModels.find(m =>
          (m.provider_type === 'ollama' || m.source_class === 'local_llm') &&
          (
            m.model_name === ollamaDecodedName ||
            (legacyEncodedName.length > 0 && m.model_name.replace(/:/g, '_') === legacyEncodedName)
          )
        );
      }

      if (found) {
        const isLocal = found.source_class?.startsWith('local_') ?? false;
        if (isLocal) {
          setLocalConflictMsg(null);
        }
        // Remove the previous spokesperson before adding the new one so
        // only one voice model is in Chat at a time.
        const prevSpoke = spokespersonModelIdRef.current;
        if (prevSpoke && prevSpoke !== found.id) {
          setSelectedLocalIds(prev => { const n = new Set(prev); n.delete(prevSpoke); return n; });
          setSelectedOnlineIds(prev => { const n = new Set(prev); n.delete(prevSpoke); return n; });
        }
        if (isLocal) {
          if (isCppVoiceRuntimeModel(found)) {
            setSelectedLocalIds(prev => {
              const next = new Set(prev);
              next.delete(found!.id);
              return next;
            });
          } else {
            setSelectedLocalIds(new Set([found.id]));
          }
        } else {
          setSelectedOnlineIds(prev => new Set([...prev, found!.id]));
        }
        setSpokespersonModelId(found.id);
      }
    };
    window.addEventListener('bee:add-to-chat', handler);
    return () => window.removeEventListener('bee:add-to-chat', handler);
  }, [models]); // re-register when models list changes so we always see current entries

  // Pre-warm Ollama models when the user adds them to the selection so the
  // model is loaded into VRAM/RAM while they type, not after they hit Send.
  const prevLocalIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const prev = prevLocalIdsRef.current;
    selectedLocalIds.forEach(id => {
      if (prev.has(id)) return;
      const model = models.find(m => m.id === id);
      if (!model) return;
      if (model.provider_type === 'ollama' || model.source_class === 'local_llm') {
        if (model.model_name) {
          invoke('prewarm_ollama_model', { modelName: model.model_name }).catch(() => {});
        }
      }
    });
    prevLocalIdsRef.current = new Set(selectedLocalIds);
  }, [selectedLocalIds, models]);

  // Persist model selections across tab switches and refreshes
  useEffect(() => { localStorage.setItem('chat_local_model_ids', JSON.stringify([...selectedLocalIds])); }, [selectedLocalIds]);
  useEffect(() => { localStorage.setItem('chat_online_model_ids', JSON.stringify([...selectedOnlineIds])); }, [selectedOnlineIds]);
  useEffect(() => {
    if (selectedPeerId) localStorage.setItem('chat_peer_model_id', selectedPeerId);
    else localStorage.removeItem('chat_peer_model_id');
  }, [selectedPeerId]);

  // Persist spokesperson selection across refreshes
  useEffect(() => {
    if (spokespersonModelId) {
      localStorage.setItem('chat_spokesperson_model_id', spokespersonModelId);
    } else {
      localStorage.removeItem('chat_spokesperson_model_id');
    }
  }, [spokespersonModelId]);

  useEffect(() => {
    if (!spokespersonModelId) return;
    const spoke = models.find(m => m.id === spokespersonModelId);
    if (!spoke || !isCppVoiceRuntimeModel(spoke)) return;
    setSelectedLocalIds(prev => {
      if (!prev.has(spokespersonModelId)) return prev;
      const next = new Set(prev);
      next.delete(spokespersonModelId);
      return next;
    });
  }, [models, spokespersonModelId]);

  // NOTE: Spokesperson/COE brain selection intentionally does NOT prewarm the
  // Ollama model into VRAM. Voice brain and Chat model compete for the same VRAM;
  // eagerly loading the voice brain causes slow Chat responses (VRAM contention).
  // The COE brain loads on-demand when the first voice query fires.

  const loadModels = useCallback(async () => {
    try {
      const result = await invoke<ModelRecord[]>('list_models');
      // Keep all enabled non-deprecated models so offline Ollama models stay visible.
      const selectable = result.filter(m => m.enabled && (m.availability_status ?? '') !== 'deprecated');
      setModels(selectable);
      // AI-1: warm the Rust-side profile cache after model list loads
      refreshProfileCache();
      // Restore persisted spokesperson into the active selection sets
      const persistedSpokeId = localStorage.getItem('chat_spokesperson_model_id');
      if (persistedSpokeId) {
        const found = selectable.find(m => m.id === persistedSpokeId);
        if (found) {
          const isLocal = found.source_class?.startsWith('local_') ?? false;
          if (isLocal) {
            if (!isCppVoiceRuntimeModel(found)) {
              setSelectedLocalIds(prev => new Set([...prev, found.id]));
            }
          } else {
            setSelectedOnlineIds(prev => new Set([...prev, found.id]));
          }
        } else {
          // Model no longer exists — clear stale spokesperson
          localStorage.removeItem('chat_spokesperson_model_id');
          setSpokespersonModelId(null);
        }
      }
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const result = await invoke<SessionStateRow[]>('get_sessions_by_state', { sessionState: sessionFilter, limit: 100 });
      setSessions(result.filter(s => !s.id.startsWith('ide_')));
    } catch (e) {
      console.error('Failed to load sessions', e);
    }
  }, [sessionFilter]);

  // Debounced variant — collapses bursts from session:updated events.
  // An 8-model swarm emits 8 session:updated events in rapid succession;
  // without debouncing that triggers 8 sequential DB queries with no benefit.
  const loadSessionsDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSessionsDebounced = useCallback(() => {
    if (loadSessionsDebounceRef.current) clearTimeout(loadSessionsDebounceRef.current);
    loadSessionsDebounceRef.current = setTimeout(() => { void loadSessions(); }, 300);
  }, [loadSessions]);

  useEffect(() => {
    loadModels();
    loadSessions();
  }, [loadModels, loadSessions]);

  // ── Conversation persistence across page-refresh ────────────────────────────
  // Save the active conversation ID whenever it changes so a refresh can restore it.
  useEffect(() => {
    localStorage.setItem('chat_current_conversation_id', currentConversationId);
    conversationIdRef.current = currentConversationId;
  }, [currentConversationId]);

  // On mount: if we have a saved conversation ID, reload that thread from DB into
  // live `turns` (not historical view) so the user can continue chatting immediately.
  useEffect(() => {
    const savedConvId = localStorage.getItem('chat_current_conversation_id');
    if (!savedConvId) return;

    const restore = async () => {
      try {
        const freshModels = await invoke<ModelRecord[]>('list_models');
        const modelList = filterSelectableModels(freshModels);
        const sessionList = await invoke<SessionRecord[]>('get_conversation_sessions', { conversationId: savedConvId });
        if (sessionList.length === 0) return; // nothing in DB yet — fresh start

        const restoredTurns: Turn[] = [];
        const newHistory: ConversationEntry[] = [];

        for (const session of sessionList) {
          const responses = await invoke<SessionResponseRecord[]>('get_session_responses', { sessionId: session.id });
          const modelIds: string[] = JSON.parse(session.selected_models ?? '[]');
          // Strip instance suffix (e.g. "uuid:2") before searching modelList.
          // Multi-instance sessions store IDs like "model-uuid:1", "model-uuid:2"
          // but modelList records always use the bare "model-uuid".
          const modelRecords: ModelRecord[] = modelIds.map(id => {
            const baseId = id.includes(':') ? id.split(':')[0] : id;
            const base = modelList.find(m => m.id === baseId);
            if (!base) {
              return {
                id, display_name: id.substring(0, 8), provider_type: 'custom_openai' as const,
                source_class: 'online_api' as const, endpoint_url: '', api_key_ref: '', key_hint: '',
                model_name: id, enabled: false, supports_streaming: false, cert_fingerprint: null,
                health_status: null, last_seen_at: null, last_latency_ms: null,
                cost_tier: 'free', shareable: false, max_context_tokens: null, supports_vision: false,
                pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null,
                created_at: '', updated_at: '', selection_status: 'selectable',
                last_verified_at: null, effective_context_tokens: null, context_safety_margin_pct: null,
                role_badges: [],
              };
            }
            // For instance > 1 (#2, #3, …) append label so columns are distinguishable.
            const instanceNum = id.includes(':') ? parseInt(id.split(':')[1], 10) : 0;
            if (instanceNum > 1) {
              return { ...base, id, display_name: `${base.display_name} #${instanceNum}` };
            }
            return base;
          });

          restoredTurns.push({
            sessionId: session.id,
            userMessage: session.prompt,
            models: modelRecords,
            timestamp: new Date(session.created_at).getTime(),
          });

          // Rebuild turnResponsesRef so copy/export/chain still work.
          for (const resp of responses) {
            if (resp.content && resp.status === 'complete') {
              turnResponsesRef.current.set(`${session.id}:${resp.model_id}`, resp.content);
            }
          }

          // Rebuild conversation history for context injection in the next turn.
          newHistory.push({ role: 'user', content: session.prompt });
          const combined = responses
            .filter(r => r.content && r.status === 'complete')
            .map(r => r.content.trim())
            .filter(Boolean)
            .join('\n\n');
          if (combined) newHistory.push({ role: 'assistant', content: combined });
        }

        // Apply restored state — stay in live (non-historical) mode so user can continue.
        setTurns(restoredTurns);
        conversationHistoryRef.current = newHistory;
        setActiveSessionId(sessionList[sessionList.length - 1]?.id ?? null);
      } catch (e) {
        console.warn('Could not restore previous chat session:', e);
      }
    };

    restore();
  // Run once on mount only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Use debounced loadSessions so an 8-model swarm completion doesn't fire
    // 8 sequential DB queries — they collapse into one 300 ms-delayed call.
    const unlistenSessions = listen('session:updated', () => { loadSessionsDebounced(); });
    const unlistenHealth = listen('bridge:health_updated', () => loadModels());
    const unlistenModels = listen('models:updated', () => loadModels());
    return () => {
      unlistenSessions.then(f => f());
      unlistenHealth.then(f => f());
      unlistenModels.then(f => f());
    };
  }, [loadSessionsDebounced, loadModels]);

  // When any running session reaches a terminal state, remove it from the running set.
  // This is the primary "execution finished" signal for parallel mode.
  useEffect(() => {
    if (runningSessionIds.size === 0) return;
    const TERMINAL = ['soft_closed', 'closed_complete', 'abandoned'];
    const terminated = [...runningSessionIds].filter(sid => {
      const s = sessions.find(s => s.id === sid);
      return s && TERMINAL.includes(s.session_state);
    });
    if (terminated.length > 0) {
      setRunningSessionIds(prev => {
        const next = new Set(prev);
        terminated.forEach(sid => next.delete(sid));
        return next;
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions]);

  const toggleLocalModel = (id: string) => {
    if (!selectedLocalIds.has(id)) {
      const conflict = findLocalModelConflict(id, 'chat');
      if (conflict) { setLocalConflictMsg(localConflictMessage(conflict)); return; }
    }
    setSelectedLocalIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        // Enforce single-selection per engine type:
        // llama.cpp serves one model at a time; Ollama also limited to one active lane.
        const target = chatLocalModels.find(m => m.id === id);
        if (target) {
          for (const existingId of [...next]) {
            const existing = localModels.find(m => m.id === existingId);
            if (existing && existing.provider_type === target.provider_type) {
              next.delete(existingId);
            }
          }
        }
        next.add(id);
      }
      return next;
    });
  };

  const handleTestModelKey = async (modelId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setModelTestStatus(prev => ({ ...prev, [modelId]: 'testing' }));
    try {
      await invoke('test_model_key', { modelId });
      setModelTestStatus(prev => ({ ...prev, [modelId]: 'ok' }));
    } catch {
      setModelTestStatus(prev => ({ ...prev, [modelId]: 'fail' }));
    }
    setTimeout(() => setModelTestStatus(prev => { const n = { ...prev }; delete n[modelId]; return n; }), 4000);
  };

  const toggleOnlineModel = (id: string) => {
    setSelectedOnlineIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const removePill = (modelId: string) => {
    setSelectedLocalIds(prev => { const next = new Set(prev); next.delete(modelId); return next; });
    setSelectedOnlineIds(prev => { const next = new Set(prev); next.delete(modelId); return next; });
    if (selectedPeerId === modelId) setSelectedPeerId(null);
  };

  const buildExecutionPrompt = (raw: string): string => raw.trim();

  const handleDebate = () => {
    if (!lastTurn) return;
    const modelsToDebate = models.filter(m => activeModelIds.includes(m.id) && m.source_class !== 'local_video');
    if (modelsToDebate.length < 2) return;

    // Build a debate prompt from the prior responses visible in the last turn.
    // Each model sees what all others said and is told to challenge / defend.
    const originalQuestion = lastTurn.userMessage === '__CONTINUE__'
      ? 'the topic under discussion'
      : lastTurn.userMessage;

    // Gather responses from the last turn (use turnResponsesRef for live; fall back to empty)
    const priorResponses = modelsToDebate.map(m => {
      const key = `${lastTurn.sessionId}:${m.id}`;
      const text = turnResponsesRef.current.get(key)?.trim();
      return { name: m.display_name, text: text || '(no response recorded)' };
    }).filter(r => r.text !== '(no response recorded)');

    if (priorResponses.length < 2) {
      // Not enough recorded responses — fall back to a generic debate prompt
      handleSubmitWithPrompt(
        'DEBATE ROUND: Challenge each other\'s previous positions. ' +
        'Each of you must: (1) identify at least one weakness in another agent\'s reasoning, ' +
        '(2) defend your own prior position with new evidence or argument, and ' +
        '(3) acknowledge any valid points from the other agents. Be direct and specific.'
      );
      return;
    }

    const responseSummary = priorResponses
      .map(r => `[${r.name}]:\n${r.text}`)
      .join('\n\n---\n\n');

    const debatePrompt =
      `DEBATE ROUND — Original question: "${originalQuestion}"\n\n` +
      `Here is what was said so far:\n\n${responseSummary}\n\n` +
      `---\n\n` +
      `Now engage in a formal debate round. Each of you must:\n` +
      `1. Challenge at least one specific claim made by another agent — quote it and explain why it is wrong or incomplete.\n` +
      `2. Defend your own prior position with a new argument, evidence, or example.\n` +
      `3. Acknowledge one point from another agent that you agree with (if any).\n\n` +
      `Be direct and specific. Do not simply restate what you said before.`;

    handleSubmitWithPrompt(debatePrompt);
  };

  const handleSynthesize = async (baseTurn: Turn) => {
    setIsSynthesizing(true);
    try {
      // Find a model for synthesis — prefer one already active in this session since its
      // key is proven working; never pick a local video or diffusion model.
      const synthesisModel =
        activeModels.find(m => m.source_class === 'online_api' && m.model_name.includes('gpt-4o-mini')) ||
        activeModels.find(m => m.source_class === 'online_api') ||
        activeModels.find(m => m.source_class !== 'local_video' && m.source_class !== 'local_image') ||
        models.find(m => m.source_class === 'online_api' && m.model_name.includes('gpt-4o-mini')) ||
        models.find(m => m.source_class === 'online_api') ||
        models[0];
                             
      if (!synthesisModel) throw new Error("No models available for synthesis");
      
      const res = await invoke<ConsensusResult>('synthesize_responses', {
        sessionId: baseTurn.sessionId,
        synthesisModelId: synthesisModel.id
      });
      setConsensusResult(res);
    } catch (e) {
      setError(`Synthesis failed: ${e}`);
    } finally {
      setIsSynthesizing(false);
    }
  };

  /**
   * Triggers a continuation turn using the `__CONTINUE__` sentinel rather than a
   * real user message. The backend receives a canned "continue the conversation"
   * instruction; the UI renders the turn bubble as "continuing…" instead of raw text.
   * This sentinel is also used by auto-continue so the history doesn't pollute with
   * the literal string.
   */
  const handleContinue = () => {
    handleSubmitWithPrompt('__CONTINUE__');
  };

  const handleSubmit = () => handleSubmitWithPrompt(prompt);

  /**
   * Media Bridge — two-phase attachment handling.
   *
   * Phase 1 (description): vision-capable models receive the image + a description
   *   directive.  No token cap — the describer must be thorough.
   * Phase 2 (response): ALL models receive the original prompt with the description
   *   injected as a context file.  Normal swarm cap applies.
   *
   * Returns the enhanced contextFiles array (original + description block) to be
   * used in the Phase 2 execute_prompt call.
   */
  const runMediaBridgeDescription = async (
    visionModels: ModelRecord[],
    images: Array<{ media_type: string; base64_data: string }>,
    userPrompt: string,
  ): Promise<string> => {
    if (visionModels.length === 0 || images.length === 0) return '';

    const descSessionId = `${crypto.randomUUID()}_desc`;
    setMediaBridgePhase('describing');
    setMediaBridgeDescriber(visionModels.map(m => m.display_name).join(', '));

    const descSystemPrompt =
      'You are performing a visual analysis of an attached image for other AI agents that ' +
      'cannot view it directly. Describe everything you see comprehensively: all text, numbers, ' +
      'diagrams, visual elements, colors, spatial layout, and any detail that could be relevant ' +
      'to the user\'s question. Be thorough — your description is the only window other agents ' +
      'have into this attachment. Do not limit your response length.';

    const descriptions: Record<string, string> = {};

    // Set up listeners before firing the invoke so we don't miss early chunks
    const listenerCleanup: Array<() => void> = [];
    await Promise.all(
      visionModels.map(m => new Promise<void>(resolve => {
        let acc = '';
        const p1 = listen<{ chunk: string }>(`stream:chunk:${descSessionId}:${m.id}`, e => { acc += e.payload.chunk; });
        const p2 = listen(`stream:done:${descSessionId}:${m.id}`, () => {
          descriptions[m.display_name] = acc.trim();
          Promise.all([p1, p2]).then(fns => { fns.forEach(f => f()); resolve(); });
        });
        // On error: resolve with whatever we have so Phase 2 still runs
        const p3 = listen(`stream:error:${descSessionId}:${m.id}`, () => {
          descriptions[m.display_name] = acc.trim();
          Promise.all([p1, p2, p3]).then(fns => { fns.forEach(f => f()); resolve(); });
        });
        listenerCleanup.push(() => Promise.all([p1, p2, p3]).then(fns => fns.forEach(f => f())));
      }))
        // Start the description invoke before waiting for promises.
        // Issue a challenge for descSessionId — execute_prompt validates the challenge by
        // session_id key so it must match exactly; we cannot reuse the outer complianceBlock.
        .concat([
          (async () => {
            try {
              const descChallenge = await invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
                'issue_antigravity_challenge', { sessionId: descSessionId }
              );
              const descComplianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
                acknowledged: true,
                nonce: descChallenge.nonce,
                antigravity_hash: descChallenge.antigravity_hash,
                session_id: descSessionId,
                timestamp: new Date().toISOString(),
              });
              await invoke<string>('execute_prompt', {
                input: {
                  prompt: `The user asks: "${userPrompt}"\n\nPlease describe the attached image(s) comprehensively for other AI agents that cannot view them.`,
                  model_ids: visionModels.map(m => m.id),
                  session_id: descSessionId,
                  compliance_block: descComplianceBlock,
                  images,
                  context_files: null,
                  system_prompt_override: descSystemPrompt,
                  conversation_id: null,  // description phase is not stored in conversation
                  description_mode: true,
                }
              });
            } catch { /* silent: non-vision agents still get text prompt */ }
          })() as Promise<void>
        ])
    );

    setMediaBridgePhase('responding');

    // Build the description context block for injection into Phase 2
    const descEntries = Object.entries(descriptions).filter(([, d]) => d.length > 0);
    if (descEntries.length === 0) return '';

    return descEntries
      .map(([model, desc]) => `[Visual Analysis by ${model}]\n${desc}\n[End Visual Analysis]`)
      .join('\n\n');
  };

  const handleSubmitWithPrompt = async (overridePrompt: string) => {
    const isContinue = overridePrompt === '__CONTINUE__';
    if (!isContinue && (!overridePrompt.trim() && attachments.length === 0)) return;

    // Voice bridge — capture flag before any awaits so closures see the right value.
    // When readback is enabled, Chat can dispatch bee:chat-response-ready for DugBee TTS.
    const isVoiceTrigger = voiceSendPendingRef.current;
    if (isVoiceTrigger) voiceSendPendingRef.current = false;
    const beeTurnMeta = isVoiceTrigger ? beeChatTurnMetaRef.current : null;
    if (isVoiceTrigger) beeChatTurnMetaRef.current = null;
    const shouldSpeakBeeResponse = isVoiceTrigger ? beeTurnMeta?.speakReplies !== false : false;
    const voiceTargetModelIds = isVoiceTrigger ? voiceTargetModelIdsRef.current : null;
    if (isVoiceTrigger) voiceTargetModelIdsRef.current = null;
    const modelIdsForThisTurn = voiceTargetModelIds?.length ? voiceTargetModelIds : activeModelIds;
    if (modelIdsForThisTurn.length === 0) return; // agents running is fine — new sends are allowed
    let voiceResponseSent = false; // shared across all model listeners; first wins
    const beeResponseDetail = (text: string, modelName: string, speak = true) => {
      const speechPolicy = applyCoeSpeechPolicy(text, {
        maxWords: 180,
        fallbackSummary: `${modelName} finished. The detailed response is ready in Chat.`,
      });
      return {
        text,
        speechText: speechPolicy.speechText,
        speechPolicy: {
          blocked: speechPolicy.blocked,
          blockedReasons: speechPolicy.blockedReasons,
          workChannelRequired: speechPolicy.workChannelRequired,
        },
        modelName,
        speak: shouldSpeakBeeResponse && speak,
        beeSessionId: beeTurnMeta?.beeSessionId,
        requestId: beeTurnMeta?.requestId,
        inputText: overridePrompt,
        source: beeTurnMeta?.coe ? 'coe_chat_response' : 'chat_model',
        coe: beeTurnMeta?.coe ?? null,
      };
    };

    // I12 — Intent Clarity Gate (skip for __CONTINUE__ and when user already bypassed once)
    if (!isContinue && !clarityBypassRef.current && overridePrompt.trim().length > 0) {
      try {
        const clarity = await invoke<{
          log_id:       string;
          confidence:   number;
          signals:      string[];
          gate_required: boolean;
        }>('score_intent_clarity', {
          prompt:    overridePrompt,
          sessionId: activeSessionId ?? '',
        });
        if (clarity.gate_required) {
          setClarityGate({
            logId:         clarity.log_id,
            confidence:    clarity.confidence,
            signals:       clarity.signals,
            pendingPrompt: overridePrompt,
          });
          return; // halt — modal will re-invoke when user decides
        }
      } catch {
        // Clarity scoring is advisory only — never block submission on error
      }
    }
    clarityBypassRef.current = false; // reset bypass flag for next submission

    setError(null);
    // Mark this specific session as running — allows new sends to proceed concurrently.
    // sessionId is generated below; we use a placeholder here and update after UUID is known.
    setShowExecSummary(false); // Reset exec summary on new prompt
    setIsHistorical(false);
    setHistoricalTurns([]);
    setConsensusResult(null);

    const modelsToRun = models.filter(m => modelIdsForThisTurn.includes(m.id));
    const videoModels = modelsToRun.filter(m => m.source_class === 'local_video');
    // In voice mode with a spokesperson, exclude them from the initial parallel run.
    // They only speak after all other models respond (synthesis step below).
    // If the spokesperson is the ONLY model, they respond directly (no synthesis needed).
    const selectedSpokeId = isVoiceTrigger && shouldSpeakBeeResponse ? spokespersonModelIdRef.current : null;
    const allChatModels = modelsToRun.filter(m => m.source_class !== 'local_video');
    const shouldSynthesizeVoice = Boolean(selectedSpokeId && allChatModels.length > 1);
    const spokeId = shouldSynthesizeVoice ? selectedSpokeId : null;
    const chatModels = (shouldSynthesizeVoice && selectedSpokeId)
      ? allChatModels.filter(m => m.id !== selectedSpokeId)
      : allChatModels;

    let executionPrompt = isContinue
      ? 'Continue your conversation with each other. Build naturally on what was just said.'
      : buildExecutionPrompt(overridePrompt || '(see attachments)');

    // Debug context — appended when user explicitly attached it
    if (debugContextAttached) {
      const { buildDebugContext } = await import('../lib/consoleCapture');
      executionPrompt = `${executionPrompt}\n\n${buildDebugContext()}`;
      setDebugContextAttached(false);
    }

    // Media references appended as text (audio/video can't be sent as data)
    const mediaAtts = attachments.filter(a => a.kind === 'audio' || a.kind === 'video');
    if (mediaAtts.length > 0) {
      const refs = mediaAtts.map(a => `[${a.kind === 'audio' ? 'Audio' : 'Video'} file attached: ${a.name} (${formatAttachmentSize(a.size)})]`).join('\n');
      executionPrompt = `${executionPrompt}\n\n${refs}`;
    }

    // Images sent as structured multimodal data — not embedded in the text prompt
    const imageAtts = attachments.filter(a => a.kind === 'image' && a.content);
    const imageData = imageAtts.map(a => ({
      media_type: `image/${a.name.split('.').pop()?.toLowerCase().replace('jpg', 'jpeg') || 'png'}`,
      base64_data: a.content,
    }));

    // Build context_files from text attachments
    const contextFiles = attachments
      .filter(a => a.kind === 'text' || a.kind === 'document')
      .map(a => ({ name: a.name, path: a.name, size: a.size, content: a.content }));

    // Trim history to fit the tightest context window among active chat models.
    // This prevents context_length_exceeded for small-window models (e.g. gpt-3.5-turbo).
    const minContextBudget = chatModels.length > 0
      ? chatModels.reduce((min, m) => Math.min(min, modelContextBudgetChars(m.model_name)), Infinity)
      : 16_000;
    const { entries: historySnapshot } =
      trimHistoryForBudget(conversationHistoryRef.current, minContextBudget);
    // SQL store handles full history server-side — suppress the client-side trim banner.
    setContextTrimInfo(null);

    // Only inject into conversation history for chat models
    if (chatModels.length > 0) {
      conversationHistoryRef.current.push({ role: 'user', content: executionPrompt });
    }

    // Declare sessionId before try so the catch block can call setSessionDone(sessionId)
    const sessionId = crypto.randomUUID();
    let executePromptInput: Record<string, unknown> | null = null;
    // Register this session as running immediately — allows new sends to proceed concurrently.
    setSessionRunning(sessionId);

    try {
      const attachmentSnapshot = !isContinue && attachments.length > 0 ? [...attachments] : undefined;

      // ── Video models: fire generate_video for each (non-blocking) ────────────
      if (videoModels.length > 0) {
        const videoPrompt = isContinue ? prompt : overridePrompt.trim() || 'a short video';
        let videoDoneCount = 0;
        for (const model of videoModels) {
          // Track completion to reset isExecuting when all video jobs finish
          const vDoneUnsub = listen(`video:done:${sessionId}:${model.id}`, () => {
            videoDoneCount++;
            if (videoDoneCount === videoModels.length && chatModels.length === 0) {
              setSessionDone(sessionId);
            }
            vDoneUnsub.then(f => f());
            vErrUnsub.then(f => f());
          });
          const vErrUnsub = listen(`video:error:${sessionId}:${model.id}`, () => {
            videoDoneCount++;
            if (videoDoneCount === videoModels.length && chatModels.length === 0) {
              setSessionDone(sessionId);
            }
            vDoneUnsub.then(f => f());
            vErrUnsub.then(f => f());
          });
          const vqDisplay = videoDisplayMap[model.id] ?? defaultDisplayState();
          const vqProfile = getProfile(model.model_name);
          const vqSettings: VideoSettings = resolveSettings(
            vqProfile,
            vqDisplay.mode,
            vqDisplay.lengthSec,
            vqDisplay.guidanceIdx,
            vqDisplay.seedLocked ? vqDisplay.seedValue : -1,
            vqDisplay.proExpanded && (vqDisplay.proSteps !== null || vqDisplay.proFps !== null)
              ? { numSteps: vqDisplay.proSteps ?? undefined, fps: vqDisplay.proFps ?? undefined }
              : undefined,
          );
          invoke<string>('generate_video', {
            sessionId,
            modelId: model.id,
            modelName: model.model_name,
            prompt: videoPrompt,
            numSteps: vqSettings.numSteps,
            numFrames: vqSettings.numFrames,
            fps: vqSettings.fps,
            guidance: vqSettings.guidance,
            seed: vqSettings.seed,
          }).catch(() => {}); // VideoResponsePanel surfaces errors via video:error event
        }
      }

      // ── Chat models: parallel or chain execution ──────────────────────────────
      const chatSystemPrompt = buildChatSystemPrompt(isVoiceTrigger, beeTurnMeta);

      if (chatModels.length > 0) {
        if (chainMode && chatModels.length > 1 && !isContinue) {
          // ── CHAIN MODE: sequential, each model sees prior responses ──────────
          // Precompute session IDs so ResponsePanels can subscribe immediately on mount.
          const chainSessionIds: Record<string, string> = {};
          chatModels.forEach((m, i) => { chainSessionIds[m.id] = `${sessionId}_c${i}`; });

          setTurns(prev => [...prev, {
            sessionId,
            userMessage: overridePrompt,
            models: modelsToRun,
            timestamp: Date.now(),
            attachments: attachmentSnapshot,
            chainSessionIds,
            isChain: true,
            chainRoles: Object.fromEntries(chatModels.map(m => [m.id, chainRoles[m.id] ?? 'respond'])),
          }]);
          setActiveSessionId(sessionId);
          if (!isContinue) { setPrompt(''); setAttachments([]); }
          await loadSessions();

          // Give React one tick to mount ResponsePanels before streaming begins
          await new Promise(r => setTimeout(r, 50));

          const priorResponses: Array<{ model: ModelRecord; response: string; role: ChainRole }> = [];
          try {
            for (let i = 0; i < chatModels.length; i++) {
              const model = chatModels[i];
              const role = chainRoles[model.id] ?? 'respond';
              const modelSessionId = chainSessionIds[model.id];
              const roleSystem = CHAIN_ROLE_SYSTEM[role] ?? chatSystemPrompt;

              const subChallenge = await invoke<{ nonce: string; antigravity_hash: string }>(
                'issue_antigravity_challenge', { sessionId: modelSessionId }
              );
              const subCompliance = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
                acknowledged: true,
                nonce: subChallenge.nonce,
                antigravity_hash: subChallenge.antigravity_hash,
                session_id: modelSessionId,
                timestamp: new Date().toISOString(),
              });

              const modelPrompt = i === 0
                ? executionPrompt
                : buildChainPrompt(executionPrompt, priorResponses, role);

              const response = await new Promise<string>((resolve, reject) => {
                let acc = '';
                const pChunk = listen<{ chunk: string }>(
                  `stream:chunk:${modelSessionId}:${model.id}`, e => { acc += e.payload.chunk; }
                );
                const pDone = listen(`stream:done:${modelSessionId}:${model.id}`, () => {
                  Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
                  resolve(acc);
                });
                const pErr = listen(`stream:error:${modelSessionId}:${model.id}`, () => {
                  Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
                  reject(new Error(`Chain error on ${model.display_name}`));
                });
                invoke<string>('execute_prompt', {
                  input: {
                    prompt: modelPrompt,
                    model_ids: [model.id],
                    session_id: modelSessionId,
                    compliance_block: subCompliance,
                    history: i === 0 && historySnapshot.length > 0 ? historySnapshot : null,
                    conversation_id: conversationIdRef.current,
                    system_prompt_override: roleSystem,
                    // Text context files go to every chain model — they're plain text
                    // injected into the prompt, so all agents need the same document context.
                    // Images only go to the first model; subsequent models receive the
                    // Media Bridge description (injected by the bridge pre-pass) instead.
                    context_files: contextFiles.length > 0 ? contextFiles : null,
                    images: i === 0 && imageData.length > 0 ? imageData : null,
                    project_id: activeProjectId,
                    history_depth_override: model.provider_type === 'llama_cpp'
                      ? (useAllHistory ? null : localContextTurns)
                      : null,
                  }
                }).catch(reject);
              });

              priorResponses.push({ model, response, role });
              turnResponsesRef.current.set(`${sessionId}:${model.id}`, response);
            }

            const combined = priorResponses
              .map(({ model, response }) => `[${model.display_name}]: ${response.trim()}`)
              .filter(Boolean).join('\n\n---\n\n');
            if (combined) conversationHistoryRef.current.push({ role: 'assistant', content: stripBase64Images(combined) });
          } finally {
            setSessionDone(sessionId);
          }
          return; // chain mode handled fully above
        } else {
          // ── PARALLEL MODE (default) ──────────────────────────────────────────
          const challenge = await invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
            'issue_antigravity_challenge', { sessionId }
          );
          const complianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
            acknowledged: true,
            nonce: challenge.nonce,
            antigravity_hash: challenge.antigravity_hash,
            session_id: sessionId,
            timestamp: new Date().toISOString(),
          });
          // Build expanded model instances list for the backend fan-out
          const modelInstances = chatModels.map(m => ({
            id: m.id,
            count: instanceCounts[m.id] ?? 1,
          }));
          const hasLlamaCpp = chatModels.some(m => m.provider_type === 'llama_cpp');

          // Context guardrail: warn at ≥80%, require confirmation at ≥95%
          if (hasLlamaCpp && localTokenEstimate) {
            if (localTokenEstimate.percent >= 95) {
              const ok = window.confirm(
                `Estimated prompt is ${Math.round(localTokenEstimate.percent)}% of the context window ` +
                `(~${localTokenEstimate.estimated.toLocaleString()} / ${localTokenEstimate.ctx_size.toLocaleString()} tokens). ` +
                `This may cause truncation or garbled output.\n\n` +
                `Reduce History Depth in the Local model selector, or increase Context Size in BitNet Models.\n\nSend anyway?`
              );
              if (!ok) return;
            }
          }

          // history_depth_override semantics:
          //   null          = all available history (useAllHistory mode)
          //   0             = no history injected
          //   N (positive)  = last N turns only
          const historyDepthOverride = hasLlamaCpp
            ? (useAllHistory ? null : localContextTurns)
            : null;

          console.log('[Chat] execute_prompt model_ids:', chatModels.map(m => `${m.display_name}(${m.id.slice(0,8)})`));

          // ── Media Bridge — capability-gated two-phase attachment routing ─────────
          // Phase 1: vision models describe image attachments for non-vision agents.
          // Phase 2: all agents respond with the description injected as context.
          let finalContextFiles = contextFiles;
          let finalImages: typeof imageData | null = imageData.length > 0 ? imageData : null;

          if (imageData.length > 0) {
            const caps = getSwarmMediaCapabilities(chatModels);

            if (caps.noVision) {
              // No model in the swarm can view images — block the send
              setMediaBridgePhase('idle');
              setError(
                'No vision-capable model selected. Add Claude 3+, GPT-4o, or Gemini to process image attachments. ' +
                'Text-only agents cannot view images.'
              );
              setSessionDone(sessionId);
              return;
            }

            if (caps.mixedVision) {
              // Some models have vision, some don't — run the bridge
              const descriptionText = await runMediaBridgeDescription(
                caps.visionModels,
                imageData,
                overridePrompt,
              );
              if (descriptionText) {
                // Inject description as a synthetic context file for all agents
                finalContextFiles = [
                  ...contextFiles,
                  {
                    name: 'attachment_description.txt',
                    path: 'attachment_description.txt',
                    size: descriptionText.length,
                    content: descriptionText,
                  },
                ];
                // Non-vision models will use the description; vision models get real images
                // The engine handles per-model vision routing via supports_vision
                finalImages = imageData; // Keep images — engine ignores them for non-vision adapters
              }
              setMediaBridgePhase('idle');
            }
            // caps.allVision → send normally, no bridge needed
          }

          executePromptInput = {
            prompt: executionPrompt,
            model_ids: chatModels.map(m => m.id),
            model_instances: modelInstances,
            context_files: finalContextFiles.length > 0 ? finalContextFiles : null,
            images: finalImages,
            session_id: sessionId,
            compliance_block: complianceBlock,
            conversation_id: conversationIdRef.current,
            system_prompt_override: chatSystemPrompt,
            project_id: activeProjectId,
            referenced_conversation_ids: referencedChatIds.length > 0 ? referencedChatIds : null,
            history_depth_override: historyDepthOverride,
          };
        }
      }

      // Expand model records by instance count so each instance gets its own column
      const expandedModelsForTurn = modelsToRun.flatMap(m => {
        const count = instanceCounts[m.id] ?? 1;
        return Array.from({ length: count }, (_, i) => ({
          ...m,
          id: count > 1 ? `${m.id}:${i + 1}` : m.id,
          display_name: count > 1 ? `${m.display_name} #${i + 1}` : m.display_name,
        }));
      });
      setTurns(prev => [...prev, {
        sessionId,
        userMessage: isContinue ? '__CONTINUE__' : overridePrompt,
        models: expandedModelsForTurn,
        timestamp: Date.now(),
        attachments: attachmentSnapshot,
      }]);
      setActiveSessionId(sessionId);
      if (!isContinue) { setPrompt(''); setAttachments([]); }
      // ── Chat model response listeners ─────────────────────────────────────────
      if (chatModels.length > 0) {
        // Expand chatModels by instance counts — each instance gets its own listener
        const expandedInstances = chatModels.flatMap(m => {
          const count = instanceCounts[m.id] ?? 1;
          return Array.from({ length: count }, (_, i) => ({
            ...m,
            id: count > 1 ? `${m.id}:${i + 1}` : m.id,
            display_name: count > 1 ? `${m.display_name} #${i + 1}` : m.display_name,
          }));
        });

        const totalChatModels = expandedInstances.length;
        let doneCount = 0;
        let voiceSentencesStreamed = false; // true once first sentence dispatched via bee:chat-sentence
        const streamUnsubs: Array<Promise<() => void>> = [];
        const dispatchBeeChatSentence = (rawText: string): boolean => {
          const speechText = prepareCoeSpeechEventText(rawText, {
            maxWords: 70,
            streaming: true,
          });
          if (!speechText.trim()) return false;
          window.dispatchEvent(new CustomEvent('bee:chat-sentence', {
            detail: {
              text: rawText,
              speechText,
              requestId: beeTurnMeta?.requestId,
              coe: beeTurnMeta?.coe ?? null,
            },
          }));
          return true;
        };

        for (const [modelIdx, model] of expandedInstances.entries()) {
          let acc = '';
          // Only stream sentences from the first model when voice-triggered and no spokesperson
          const isVoiceStreamModel = isVoiceTrigger && shouldSpeakBeeResponse && !spokeId && modelIdx === 0;
          let sentBuf = ''; // sentence accumulation buffer for this model

          // Show "Loading model into memory…" if no first token arrives within 5s.
          // Cleared immediately on first chunk. Only applies to local Ollama/llama_cpp models.
          const isLocalModel = model.provider_type === 'ollama' || model.source_class === 'local_llm' || model.provider_type === 'llama_cpp';
          let firstTokenReceived = false;
          let warmTimer: ReturnType<typeof setTimeout> | null = null;
          if (isLocalModel) {
            warmTimer = setTimeout(() => {
              if (!firstTokenReceived) {
                setWarmingModelIds(prev => new Set([...prev, model.id]));
              }
            }, 5000);
          }

          const unsubChunk = listen<{ chunk: string }>(`stream:chunk:${sessionId}:${model.id}`, e => {
            if (!firstTokenReceived) {
              firstTokenReceived = true;
              if (warmTimer) clearTimeout(warmTimer);
              setWarmingModelIds(prev => { const n = new Set(prev); n.delete(model.id); return n; });
            }
            acc += e.payload.chunk;
            if (isVoiceStreamModel) {
              sentBuf += e.payload.chunk;
              // Dispatch complete sentences (ending in . ! ?) as they arrive
              let match: RegExpExecArray | null;
              const sentenceRe = /[^.!?]*[.!?](?=\s|$)/g;
              let lastIdx = 0;
              while ((match = sentenceRe.exec(sentBuf)) !== null) {
                const sentence = match[0].trim();
                lastIdx = sentenceRe.lastIndex;
                if (sentence.length > 8) {
                  voiceSentencesStreamed = dispatchBeeChatSentence(sentence) || voiceSentencesStreamed;
                }
              }
              if (lastIdx > 0) sentBuf = sentBuf.slice(lastIdx);
              let early = splitEarlyVoiceSegment(sentBuf);
              while (early) {
                voiceSentencesStreamed = dispatchBeeChatSentence(early.segment) || voiceSentencesStreamed;
                sentBuf = early.remainder;
                early = splitEarlyVoiceSegment(sentBuf);
              }
            }
          });
          // Must be declared before use in the callbacks below.
          const unsubDone = listen(`stream:done:${sessionId}:${model.id}`, () => {
            if (warmTimer) clearTimeout(warmTimer);
            setWarmingModelIds(prev => { const n = new Set(prev); n.delete(model.id); return n; });
            turnResponsesRef.current.set(`${sessionId}:${model.id}`, acc);
            // Flush any remaining sentence buffer (response ended mid-sentence or short phrase)
            if (isVoiceStreamModel && sentBuf.trim().length > 4) {
              voiceSentencesStreamed = dispatchBeeChatSentence(sentBuf.trim()) || voiceSentencesStreamed;
              sentBuf = '';
            }
            doneCount++;
            if (doneCount === totalChatModels) {
              // swarm_messages handles persistent history; conversationHistoryRef kept for legacy fallback
              if (totalChatModels === 1) {
                conversationHistoryRef.current.push({ role: 'assistant', content: stripBase64Images(acc) });
              } else {
                const combined = expandedInstances
                  .map(m => {
                    const text = turnResponsesRef.current.get(`${sessionId}:${m.id}`)?.trim();
                    return text ? `[${m.display_name}]: ${text}` : null;
                  })
                  .filter((t): t is string => t !== null)
                  .join('\n\n---\n\n');
                if (combined) conversationHistoryRef.current.push({ role: 'assistant', content: stripBase64Images(combined) });
              }
              if (autoContinueRef.current && totalChatModels > 1) {
                setTimeout(() => handleContinue(), 800);
              }
              // All models done — mark session complete so Continue/Debate/Synthesize unlock.
              // The DB-polling mechanism (sessions useEffect) is a reliable backup but has
              // latency and a 100-row limit.  Direct call here is immediate.
              setSessionDone(sessionId);
              // ── Voice Spokesperson synthesis ─────────────────────────────────
              // When voice-triggered and a spokesperson is set, collect all
              // non-spokesperson responses and send to dugbee_brain_synthesize.
              // The synthesis result is spoken back to the user via DugBee TTS.
              // If no spokesperson (or only one model), speak the direct response.
              if (isVoiceTrigger && shouldSpeakBeeResponse && !voiceResponseSent) {
                voiceResponseSent = true;
                if (spokeId && expandedInstances.length > 0) {
                  // Build the responses array for synthesis
                  const chatResponses = expandedInstances.map(mi => ({
                    model_name: mi.display_name,
                    text: (turnResponsesRef.current.get(`${sessionId}:${mi.id}`) ?? '').trim(),
                  })).filter(r => r.text.length > 0);

                  if (chatResponses.length > 0) {
                    invoke<string>('dugbee_brain_synthesize', {
                      originalPrompt: overridePrompt,
                      responses: chatResponses,
                    }).then(synthesis => {
                      if (synthesis?.trim()) {
                        window.dispatchEvent(new CustomEvent('bee:chat-response-ready', {
                          detail: beeResponseDetail(synthesis.trim(), 'Spokesperson'),
                        }));
                      }
                    }).catch(err => {
                      console.warn('[Voice] Spokesperson synthesis failed:', err);
                      // Fall back to speaking the first available response
                      const fallback = chatResponses[0]?.text;
                      if (fallback) {
                        window.dispatchEvent(new CustomEvent('bee:chat-response-ready', {
                          detail: beeResponseDetail(fallback, chatResponses[0].model_name),
                        }));
                      }
                    });
                  }
                } else {
                  // No spokesperson: dispatch the completed response for history.
                  // If sentence streaming already spoke it, this full event is log-only.
                  const firstResp = expandedInstances
                    .map(mi => ({ text: (turnResponsesRef.current.get(`${sessionId}:${mi.id}`) ?? '').trim(), name: mi.display_name }))
                    .find(r => r.text.length > 0);
                  if (firstResp) {
                    window.dispatchEvent(new CustomEvent('bee:chat-response-ready', {
                      detail: beeResponseDetail(firstResp.text, firstResp.name, !voiceSentencesStreamed),
                    }));
                  }
                }
                // If voiceSentencesStreamed is true, sentences are already queued and playing
              }
              // COE-6-1: when COE is active and this is NOT already voice-triggered,
              // announce the response snippet so DugBee reads it aloud.
              if (localStorage.getItem('coe_active') === 'true' && !isVoiceTrigger) {
                const firstResp = expandedInstances
                  .map(mi => (turnResponsesRef.current.get(`${sessionId}:${mi.id}`) ?? '').trim())
                  .find(t => t.length > 0);
                if (firstResp) {
                  const speechPolicy = applyCoeSpeechPolicy(firstResp, {
                    maxWords: 45,
                    fallbackSummary: 'Chat response is ready in the work panel.',
                  });
                  window.dispatchEvent(new CustomEvent('coe:chat_response', {
                    detail: {
                      text: firstResp,
                      speechText: speechPolicy.speechText,
                    }
                  }));
                }
              }
              setExecSummarySessionId(sessionId);
              // Auto-save full transcript to disk so long sessions are never lost.
              if (transcriptDir) {
                const tPath = `${transcriptDir}transcripts/${conversationIdRef.current}.md`;
                const tLines: string[] = [`# Conversation\n\n_Auto-saved: ${new Date().toISOString()}_\n`];
                let tNum = 1;
                for (const t of turnsRef.current) {
                  const msg = t.userMessage === '__CONTINUE__' ? '[continued]' : t.userMessage;
                  tLines.push(`\n## Turn ${tNum++}\n\n**You:** ${msg}\n`);
                  for (const m of t.models) {
                    const text = turnResponsesRef.current.get(`${t.sessionId}:${m.id}`)?.trim();
                    if (text) tLines.push(`\n**${m.display_name}:**\n\n${text}\n`);
                  }
                  tLines.push('\n---');
                }
                invoke('save_text_file', { path: tPath, content: tLines.join('\n') }).catch(() => {});
              }
            }
            unsubChunk.then(f => f());
            unsubDone.then(f => f());
            unsubError.then(f => f());
          });
          const unsubError = listen(`stream:error:${sessionId}:${model.id}`, () => {
            doneCount++;
            // Error counts as terminal for this model — if all models are now done, unlock.
            if (doneCount === totalChatModels) setSessionDone(sessionId);
            unsubChunk.then(f => f());
            unsubDone.then(f => f());
            unsubError.then(f => f());
          });
          streamUnsubs.push(unsubChunk, unsubDone, unsubError);
        }

        try {
          if (!executePromptInput) throw new Error('Prompt execution was not prepared.');
          await invoke<string>('execute_prompt', { input: executePromptInput });
          await loadSessions();
        } catch (e) {
          streamUnsubs.forEach(p => p.then(f => f()).catch(() => {}));
          throw e;
        }

        // ── Catch-up for fast models ───────────────────────────────────────────
        // If a model fires stream:done before its listen() Promise resolves
        // (common with Gemini Flash, GPT-4o mini, or fast local models), doneCount
        // never increments for it. The check below runs after all listeners are
        // registered; any models already in a terminal DB state are counted now
        // so the session always unlocks regardless of event timing.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (doneCount < totalChatModels) {
          try {
            const terminalStatuses = new Set(['complete', 'error', 'cancelled']);
            const rows = await invoke<SessionResponseRecord[]>('get_session_responses', { sessionId });
            const alreadyDone = rows.filter(r => terminalStatuses.has(r.status)).length;
            if (alreadyDone > doneCount) {
              doneCount = alreadyDone;
              if (doneCount >= totalChatModels) {
                setSessionDone(sessionId);
                setExecSummarySessionId(sessionId);
              }
            }
          } catch { /* best-effort: normal listener path will still fire for pending models */ }
        }
      }

      // Prune turnResponsesRef: keep only entries for active session IDs (last 30 sessions).
      // Prevents unbounded accumulation of response text across many conversation turns.
      if (turnResponsesRef.current.size > 150) {
        const activeKeys = new Set(
          [...turnResponsesRef.current.keys()].slice(-150)
        );
        for (const k of turnResponsesRef.current.keys()) {
          if (!activeKeys.has(k)) turnResponsesRef.current.delete(k);
        }
      }
    } catch (e) {
      // Roll back user message from history on failure (only relevant for chat models)
      if (chatModels.length > 0) conversationHistoryRef.current.pop();
      setError(String(e));
      setSessionDone(sessionId);
    }
  };
  // Keep ref pointing at the current closure — must come after the function is defined.
  handleSubmitWithPromptRef.current = handleSubmitWithPrompt;

  const handleCancel = async () => {
    // Stop auto-continue first so it doesn't fire another turn after cancellation
    autoContinueRef.current = false;
    setAutoContinue(false);
    // Cancel ALL running sessions, not just the most recent one.
    // runningSessionIds can contain multiple IDs when the user sends a new
    // prompt before the previous one finishes.
    const toCancel = [...runningSessionIds];
    if (toCancel.length === 0 && !activeSessionId) return;
    const ids = toCancel.length > 0 ? toCancel : (activeSessionId ? [activeSessionId] : []);
    await Promise.allSettled(ids.map(sid => invoke('cancel_prompt', { sessionId: sid }).catch(() => {})));
    ids.forEach(sid => setSessionDone(sid));
    await loadSessions();
  };

  useEffect(() => {
    const cancelIfRunning = () => {
      if (!isExecuting && runningSessionIds.size === 0 && !activeSessionId) return;
      void handleCancel();
    };
    const handlePanicStop = () => cancelIfRunning();
    const handleAgentInterrupt = (event: Event) => {
      const detail = (event as CustomEvent<CoeAgentInterruptDetail>).detail;
      if (!shouldInterruptTarget(detail, 'chat') && !shouldInterruptTarget(detail, 'coe-turn')) return;
      cancelIfRunning();
    };
    window.addEventListener(COE_PANIC_STOP_EVENT, handlePanicStop);
    window.addEventListener(COE_AGENT_INTERRUPT_EVENT, handleAgentInterrupt);
    return () => {
      window.removeEventListener(COE_PANIC_STOP_EVENT, handlePanicStop);
      window.removeEventListener(COE_AGENT_INTERRUPT_EVENT, handleAgentInterrupt);
    };
  }, [isExecuting, runningSessionIds, activeSessionId]);

  /** Cancel a single model's stream within the active session without stopping others. */
  const handleCancelModel = async (sessionId: string, modelId: string) => {
    try { await invoke('cancel_model', { sessionId, modelId }); } catch (e) { console.error('Cancel model failed:', e); }
  };

  const promptInputRef = useRef<HTMLTextAreaElement>(null);

  // ── Task-Based UX helpers (Phase 3) ──
  const INTENT_CONFIG: Record<string, { icon: string; label: string; placeholder: string; preferCat: ModelCategory }> = {
    code:     { icon: '💻', label: 'Code',     placeholder: 'Describe what you want to build or fix…', preferCat: 'chat' },
    write:    { icon: '✍️', label: 'Write',    placeholder: 'What should I write? Blog post, email, documentation…', preferCat: 'documents' },
    analyze:  { icon: '🔍', label: 'Analyze',  placeholder: 'Paste data or describe what to analyze…', preferCat: 'chat' },
    research: { icon: '📚', label: 'Research', placeholder: 'What topic should I research in depth?', preferCat: 'chat' },
    create:   { icon: '🎨', label: 'Create',   placeholder: 'Describe the image or visual to generate…', preferCat: 'pictures' },
    chat:     { icon: '💬', label: 'Chat',     placeholder: 'Ask anything…', preferCat: 'chat' },
  };

  // When intent changes from WorkflowPrefsPanel, auto-select the preferred model category
  const prevIntentRef = useRef<TaskIntent>(null);
  if (taskIntent !== prevIntentRef.current) {
    prevIntentRef.current = taskIntent;
    if (taskIntent) {
      const cfg = INTENT_CONFIG[taskIntent];
      if (cfg) {
        if (taskPriority === 'private') {
          setSelectedOnlineIds(new Set());
          setSelectedPeerId(null);
        }
        const catModels = localModelsForCategory(chatLocalModels, cfg.preferCat);
        if (catModels.length > 0 && !catModels.some(m => selectedLocalIds.has(m.id))) {
          setSelectedLocalIds(prev => new Set([...prev, catModels[0].id]));
        }
      }
    }
  }


  const activeIntentPlaceholder = taskIntent && INTENT_CONFIG[taskIntent]
    ? INTENT_CONFIG[taskIntent].placeholder
    : t('chat.inputPlaceholder', 'Type your message…');

  const handleRetry = async (modelId: string) => {
    if (!activeSessionId) return;
    const turn = turns.find(t => t.sessionId === activeSessionId);
    const retryPrompt = turn?.userMessage ?? prompt;
    try {
      const challenge = await invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
        'issue_antigravity_challenge', { sessionId: activeSessionId }
      );
      const complianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
        acknowledged: true,
        nonce: challenge.nonce,
        antigravity_hash: challenge.antigravity_hash,
        session_id: activeSessionId,
        timestamp: new Date().toISOString(),
      });
      await invoke('record_correction_event', { sessionId: activeSessionId });
      await invoke('retry_prompt', {
        input: { session_id: activeSessionId, model_id: modelId, prompt: retryPrompt, compliance_block: complianceBlock }
      });
    } catch (e) { console.error('Retry failed:', e); }
  };

  const confirmClearAllSessions = async () => {
    if (isExecuting && activeSessionId) {
      try { await invoke('cancel_prompt', { sessionId: activeSessionId }); } catch {}
    }
    try {
      await invoke('clear_all_sessions');
      const newConvId = crypto.randomUUID();
      conversationIdRef.current = newConvId;
      setCurrentConversationId(newConvId);
      setTurns([]);
      conversationHistoryRef.current = [];
      setIsHistorical(false); setActiveSessionId(null); setPrompt('');
      setHistoricalTurns([]); setActiveConversationId(null);
      setRunningSessionIds(new Set()); // clear all running sessions
      setReferencedChatIds([]); // clear prior chat references — old context must not bleed into the fresh slate
      await loadSessions();
    } catch (err) { console.error('Failed to clear sessions:', err); }
    setShowClearAllConfirm(false);
  };

  const startNewConversation = async () => {
    if (isExecuting && activeSessionId) {
      try { await invoke('cancel_prompt', { sessionId: activeSessionId }); } catch {}
    }
    const newConvId = crypto.randomUUID();
    conversationIdRef.current = newConvId;
    setCurrentConversationId(newConvId);
    setTurns([]);
    conversationHistoryRef.current = [];
    setIsHistorical(false); setActiveSessionId(null); setPrompt('');
    setHistoricalTurns([]); setActiveConversationId(null);
    setRunningSessionIds(new Set()); // clear all running sessions
    setContextTrimInfo(null);
    setReferencedChatIds([]); // clear prior chat references so old context doesn't bleed into the new conversation
  };

  const exitHistoricalView = () => {
    setIsHistorical(false);
    setHistoricalTurns([]);
    setActiveConversationId(null);
  };

  const handleOpenConversation = async (conversationId: string) => {
    if (isExecuting) return;
    try {
      const sessionList = await invoke<SessionRecord[]>('get_conversation_sessions', { conversationId });
      const builtTurns: HistoricalTurn[] = [];
      for (const session of sessionList) {
        const responses = await invoke<SessionResponseRecord[]>('get_session_responses', { sessionId: session.id });
        const modelIds: string[] = JSON.parse(session.selected_models);
        // Strip instance suffix before searching (same fix as the mount-time restore path).
        const modelRecords = modelIds.map(id => {
          const baseId = id.includes(':') ? id.split(':')[0] : id;
          const base = models.find(m => m.id === baseId);
          if (!base) {
            return {
              id, display_name: id.substring(0, 8), provider_type: 'custom_openai' as const,
              source_class: 'online_api' as const, endpoint_url: '', api_key_ref: '', key_hint: '',
              model_name: id, enabled: false, supports_streaming: false, cert_fingerprint: null,
              health_status: null, last_seen_at: null, last_latency_ms: null,
              cost_tier: 'free', shareable: false, max_context_tokens: null, supports_vision: false,
              pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: '', updated_at: '', selection_status: 'selectable',
              last_verified_at: null, effective_context_tokens: null, context_safety_margin_pct: null,
              role_badges: [],
            };
          }
          const instanceNum = id.includes(':') ? parseInt(id.split(':')[1], 10) : 0;
          return instanceNum > 1 ? { ...base, id, display_name: `${base.display_name} #${instanceNum}` } : base;
        });
        builtTurns.push({ sessionId: session.id, userMessage: session.prompt, modelRecords, responses });
      }
      setHistoricalTurns(builtTurns);
      setActiveConversationId(conversationId);
      setIsHistorical(true);
      setActiveSessionId(sessionList[sessionList.length - 1]?.id ?? null);
    } catch (e) { console.error('Failed to open conversation:', e); }
  };

  const handleDeleteConversation = (e: React.MouseEvent, conversationId: string) => {
    e.stopPropagation();
    setDeleteConversationId(conversationId);
  };

  const confirmDeleteConversation = async () => {
    if (!deleteConversationId) return;
    try {
      await invoke('delete_conversation', { conversationId: deleteConversationId });
      if (activeConversationId === deleteConversationId) {
        exitHistoricalView();
        setActiveSessionId(null);
        setTurns([]);
        conversationHistoryRef.current = [];
      }
      if (currentConversationId === deleteConversationId) {
        const newConvId = crypto.randomUUID();
        conversationIdRef.current = newConvId;
        setCurrentConversationId(newConvId);
        setTurns([]);
        conversationHistoryRef.current = [];
      }
      await loadSessions();
    } catch (err) { console.error('Failed to delete conversation:', err); }
    setDeleteConversationId(null);
  };

  // Load persisted instance counts whenever active API models change.
  // Easy Swarm models (tracked in easySwarmModelIdsRef) are always forced to 1
  // so the saved count from a named swarm doesn't override the agent-count slider.
  useEffect(() => {
    const apiModels = activeModels.filter(m => m.source_class === 'online_api');
    if (apiModels.length === 0) return;
    const load = async () => {
      const updates: Record<string, number> = {};
      for (const m of apiModels) {
        if (easySwarmModelIdsRef.current.has(m.id)) {
          updates[m.id] = 1;
        } else {
          try {
            const c = await invoke<number>('get_model_instance_count', { feature: 'chat', modelId: m.id });
            updates[m.id] = Math.max(1, Math.min(8, c));
          } catch { updates[m.id] = 1; }
        }
      }
      setInstanceCounts(prev => ({ ...prev, ...updates }));
    };
    load();
  }, [activeModels.map(m => m.id).join(',')]);

  const adjustInstanceCount = async (modelId: string, delta: number) => {
    const model = activeModels.find(m => m.id === modelId);
    const maxInst = model?.source_class.startsWith('local_') ? 3 : 8;
    const current = instanceCounts[modelId] ?? 1;
    const next = Math.max(1, Math.min(maxInst, current + delta));
    setInstanceCounts(prev => ({ ...prev, [modelId]: next }));
    try { await invoke('set_model_instance_count', { feature: 'chat', modelId, count: next }); } catch {}
  };

  // Debounced token-budget estimate — runs whenever prompt, history settings, or active models change.
  // Only fires when at least one llama_cpp model is selected.
  useEffect(() => {
    const hasLlamaCpp = activeModels.some(m => m.provider_type === 'llama_cpp');
    if (!hasLlamaCpp) { setLocalTokenEstimate(null); return; }

    const ctxSize = parseInt(localStorage.getItem('bitnet_ctx_size') ?? '4096', 10);
    const depthArg = useAllHistory ? null : localContextTurns;

    const timer = setTimeout(async () => {
      try {
        const res = await invoke<{
          estimated_tokens: number; ctx_size: number; percent: number; turns_loaded: number;
        }>('estimate_local_prompt_tokens', {
          conversationId: conversationIdRef.current ?? null,
          prompt,
          systemPrompt: null,
          historyDepth: depthArg,
          ctxSize,
        });
        setLocalTokenEstimate({
          estimated: res.estimated_tokens,
          ctx_size: res.ctx_size,
          percent: res.percent,
          turns: res.turns_loaded,
        });
      } catch { /* non-critical — silently ignore */ }
    }, 350);

    return () => clearTimeout(timer);
  }, [activeModels.map(m => m.id).join(','), prompt, localContextTurns, useAllHistory]);

  // Report state to Central Brain
  useEffect(() => {
    const modelNames = activeModels.map(m => m.display_name).join(', ') || 'none';
    const lastMsg = turns.length > 0 ? cleanPromptPreview(turns[turns.length - 1].userMessage).slice(0, 80) : 'no messages';
    reportTabContext('Chat', `Models: ${modelNames}. Last message: "${lastMsg}"`);
  }, [activeModels.map(m => m.id).join(','), turns.length]);

  const currentSession = sessions.find(s => s.id === activeSessionId);
  const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
  const isLastTurnMultiModel = lastTurn !== null && lastTurn.models.length >= 2;

  const [copiedConversation, setCopiedConversation] = useState(false);
  const [savedConversation, setSavedConversation] = useState(false);
  const [printingPdf, setPrintingPdf] = useState(false);
  const [copiedHistoryItemId, setCopiedHistoryItemId] = useState<string | null>(null);

  const buildConversationMd = (): string => {
    const date = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const lines: string[] = [`# Conversation\n\n_Exported: ${date}_\n`];
    let turnNum = 1;
    if (isHistorical) {
      for (const turn of historicalTurns) {
        lines.push(`\n## Turn ${turnNum++}\n\n**You:** ${turn.userMessage}\n`);
        for (const model of turn.modelRecords) {
          const resp = turn.responses.find(r => r.model_id === model.id);
          const text = resp?.content?.trim();
          if (text) lines.push(`\n**${model.display_name}:**\n\n${text}\n`);
        }
        lines.push('\n---');
      }
    } else {
      for (const turn of turns) {
        const msg = turn.userMessage === '__CONTINUE__' ? '[continued]' : turn.userMessage;
        lines.push(`\n## Turn ${turnNum++}\n\n**You:** ${msg}\n`);
        for (const model of turn.models) {
          const text = turnResponsesRef.current.get(`${turn.sessionId}:${model.id}`)?.trim();
          if (text) lines.push(`\n**${model.display_name}:**\n\n${text}\n`);
        }
        lines.push('\n---');
      }
    }
    return lines.join('\n');
  };

  const copyConversation = async () => {
    const lines: string[] = [];
    if (isHistorical) {
      for (const turn of historicalTurns) {
        lines.push(`You: ${turn.userMessage}`);
        for (const model of turn.modelRecords) {
          const resp = turn.responses.find(r => r.model_id === model.id);
          const text = resp?.content?.trim();
          if (text) lines.push(`\n${model.display_name}:\n${text}`);
        }
        lines.push('\n---');
      }
    } else {
      // Multi-model: output interleaved by turn timestamp so the reader can
      // follow the chronological conversation across all agents.
      for (const turn of turns) {
        const ts  = new Date(turn.timestamp).toLocaleTimeString();
        const msg = turn.userMessage === '__CONTINUE__' ? '[continued]' : turn.userMessage;
        lines.push(`[${ts}] You: ${msg}`);
        for (const model of turn.models) {
          const text = turnResponsesRef.current.get(`${turn.sessionId}:${model.id}`)?.trim();
          if (text) lines.push(`\n[${ts}] ${model.display_name}:\n${text}`);
        }
        lines.push('\n---');
      }
    }
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopiedConversation(true);
    setTimeout(() => setCopiedConversation(false), 2000);
  };

  const saveConversationAsMd = async () => {
    const dateStr = new Date().toISOString().substring(0, 10);
    const filePath = await dialogSave({
      title: 'Save Conversation',
      defaultPath: `conversation-${dateStr}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!filePath) return;
    // Use SQL-backed export when available (complete history including all instances)
    const convId = isHistorical ? activeConversationId : conversationIdRef.current;
    let content: string;
    if (convId) {
      try {
        content = await invoke<string>('export_conversation_md', { conversationId: convId });
      } catch {
        content = buildConversationMd();
      }
    } else {
      content = buildConversationMd();
    }
    try {
      await invoke('save_text_file', { path: filePath, content });
      setSavedConversation(true);
      setTimeout(() => setSavedConversation(false), 2000);
    } catch (e) {
      console.error('save_text_file failed:', e);
    }
  };

  const saveConversationAsPdf = () => {
    const date = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const esc = (s: string) => s
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const activeTurns = isHistorical ? historicalTurns : turns;
    let bodyHtml = `<h1>Conversation</h1><p class="meta">Exported: ${esc(date)}</p>`;

    let turnNum = 1;
    if (isHistorical) {
      for (const turn of historicalTurns) {
        bodyHtml += `<div class="turn"><div class="turn-num">Turn ${turnNum++}</div>`;
        bodyHtml += `<div class="user-msg"><span class="label">You</span><div class="body">${esc(turn.userMessage)}</div></div>`;
        for (const model of turn.modelRecords) {
          const resp = turn.responses.find(r => r.model_id === model.id);
          const text = resp?.content?.trim();
          if (text) bodyHtml += `<div class="model-msg"><span class="label">${esc(model.display_name)}</span><div class="body">${esc(text)}</div></div>`;
        }
        bodyHtml += `</div>`;
      }
    } else {
      for (const turn of turns) {
        const msg = turn.userMessage === '__CONTINUE__' ? '[continued]' : turn.userMessage;
        bodyHtml += `<div class="turn"><div class="turn-num">Turn ${turnNum++}</div>`;
        bodyHtml += `<div class="user-msg"><span class="label">You</span><div class="body">${esc(msg)}</div></div>`;
        for (const model of turn.models) {
          const text = turnResponsesRef.current.get(`${turn.sessionId}:${model.id}`)?.trim();
          if (text) bodyHtml += `<div class="model-msg"><span class="label">${esc(model.display_name)}</span><div class="body">${esc(text)}</div></div>`;
        }
        bodyHtml += `</div>`;
      }
    }

    if (activeTurns.length === 0) return;

    const css = `
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      @page { size: letter portrait; margin: 20mm 22mm 24mm; }
      body { font-family: system-ui, -apple-system, sans-serif; color: #1a1a1a; background: #fff; font-size: 11pt; line-height: 1.6; }
      h1 { font-size: 22pt; font-weight: 800; color: #111; margin-bottom: 4px; }
      .meta { font-size: 9pt; color: #888; margin-bottom: 28px; }
      .turn { margin-bottom: 24px; padding-bottom: 20px; border-bottom: 1px solid #e0e0e0; page-break-inside: avoid; }
      .turn:last-child { border-bottom: none; }
      .turn-num { font-size: 8pt; font-weight: 700; color: #aaa; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 10px; }
      .label { display: inline-block; font-size: 9pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; padding: 2px 8px; border-radius: 3px; margin-bottom: 6px; }
      .user-msg .label { background: #6366f1; color: #fff; }
      .model-msg .label { background: #f0f0f0; color: #444; }
      .user-msg, .model-msg { margin-bottom: 12px; }
      .user-msg:last-child, .model-msg:last-child { margin-bottom: 0; }
      .body { font-size: 11pt; color: #222; white-space: pre-wrap; word-break: break-word; padding-left: 2px; }
    `;

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Conversation — ${esc(date)}</title>
<style>${css}</style>
</head><body>${bodyHtml}</body></html>`;

    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;border:none;opacity:0;';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument!;
    doc.open(); doc.write(html); doc.close();

    setPrintingPdf(true);
    setTimeout(() => {
      iframe.contentWindow!.focus();
      iframe.contentWindow!.print();
      setTimeout(() => { iframe.remove(); setPrintingPdf(false); }, 1000);
    }, 150);
  };

  const hasCopyableContent = isHistorical ? historicalTurns.length > 0 : turns.length > 0;

  return (
    <div className="chat-container">

      {/* ── Main Workspace ── */}
      <main
        className={`chat-workspace${isDragging ? ' chat-workspace--dragging' : ''}${guidedMode ? ' chat-workspace--guided' : ''}`}
        data-testid="chat-workspace"
        onDragOver={!isHistorical && !isExecuting ? handleDragOver : undefined}
        onDragLeave={!isHistorical && !isExecuting ? handleDragLeave : undefined}
        onDrop={!isHistorical && !isExecuting ? handleDrop : undefined}
      >
        {isDragging && (
          <div className="chat-workspace-drop-overlay">{t('chat.dropFilesHere', 'Drop files here')}</div>
        )}

        {guidedMode && (
          <GuidedModeBar
            step={turns.length === 0 ? 1 : isExecuting ? 3 : 2}
            onExit={() => onExitGuidedMode?.()}
          />
        )}

        {govValid === false && (
          <div className="chat-gov-banner chat-gov-banner--error">
            ⚠️ Governance invalid — execution blocked
          </div>
        )}

        {/* Tool Loop Detector Warning (Task 6.5) */}
        {loopDetectorWarning && (
          <div style={{ background: '#7f1d1d', border: '1px solid #ef4444', borderRadius: '6px', padding: '10px 14px', margin: '8px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.9rem' }}>
            <span><strong>Loop Detected:</strong> {loopDetectorWarning}</span>
            <button onClick={() => setLoopDetectorWarning(null)} style={{ background: 'none', border: '1px solid white', color: 'white', padding: '2px 8px', borderRadius: '4px', cursor: 'pointer', marginLeft: '12px', flexShrink: 0 }}>
              Dismiss
            </button>
          </div>
        )}

        {currentSession?.governance_hash && (
          <div className="governance-active-badge" data-testid="governance-active-badge">
            <span className="gov-badge-label">🛡️ Governance Applied</span>
            <span className="gov-badge-meta">| Hash: {currentSession.governance_hash.substring(0, 8)}</span>
            {currentSession.governance_files && (
              <span className="gov-badge-meta">
                | Files: {JSON.parse(currentSession.governance_files).join(', ')}
              </span>
            )}
          </div>
        )}

        {currentSession?.boundary_decision && (() => {
          try {
            const bd = JSON.parse(currentSession.boundary_decision);
            if (bd.status === 'blocked') {
              return (
                <div data-testid="boundary-preflight-error" className="chat-boundary-block">
                  <h4>⛔ Execution Blocked by Data Boundary Policy</h4>
                  <ul>{bd.reasons?.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                </div>
              );
            }
          } catch {}
          return null;
        })()}


        {/* Intent/Priority moved to global WorkflowPrefsPanel — see App.tsx */}

        {localConflictMsg && (
          <div className="local-conflict-banner" role="alert">
            <span>{localConflictMsg}</span>
            <button className="local-conflict-dismiss" type="button" onClick={() => setLocalConflictMsg(null)} aria-label="Dismiss">✕</button>
          </div>
        )}

        {/* ── Model Bar ── */}
        {dugBeeComparisonNotice && (
          <div className="local-conflict-banner" role="status" data-testid="dugbee-model-comparison-notice">
            <span>{dugBeeComparisonNotice}</span>
            <button
              className="local-conflict-dismiss"
              type="button"
              onClick={() => {
                setDugBeeComparisonNotice(null);
                try {
                  sessionStorage.removeItem(DUGBEE_MODEL_COMPARISON_NOTICE_KEY);
                  sessionStorage.removeItem(DUGBEE_MODEL_COMPARISON_PROMPT_KEY);
                } catch {}
              }}
              aria-label="Dismiss DugBee model comparison notice"
            >
              x
            </button>
          </div>
        )}

        <div className="chat-model-bar" ref={barRef}>
          <div className="model-bar-left" style={{ display: 'flex', gap: '8px', alignItems: 'center' }}
            onMouseEnter={handleBeeEnter} onMouseLeave={handleBeeLeave} onClick={handleBeeLeave}>
            <EasySwarmLocalButton workspaceContext="chat" />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0, alignItems: 'center' }}>
              <img src={theBeeImg} alt="" style={{ width: 33, height: 33, objectFit: 'contain', pointerEvents: 'none' }} />
              <img src={theBeeImg} alt="" style={{ width: 33, height: 33, objectFit: 'contain', pointerEvents: 'none', transform: 'scaleX(-1)' }} />
              <button
                title={beeSound ? t('chat.beeSoundOff', 'Mute swarm sound') : t('chat.beeSoundOn', 'Unmute swarm sound')}
                onClick={toggleBeeSound}
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, padding: 0, lineHeight: 1, opacity: beeSound ? 0.55 : 0.35, pointerEvents: 'all', userSelect: 'none' }}
              >
                {beeSound ? '🔊' : '🔇'}
              </button>
            </div>
            <FullSwarmButton workspaceContext="chat" />
          </div>
          <div className="model-bar-right">
            <span className="model-bar-section-label">API</span>
          <div className="model-bar-extra">
            {/* Local model popover */}
            <div className="model-bar-popover-wrap">
              <button
                type="button"
                className={`model-bar-btn${selectedLocalIds.size > 0 ? ' active' : ''}`}
                onClick={() => { setLocalPopoverOpen(v => !v); setOnlinePopoverOpen(false); setOpenRouterPopoverOpen(false); setPeerPopoverOpen(false); }}
                title="Local — models running on your machine via Ollama (no internet required after download)"
                aria-label="Open local model picker"
                aria-haspopup="dialog"
                aria-expanded={localPopoverOpen}
              >
                {t('chat.localBtn', 'Local')}{selectedLocalIds.size > 0 && <span className="model-bar-btn-count">{selectedLocalIds.size}</span>}
              </button>
              {localPopoverOpen && createPortal(
                <div ref={localPopoverRef} className="chat-model-centered-popup" role="dialog" aria-label="Local model picker">
                  <div className="chat-online-popover-header">
                    <span>{t('chat.localModels', 'Local Models')}</span>
                    <button className="model-select-panel-close" type="button" aria-label="Close local model picker" onClick={() => setLocalPopoverOpen(false)}>✕</button>
                  </div>
                  {chatLocalModels.length > 0 && renderModelPurposeFilter(localPurposeFilter, setLocalPurposeFilter)}
                  {voiceReservedLocalCount > 0 && (
                    <div className="model-bar-popover-note">
                      Voice-reserved CPP model hidden from Chat while it is serving as Spokesperson.
                    </div>
                  )}
                  {hiddenNonChatLocalCount > 0 && (
                    <div className="model-bar-popover-note">
                      {hiddenNonChatLocalCount} local non-chat model{hiddenNonChatLocalCount === 1 ? '' : 's'} hidden here. Use the matching Create, Image, Video, Music, or setup surface.
                    </div>
                  )}
                  {chatLocalModels.length === 0 ? (
                    <div className="model-bar-popover-empty">
                      {t('chat.noLocalModels', 'No local models installed.')}{' '}
                      <button className="model-bar-popover-link" type="button" onClick={() => { onNavigateToSettings?.(); setLocalPopoverOpen(false); }}>
                        {t('chat.goToSettings', 'Go to Settings')}
                      </button>
                    </div>
                  ) : (
                    <ModelListTable
                      models={sortedLocalModels}
                      columns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'active']}
                      columnWidths={['30%', '10%', '10%', '11%', '10%', '17%', '10%']}
                      labels={{
                        model: t('chat.colModel', 'Model'),
                        route: 'Route',
                        context: t('chat.colContext', 'Context'),
                        cost: t('chat.colCostPerMtok', 'Cost /1M tok'),
                        latency: t('chat.colLatency', 'Latency'),
                        bestFor: 'Best For',
                        active: t('chat.colActive', 'Active'),
                        activeOn: t('chat.toggleOn', 'On'),
                        activeOff: t('chat.toggleOff', 'Off'),
                      }}
                      sortColumn={localTableSortColumn}
                      sortDirection={localSortDir}
                      sortableColumns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'active']}
                      onSort={handleLocalModelListSort}
                      activeIds={selectedLocalIds}
                      onRowClick={(model) => toggleLocalModel(model.id)}
                      renderModelBadges={(model) => {
                        const isSwarm = swarmActiveModelIds.has(model.id);
                        const typeLabel = model.source_class === 'local_image'
                          ? t('chat.typeImage', 'Image')
                          : model.source_class === 'local_video'
                            ? t('chat.typeVideo', 'Video')
                            : t('chat.typeLlm', 'LLM');
                        const quant = parseQuant(model.model_name);
                        return (
                          <>
                            {isSwarm && <span className="chat-swarm-badge" title="Selected by active swarm">Swarm</span>}
                            <span className="chat-online-badge chat-online-badge--unknown">{typeLabel}</span>
                            {(model.provider_type === 'llama_cpp' || isBitNet(model.model_name)) && (
                              <span
                                className="ms-quant-badge ms-quant-bitnet"
                                title={t('quant.bitnet.title', 'Runs on the local llama.cpp engine - no GPU required.')}
                              >
                                llama.cpp
                              </span>
                            )}
                            {quant && (
                              <span
                                className={`ms-quant-badge ms-quant-${quantClass(quant)}`}
                                title={t(`quant.${quant.label.toLowerCase()}.title`, `${quant.bits}-bit`)}
                              >
                                {quant.label}
                              </span>
                            )}
                          </>
                        );
                      }}
                      getBestForBadges={getModelListBadges}
                    />
                  )}
                  {/* History depth control — only shown when a llama_cpp model is active */}
                  {(() => {
                    const hasLlamaCpp = localModels.some(
                      m => selectedLocalIds.has(m.id) && m.provider_type === 'llama_cpp'
                    );
                    if (!hasLlamaCpp) {
                      return selectedLocalIds.size > 0 ? (
                        <div className="model-select-panel-footer">
                          {selectedLocalIds.size} local model{selectedLocalIds.size !== 1 ? 's' : ''} active
                        </div>
                      ) : null;
                    }
                    return (
                      <div className="model-select-panel-footer" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <label style={{ fontSize: 11, color: 'var(--color-text-muted)', fontWeight: 600 }}>
                            History Depth (llama.cpp)
                          </label>
                          <span style={{ fontSize: 11, color: 'var(--color-text-secondary)', minWidth: 70, textAlign: 'right' }}>
                            {useAllHistory ? '⚠ All turns' : localContextTurns === 0 ? 'No history' : `${localContextTurns} turns`}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0} max={50} step={5}
                          value={localContextTurns}
                          disabled={useAllHistory}
                          onChange={e => {
                            const v = parseInt(e.target.value, 10);
                            setLocalContextTurns(v);
                            localStorage.setItem('local_context_turns', String(v));
                          }}
                          style={{ width: '100%', accentColor: 'var(--color-accent, #6366f1)', opacity: useAllHistory ? 0.4 : 1 }}
                          title="Past Q&A turns to inject. 0 = none, 20 = default. Disabled when All history is checked."
                        />
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--color-text-muted)' }}>
                          <span>0 = no history</span>
                          <span>50 = max → slower</span>
                        </div>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#f87171', cursor: 'pointer', marginTop: 2 }}>
                          <input
                            type="checkbox"
                            checked={useAllHistory}
                            onChange={e => {
                              setUseAllHistory(e.target.checked);
                              localStorage.setItem('local_use_all_history', String(e.target.checked));
                            }}
                            style={{ accentColor: '#ef4444' }}
                          />
                          All available history (unsafe — may overflow context)
                        </label>
                        <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginTop: 2 }}>
                          {selectedLocalIds.size} local model{selectedLocalIds.size !== 1 ? 's' : ''} active
                        </div>
                      </div>
                    );
                  })()}
                </div>
              , document.body)}
            </div>

            {/* Online (AI Web) popover */}
            <div className="model-bar-popover-wrap">
              <button
                type="button"
                className={`model-bar-btn${[...selectedOnlineIds].some(id => !openRouterIdSet.has(id)) ? ' active' : ''}`}
                onClick={() => { setOnlinePopoverOpen(v => !v); setLocalPopoverOpen(false); setOpenRouterPopoverOpen(false); setPeerPopoverOpen(false); }}
                title="API — direct cloud AI models using your own API keys (Anthropic, OpenAI, Google, DeepSeek, etc.)"
                aria-label="Open online API model picker"
                aria-haspopup="dialog"
                aria-expanded={onlinePopoverOpen}
              >
                {t('chat.aiWeb', 'AI Web')}{(() => { const n = [...selectedOnlineIds].filter(id => !openRouterIdSet.has(id)).length; return n > 0 ? <span className="model-bar-btn-count">{n}</span> : null; })()}
              </button>
              {onlinePopoverOpen && createPortal(
                <>
                  <div
                    style={{ position: 'fixed', inset: 0, zIndex: 2147483090, background: 'rgba(0,0,0,0.75)' }}
                    onClick={() => setOnlinePopoverOpen(false)}
                  />
                <div
                  ref={onlinePopoverRef}
                  className="chat-model-centered-popup chat-online-model-popover"
                  style={{ background: '#000', backgroundColor: '#000' }}
                  role="dialog"
                  aria-label="Online API model picker"
                >
                  <div className="chat-online-popover-header">
                    <span>{t('chat.addApiModels', 'Add API Models to Chat')}</span>
                    <button className="model-select-panel-close" type="button" aria-label="Close online API model picker" onClick={() => setOnlinePopoverOpen(false)}>✕</button>
                  </div>
                  <div className="chat-online-tabs">
                    <span className="chat-online-tab chat-online-tab--active">
                      {t('chat.apisTab', 'APIs')}{totalOnlineCount > 0 && <span className="chat-online-tab-count">{totalOnlineCount}</span>}
                    </span>
                  </div>
                  {onlineModels.length > 0 && renderModelPurposeFilter(onlinePurposeFilter, setOnlinePurposeFilter)}
                  {visibleOnlineModels.length === 0 ? (
                    <div className="model-bar-popover-empty">
                      {t('chat.noApiModels', 'No API models configured. Go to Settings → Models to add some.')}{' '}
                      <button className="model-bar-popover-link" type="button" onClick={() => { onNavigateToSettings?.(); setOnlinePopoverOpen(false); }}>
                        {t('chat.goToSettings', 'Go to Settings')}
                      </button>
                    </div>
                  ) : (
                    <ModelListTable
                      models={visibleOnlineModels}
                      columns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'test', 'active']}
                      columnWidths={['28%', '9%', '9%', '11%', '9%', '9%', '12%', '9%']}
                      labels={{
                        model: t('chat.colModel', 'Model'),
                        route: 'Route',
                        context: t('chat.colContext', 'Context'),
                        cost: t('chat.colCostPerMtok', 'Cost /1M tok'),
                        latency: t('chat.colLatency', 'Latency'),
                        bestFor: 'Best For',
                        test: t('chat.colTest', 'Test'),
                        active: t('chat.colActive', 'Active'),
                        testOk: t('chat.testOk', 'OK'),
                        testFail: t('chat.testFail', 'Fail'),
                        activeOn: t('chat.toggleOn', 'On'),
                        activeOff: t('chat.toggleOff', 'Off'),
                      }}
                      sortColumn={chatOnlineTableSortColumn}
                      sortDirection={chatOnlineSortDir}
                      sortableColumns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'test', 'active']}
                      onSort={handleChatModelListSort}
                      activeIds={selectedOnlineIds}
                      onRowClick={(model) => toggleOnlineModel(model.id)}
                      renderModelBadges={(model) => (
                        swarmActiveModelIds.has(model.id)
                          ? <span className="chat-swarm-badge" title="Selected by active swarm">Swarm</span>
                          : null
                      )}
                      getBestForBadges={getModelListBadges}
                      getTestStatus={(model) => modelTestStatus[model.id]}
                      onTestModel={(model, event) => handleTestModelKey(model.id, event)}
                      testButtonTitle={t('chat.testApiKeyTitle', 'Test API key for this model')}
                    />
                  )}
                  {selectedOnlineIds.size > 0 && (
                    <div className="model-select-panel-footer">
                      {selectedOnlineIds.size} model{selectedOnlineIds.size !== 1 ? 's' : ''} active in chat
                    </div>
                  )}
                </div>
              </>
              , document.body)}
            </div>

            {/* OpenRouter popover */}
            <div className="model-bar-popover-wrap">
              <button
                type="button"
                className={`model-bar-btn${openRouterModels.some(m => selectedOnlineIds.has(m.id)) ? ' active' : ''}`}
                title="OpenRouter — access 200+ models through a single API key"
                onClick={() => { setOpenRouterPopoverOpen(v => !v); setLocalPopoverOpen(false); setOnlinePopoverOpen(false); setPeerPopoverOpen(false); }}
                aria-label="Open OpenRouter model picker"
                aria-haspopup="dialog"
                aria-expanded={openRouterPopoverOpen}
              >
                OpenRouter{(() => { const n = openRouterModels.filter(m => selectedOnlineIds.has(m.id)).length; return n > 0 ? <span className="model-bar-btn-count">{n}</span> : null; })()}
              </button>
              {openRouterPopoverOpen && createPortal(
                <>
                  <div style={{ position: 'fixed', inset: 0, zIndex: 2147483090, background: 'rgba(0,0,0,0.75)' }} onClick={() => setOpenRouterPopoverOpen(false)} />
                  <div ref={openRouterPanelRef} className="chat-model-centered-popup chat-online-model-popover" style={{ background: '#000' }} onMouseDown={e => e.stopPropagation()} role="dialog" aria-label="OpenRouter model picker">
                    <div className="chat-online-popover-header">
                      <span>OpenRouter Models</span>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <button className="model-bar-popover-link" type="button" onClick={() => { onNavigateToSettings?.(); setOpenRouterPopoverOpen(false); }}>Add / Settings</button>
                        <button className="model-select-panel-close" type="button" aria-label="Close OpenRouter model picker" onClick={() => setOpenRouterPopoverOpen(false)}>✕</button>
                      </div>
                    </div>
                    {openRouterModels.length > 0 && renderModelPurposeFilter(openRouterPurposeFilter, setOpenRouterPurposeFilter)}
                    {openRouterModels.length === 0 ? (
                      <div className="model-bar-popover-empty">No OpenRouter models — add an OpenRouter API key in Settings to access 200+ models.</div>
                    ) : (
                      <ModelListTable
                        models={sortedOpenRouterModels}
                        columns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'active']}
                        columnWidths={['30%', '9%', '9%', '12%', '9%', '12%', '9%']}
                        labels={{
                          model: t('chat.colModel', 'Model'),
                          route: 'Route',
                          context: t('chat.colContext', 'Context'),
                          cost: t('chat.colCostPerMtok', 'Cost /1M tok'),
                          latency: t('chat.colLatency', 'Latency'),
                          bestFor: 'Best For',
                          active: t('chat.colActive', 'Active'),
                          activeOn: t('chat.toggleOn', 'On'),
                          activeOff: t('chat.toggleOff', 'Off'),
                        }}
                        sortColumn={openRouterTableSortColumn}
                        sortDirection={orSortDir}
                        sortableColumns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'active']}
                        onSort={handleOpenRouterModelListSort}
                        activeIds={selectedOnlineIds}
                        onRowClick={(model) => toggleOnlineModel(model.id)}
                        getBestForBadges={getModelListBadges}
                      />
                    )}
                    {openRouterModels.filter(m => selectedOnlineIds.has(m.id)).length > 0 && (
                      <div className="model-select-panel-footer">
                        {openRouterModels.filter(m => selectedOnlineIds.has(m.id)).length} OpenRouter model{openRouterModels.filter(m => selectedOnlineIds.has(m.id)).length !== 1 ? 's' : ''} active in chat
                      </div>
                    )}
                  </div>
                </>,
                document.body
              )}
            </div>

            {/* Peer popover */}
            <div className="model-bar-popover-wrap">
              <button
                type="button"
                className={`model-bar-btn${selectedPeerId ? ' active' : ''}`}
                onClick={() => { setPeerPopoverOpen(v => !v); setLocalPopoverOpen(false); setOnlinePopoverOpen(false); setOpenRouterPopoverOpen(false); }}
                title="Peer — models shared by a connected P2P Collaborate session partner"
                aria-label="Open peer model picker"
                aria-haspopup="dialog"
                aria-expanded={peerPopoverOpen}
              >
                {t('chat.peer', 'Peer')}{selectedPeerId && <span className="model-bar-btn-count">1</span>}
              </button>
              {peerPopoverOpen && createPortal(
                <div
                  ref={peerPopoverRef}
                  className="chat-model-centered-popup"
                  role="dialog"
                  aria-label="Peer model picker"
                >
                  <div className="chat-online-popover-header">
                    <span>{t('chat.peerBridgeModels', 'Peer / Bridge Models')}</span>
                    <button className="model-select-panel-close" type="button" aria-label="Close peer model picker" onClick={() => setPeerPopoverOpen(false)}>✕</button>
                  </div>
                  {peerModels.length > 0 && renderModelPurposeFilter(peerPurposeFilter, setPeerPurposeFilter)}
                  {peerModels.length === 0 ? (
                    <div className="model-bar-popover-empty">
                      {t('chat.noModels', 'No models configured')}{' '}
                      <button className="model-bar-popover-link" type="button" onClick={() => { onNavigateToSettings?.(); setPeerPopoverOpen(false); }}>
                        {t('chat.goToSettings', 'Go to Settings')}
                      </button>
                    </div>
                  ) : (
                    <ModelListTable
                      models={sortedPeerModels}
                      columns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'active']}
                      columnWidths={['32%', '10%', '10%', '11%', '10%', '17%', '10%']}
                      labels={{
                        model: t('chat.colModel', 'Model'),
                        route: 'Route',
                        context: t('chat.colContext', 'Context'),
                        cost: t('chat.colCostPerMtok', 'Cost /1M tok'),
                        latency: t('chat.colLatency', 'Latency'),
                        bestFor: 'Best For',
                        active: t('chat.colActive', 'Active'),
                        activeOn: t('chat.toggleOn', 'On'),
                        activeOff: t('chat.toggleOff', 'Off'),
                      }}
                      sortColumn={peerTableSortColumn}
                      sortDirection={peerSortDir}
                      sortableColumns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'active']}
                      onSort={handlePeerModelListSort}
                      isActive={(model) => selectedPeerId === model.id}
                      onRowClick={(model) => { setSelectedPeerId(model.id); setPeerPopoverOpen(false); }}
                      renderModelBadges={(model) => (
                        model.health_status && model.health_status !== 'online'
                          ? <span className="model-bar-offline-badge">{model.health_status}</span>
                          : null
                      )}
                      getBestForBadges={getModelListBadges}
                    />
                  )}
                </div>
              , document.body)}
            </div>

            {/* ── Swarms button — sits next to Local / AI Web / Peer ── */}
            <div style={{ position: 'relative' }} ref={swarmDropdownRef}>
              <button
                type="button"
                className={`model-bar-btn${activeSwarmId ? ' active' : ''}`}
                title="Load or manage saved swarm presets"
                onClick={() => setSwarmDropdownOpen(v => !v)}
                aria-label="Open saved swarm picker"
                aria-haspopup="menu"
                aria-expanded={swarmDropdownOpen}
              >
                ⚡ Swarms{savedSwarms.length > 0 && <span className="model-bar-btn-count">{savedSwarms.length}</span>}
              </button>

              {swarmDropdownOpen && createPortal(
                <div ref={swarmPopoverRef} role="menu" aria-label="Saved swarm presets" style={{
                  position: 'fixed',
                  top: (swarmDropdownRef.current?.getBoundingClientRect().bottom ?? 0) + 6,
                  left: Math.max(8, Math.min(swarmDropdownRef.current?.getBoundingClientRect().left ?? 0, window.innerWidth - 260 - 8)),
                  zIndex: 2147483100,
                  background: 'var(--color-bg-surface)',
                  border: '1px solid var(--color-border-active)',
                  borderRadius: 8, minWidth: 260,
                  boxShadow: '0 8px 32px rgba(0,0,0,0.5)', overflow: 'hidden'
                }}>
                  {savedSwarms.length === 0 ? (
                    <div style={{ padding: '12px 14px', fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      No saved swarms yet.<br />Select models and click <strong>+ Create Swarm</strong> in the pill bar.
                    </div>
                  ) : (
                    savedSwarms.map(s => (
                      <div key={s.id} style={{ display: 'flex', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid rgba(255,255,255,0.04)', gap: 8 }}
                        onMouseEnter={e => (e.currentTarget.style.background = 'rgba(91,110,245,0.08)')}
                        onMouseLeave={e => (e.currentTarget.style.background = '')}
                      >
                        <button type="button" role="menuitem" className="model-swarm-menu-btn" aria-label={`Load swarm preset ${s.name}`} style={{ flex: 1, textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', color: activeSwarmId === s.id ? 'var(--color-accent)' : 'var(--color-text-primary)', fontSize: 13, fontWeight: activeSwarmId === s.id ? 700 : 400, padding: 0 }}
                          onClick={() => { loadSwarm(s.id); setSwarmDropdownOpen(false); }}
                        >
                          {activeSwarmId === s.id ? '✓ ' : ''}{s.name}
                          <span style={{ fontSize: 11, color: 'var(--color-text-dim)', marginLeft: 6 }}>{s.member_count} model{s.member_count !== 1 ? 's' : ''}</span>
                        </button>
                        <button type="button" role="menuitem" className="model-swarm-delete-btn" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-error)', fontSize: 13, padding: '0 4px', opacity: 0.6 }}
                          title="Delete this swarm preset"
                          aria-label={`Delete swarm preset ${s.name}`}
                          onClick={e => { e.stopPropagation(); deleteChatSwarm(s.id); }}
                        >×</button>
                      </div>
                    ))
                  )}
                </div>,
                document.body
              )}
            </div>

            {/* ── Clean Mode toggle — inline with model type tabs ── */}
            <CleanModeToggle />
          </div>
          </div>{/* end model-bar-right */}
        </div>

        {/* Active model pills + live stop button */}
        {activeModels.length > 0 && (
          <div className="model-active-pills">
            {activeModels.map(m => {
              const isLocal = m.source_class.startsWith('local_');
              const srcKey = isLocal ? 'local' : m.source_class === 'online_api' ? 'api' : 'peer';
              const srcLabel = isLocal ? (PROVIDER_LABELS[m.provider_type] ?? 'LOCAL') : m.source_class === 'online_api' ? getApiSourceLabel(m) : 'PEER';
              const isVideo = m.source_class === 'local_video';
              const isQualityOpen = videoQualityOpenId === m.id;
              const role = chainMode && !isVideo ? (chainRoles[m.id] ?? 'respond') : null;
              const llamaCppProfile = getLlamaCppLaunchProfile(m);
              return (
                <span key={m.id} className={`model-pill model-pill--${srcKey}${isVideo ? ' model-pill--video' : ''}${m.id === spokespersonModelId ? ' model-pill--spokesperson' : ''}`}>
                  <span className="model-pill-source">{srcLabel}</span>
                  {m.id === spokespersonModelId && (
                    <span className="model-pill-spokesperson-badge" title="Voice Spokesperson — synthesizes all Chat responses and speaks back to you">🎤 Spokesperson</span>
                  )}
                  {m.display_name}
                  {llamaCppProfile && (
                    <span
                      className={`model-pill-load model-pill-load--${llamaCppProfile.load_lane}`}
                      title={llamaCppLaneTitle(llamaCppProfile)}
                    >
                      {llamaCppLaneLabel(llamaCppProfile)}
                    </span>
                  )}
                  {role && (
                    <button
                      type="button"
                      className="model-pill-chain-role"
                      title="Click to change role"
                      aria-label={`Change ${m.display_name} chain role`}
                      onClick={e => { e.stopPropagation(); toggleChainRole(m.id); }}
                    >
                      {CHAIN_ROLE_LABELS[role]}
                    </button>
                  )}
                  {isVideo && (
                    <button
                      type="button"
                      className={`model-pill-settings${isQualityOpen ? ' model-pill-settings--open' : ''}`}
                      title="Video quality settings"
                      aria-label={`Open video quality settings for ${m.display_name}`}
                      onClick={e => {
                        e.stopPropagation();
                        if (isQualityOpen) {
                          setVideoQualityOpenId(null);
                        } else {
                          setVideoQualityAnchor((e.currentTarget.closest('.model-pill') as HTMLElement)?.getBoundingClientRect() ?? null);
                          setVideoQualityOpenId(m.id);
                        }
                      }}
                    >
                      ⚙
                    </button>
                  )}
                  {!isVideo && srcKey !== 'peer' && (
                    <span className="model-pill-instances" title="Parallel instances — run this model N times per prompt">
                      <button type="button" className="model-pill-inst-btn" aria-label={`Decrease ${m.display_name} instance count`} onClick={e => { e.stopPropagation(); adjustInstanceCount(m.id, -1); }} disabled={isExecuting || (instanceCounts[m.id] ?? 1) <= 1}>▼</button>
                      <span className="model-pill-inst-count">{instanceCounts[m.id] ?? 1}</span>
                      <button type="button" className="model-pill-inst-btn" aria-label={`Increase ${m.display_name} instance count`} onClick={e => { e.stopPropagation(); adjustInstanceCount(m.id, +1); }} disabled={isExecuting || (instanceCounts[m.id] ?? 1) >= (isLocal ? 3 : 8)}>▲</button>
                    </span>
                  )}
                  <button type="button" className="model-pill-remove" onClick={() => removePill(m.id)} title="Remove" aria-label={`Remove ${m.display_name} from chat`} disabled={isExecuting}>{t('chat.dismiss', '×')}</button>
                </span>
              );
            })}
            {activeModels.some(m => m.provider_type === 'llama_cpp' || isBitNet(m.model_name)) && (
              <label className="model-pill-load-pref" title="Controls how More AI asks llama.cpp models to load on the next start or model switch.">
                <span>Load</span>
                <select
                  value={llamaCppLoadPreference}
                  onChange={e => handleLlamaCppLoadPreferenceChange(e.target.value as LlamaCppLoadPreference)}
                  disabled={isExecuting}
                >
                  {LLAMA_CPP_LOAD_PREFERENCE_OPTIONS.map(option => (
                    <option key={option.value} value={option.value} title={option.title}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {/* Swarm active badge */}
            {activeSwarmName && !swarmModified && (
              <span style={{ fontSize: 11, color: 'var(--color-success)', alignSelf: 'center', marginLeft: 6, fontWeight: 600 }}>
                ⚡ {activeSwarmName}
              </span>
            )}
            {/* Update swarm — shown when loaded swarm has drifted */}
            {activeSwarmId && swarmModified && (
              <button
                className="btn-chain-mode"
                style={{ background: 'rgba(251,191,36,0.15)', borderColor: 'rgba(251,191,36,0.4)', color: '#fbbf24' }}
                title="Save current model lineup back to this swarm"
                onClick={updateCurrentSwarm}
                disabled={isExecuting}
              >
                Update "{activeSwarmName}"
              </button>
            )}
            {/* Create swarm — shown when pills populated and no swarm loaded */}
            {!activeSwarmId && activeModels.length > 0 && (
              <button
                className="btn-chain-mode"
                style={{ background: 'rgba(91,110,245,0.15)', borderColor: 'rgba(91,110,245,0.4)', color: 'var(--color-accent)' }}
                title="Save this model lineup as a named swarm preset"
                onClick={() => { setSwarmCreateOpen(true); setSwarmNameInput(''); setSwarmSaveError(null); }}
                disabled={isExecuting}
              >
                + Create Swarm
              </button>
            )}
            {/* Chain mode toggle — only when 2+ chat models are active */}
            {activeModels.filter(m => m.source_class !== 'local_video').length >= 2 && !isExecuting && (
              <button
                className={`btn-chain-mode${chainMode ? ' btn-chain-mode--on' : ''}`}
                onClick={() => setChainMode(v => !v)}
                title={chainMode ? 'Switch to Parallel mode (all models respond at once)' : 'Switch to Chain mode (models run sequentially, each seeing prior responses)'}
              >
                {chainMode ? '🔗 Chain' : '⚡ Parallel'}
              </button>
            )}
            {/* Video quality popover — anchors to the clicked model pill */}
            {videoQualityOpenId && videoQualityAnchor && (() => {
              const vidModel = activeModels.find(m => m.id === videoQualityOpenId);
              if (!vidModel) return null;
              const display = videoDisplayMap[videoQualityOpenId] ?? defaultDisplayState();
              return (
                <VideoQualityPanel
                  model={vidModel}
                  displayState={display}
                  onChange={(next, _resolved) => {
                    setVideoDisplayMap(prev => ({ ...prev, [videoQualityOpenId]: next }));
                  }}
                  onClose={() => setVideoQualityOpenId(null)}
                  anchorRect={videoQualityAnchor}
                />
              );
            })()}
          </div>
        )}

        {/* ── Create Swarm dialog ── */}
        {swarmCreateOpen && (
          <div style={{ position: 'fixed', inset: 0, zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.7)' }}
            onClick={e => { if (e.target === e.currentTarget) setSwarmCreateOpen(false); }}>
            <div style={{ background: 'var(--color-bg-surface)', border: '1px solid var(--color-border-active)', borderRadius: 10, padding: 24, width: 360, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--color-text-primary)' }}>Save Swarm Preset</div>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                {activeModels.length} model{activeModels.length !== 1 ? 's' : ''} will be saved: {activeModels.map(m => m.display_name).join(', ')}
              </div>
              <input
                autoFocus
                type="text"
                placeholder="Swarm name…"
                value={swarmNameInput}
                onChange={e => setSwarmNameInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') saveNewSwarm(); if (e.key === 'Escape') setSwarmCreateOpen(false); }}
                style={{ background: 'var(--color-bg-input)', border: '1px solid var(--color-border)', borderRadius: 6, padding: '8px 10px', color: 'var(--color-text-primary)', fontSize: 13, outline: 'none' }}
              />
              {swarmSaveError && <div style={{ color: 'var(--color-error)', fontSize: 12 }}>{swarmSaveError}</div>}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button className="ide-btn-secondary" onClick={() => setSwarmCreateOpen(false)}>Cancel</button>
                <button className="ide-btn-primary" onClick={saveNewSwarm} disabled={!swarmNameInput.trim()}>Save Swarm</button>
              </div>
            </div>
          </div>
        )}

        {/* ── Plan/Chat tab strip — only shown when a plan session is active ── */}
        {pipelineSession && (
          <div className="chat-plan-tabs">
            <button
              className={`chat-plan-tab${!showPipelinePanel ? ' chat-plan-tab--active' : ''}`}
              onClick={() => setShowPipelinePanel(false)}
            >💬 Chat</button>
            <button
              className={`chat-plan-tab${showPipelinePanel ? ' chat-plan-tab--active' : ''}`}
              onClick={() => setShowPipelinePanel(true)}
            >📋 Plan</button>
          </div>
        )}

        {/* ── Content Area ── */}
        {showPipelinePanel && pipelineSession ? (
          <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <ChatPipelinePanel
              session={pipelineSession}
              selectedModelIds={activeModelIds}
              onSendToChat={text => {
                setPrompt(text);
                setShowPipelinePanel(false);
                setTimeout(() => promptInputRef.current?.focus(), 60);
              }}
              onClose={() => {
                setShowPipelinePanel(false);
                setPipelineSession(null);
              }}
            />
          </div>
        ) : models.length === 0 ? (
          <div className="chat-onboarding-empty">
            <h2>{t('chat.welcomeTitle', 'Welcome to More AI')}</h2>
            <p>{t('chat.welcomeNoModels', "You don't have any active models configured yet.")}</p>
            <p>{t('chat.welcomeHeadOver', 'Head over to the')} <strong>AI</strong> {t('chat.welcomeTabConnect', 'tab to connect your first provider.')}</p>
          </div>
        ) : isHistorical ? (
          <div className="chat-thread chat-thread--historical" ref={setThreadRef}>
            {historicalTurns.length === 0 ? (
              <div className="chat-thread-empty"><p>{t('chat.noMessages', 'No messages in this conversation.')}</p></div>
            ) : (
              historicalTurns.map((turn, tIdx) => {
                const isLast = tIdx === historicalTurns.length - 1;
                return (
                <div key={turn.sessionId} className="chat-turn">
                  <div className="chat-user-message">
                    <span className="chat-user-label">{t('chat.you', 'You')}</span>
                    <div className="chat-user-text">{turn.userMessage}</div>
                  </div>
                  <div className="chat-ai-responses">
                    {turn.modelRecords.map(model => {
                      const resp = turn.responses.find(r => r.model_id === model.id);
                      return (
                        <div key={model.id} className="chat-response-model-group">
                          <div className="chat-response-model-header">
                            <span className="chat-response-model-badge">{model.display_name}</span>
                          </div>
                          <ResponsePanel
                            model={model}
                            sessionId={turn.sessionId}
                            isHistorical={true}
                            initialContent={resp?.content}
                            initialStatus={resp?.status as any}
                            initialError={resp?.error_message}
                          />
                        </div>
                      );
                    })}
                    {isLast && consensusResult && (
                      <div className="chat-consensus-wrapper">
                        <ConsensusPanel result={consensusResult} onClose={() => setConsensusResult(null)} />
                      </div>
                    )}
                  </div>
                </div>
              )})
            )}
          </div>
        ) : columnModels.length > 1 ? (
          /* ── Multi-model: one persistent column per model ────────────────── */
          /* All turns accumulate inside each model's column. Expand ⊞ button  */
          /* focuses one column full-width so you can read it without distraction. */
          <div className={`chat-columns-wrap${expandedModelId ? ' chat-columns-wrap--has-expanded' : ''}`}>
            {columnModels.map(model => {
                const isHidden = expandedModelId !== null && expandedModelId !== model.id;
                const isLocal = model.source_class.startsWith('local_');
                const srcKey  = isLocal ? 'local' : model.source_class === 'online_api' ? 'api' : 'peer';
                const srcLabel = isLocal ? (PROVIDER_LABELS[model.provider_type] ?? 'LOCAL') : model.source_class === 'online_api' ? getApiSourceLabel(model) : 'PEER';
                return (
                  <ModelScrollColumn
                    key={model.id}
                    expanded={expandedModelId === model.id}
                    hidden={isHidden}
                    onExpand={() => setExpandedModelId(id => id === model.id ? null : model.id)}
                    onCopy={() => copyModelResponses(model)}
                    header={<>
                      <span className="chat-response-model-badge">{model.display_name}</span>
                      <span className={`chat-response-source-badge chat-response-source-badge--${srcKey}`}>{srcLabel}</span>
                    </>}
                  >
                    {turns.map(turn => {
                      const m = turn.models.find(tm => tm.id === model.id);
                      if (!m) return null;
                      const effectiveSessionId = turn.chainSessionIds?.[model.id] ?? turn.sessionId;
                      return (
                        <div key={turn.sessionId} className="chat-col-turn">
                          {turn.userMessage && turn.userMessage !== '__CONTINUE__' && (
                            <div className="chat-col-user-msg">{turn.userMessage}</div>
                          )}
                          {turn.userMessage === '__CONTINUE__' && (
                            <div className="chat-continue-indicator">continuing…</div>
                          )}
                          {m.source_class === 'local_video' ? (
                            <VideoResponsePanel
                              model={m}
                              sessionId={effectiveSessionId}
                              prompt={turn.userMessage}
                            />
                          ) : (
                            <ResponsePanel
                              model={m}
                              sessionId={effectiveSessionId}
                              isHistorical={false}
                              warmingHint={warmingModelIds.has(m.id)}
                              onRetry={turn.sessionId === activeSessionId ? () => handleRetry(model.id) : undefined}
                              onStop={turn.sessionId === activeSessionId && isExecuting ? () => handleCancelModel(effectiveSessionId, m.id) : undefined}
                            />
                          )}
                        </div>
                      );
                    })}
                  </ModelScrollColumn>
                );
              })}
          </div>
        ) : (
          /* ── Single model or chain: classic stacked layout ───────────────── */
          <div className="chat-thread" ref={setThreadRef}>
            {turns.length === 0 ? (
              <div className="chat-thread-empty">
                <p>{(selectedLocalIds.size > 0 || selectedOnlineIds.size > 0) ? 'Start chatting.' : 'Select a model above and start chatting.'}</p>
              </div>
            ) : (
              turns.map(turn => (
                <div key={turn.sessionId} className={`chat-turn${turn.isChain ? ' chat-turn--chain' : ''}`}>
                  <div className="chat-user-message">
                    <span className="chat-user-label">{t('chat.you', 'You')}</span>
                    {turn.isChain && (
                      <span className="chat-chain-badge">
                        Chain: {turn.models.map((m, i) => {
                          const role = turn.chainRoles?.[m.id];
                          return `${i + 1}. ${m.display_name}${role && role !== 'respond' ? ` (${CHAIN_ROLE_LABELS[role as ChainRole]})` : ''}`;
                        }).join(' → ')}
                      </span>
                    )}
                    {turn.attachments?.filter(a => a.kind === 'image' && a.dataUrl).map(att => (
                      <img key={att.id} src={att.dataUrl} className="chat-user-image-thumb" alt={att.name} title={att.name} />
                    ))}
                    {turn.attachments?.filter(a => a.kind !== 'image').map(att => (
                      <div key={att.id} className="chat-user-file-pill">
                        <span>{att.kind === 'audio' ? '🎵' : att.kind === 'video' ? '🎬' : '📄'}</span>
                        <span>{att.name}</span>
                      </div>
                    ))}
                    {turn.userMessage && turn.userMessage !== '__CONTINUE__' && (
                      <div className="chat-user-text">{turn.userMessage}</div>
                    )}
                    {turn.userMessage === '__CONTINUE__' && (
                      <div className="chat-continue-indicator">continuing…</div>
                    )}
                  </div>
                  <div className={`chat-ai-responses${turn.isChain ? ' chat-ai-responses--chain' : ''}`}>
                    {turn.models.map((model, idx) => {
                      const isLocal = model.source_class.startsWith('local_');
                      const srcKey  = isLocal ? 'local' : model.source_class === 'online_api' ? 'api' : 'peer';
                      const srcLabel = isLocal ? (PROVIDER_LABELS[model.provider_type] ?? 'LOCAL') : model.source_class === 'online_api' ? getApiSourceLabel(model) : 'PEER';
                      const effectiveSessionId = turn.chainSessionIds?.[model.id] ?? turn.sessionId;
                      const roleLabel = turn.chainRoles?.[model.id];
                      return (
                        <div key={model.id} className="chat-response-model-group">
                          {turn.isChain && idx > 0 && (
                            <div className="chat-chain-arrow">↓</div>
                          )}
                          <div className="chat-response-model-header">
                            {turn.isChain && (
                              <span className="chat-chain-seq">{idx + 1}</span>
                            )}
                            <span className="chat-response-model-badge">{model.display_name}</span>
                            <span className={`chat-response-source-badge chat-response-source-badge--${srcKey}`}>{srcLabel}</span>
                            {roleLabel && roleLabel !== 'respond' && (
                              <span className="chat-chain-role-badge">{CHAIN_ROLE_LABELS[roleLabel as ChainRole]}</span>
                            )}
                          </div>
                          {model.source_class === 'local_video' ? (
                            <VideoResponsePanel
                              model={model}
                              sessionId={effectiveSessionId}
                              prompt={turn.userMessage}
                            />
                          ) : (
                            <ResponsePanel
                              model={model}
                              sessionId={effectiveSessionId}
                              isHistorical={false}
                              warmingHint={warmingModelIds.has(model.id)}
                              onRetry={turn.sessionId === activeSessionId ? () => handleRetry(model.id) : undefined}
                              onStop={turn.sessionId === activeSessionId && isExecuting ? () => handleCancelModel(effectiveSessionId, model.id) : undefined}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        <ExecutionTrace />

        {/* ── Execution Summary Panel — shown after stream:done (Task 6) ── */}
        {showExecSummary && execSummarySessionId && (
          <div style={{ margin: '0 0.5rem' }}>
            <ExecutionSummaryPanel
              sessionId={execSummarySessionId}
              autoLoad
              cleanModeActive={false}
              onViewTrace={(_sid) => {
                // Navigate to Run Intel execution traces tab
                // (best-effort: emit a custom event that App.tsx can catch)
                window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'execution' }));
              }}
            />
          </div>
        )}

        {contextTrimInfo && (
          <div className="chat-context-trim-notice">
            <span>
              {t('chat.contextTrimmed', 'Context trimmed:')} {contextTrimInfo.sent} {t('chat.contextTrimOf', 'of')} {contextTrimInfo.avail} {t('chat.contextTrimEntries', 'history entries sent (budget limit)')}
            </span>
            <button className="chat-context-trim-close" type="button" onClick={() => setContextTrimInfo(null)} title={t('chat.dismiss', '×')} aria-label="Dismiss context trim notice">✕</button>
          </div>
        )}

        {error && (
          <div style={{ margin: '0.5rem 1rem 0' }}>
            <ErrorBanner error={parseTrierError(error)} onDismiss={() => setError(null)} />
          </div>
        )}

        {/* ── Local Context Budget Gauge ── */}
        {localTokenEstimate && (
          <div className={`llm-ctx-gauge${
            localTokenEstimate.percent >= 95 ? ' llm-ctx-gauge--danger'
            : localTokenEstimate.percent >= 80 ? ' llm-ctx-gauge--warn'
            : ''
          }`}>
            <div className="llm-ctx-gauge-track">
              <div
                className="llm-ctx-gauge-fill"
                style={{ width: `${Math.min(localTokenEstimate.percent, 100)}%` }}
              />
            </div>
            <span className="llm-ctx-gauge-text">
              ~{localTokenEstimate.estimated.toLocaleString()} / {localTokenEstimate.ctx_size.toLocaleString()} tokens
              {' '}({Math.round(localTokenEstimate.percent)}%)
              {localTokenEstimate.turns > 0 && ` · ${localTokenEstimate.turns} turns`}
              {localTokenEstimate.percent >= 95 && ' ⚠ Near limit — reduce History Depth or increase Context Size'}
              {localTokenEstimate.percent >= 80 && localTokenEstimate.percent < 95 && ' · High usage'}
            </span>
          </div>
        )}

        {/* ── Prompt Bar ── */}
        <div className={`chat-prompt-bar${isDragging ? ' chat-prompt-bar--dragging' : ''}`}>
          {/* Attachment size warning */}
          {attachWarn && (
            <div className="chat-attach-warn">
              {attachWarn}
              <button type="button" onClick={() => setAttachWarn(null)} className="chat-attach-warn-dismiss" aria-label="Dismiss attachment warning">×</button>
            </div>
          )}
          {/* ── Media Bridge status banner ─────────────────────────────────── */}
          {mediaBridgePhase !== 'idle' && (
            <div className="media-bridge-banner">
              {mediaBridgePhase === 'describing' ? (
                <>
                  <span className="media-bridge-spinner" />
                  <span>
                    <strong>Analyzing attachment…</strong>
                    {mediaBridgeDescriber && <> — {mediaBridgeDescriber} is describing the image for other agents</>}
                  </span>
                </>
              ) : (
                <>
                  <span className="media-bridge-spinner" />
                  <span><strong>Sending responses…</strong> — all agents now have the visual description</span>
                </>
              )}
            </div>
          )}

          {/* Attachment previews */}
          {attachments.length > 0 && (
            <div className="chat-attachments">
              {attachments.map(att => {
                // Compute vision badge for image attachments when multiple models are active
                // In render scope, derive non-video active models same way as handleSubmitWithPrompt
                const activeChatModels = activeModels.filter(m => m.source_class !== 'local_video');
                let visionBadge: ReactNode = null;
                if ((att.mediaClass === 'image' || att.kind === 'image') && activeChatModels.length > 1) {
                  const caps = getSwarmMediaCapabilities(activeChatModels);
                  if (caps.noVision) {
                    visionBadge = <span className="att-badge att-badge--warn" title="No agent can view this image">⚠️ No vision agent</span>;
                  } else if (caps.mixedVision) {
                    visionBadge = (
                      <span className="att-badge att-badge--partial" title={`${caps.visionModels.map(m => m.display_name).join(', ')} can view; others get a description`}>
                        👁️ {caps.visionModels.length}/{activeChatModels.length} agents
                      </span>
                    );
                  } else {
                    visionBadge = <span className="att-badge att-badge--ok" title="All agents can view this image">👁️ All agents</span>;
                  }
                }
                return (
                  <div key={att.id} className={`attachment-pill attachment-pill--${att.kind}`}>
                    {att.dataUrl && (
                      <img src={att.dataUrl} className="attachment-thumb" alt={att.name} />
                    )}
                    {!att.dataUrl && (
                      <span className="attachment-icon">
                        {att.kind === 'audio' ? '🎵' : att.kind === 'video' ? '🎬' : att.kind === 'document' ? '📄' : '📝'}
                      </span>
                    )}
                    <span className="attachment-name" title={att.name}>{att.name}</span>
                    <span className="attachment-size">{formatAttachmentSize(att.size)}</span>
                    {visionBadge}
                    <button className="attachment-remove" type="button" onClick={() => removeAttachment(att.id)} title="Remove" aria-label={`Remove attachment ${att.name}`}>{t('chat.dismiss', '×')}</button>
                  </div>
                );
              })}
            </div>
          )}

          <textarea
            ref={promptInputRef}
            className="chat-prompt-input"
            placeholder={
              models.length === 0
                ? t('chat.placeholderNoModel', 'Configure a model in the AI tab first...')
                : isHistorical
                  ? t('chat.placeholderHistorical', "Viewing a past conversation — click 'Back to Chat' to continue.")
                  : activeModelIds.length === 0
                    ? t('chat.placeholderNoActive', 'Select a model from the bar above...')
                    : activeIntentPlaceholder
            }
            value={prompt}
            onChange={e => !isHistorical && setPrompt(e.target.value)}
            disabled={isHistorical || models.length === 0}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSubmit(); }
            }}
            onPaste={!isHistorical && !isExecuting ? handlePromptPaste : undefined}
          />
          <div className="chat-prompt-controls">
            {isHistorical ? (
              <>
                {hasCopyableContent && (
                  <button className="btn-copy-chat" onClick={copyConversation} title="Copy entire conversation">
                    {copiedConversation ? t('chat.copied', 'Copied!') : t('chat.copy', 'Copy')}
                  </button>
                )}
                {hasCopyableContent && (
                  <button className="btn-save-md" onClick={saveConversationAsMd} title="Save conversation as Markdown file">
                    {savedConversation ? t('chat.saved', 'Saved!') : t('chat.saveMd', 'Save MD')}
                  </button>
                )}
                {hasCopyableContent && (
                  <button className="btn-save-pdf" onClick={saveConversationAsPdf} title="Print / Save conversation as PDF" disabled={printingPdf}>
                    {printingPdf ? t('chat.opening', 'Opening…') : t('chat.savePdf', 'Save PDF')}
                  </button>
                )}
                <button className="btn-new-chat" onClick={exitHistoricalView}>{t('chat.backToChat', 'Back to Chat')}</button>
              </>
            ) : (
              <>
                <button
                  className="btn-attach"
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach — add images, documents, or files to your message"
                  disabled={models.length === 0}
                >
                  +
                </button>
                <DebugContextButton
                  attached={debugContextAttached}
                  onAttach={() => setDebugContextAttached(true)}
                  onDetach={() => setDebugContextAttached(false)}
                />
                {/* ── Drop-up: Copy / Save MD / Save PDF / Prior Chats ── */}
                <div style={{ position: 'relative', display: 'inline-block' }}>
                  {showActionsMenu && (
                    <>
                      {/* backdrop to close on outside click */}
                      <div style={{ position: 'fixed', inset: 0, zIndex: 998 }} onClick={() => { setShowActionsMenu(false); setShowPriorChatsMenu(false); }} />
                      <div style={{ position: 'absolute', bottom: 'calc(100% + 6px)', left: 0, background: '#1a1a2e', border: '1px solid #333', borderRadius: 6, padding: 6, minWidth: 160, zIndex: 999, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <button
                          className="btn-chat-action btn-copy-chat"
                          onClick={() => { copyConversation(); setShowActionsMenu(false); }}
                          title="Copy entire conversation to clipboard"
                          disabled={!hasCopyableContent}
                          style={{ textAlign: 'left', width: '100%' }}
                        >
                          {copiedConversation ? t('chat.copied', 'Copied!') : t('chat.copy', '📋 Copy')}
                        </button>
                        <button
                          className="btn-chat-action btn-save-md"
                          onClick={() => { saveConversationAsMd(); setShowActionsMenu(false); }}
                          title="Save conversation as Markdown file"
                          disabled={!hasCopyableContent}
                          style={{ textAlign: 'left', width: '100%' }}
                        >
                          {savedConversation ? t('chat.saved', 'Saved!') : t('chat.saveMd', '📄 Save MD')}
                        </button>
                        <button
                          className="btn-chat-action btn-save-pdf"
                          onClick={() => { saveConversationAsPdf(); setShowActionsMenu(false); }}
                          title="Print / Save conversation as PDF"
                          disabled={!hasCopyableContent || printingPdf}
                          style={{ textAlign: 'left', width: '100%' }}
                        >
                          {printingPdf ? t('chat.opening', 'Opening…') : t('chat.savePdf', '🖨️ Save PDF')}
                        </button>
                        <div style={{ height: 1, background: '#333', margin: '4px 0' }} />
                        <button
                          className={`btn-chat-action btn-prior-chats${referencedChatIds.length > 0 ? ' btn-prior-chats--active' : ''}`}
                          title="Attach previous chats as context for agents"
                          onClick={async () => {
                            if (!showPriorChatsMenu) {
                              try {
                                const list = await invoke<{ conversation_id: string; first_prompt: string }[]>('list_conversations_with_preview', { limit: 20 });
                                setPriorChatsPreview(list.filter(c => c.conversation_id !== conversationIdRef.current));
                              } catch {}
                            }
                            setShowPriorChatsMenu(v => !v);
                          }}
                          disabled={isExecuting}
                          style={{ textAlign: 'left', width: '100%' }}
                        >
                          💬 {t('chat.priorChats', 'Prior Chats')}{referencedChatIds.length > 0 ? ` (${referencedChatIds.length})` : ''}
                        </button>
                        {showPriorChatsMenu && (
                          <div style={{ background: '#111827', border: '1px solid #333', borderRadius: 4, padding: 8, marginTop: 2, maxHeight: 220, overflowY: 'auto' }}>
                            <div style={{ fontSize: 11, color: '#888', marginBottom: 6 }}>{t('chat.attachContextLabel', 'Select chats to attach as context:')}</div>
                            {priorChatsPreview.map(c => (
                              <label key={c.conversation_id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 0', cursor: 'pointer', fontSize: 12 }}>
                                <input
                                  type="checkbox"
                                  checked={referencedChatIds.includes(c.conversation_id)}
                                  onChange={e => {
                                    setReferencedChatIds(prev =>
                                      e.target.checked ? [...prev, c.conversation_id] : prev.filter(id => id !== c.conversation_id)
                                    );
                                  }}
                                />
                                <span style={{ color: '#ccc', overflow: 'hidden' }}>{c.first_prompt?.slice(0, 80) || c.conversation_id.slice(0, 12)}</span>
                              </label>
                            ))}
                            {priorChatsPreview.length === 0 && <div style={{ color: '#666', fontSize: 12 }}>{t('chat.noPrevChats', 'No previous chats found')}</div>}
                            {referencedChatIds.length > 0 && (
                              <button style={{ marginTop: 6, fontSize: 11, color: '#f66', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setReferencedChatIds([])}>{t('chat.clearAllRefs', 'Clear all')}</button>
                            )}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                  <button
                    className="btn-chat-action"
                    onClick={() => { setShowActionsMenu(v => !v); setShowPriorChatsMenu(false); }}
                    title="Save / Export / Prior Chats — copy, save, or attach previous conversations"
                    style={{ letterSpacing: '0.1em' }}
                  >
                    ···
                  </button>
                </div>
                <button
                  className="btn-chat-action btn-new-chat"
                  onClick={startNewConversation}
                  title="New Conversation — clear this conversation and start fresh"
                  disabled={turns.length === 0}
                >
                  {t('chat.newConversation', 'New Conversation')}
                </button>
                {turns.length > 0 && (
                  <span
                    className="chat-round-counter"
                    title={`${turns.length} round${turns.length !== 1 ? 's' : ''} in this conversation`}
                  >
                    Round {turns.length}
                  </span>
                )}
                <button
                  className="btn-chat-action btn-plan"
                  onClick={() => setPlanModalOpen(true)}
                  title="Convert this conversation into a structured Plan → Roadmap → Task List → Handoff"
                >
                  📋 Plan
                </button>
                <button
                  className="btn-chat-action btn-debate"
                  onClick={() => handleDebate()}
                  title="Have the models formally debate each other — waits for all agents to finish"
                  disabled={!isLastTurnMultiModel || (!!lastTurn && runningSessionIds.has(lastTurn.sessionId))}
                >
                  {t('chat.debate', 'Debate →')}
                </button>
                <button
                  className="btn-chat-action btn-synthesize"
                  onClick={() => handleSynthesize(lastTurn!)}
                  title="Synthesize — merge multiple model responses into one unified judge consensus answer"
                  disabled={!isLastTurnMultiModel || isSynthesizing || isExecuting}
                >
                  {isSynthesizing ? t('chat.synthesizing', 'Synthesizing...') : t('chat.synthesize', 'Synthesize')}
                </button>
                <button
                  className="btn-chat-action btn-continue"
                  onClick={handleContinue}
                  title={
                    lastTurn && runningSessionIds.has(lastTurn.sessionId)
                      ? 'Waiting for all models to finish…'
                      : 'Have the models continue the conversation'
                  }
                  disabled={!isLastTurnMultiModel || (!!lastTurn && runningSessionIds.has(lastTurn.sessionId))}
                >
                  {t('chat.continueAll', 'Continue All')}
                </button>
                <button
                  className={`btn-chat-action btn-auto-continue${autoContinue ? ' btn-auto-continue--on' : ''}`}
                  onClick={toggleAutoContinue}
                  title={autoContinue ? 'Auto-continue is ON — click to stop' : 'Auto-continue: keep them talking automatically'}
                  disabled={!isLastTurnMultiModel && !autoContinue}
                >
                  <span className={`btn-auto-dot${autoContinue ? ' btn-auto-dot--on' : ''}`} />
                  {t('chat.autoBtn', 'Auto')} {autoContinue ? t('chat.autoOn', 'ON') : t('chat.autoOff', 'OFF')}
                </button>
                <RiskAssessmentBadge
                  modelIds={[...activeModelIds]}
                  taskType="chat"
                  estimatedSteps={1}
                />
                {activeSessionId && turns.length > 0 && (
                  <TurnIntoSkillButton sessionId={activeSessionId} />
                )}
                {/* Stop All — always visible while any session is running */}
                {isExecuting && (
                  <button className="btn-cancel" onClick={handleCancel} title="Stop all agents (Esc)">
                    {t('chat.stop', 'Stop All')}
                  </button>
                )}
                {/* Send — always active; users can send a new message mid-stream */}
                <button
                  className="btn-send"
                  onClick={handleSubmit}
                  disabled={(!prompt.trim() && attachments.length === 0) || activeModelIds.length === 0 || isHistorical}
                  title="Send (Enter)"
                >
                  {t('chat.send', 'Send')}
                </button>
              </>
            )}
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={async e => {
            await handleFilesAdded(Array.from(e.target.files ?? []));
            e.target.value = '';
          }}
        />

        {/* ── Chat → Plan modal ── */}
        {planModalOpen && (
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 10200, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.72)' }}
            onClick={e => { if (e.target === e.currentTarget) setPlanModalOpen(false); }}
          >
            <div style={{ background: 'var(--color-bg-surface)', border: '1px solid var(--color-border-active)', borderRadius: 12, padding: 28, width: 400, display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--color-text-primary)' }}>📋 Start a Plan</div>
              <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                A Plan takes your conversation through three structured stages:<br />
                <strong>Roadmap → Task List → Handoff</strong>.<br />
                Each stage is generated by your selected models and can be locked, edited, or sent to the orchestrator.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button
                  style={{ background: 'var(--color-accent)', border: 'none', borderRadius: 8, padding: '12px 18px', color: '#fff', fontWeight: 600, fontSize: 14, cursor: 'pointer', textAlign: 'left' }}
                  onClick={openPlanFromChat}
                  disabled={turns.length === 0}
                  title={turns.length === 0 ? 'No chat to import yet' : ''}
                >
                  📥 Move Chat to Plan
                  <div style={{ fontWeight: 400, fontSize: 12, marginTop: 4, opacity: 0.85 }}>
                    Import your current conversation as the starting context for the plan.
                  </div>
                </button>
                <button
                  style={{ background: 'var(--color-bg-elevated, #1e2030)', border: '1px solid var(--color-border-active)', borderRadius: 8, padding: '12px 18px', color: 'var(--color-text-primary)', fontWeight: 600, fontSize: 14, cursor: 'pointer', textAlign: 'left' }}
                  onClick={openPlanFromScratch}
                >
                  ✨ Start from Scratch
                  <div style={{ fontWeight: 400, fontSize: 12, marginTop: 4, opacity: 0.75 }}>
                    Open a blank plan and define the project intent yourself.
                  </div>
                </button>
              </div>
              <button
                style={{ background: 'none', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 13, alignSelf: 'flex-end', padding: '4px 8px' }}
                onClick={() => setPlanModalOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

      </main>

      {/* ── History Sidebar ── */}
      <aside className="history-sidebar">
        <ProjectMemoryPanel 
          activeProjectId={activeProjectId} 
          onProjectChange={setActiveProjectId} 
        />
        <div className="history-sidebar-header">
          <h3 className="history-sidebar-title">{t('chat.chats', 'Chats')}</h3>
          {sessions.length > 0 && (
            <button className="btn-clear-all" onClick={() => setShowClearAllConfirm(true)} title={t('chat.clearAllTitle', 'Clear all sessions')}>
              {t('chat.clearAll', 'Clear All')}
            </button>
          )}
        </div>
        <div style={{ display: 'flex', gap: 4, padding: '0 12px 12px 12px', borderBottom: '1px solid var(--color-border)', marginBottom: 8, fontSize: 11, flexWrap: 'wrap' }}>
          {['All', 'In Progress', 'Complete', 'Archived', 'Paused'].map(f => {
            let filterVal: string | null = null;
            if (f === 'In Progress') filterVal = 'in_progress';
            else if (f === 'Complete') filterVal = 'soft_closed';
            else if (f === 'Archived') filterVal = 'closed_complete';
            else if (f === 'Paused') filterVal = 'abandoned';
            
            return (
              <button key={f} 
                style={{ padding: '2px 6px', background: sessionFilter === filterVal ? 'var(--color-bg-input)' : 'transparent', border: '1px solid var(--color-border)', borderRadius: 4, cursor: 'pointer', color: sessionFilter === filterVal ? 'var(--color-accent)' : 'inherit' }}
                onClick={() => setSessionFilter(filterVal)}>
                {f}
              </button>
            );
          })}
        </div>
        <ul className="history-list">
          {sessions.map(sess => {
            const isActive = sess.id === activeSessionId;
            return (
              <li
                key={sess.id}
                className={`history-item${isActive ? ' active' : ''}`}
                onClick={e => {
                  // If the click originated from any button inside this item
                  // (copy, delete, badge, etc.) don't open the historical view.
                  if ((e.target as HTMLElement).closest('button')) return;
                  handleOpenConversation(sess.id);
                }}
              >
                <div className="history-item-header">
                  <span className="history-time">{new Date(sess.last_activity_at || sess.created_at).toLocaleString()}</span>
                  <div className="history-item-header-right" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {sess.session_state === 'soft_closed' && (
                      <span className="history-badge" style={{ fontSize: 10, color: '#4ade80', padding: '1px 4px', borderRadius: 4, background: 'var(--color-bg-input)', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#4ade80' }} /> Complete
                      </span>
                    )}
                    {sess.session_state === 'closed_complete' && (
                      <span className="history-badge" style={{ fontSize: 10, color: '#4ade80', opacity: 0.7, padding: '1px 4px', borderRadius: 4, background: 'var(--color-bg-input)', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#4ade80' }} /> Archived
                      </span>
                    )}
                    {sess.session_state === 'abandoned' && (
                      <span className="history-badge" style={{ fontSize: 10, color: '#fbbf24', padding: '1px 4px', borderRadius: 4, background: 'var(--color-bg-input)', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#fbbf24' }} /> Paused
                      </span>
                    )}
                    
                    {sess.session_cost_usd > 0 ? (
                      <span className="history-badge" style={{ fontSize: 10, color: 'var(--color-accent)', padding: '1px 4px', borderRadius: 4, background: 'var(--color-bg-input)' }}>
                        ${sess.session_cost_usd.toFixed(3)}
                      </span>
                    ) : null}
                    {sess.correction_count > 0 ? (
                      <span className="history-badge" title={`${sess.correction_count} corrections`} style={{ fontSize: 10, color: 'var(--color-warning)', padding: '1px 4px', borderRadius: 4, background: 'var(--color-bg-input)' }}>
                        🔄 {sess.correction_count}
                      </span>
                    ) : null}
                    <button
                      className="btn-copy-history-item"
                      title="Copy question to clipboard"
                      onClick={e => {
                        e.stopPropagation();
                        const text = cleanPromptPreview(sess.title || 'Empty session');
                        navigator.clipboard.writeText(text);
                        setCopiedHistoryItemId(sess.id);
                        setTimeout(() => setCopiedHistoryItemId(id => id === sess.id ? null : id), 2000);
                      }}
                    >
                      {copiedHistoryItemId === sess.id ? '✓' : '⎘'}
                    </button>
                    <button
                      className="btn-delete-session"
                      onClick={e => handleDeleteConversation(e, sess.id)}
                      title="Delete session"
                    >{t('chat.dismiss', '×')}</button>
                  </div>
                </div>
                <div className="history-prompt-preview">
                  {(() => {
                    const clean = cleanPromptPreview(sess.title || 'Empty session');
                    return clean.length > 60 ? clean.substring(0, 60) + '...' : clean;
                  })()}
                </div>
              </li>
            );
          })}
          {sessions.length === 0 && <li className="history-empty">{t('chat.noConversations', 'No past sessions.')}</li>}
        </ul>
      </aside>

      {/* ── Modals ── */}
      <OllamaModelPickerModal
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onModelAdded={() => loadModels()}
      />
      <ConfirmModal
        isOpen={deleteConversationId !== null}
        title="Delete Conversation"
        message="Are you sure you want to permanently delete this conversation and all its messages? This cannot be undone."
        confirmText="Delete"
        onConfirm={confirmDeleteConversation}
        onCancel={() => setDeleteConversationId(null)}
      />
      <ConfirmModal
        isOpen={showClearAllConfirm}
        title="Clear All Conversations"
        message="Are you sure you want to permanently delete ALL conversations? This cannot be undone."
        confirmText="Clear All"
        onConfirm={confirmClearAllSessions}
        onCancel={() => setShowClearAllConfirm(false)}
      />

      {/* Session Details Modal */}
      {selectedConversationDetails && (
        <div className="chat-modal-overlay" onClick={() => setSelectedConversationDetails(null)}>
          <div className="chat-modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: 500 }}>
            <h3>Session Details</h3>
            <div style={{ marginTop: 16 }}>
              <div style={{ marginBottom: 12 }}>
                <span style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>ID:</span>
                <div style={{ fontSize: 13 }}>{selectedConversationDetails.conversation_id}</div>
              </div>
              <div style={{ marginBottom: 12 }}>
                <span style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>Total Cost:</span>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-accent)' }}>
                  ${(selectedConversationDetails.total_cost_usd || 0).toFixed(3)}
                </div>
              </div>
              <div style={{ marginBottom: 12 }}>
                <span style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>Corrections:</span>
                <div style={{ fontSize: 14, color: selectedConversationDetails.total_corrections ? 'var(--color-warning)' : 'var(--color-success)' }}>
                  {selectedConversationDetails.total_corrections || 0} {selectedConversationDetails.total_corrections ? '' : '(first pass ✓)'}
                </div>
              </div>
              <div style={{ marginBottom: 12 }}>
                <span style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>Code Gate:</span>
                <div style={{ fontSize: 14 }}>{selectedConversationDetails.all_first_pass ? 'Passed' : 'Needs Review'}</div>
              </div>
            </div>
            <div className="chat-modal-actions" style={{ marginTop: 24, justifyContent: 'flex-end' }}>
              <button className="btn-secondary" onClick={() => setSelectedConversationDetails(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* ── I12 Intent Clarity Gate ── */}
      {clarityGate && (
        <div className="chat-modal-overlay" onClick={() => setClarityGate(null)}>
          <div className="clarity-gate-modal" onClick={e => e.stopPropagation()}>
            <div className="clarity-gate__head">
              <span className="clarity-gate__title">🔍 Clarity Check</span>
              <button className="clarity-gate__close" type="button" aria-label="Close clarity check" onClick={() => setClarityGate(null)}>✕</button>
            </div>
            <div className="clarity-gate__body">
              <div className="clarity-gate__score-row">
                <span className="clarity-gate__score-label">Confidence</span>
                <div className="clarity-gate__score-bar">
                  <div
                    className="clarity-gate__score-fill"
                    style={{
                      width: `${Math.round(clarityGate.confidence * 100)}%`,
                      background: clarityGate.confidence < 0.40 ? '#f87171' : '#fbbf24',
                    }}
                  />
                </div>
                <span
                  className="clarity-gate__score-pct"
                  style={{ color: clarityGate.confidence < 0.40 ? '#f87171' : '#fbbf24' }}
                >
                  {Math.round(clarityGate.confidence * 100)}%
                </span>
              </div>
              <p className="clarity-gate__msg">
                This prompt may be unclear. A more specific prompt improves output quality —
                but you can always send it as-is.
              </p>
              {clarityGate.signals.length > 0 && (
                <div className="clarity-gate__signals">
                  {clarityGate.signals.map(s => (
                    <span key={s} className="clarity-gate__signal">
                      {CLARITY_SIGNAL_LABELS[s] ?? s}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="clarity-gate__actions">
              <button
                className="btn-secondary"
                onClick={() => {
                  invoke('log_clarity_outcome', {
                    logId: clarityGate.logId, outcome: 'refined',
                  }).catch(() => {});
                  setClarityGate(null);
                  // Focus the prompt input so the user can edit
                  setTimeout(() => {
                    const ta = document.querySelector<HTMLTextAreaElement>('.chat-prompt-input');
                    ta?.focus();
                  }, 60);
                }}
              >
                ← Refine
              </button>
              <button
                className="btn-primary"
                onClick={() => {
                  const { logId, pendingPrompt } = clarityGate;
                  setClarityGate(null);
                  invoke('log_clarity_outcome', {
                    logId, outcome: 'sent_anyway',
                  }).catch(() => {});
                  clarityBypassRef.current = true;
                  handleSubmitWithPrompt(pendingPrompt);
                }}
              >
                Send Anyway →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── llama.cpp context alerts ──────────────────────────────────────── */}
      {cppContextAlerts.length > 0 && (
        <div className="cpp-ctx-toasts">
          {cppContextAlerts.map(alert => (
            <div
              key={alert.model_id}
              className={`cpp-ctx-toast cpp-ctx-toast--${alert.level}`}
            >
              <span className="cpp-ctx-toast__icon">
                {alert.level === 'exceeded' ? '🔴' : '⚠️'}
              </span>
              <span className="cpp-ctx-toast__text">
                {alert.level === 'exceeded'
                  ? <><strong>{alert.model_name}</strong> hit its context limit and stopped responding.</>
                  : <><strong>{alert.model_name}</strong> is at {alert.pct_used}% context capacity.</>
                }
              </span>
              <button
                className="cpp-ctx-toast__remove"
                type="button"
                onClick={() => {
                  const id = alert.model_id;
                  setSelectedLocalIds(prev => { const s = new Set(prev); s.delete(id); return s; });
                  setSelectedOnlineIds(prev => { const s = new Set(prev); s.delete(id); return s; });
                  setCppContextAlerts(prev => prev.filter(a => a.model_id !== id));
                }}
              >
                Remove Agent
              </button>
              <button
                className="cpp-ctx-toast__dismiss"
                type="button"
                aria-label={`Dismiss context warning for ${alert.model_name}`}
                onClick={() => setCppContextAlerts(prev => prev.filter(a => a.model_id !== alert.model_id))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

    </div>
  );
}
