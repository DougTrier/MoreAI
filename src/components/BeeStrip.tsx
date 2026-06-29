// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// BeeStrip.tsx — The Bee Bot Phase B1 (user-resizable edition)
// =============================================================
// Resizable in two axes:
//   • Height  — drag handle at the bottom of the strip (min 88 / max 220 px)
//   • Controls width — drag handle on the left edge of the controls panel
//                      (min 160 / max 460 px)
// Both dimensions persist to localStorage.
//
// The bee is position:absolute and roams the FULL strip width up to the
// controls panel's left edge (hard boundary measured live from controlsRef).
// Spring physics + sinusoidal wander keep motion organic and dreamy.
//
// TTS boundary:
//   1. Microsoft Edge Neural TTS via bee_server.py on port 7874 (premium, ~200ms)
//   2. Piper TTS via bee_server.py on port 7874 (offline neural fallback)
// Browser/WebView speech synthesis is never allowed to impersonate DugBee.
// If local TTS is unavailable, the UI reports the local voice failure and retries
// the DugBee TTS service instead of handing speech to WebView.
//
// NOTE: tauri.conf.json must have http://127.0.0.1:* in connect-src and
//       blob: in media-src so local DugBee TTS audio can be fetched and decoded.

import { useState, useRef, useCallback, useEffect, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { useTranslation } from '../i18n';
import theBeeImg from '../assets/TheBeeBot.png';
import VoiceControlCenter from './VoiceControlCenter';
import { coeLocate, extractPointDirectives } from '../lib/coeLocate';
import { answerCoeAppAwarenessQuestion, resolveHumanUiNavigationTarget } from '../lib/uiMap';
import { queueAiWebViewOpen } from '../lib/aiWebViewOpenBridge';
import { decodeOllamaTalkToId, isOllamaTalkToId } from '../lib/talkToModelIdentity';
import {
  DUGBEE_JOKE_TOPICS,
  classifyDugBeePersonalityIntent,
  type DugBeeGlowColor,
  type DugBeeJokeTopic,
  type DugBeePersonalityIntent,
  type DugBeeVisualAction,
} from '../lib/dugbeePersonality';
import {
  canonicalizeDugBeeWakeText,
  hasDugBeeWakePhrase as hasSharedDugBeeWakePhrase,
  isDugBeeContinuationReply,
  isDugBeeWakeOnly as isSharedDugBeeWakeOnly,
  stripDugBeeAddressFromText,
} from '../lib/dugbeeWake';
import {
  DUGBEE_CANCEL_SPEECH_EVENT,
  DUGBEE_LEGACY_MUTE_STORAGE_KEY,
  DUGBEE_QUIET_CHANGED_EVENT,
  DUGBEE_QUIET_STORAGE_KEY,
  isDugBeeQuietRequest,
  isDugBeeWakeFromQuietRequest,
  readDugBeeQuietState,
  shouldSuppressDugBeeProactiveOutput,
  writeDugBeeQuietState,
} from '../lib/dugbeeQuietContract';
import type { CoeCapabilityDecisionSummary } from '../lib/coeCapabilityRegistry';
import { beeTtsAuthHeaders, beeTtsJsonHeaders } from '../lib/beeTtsAuth';
import beeVoiceContract from '../lib/beeVoiceContract.json';
import {
  COE_SPEECH_MODE_LABELS,
  COE_SPEECH_MODES,
  chunkCoeSpeechText,
  classifyCoeVoiceDocumentRequest,
  classifyCoeVoiceDocumentRepeatRequest,
  coeSpeechModeForText,
  coeSpeechPauseMs,
  formatSpellingForSpeech,
  formatSpellingForTts,
  parseCoeSpeechMode,
  prepareCoeSpeechText,
  type CoeVoiceDocumentIntent,
  type CoeSpeechMode,
} from '../lib/coeVoiceDocumentContract';
import {
  buildCoeSessionRecallResponse,
  isCoeRecallRequest,
  sanitizeCoeSessionTurns,
  type CoeSessionTurn,
} from '../lib/coeSessionMemoryContract';
import {
  buildLocationAnswer,
  buildManualLocationContext,
  buildLocationContextFromSavedProfile,
  classifyLocationRequest,
  requestPermissionedCurrentLocationContext,
  type LocationContext,
  type SavedLocationProfile,
} from '../lib/coeLocationContext';
import {
  buildLiveContextCacheKey,
  buildNewsLookupInput,
  buildSportsLookupInput,
  buildWeatherLookupInput,
  classifyLiveContextRequest,
  composeNewsLiveContextAnswer,
  composeNewsEventsProviderUnavailable,
  composeSportsLiveContextAnswer,
  composeWeatherLiveContextAnswer,
  getLiveContextCacheTtlMs,
  inferWeatherResponseMode,
  resolveLiveContextLocation,
  type CoeLiveContextAnswer,
  type CoeNewsToolResult,
  type CoeSportsToolResult,
  type CoeWeatherLookupInput,
  type CoeWeatherToolResult,
} from '../lib/coeLiveContextContract';
import {
  buildSessionIntentSummary,
  clearSessionIntentsForNewSession,
  inferSessionIntentFromText,
  pushSessionIntent,
  sessionIntentToolForLocationIntent,
  toRecentLiveIntents,
  type CoeSessionIntentSummary,
} from '../lib/coeSessionIntentCarryoverContract';
import { applyCoeSpeechPolicy } from '../lib/coeSpeechPolicy';
import {
  COE_LOCAL_MODEL_STARTING_EVENT,
  COE_PREWARM_EVENT,
  createCoeLatencyTracker,
  finishCoeLatencyTracker,
  isLocalCoeBrain,
  markCoeTrackerFirstAudio,
  markCoeTrackerFirstText,
  performanceNow,
  recordCoeLatencyMetric,
  type CoeFastPathDecision,
  type CoeLatencyTracker,
  type CoePrewarmDetail,
} from '../lib/coeLatencyContract';
import { COE_PANIC_STOP_EVENT } from '../lib/coePermissionModeContract';
import { requestCoeAgentInterrupt } from '../lib/coeAgentInterruptContract';
import {
  COE_VOICE_BARGE_IN_EVENT,
  COE_VOICE_BARGE_IN_UNAVAILABLE_EVENT,
  DEFAULT_COE_VOICE_BARGE_IN_MONITOR,
  buildDugBeePendingVoiceAction,
  buildVoiceBargeInCorrectionPrompt,
  createVoiceBargeInDetail,
  nextVoiceBargeInState,
  shouldStartVoiceBargeInMonitor,
  type DugBeePendingVoiceAction,
  type CoeVoiceBargeInDetail,
  type CoeVoiceConversationState,
} from '../lib/coeVoiceBargeInContract';
import {
  COE_GUIDED_ONBOARDING_EVENT,
  COE_PENDING_ONBOARDING_SESSION_KEY,
  buildGuidedOnboardingPlan,
  classifyGuidedOnboardingRequest,
  redactOnboardingSecrets,
} from '../lib/coeGuidedOnboardingContract';
import { COE_IDE_VOICE_COMMAND_EVENT, classifyCoeIdeVoiceCommand } from '../lib/coeIdeContract';
import './BeeStrip.css';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type BeeState =
  | 'idle'
  | 'thinking'
  | 'speaking'
  | 'alert'
  | 'happy'
  | 'muted'
  | 'listening';

type VoiceInputHealth =
  | 'unknown'
  | 'ready'
  | 'listening'
  | 'unavailable'
  | 'denied'
  | 'degraded';

type BeeMotionMode = 'normal' | 'dance' | 'fire' | 'magic';

interface CoeLatencyTurnMeta {
  tracker: CoeLatencyTracker;
  brainId?: string;
  brainLabel?: string;
  source?: string;
}

interface LastVoiceDocumentTask {
  intent: Extract<CoeVoiceDocumentIntent, 'spell_text' | 'read_slowly' | 'dictate_text' | 'transcribe_text'>;
  targetText: string | null;
  responseText: string;
  speechText: string;
  speechMode: CoeSpeechMode;
}

interface CoeSpeakOptions {
  allowBargeIn?: boolean;
  requestId?: string;
  speechMode?: CoeSpeechMode;
  preserveText?: boolean;
}

interface BeeResponse {
  response: string;
  source: string;
  intent: string | null;
  confidence: number;
  template_id: string | null;
  emoji: string | null;
  navigate_to: string | null;
}

/** One voice exchange with a brain — displayed in the inline chat log */
interface DugBeeDatabaseHealthEntry {
  fileName: string;
  status: string;
  activeRecovery: boolean;
  quickCheck: { ok: boolean; skipped: boolean; detail: string };
  writeProbe: { ok: boolean; skipped: boolean; detail: string };
  likelyCause?: string | null;
}

interface DugBeeDatabaseHealthReport {
  overallStatus: string;
  keyStoreProcessState: {
    available: boolean;
    status: string;
    degradedReason?: string | null;
  };
  databases: DugBeeDatabaseHealthEntry[];
  recoveryFiles: Array<{ name: string }>;
  lastStartupDbSignal?: string | null;
  recommendations: string[];
}

interface VoiceExchange {
  id: string;
  userText: string;
  answer: string;
  brainName: string;
  brainIcon: string;
  ts: number;
  kind?: 'exchange' | 'pending' | 'reply' | 'system';
}

interface SpeechRecognitionAuditAlternative {
  transcript: string;
  normalized: string;
  confidence: number | null;
  score: number;
  chosen: boolean;
}

interface DugBeeVoiceEventAudit {
  requestId?: string | null;
  eventType: string;
  eventSource?: string;
  rawTranscript?: string | null;
  normalizedTranscript?: string | null;
  alternatives?: SpeechRecognitionAuditAlternative[] | null;
  accepted?: boolean | null;
  decisionReason?: string | null;
  actionKind?: string | null;
  actionTarget?: string | null;
  actionLabel?: string | null;
  confidence?: number | null;
}

type BeeReminderKind = 'timer' | 'alarm';
type BeeReminderStatus = 'active' | 'ringing';

interface BeeReminder {
  id: string;
  kind: BeeReminderKind;
  label: string;
  fireAt: number;
  createdAt: number;
  status: BeeReminderStatus;
}

interface ParsedBeeReminderIntent {
  action: 'set' | 'cancel' | 'status';
  kind: BeeReminderKind | 'any';
  fireAt?: number;
  seconds?: number;
  label?: string;
}

function getBrowserSpeechRecognitionCtor(): typeof globalThis.SpeechRecognition | null {
  if (typeof window === 'undefined') return null;
  const speechWindow = window as unknown as {
    SpeechRecognition?: typeof globalThis.SpeechRecognition;
    webkitSpeechRecognition?: typeof globalThis.SpeechRecognition;
  };
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null;
}

function isSpeechRecognitionPermissionError(error: string): boolean {
  return error === 'not-allowed' || error === 'service-not-allowed';
}

interface HistoryRow {
  id: number;
  session_id: string;
  turn: string;
  input_text: string;
  response_text: string;
  response_source: string;
  intent: string | null;
  created_at: string;
}

interface PiperVoiceEntry {
  voice_id: string;
  name: string;
  lang: string;
  gender: string;
  quality: string;
  size_mb: number;
  description: string;
  downloaded: boolean;
  active: boolean;
  download_status: 'idle' | 'downloading' | 'done' | 'error';
  download_progress: number | null;
  download_error: string | null;
}

interface EdgeVoiceEntry {
  id: string;
  name: string;
  lang: string;
  gender: string;
  style: string;
  active: boolean;
}

interface CoeSubmitDetail {
  text?: string;
  requestId?: string;
  mode?: string;
  tab?: string;
  contextLabel?: string;
  brainId?: string;
  brainLabel?: string;
  brainMode?: string;
  source?: string;
  speakReplies?: boolean;
  capabilityDecision?: CoeCapabilityDecisionSummary;
  latencyTurnId?: string;
  startedAtMs?: number;
  fastPath?: CoeFastPathDecision | null;
}

interface BeeSubmitOptions extends CoeSubmitDetail {
  source?: 'coe-command-bar' | 'dugbee-input' | 'voice';
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BEE_SIZE_RATIO = 0.8;   // Bee renders at 80% of the current strip height
const HOME_X   = 12;   // px — bee starting X

const STRIP_H_MIN     = 50;
const STRIP_H_MAX     = 220;
const STRIP_H_DEFAULT = 100;

const CTRL_W_MIN     = 300;   // wide enough for input + all buttons
const CTRL_W_MAX     = 600;   // can expand far left for comfort
const CTRL_W_DEFAULT = 420;   // comfortable starting width

// ── Routing phrase → brain ID map ─────────────────────────────────────────────
// Supports single-word AND multi-word model names so every natural way a user
// might say a model name is covered: "OK Chat GPT", "Hey Open AI", "OK Deep Seek"
// etc.  Keys are the normalized (lowercase, spaces preserved) model phrase.
// The routing-phrase regex captures up to 3 words so all spaced variants work.
const WAKE_WORD_BRAIN_IDS: Record<string, string> = {
  // ── DugBee built-in ──────────────────────────────────────────────────
  'dugbee':           'dugbee_local',

  // ── BitNet (local) ───────────────────────────────────────────────────
  'bitnet':           'bitnet',
  'bit net':          'bitnet',

  // ── Anthropic / Claude ───────────────────────────────────────────────
  'claude':           'anthropic_api',
  'anthropic':        'anthropic_api',

  // ── OpenAI / ChatGPT ─────────────────────────────────────────────────
  'chatgpt':          'openai_api',
  'chat gpt':         'openai_api',
  'gpt':              'openai_api',
  'gpt 4':            'openai_api',
  'gpt4':             'openai_api',
  'gpt 4o':           'openai_api',
  'gpt4o':            'openai_api',
  'openai':           'openai_api',
  'open ai':          'openai_api',

  // ── Google / Gemini ──────────────────────────────────────────────────
  'gemini':           'google_api',
  'google':           'google_api',
  'google gemini':    'google_api',
  'google ai':        'google_api',

  // ── DeepSeek ─────────────────────────────────────────────────────────
  'deepseek':         'deepseek_api',
  'deep seek':        'deepseek_api',

  // ── Groq ─────────────────────────────────────────────────────────────
  'groq':             'groq_api',

  // ── Mistral ──────────────────────────────────────────────────────────
  'mistral':          'mistral_api',
  'mistral ai':       'mistral_api',

  // ── xAI / Grok ───────────────────────────────────────────────────────
  'grok':             'xai_api',
  'xai':              'xai_api',
  'x ai':             'xai_api',

  // ── OpenRouter ───────────────────────────────────────────────────────
  'openrouter':       'openrouter_api',
  'open router':      'openrouter_api',

  // ── Ollama / local models ─────────────────────────────────────────────
  'ollama':           'ollama_default',
  'llama':            'ollama_default',
  'local':            'ollama_default',
  'local model':      'ollama_default',
  'local ai':         'ollama_default',

  // ── CLI / Desktop bridges ─────────────────────────────────────────────
  'antigravity':      'antigravity',
  'anti gravity':     'antigravity',
};

const MORE_AI_SAFE_MODE_STORAGE_KEY = 'more_ai_safe_mode_enabled';
const MORE_AI_LKG_DUGBEE_SKILL_KEY = 'more_ai_lkg_dugbee_skill';
const MORE_AI_LKG_TTS_KEY = 'more_ai_lkg_tts';
const MORE_AI_LKG_NETWORK_SKILL_KEY = 'more_ai_lkg_network_policy';

function isMoreAiSafeModeEnabled(): boolean {
  try {
    return localStorage.getItem(MORE_AI_SAFE_MODE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function recordEnterpriseLastKnownGood(key: string): void {
  try {
    localStorage.setItem(key, new Date().toISOString());
  } catch {
    // localStorage can be unavailable in hardened WebView profiles.
  }
}

function isExternalDugBeeNetworkRequest(text: string): boolean {
  const normalized = text.toLowerCase();
  return /\b(weather|forecast|temperature|temp|rain|snow|storm|alert|warning|news|headlines|distance|how far|geocode|radar)\b/.test(normalized);
}

function isProviderBackedDugBeeBrain(brainId: string): boolean {
  return /(?:_api$|openrouter|anthropic|openai|google|deepseek|groq|mistral|xai)/i.test(brainId)
    && !isOllamaTalkToId(brainId);
}

/** Build the serde-tagged BrainType argument for a routing-phrase brain ID.
 *  For `catalog_model_*` entries (specific sub-models from the DB), the caller
 *  must use `dugbee_resolve_catalog_model` instead — this function returns a
 *  sentinel so callers know to do an async resolve. */
function brainArgForWakeWordId(id: string): Record<string, unknown> | null {
  // catalog_model_* entries are resolved asynchronously via dugbee_resolve_catalog_model
  if (id.startsWith('catalog_model_')) return { type: '__catalog_resolve__', id };
  switch (id) {
    case 'dugbee_local':   return { type: 'none' };
    case 'bitnet':         return { type: 'bit_net',     model: 'bitnet' };
    case 'anthropic_api':  return { type: 'anthropic',   model: 'claude-sonnet-4-6' };
    case 'openai_api':     return { type: 'open_a_i',    model: 'gpt-4o' };
    case 'google_api':     return { type: 'google',      model: 'gemini-2.5-pro' };
    case 'deepseek_api':   return { type: 'deep_seek',   model: 'deepseek-chat' };
    case 'groq_api':       return { type: 'groq',        model: 'llama-3.3-70b-versatile' };
    case 'mistral_api':    return { type: 'mistral',     model: 'mistral-large-latest' };
    case 'xai_api':        return { type: 'xai',         model: 'grok-3' };
    case 'openrouter_api': return { type: 'open_router', model: 'auto' };
    case 'antigravity':    return { type: 'desktop_bridge', app: 'antigravity' };
    default:
      if (isOllamaTalkToId(id)) return { type: 'ollama', model: decodeOllamaTalkToId(id) ?? id };
      return null;
  }
}

function stripDugBeeAddress(text: string): string {
  return stripDugBeeAddressFromText(text);
}

function parseChatResponseReadbackRequest(input: string): { index: number } | null {
  const normalized = stripDugBeeAddress(input)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;
  if (!/\b(?:read|speak|say|play)\b/.test(normalized)) return null;
  if (!/\b(?:response|answer|reply|card)\b/.test(normalized)) return null;

  const direct = normalized.match(/\b(?:response|answer|reply|card)\s*(\d{1,2})\b/);
  const ordinalNumber = normalized.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:response|answer|reply|card)\b/);
  const wordOrdinals: Array<[RegExp, number]> = [
    [/\bfirst\b/, 1],
    [/\bsecond\b/, 2],
    [/\bthird\b/, 3],
    [/\bfourth\b/, 4],
    [/\bfifth\b/, 5],
    [/\bsixth\b/, 6],
    [/\bseventh\b/, 7],
    [/\beighth\b/, 8],
    [/\bninth\b/, 9],
    [/\btenth\b/, 10],
  ];
  const rawIndex = direct?.[1] ?? ordinalNumber?.[1];
  const index = rawIndex
    ? Number(rawIndex)
    : wordOrdinals.find(([pattern]) => pattern.test(normalized))?.[1];
  if (!index || !Number.isFinite(index) || index < 1) return null;
  return { index: Math.min(Math.floor(index), 50) };
}

function isDugBeeWakeOnly(text: string): boolean {
  return isSharedDugBeeWakeOnly(text);
}

function getDugBeeAppIdentityResponse(input: string): string | null {
  const text = stripDugBeeAddress(input)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const asksAppName =
    /\bwhat(?:\s+is|\s+s)?\s+(?:the\s+)?name\s+of\s+(?:this|the)\s+(?:app|application|program|software)\b/.test(text) ||
    /\bwhat\s+(?:app|application|program|software)\s+(?:is\s+this|am\s+i\s+using)\b/.test(text) ||
    /\bwhat\s+is\s+this\s+(?:app|application|program|software)\s+called\b/.test(text) ||
    /\bwho\s+made\s+(?:this|the)\s+(?:app|application|program|software)\b/.test(text);
  if (!asksAppName) return null;
  return 'This application is More AI by Trier OS. DugBee is the voice and assistant layer inside it.';
}

function getDugBeeTimeDateResponse(input: string, now = new Date()): { response: string; intent: string } | null {
  const text = stripDugBeeAddress(input)
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  const asksTime = /\b(?:what(?:'s| is) the time|what time is it|current time|time right now|time now)\b/.test(text);
  const asksDate = /\b(?:what(?:'s| is) (?:today's|the)? date|what date is it|what day is it|what(?:'s| is) today|today's date)\b/.test(text);
  if (!asksTime && !asksDate) return null;

  const timeLabel = now.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  const dateLabel = now.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  if (asksTime && asksDate) {
    return {
      response: `Today is ${dateLabel}, and the local time is ${timeLabel}.`,
      intent: 'dugbee:time-date',
    };
  }
  if (asksTime) {
    return {
      response: `The local time is ${timeLabel}.`,
      intent: 'dugbee:time',
    };
  }
  return {
    response: `Today is ${dateLabel}.`,
    intent: 'dugbee:date',
  };
}

function isDugBeeDatabaseHealthQuestion(input: string): boolean {
  const text = stripDugBeeAddress(input)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return false;
  const dbSignal =
    /\b(?:database|databases|db|sqlite|migration|migrations|startup|start up|blank screen|recovery|wal|shm|key store|keys db|api keys|locked|readonly|read only|disk i o|disk io)\b/.test(text);
  const askSignal =
    /\b(?:what|why|how|check|status|health|diagnose|diagnostics|wrong|broken|failed|failing|problem|issue|repair|fix)\b/.test(text);
  return dbSignal && askSignal;
}

function summarizeDugBeeDatabaseHealth(report: DugBeeDatabaseHealthReport): string {
  const problemDbs = report.databases.filter(db => db.status.toLowerCase() !== 'ok');
  const activeRecovery = report.databases.filter(db => db.activeRecovery);
  const keyStore = report.keyStoreProcessState;

  if (problemDbs.length === 0 && activeRecovery.length === 0 && keyStore.available && report.recoveryFiles.length === 0) {
    return 'Database health is green. Main state, keys, score, memory, provenance, and agent memory all passed quick checks and write probes.';
  }

  const parts: string[] = [];
  parts.push(`Database health is ${report.overallStatus}.`);
  if (!keyStore.available) {
    parts.push(`The key store is ${keyStore.status}${keyStore.degradedReason ? `: ${keyStore.degradedReason}` : '.'}`);
  }
  if (problemDbs.length > 0) {
    const summary = problemDbs.slice(0, 4).map(db => {
      const cause = db.likelyCause ? ` (${db.likelyCause})` : '';
      const probe = !db.writeProbe.ok && !db.writeProbe.skipped
        ? ` Write probe failed: ${db.writeProbe.detail}`
        : !db.quickCheck.ok && !db.quickCheck.skipped
          ? ` Quick check failed: ${db.quickCheck.detail}`
          : '';
      return `${db.fileName}: ${db.status}${cause}.${probe}`;
    }).join(' ');
    parts.push(`${problemDbs.length} database area${problemDbs.length === 1 ? '' : 's'} need attention: ${summary}`);
  }
  if (activeRecovery.length > 0) {
    parts.push(`Live recovery is active for ${activeRecovery.map(db => db.fileName).join(', ')}.`);
  }
  if (report.recoveryFiles.length > 0) {
    parts.push(`${report.recoveryFiles.length} recovery file${report.recoveryFiles.length === 1 ? '' : 's'} are present. Use Settings, Database Health, Preview Cleanup to see what can be archived after backup.`);
  }
  if (report.lastStartupDbSignal) {
    parts.push(`Last startup DB signal: ${report.lastStartupDbSignal}`);
  }
  if (report.recommendations.length > 0) {
    parts.push(report.recommendations[0]);
  }
  return parts.join(' ');
}

interface BeeMathAnswer {
  expression: string;
  value: number;
  response: string;
}

type BeeMathToken =
  | { type: 'number'; value: number }
  | { type: 'operator'; value: '+' | '-' | '*' | '/' | '^' }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'identifier'; value: 'sqrt' };

function normalizeBeeMathExpression(input: string): string | null {
  const text = stripDugBeeAddress(input)
    .toLowerCase()
    .replace(/[?]/g, '')
    .replace(/,/g, '')
    .replace(/\b(?:please|can you|could you|tell me|answer|math)\b/g, ' ')
    .replace(/\b(?:what is|what's|whats|calculate|compute|solve|evaluate)\b/g, ' ')
    .replace(/\b(?:equals|equal to|is equal to)\b/g, ' ')
    .replace(/\bto the power of\b/g, '^')
    .replace(/\bmultiplied by\b/g, '*')
    .replace(/\btimes\b/g, '*')
    .replace(/\bdivided by\b/g, '/')
    .replace(/\bover\b/g, '/')
    .replace(/\bplus\b/g, '+')
    .replace(/\bminus\b/g, '-')
    .replace(/\bsquare root of\s+(-?\d+(?:\.\d+)?)/g, 'sqrt($1)')
    .replace(/\bsqrt of\s+(-?\d+(?:\.\d+)?)/g, 'sqrt($1)')
    .replace(/\bsquared\b/g, '^2')
    .replace(/\bcubed\b/g, '^3')
    .replace(/(\d+(?:\.\d+)?)\s*percent\s+of\s+(\d+(?:\.\d+)?)/g, '($1/100)*$2')
    .replace(/(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)/g, '($1/100)*$2')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '($1/100)')
    .replace(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d)/g, '$1*$2')
    .replace(/[−]/g, '-')
    .replace(/[÷]/g, '/')
    .replace(/[×]/g, '*')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return null;
  const hasMathSignal =
    /[+\-*/^()]/.test(text) ||
    /\bsqrt\b/.test(text) ||
    /\b\d+(?:\.\d+)?\s*[x]\s*\d/.test(stripDugBeeAddress(input).toLowerCase()) ||
    /\b(?:plus|minus|times|divided|percent|squared|cubed)\b/i.test(input);
  if (!hasMathSignal || !/\d/.test(text)) return null;
  if (/[^0-9+\-*/^().\s sqrt]/.test(text)) return null;
  return text;
}

function tokenizeBeeMath(expression: string): BeeMathToken[] | null {
  const tokens: BeeMathToken[] = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const match = expression.slice(i).match(/^\d+(?:\.\d+)?|^\.\d+/);
      if (!match) return null;
      const value = Number(match[0]);
      if (!Number.isFinite(value)) return null;
      tokens.push({ type: 'number', value });
      i += match[0].length;
      continue;
    }
    if ('+-*/^'.includes(ch)) {
      tokens.push({ type: 'operator', value: ch as '+' | '-' | '*' | '/' | '^' });
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i += 1;
      continue;
    }
    if (expression.slice(i).startsWith('sqrt')) {
      tokens.push({ type: 'identifier', value: 'sqrt' });
      i += 4;
      continue;
    }
    return null;
  }
  return tokens.length ? tokens : null;
}

function evaluateBeeMathTokens(tokens: BeeMathToken[]): number | null {
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parsePrimary = (): number | null => {
    const token = consume();
    if (!token) return null;
    if (token.type === 'number') return token.value;
    if (token.type === 'identifier' && token.value === 'sqrt') {
      const next = peek();
      let value: number | null = null;
      if (next?.type === 'paren' && next.value === '(') {
        consume();
        value = parseExpression();
        const close = consume();
        if (!close || close.type !== 'paren' || close.value !== ')') return null;
      } else {
        value = parsePrimary();
      }
      return value !== null && value >= 0 ? Math.sqrt(value) : null;
    }
    if (token.type === 'paren' && token.value === '(') {
      const value = parseExpression();
      const close = consume();
      if (!close || close.type !== 'paren' || close.value !== ')') return null;
      return value;
    }
    return null;
  };

  const parseUnary = (): number | null => {
    const token = peek();
    if (token?.type === 'operator' && (token.value === '+' || token.value === '-')) {
      consume();
      const value = parseUnary();
      if (value === null) return null;
      return token.value === '-' ? -value : value;
    }
    return parsePrimary();
  };

  const parsePower = (): number | null => {
    let left = parseUnary();
    if (left === null) return null;
    const token = peek();
    if (token?.type === 'operator' && token.value === '^') {
      consume();
      const right = parsePower();
      if (right === null) return null;
      left = Math.pow(left, right);
    }
    return Number.isFinite(left) ? left : null;
  };

  const parseTerm = (): number | null => {
    let left = parsePower();
    if (left === null) return null;
    while (pos < tokens.length) {
      const token = peek();
      if (token?.type !== 'operator' || (token.value !== '*' && token.value !== '/')) break;
      consume();
      const right = parsePower();
      if (right === null) return null;
      left = token.value === '*' ? left * right : left / right;
      if (!Number.isFinite(left)) return null;
    }
    return left;
  };

  function parseExpression(): number | null {
    let left = parseTerm();
    if (left === null) return null;
    while (pos < tokens.length) {
      const token = peek();
      if (token?.type !== 'operator' || (token.value !== '+' && token.value !== '-')) break;
      consume();
      const right = parseTerm();
      if (right === null) return null;
      left = token.value === '+' ? left + right : left - right;
      if (!Number.isFinite(left)) return null;
    }
    return left;
  }

  const result = parseExpression();
  return result !== null && pos === tokens.length ? result : null;
}

function formatBeeMathNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(10)));
}

function getDugBeeMathResponse(input: string): BeeMathAnswer | null {
  const expression = normalizeBeeMathExpression(input);
  if (!expression) return null;
  const tokens = tokenizeBeeMath(expression);
  if (!tokens) return null;
  const value = evaluateBeeMathTokens(tokens);
  if (value === null) return null;
  const prettyExpression = expression
    .replace(/\*/g, ' x ')
    .replace(/\//g, ' / ')
    .replace(/\^/g, ' ^ ')
    .replace(/\s+/g, ' ')
    .trim();
  const prettyValue = formatBeeMathNumber(value);
  return {
    expression: prettyExpression,
    value,
    response: `${prettyExpression} = ${prettyValue}.`,
  };
}

function parseBeeDurationSeconds(input: string): number | null {
  const text = input.toLowerCase();
  const unitSeconds: Record<string, number> = {
    h: 3600,
    hr: 3600,
    hrs: 3600,
    hour: 3600,
    hours: 3600,
    m: 60,
    min: 60,
    mins: 60,
    minute: 60,
    minutes: 60,
    s: 1,
    sec: 1,
    secs: 1,
    second: 1,
    seconds: 1,
  };
  let total = 0;
  let matched = false;
  const unitPattern = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)\b/g;
  for (const match of text.matchAll(unitPattern)) {
    const value = Number(match[1]);
    const unit = match[2];
    if (!Number.isFinite(value)) continue;
    total += value * unitSeconds[unit];
    matched = true;
  }
  if (matched && total > 0) return Math.max(1, Math.round(total));

  const colon = text.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
  if (colon && /\b(?:timer|countdown|count\s+down)\b/.test(text)) {
    const first = Number(colon[1]);
    const second = Number(colon[2]);
    const third = colon[3] ? Number(colon[3]) : 0;
    if ([first, second, third].every(Number.isFinite)) {
      return colon[3] ? (first * 3600) + (second * 60) + third : (first * 60) + second;
    }
  }
  return null;
}

function parseBeeAlarmClockTime(input: string, nowMs = Date.now()): number | null {
  const text = input.toLowerCase().replace(/\./g, '');
  const match =
    text.match(/\b(?:at|for)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/) ??
    text.match(/\b(\d{1,2})(?::(\d{2}))\s*(am|pm)\b/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const ampm = match[3];
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 23 || minute > 59) return null;
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  if (!ampm && hour > 23) return null;

  const now = new Date(nowMs);
  const target = new Date(nowMs);
  target.setHours(hour, minute, 0, 0);
  if (/\btomorrow\b/.test(text)) target.setDate(target.getDate() + 1);
  if (target.getTime() <= now.getTime() + 15_000) target.setDate(target.getDate() + 1);
  return target.getTime();
}

function buildBeeReminderLabel(kind: BeeReminderKind, input: string): string {
  const cleaned = stripDugBeeAddress(input)
    .replace(/\b(?:please\s+)?(?:set|start|create|make|add|run|begin)\s+(?:a|an|the)?\s*/i, '')
    .replace(/\b(?:timer|countdown|count\s+down|alarm|wake\s+me(?:\s+up)?|wakeup|remind\s+me)\b/i, '')
    .replace(/\b(?:for|in|at)\b\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 3) return kind === 'timer' ? 'Timer' : 'Alarm';
  return cleaned.slice(0, 42);
}

function classifyBeeReminderIntent(input: string, nowMs = Date.now()): ParsedBeeReminderIntent | null {
  const cleaned = stripDugBeeAddress(input);
  const text = cleaned.toLowerCase();
  const mentionsTimer = /\b(?:timer|timers|countdown|count\s+down)\b/.test(text);
  const mentionsAlarm = /\b(?:alarm|alarms|wake\s+me(?:\s+up)?|wakeup|wake\s+up)\b/.test(text);
  const mentionsReminder = /\bremind\s+me\b/.test(text);
  const mentionsAnyReminder = mentionsTimer || mentionsAlarm || mentionsReminder || /\btime\s+left\b/.test(text);
  if (!mentionsAnyReminder) return null;

  const kind: BeeReminderKind | 'any' = mentionsTimer && !mentionsAlarm ? 'timer'
    : mentionsAlarm && !mentionsTimer ? 'alarm'
    : 'any';

  if (/\b(?:cancel|clear|stop|dismiss|delete|remove|turn\s+off|shut\s+off)\b/.test(text)) {
    return { action: 'cancel', kind };
  }

  if (
    /\b(?:status|show|list|active|running|pending)\b/.test(text) ||
    /\b(?:what|which|how\s+much|how\s+long)\b.*\b(?:left|remaining|timer|alarm|timers|alarms)\b/.test(text) ||
    /\btime\s+left\b/.test(text)
  ) {
    return { action: 'status', kind };
  }

  if (!/\b(?:set|start|create|make|add|run|begin|wake|remind)\b/.test(text)) return null;

  const durationSeconds = parseBeeDurationSeconds(text);
  if (mentionsTimer || (mentionsReminder && durationSeconds !== null)) {
    return {
      action: 'set',
      kind: 'timer',
      seconds: durationSeconds ?? undefined,
      fireAt: durationSeconds ? nowMs + durationSeconds * 1000 : undefined,
      label: buildBeeReminderLabel('timer', cleaned),
    };
  }

  if (mentionsAlarm || mentionsReminder) {
    const durationFireAt = durationSeconds ? nowMs + durationSeconds * 1000 : null;
    const clockFireAt = durationFireAt ?? parseBeeAlarmClockTime(text, nowMs);
    return {
      action: 'set',
      kind: 'alarm',
      seconds: durationSeconds ?? undefined,
      fireAt: clockFireAt ?? undefined,
      label: buildBeeReminderLabel('alarm', cleaned),
    };
  }

  return null;
}

function formatBeeDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatBeeReminderClock(fireAt: number): string {
  return new Date(fireAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatBeeReminderDisplay(reminder: BeeReminder, nowMs: number): string {
  if (reminder.status === 'ringing') return 'Now';
  if (reminder.kind === 'timer') return formatBeeDuration(reminder.fireAt - nowMs);
  return formatBeeReminderClock(reminder.fireAt);
}

function buildBeeReminderSetResponse(reminder: BeeReminder, nowMs: number): string {
  if (reminder.kind === 'timer') {
    return `Timer set for ${formatBeeDuration(reminder.fireAt - nowMs)}. I will show it here and play the timer tone when it is done.`;
  }
  return `Alarm set for ${formatBeeReminderClock(reminder.fireAt)}. I will show it here and play the wake-up alarm when it fires.`;
}

function buildBeeReminderStatusResponse(reminders: BeeReminder[], nowMs: number): string {
  const active = reminders
    .filter(reminder => reminder.status === 'active' || reminder.status === 'ringing')
    .sort((a, b) => a.fireAt - b.fireAt);
  if (!active.length) return 'No active timers or alarms.';
  return active.slice(0, 4).map(reminder => {
    const label = reminder.kind === 'timer' ? 'Timer' : 'Alarm';
    const status = reminder.status === 'ringing'
      ? 'ringing now'
      : reminder.kind === 'timer'
        ? `${formatBeeDuration(reminder.fireAt - nowMs)} left`
        : `set for ${formatBeeReminderClock(reminder.fireAt)}`;
    return `${label}: ${status}`;
  }).join('. ');
}

function createBeeReminderId(kind: BeeReminderKind): string {
  try { return crypto.randomUUID(); } catch { return `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; }
}

function playBeeReminderSound(kind: BeeReminderKind): void {
  try {
    const win = window as typeof window & { webkitAudioContext?: typeof AudioContext };
    const AudioContextCtor = window.AudioContext ?? win.webkitAudioContext;
    if (!AudioContextCtor) return;
    const ctx = new AudioContextCtor();
    const master = ctx.createGain();
    master.connect(ctx.destination);
    master.gain.setValueAtTime(kind === 'alarm' ? 0.18 : 0.14, ctx.currentTime);
    const tones = kind === 'alarm'
      ? [
          [880, 0.00, 0.22], [660, 0.28, 0.22],
          [880, 0.58, 0.22], [660, 0.86, 0.22],
          [1046, 1.18, 0.24], [784, 1.50, 0.24],
          [1046, 1.84, 0.28], [784, 2.18, 0.28],
        ]
      : [
          [659, 0.00, 0.16], [880, 0.20, 0.16],
          [1175, 0.44, 0.22],
        ];
    let endAt = 0;
    for (const [frequency, offset, duration] of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + offset;
      const stop = start + duration;
      osc.type = kind === 'alarm' ? 'square' : 'sine';
      osc.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.8, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, stop);
      osc.connect(gain);
      gain.connect(master);
      osc.start(start);
      osc.stop(stop + 0.02);
      endAt = Math.max(endAt, offset + duration);
    }
    window.setTimeout(() => closeAudioContextQuietly(ctx), Math.ceil((endAt + 0.5) * 1000));
  } catch { /* AudioContext may be unavailable or blocked until user gesture. */ }
}

function playBeeReminderRingingPattern(kind: BeeReminderKind): void {
  playBeeReminderSound(kind);
}

function getActiveAppTabForCoe(): string {
  try { return localStorage.getItem('app_active_tab') ?? 'chat'; } catch { return 'chat'; }
}

// Bee flight physics — slow horizontal drift with gentle vertical sine float
const BEE_DRIFT_SPEED  = 0.50;  // px/frame horizontal (≈ 30 px/s at 60 fps)
const BEE_DRIFT_VAR    = 0.18;  // speed breathing amplitude (slight speed-up/slow-down)
const BEE_DRIFT_PERIOD = 5200;  // ms — period for speed breathing cycle
const FLOAT_FRACTION   = 0.05;  // ±5% of strip height vertical float
const FLOAT_FREQ       = 0.007; // rad/frame for sine float (≈ one wave per ~900 frames / 15 s)
// Attention mode — spring back to a steady hover
const ATTN_SPRING      = 0.007;
const ATTN_DAMPING     = 0.82;
const ATTN_HOVER_AMP   = 0.10;  // tiny hover buzz amplitude when holding position
const TTS_STARTUP_GRACE_MS = 8000;
const TTS_BACKGROUND_RETRY_INTERVAL_MS = 3000;
const TTS_BACKGROUND_RETRY_MAX_MS = 120000;
const TTS_ECHO_SUPPRESSION_MS = 1400;
const TTS_WARMUP_TEXT = 'DugBee voice warmup.';
const TTS_ENGINE_RESPONSE_HEADER = 'X-More-AI-TTS-Engine';
const DEFAULT_BEE_TTS_ENGINE_LABEL = 'DugBee Local TTS';
const LOCAL_TTS_UNAVAILABLE_ENGINE_LABEL = 'DugBee Local TTS unavailable';
const BEE_TOP_LAYER_Z_INDEX = 2147483647;
const MIN_TTS_AUDIO_BYTES = 64;
const VOICE_ASR_MIC_RESET_MISS_THRESHOLD = 2;
const VOICE_ASR_MIC_RESET_WINDOW_MS = 30_000;
const VOICE_ASR_MIC_RESET_COOLDOWN_MS = 5_000;

type TtsStartupStatus = 'warming' | 'ready' | 'fallback';
type TtsWarmupOptions = { background?: boolean };

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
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

function isUsableTtsAudioResponse(response: Response, buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < MIN_TTS_AUDIO_BYTES) return false;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.startsWith('audio/')) return true;

  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 12));
  const isWav = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const isId3Mp3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  const isMp3Frame = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  return isWav || isId3Mp3 || isMp3Frame;
}

function describeTtsAudioResponse(response: Response, buffer: ArrayBuffer): string {
  const contentType = response.headers.get('content-type') || 'missing content-type';
  return `${buffer.byteLength} bytes, ${contentType}`;
}

function splitSpellingTtsUnits(text: string): string[] {
  const units = text
    .split(/\.\s*(?:\.\.\.\s*)?/)
    .map(part => part.trim())
    .filter(Boolean);
  if (units.length <= 1) return [];
  return units.every(unit => unit.length <= 40) ? units : [];
}

function normalizeEchoText(text: string): string {
  return stripDugBeeAddress(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLikelyDugBeeEcho(transcript: string, spokenText: string): boolean {
  const heard = normalizeEchoText(transcript);
  const spoken = normalizeEchoText(spokenText);
  if (!heard || !spoken || heard.length < 8) return false;
  if (spoken.includes(heard) || heard.includes(spoken)) return true;
  const heardWords = heard.split(' ').filter(word => word.length > 2);
  if (heardWords.length < 3) return false;
  const spokenWords = new Set(spoken.split(' ').filter(word => word.length > 2));
  const overlap = heardWords.filter(word => spokenWords.has(word)).length;
  return overlap / heardWords.length >= 0.75;
}

function readBeeGlowPreference(): DugBeeGlowColor {
  try {
    const saved = localStorage.getItem('bee_glow_color') as DugBeeGlowColor | null;
    if (saved && ['default', 'red', 'blue', 'green', 'gold', 'purple', 'pink', 'white'].includes(saved)) {
      return saved;
    }
  } catch { /* localStorage may be unavailable */ }
  return 'default';
}

// Human-readable labels for navigation routes (matches bee_templates navigate_to values)
const NAV_LABELS: Record<string, string> = {
  'chat':            'Chat',
  'build':           'Build',
  'create':          'Create',
  'platform':        'Platform',
  'ide':             'IDE',
  'swarm':           'Swarm Mode',
  'colosseum':       'AI Colosseum',
  'collaborate':     'Collaborate',
  'webview':         'AI WebView',
  'music':           'Music Studio',
  'voice':           'Voice Studio',
  'growth':          'Grow Content',
  'settings':        'Settings',
  'ai':              'Connect AI',
  'agents':          'Agents LLM/API',
  'catalog':         'Model Catalog',
  'openrouter':      'OpenRouter',
  'bridge':          'Bridge Agent',
  'mcp':             'MCP Servers',
  'apps':            'External Apps',
  'scheduler':       'Scheduler',
  'metrics':         'Metrics',
  'skills':          'Skill Builder',
  'translation':     'Translation',
  'browser':         'AI Web Agent',
  'doc-extractor':   'Document Extractor',
  'docextractor':    'Doc Extractor',
  'manual':          'Manual',
  'orchestra':       'Orchestra Mode',
  'execution-intel': 'Execution Intelligence',
  'multiapp':        'Multi-App Pipeline',
  'folderwatchers':  'Folder Watchers',
  'playbooks':       'Playbooks',
  'emailrep':        'Email Reputation',
  'editor':          'Video Editor',
  'doccreator':      'Doc Creator',
  'piceditor':       'Picture Editor',
  'briefing':        "Today's Brief",
  'journal':         'Journal',
};

// COE-1: Per-tab greeting messages spoken by DugBee when the user switches tabs
const TAB_GREETINGS: Record<string, string> = {
  'chat':      "Back in Chat — want to continue where we left off, or start something new?",
  'ide':       "Write Code tab — want me to pick up where the agent left off?",
  'music':     "Music Studio — what are we making?",
  'webview':   "AI Web — want to research something together?",
  'p2p':       "Collaborate tab — joining a session or starting one?",
  'colosseum': "Colosseum — running a match or just watching?",
  'settings':  "Platform settings — need help with something specific?",
  'voice':     "Voice Studio — what would you like to create?",
  'skills':    "Skill Builder — working on something new?",
  'swarm':     "Swarm Mode — ready to run a parallel task?",
  'orchestra': "Orchestra Mode — setting up a pipeline?",
  'briefing':  "Today's Brief is ready — want me to read it to you?",
};

// Maps Bee route keys → App.tsx TabId values (fire 'navigate:tab' to switch)
const ROUTE_TO_TAB: Record<string, string> = {
  'chat':            'chat',
  'build':           'ide',
  'create':          'music',
  'platform':        'agents',
  'ide':             'ide',
  'swarm':           'swarm',
  'colosseum':       'colosseum',
  'collaborate':     'p2p',
  'webview':         'webview',
  'music':           'music',
  'voice':           'voice',
  'growth':          'growth',
  'settings':        'settings',
  'ai':              'ai',
  'agents':          'agents',
  'catalog':         'catalog',
  'openrouter':      'openrouter',
  'bridge':          'bridge',
  'mcp':             'mcp',
  'apps':            'apps',
  'scheduler':       'scheduler',
  'metrics':         'metrics',
  'skills':          'skills',
  'translation':     'translation',
  'browser':         'webagent',
  'doc-extractor':   'docextractor',
  'docextractor':    'docextractor',
  'manual':          'manual',
  'orchestra':       'orchestra',
  'execution-intel': 'execution',
  'multiapp':        'multiapp',
  'folderwatchers':  'folderwatchers',
  'playbooks':       'playbooks',
  'emailrep':        'emailrep',
  'editor':          'editor',
  'doccreator':      'doccreator',
  'piceditor':       'piceditor',
  'briefing':        'briefing',
  'journal':         'journal',
};

/**
 * Quick-nav shortcut table — maps lowercase abbreviations/aliases to route keys.
 * These fire BEFORE the template engine so short inputs like "IDE" or "colosseum"
 * navigate immediately. Matched against the normalized input.
 * NOTE: Keep entries longer/more specific first to prefer precise matches.
 */
const QUICK_NAV: Array<{ words: string[]; route: string }> = [
  // IDE / Code Editor
  { words: ['take me to ide', 'go to ide', 'open ide', 'open the ide', 'navigate to ide', 'talk to ide',
            'ide tab', 'ide please', 'ide page', 'code editor', 'write code', 'coding', 'code workspace',
            'open code', 'go code', 'ide'], route: 'ide' },
  // Chat
  { words: ['take me to chat', 'go to chat', 'open chat', 'chat tab', 'chat page', 'chat please',
            'back to chat', 'go back to chat', 'multi-model chat', 'chat'], route: 'chat' },
  // Top navigation dropdown labels
  { words: ['take me to build', 'go to build', 'open build', 'switch to build', 'build tab',
            'build menu', 'build dropdown', 'build category', 'build'], route: 'build' },
  // Colosseum / Games
  { words: ['take me to ai colosseum', 'go to ai colosseum', 'open ai colosseum', 'ai colosseum',
            'take me to colosseum', 'go to colosseum', 'open colosseum', 'colosseum tab',
            'colosseum please', 'take me to ai coliseum', 'go to ai coliseum', 'open ai coliseum',
            'ai coliseum', 'take me to coliseum', 'go to coliseum', 'open coliseum',
            'coliseum tab', 'coliseum please', 'collosseum', 'ai collosseum', 'colliseum',
            'ai column cs', 'ai column c s', 'ai columns', 'ai column', 'game arena',
            'ai game arena', 'games', 'game tab', 'arena', 'colosseum', 'coliseum'], route: 'colosseum' },
  // Top navigation standalone/category labels
  { words: ['take me to ai webview', 'go to ai webview', 'open ai webview', 'ai webview',
            'take me to ai web view', 'go to ai web view', 'open ai web view', 'ai web view',
            'take me to ai web', 'go to ai web', 'open ai web', 'ai web'], route: 'webview' },
  { words: ['take me to collaborate', 'go to collaborate', 'open collaborate', 'collaborate tab',
            'collaboration', 'collaborate'], route: 'collaborate' },
  { words: ['take me to create', 'go to create', 'open create', 'switch to create', 'create tab',
            'create menu', 'create dropdown', 'create category', 'creation', 'create'], route: 'create' },
  { words: ['take me to platform', 'go to platform', 'open platform', 'switch to platform',
            'platform tab', 'platform menu', 'platform dropdown', 'platform category',
            'platforms', 'plat form', 'flat form', 'the platform', 'platform'], route: 'platform' },
  // Music
  { words: ['take me to music', 'go to music', 'open music', 'music studio', 'music tab',
            'music please', 'music generation', 'make music', 'sounds', 'sound', 'sound studio',
            'audio studio', 'audio', 'music'], route: 'music' },
  // Voice
  { words: ['take me to voice', 'go to voice', 'open voice', 'voice studio', 'voice tab',
            'voice please', 'voice clone', 'voice changer', 'tts', 'voice'], route: 'voice' },
  // Grow Content
  { words: ['take me to content', 'go to content', 'open content', 'content', 'grow content',
            'growth content', 'growth engine', 'content engine', 'content workspace',
            'take me to grow content', 'go to grow content', 'open grow content'], route: 'growth' },
  // Swarm
  { words: ['take me to swarm', 'go to swarm', 'open swarm', 'swarm mode', 'swarm tab',
            'swarm please', 'swarm'], route: 'swarm' },
  // Orchestra
  { words: ['take me to orchestra', 'go to orchestra', 'open orchestra', 'orchestra mode',
            'orchestra tab', 'orchestra please', 'orchestra'], route: 'orchestra' },
  // Settings
  { words: ['take me to settings', 'go to settings', 'open settings', 'settings tab',
            'settings please', 'preferences', 'settings'], route: 'settings' },
  // Collaborate / P2P
  { words: ['take me to collaborate', 'go to collaborate', 'open collaborate', 'p2p', 'collaborate tab',
            'peer to peer', 'p2p bridge', 'collaborate'], route: 'collaborate' },
  // Metrics
  { words: ['take me to metrics', 'go to metrics', 'open metrics', 'metrics tab',
            'metrics please', 'usage stats', 'metrics'], route: 'metrics' },
  // Skills
  { words: ['take me to skills', 'go to skills', 'open skills', 'skill builder', 'build a skill',
            'take me to build a skill', 'go to build a skill', 'open build a skill',
            'skills tab', 'skills please', 'skills'], route: 'skills' },
  // Translation
  { words: ['take me to translation', 'go to translation', 'open translation', 'translation tab',
            'translation please', 'translate', 'translation'], route: 'translation' },
  // Manual
  { words: ['take me to manual', 'go to manual', 'open manual', 'manual tab', 'help', 'manual'], route: 'manual' },
  // AI WebView (top-nav standalone tab — the real WebView2 browser)
  { words: ['take me to ai webview', 'go to ai webview', 'open ai webview', 'ai webview',
            'take me to webview', 'go to webview', 'open webview', 'webview tab',
            'shared browser', 'co-navigate', 'web view tab', 'ai web view', 'webview'], route: 'webview' },
  // AI Web Agent / Browser (older workspace — kept for backward compat)
  { words: ['take me to browser', 'go to browser', 'open browser', 'web agent',
            'browser tab', 'web browser', 'ai web agent', 'browser'], route: 'browser' },
  // Execution Intelligence
  { words: ['take me to intelligence', 'go to intelligence', 'open intelligence', 'execution intel',
            'intelligence tab', 'intelligence'], route: 'execution-intel' },
  // Scheduler
  { words: ['take me to scheduler', 'go to scheduler', 'open scheduler', 'scheduler tab',
            'scheduled runs', 'cron', 'scheduler'], route: 'scheduler' },
  // Multi-App Pipeline
  { words: ['take me to multi-app', 'go to multi-app', 'open multi-app', 'multi app pipeline',
            'pipeline engine', 'multiapp tab', 'multi-app', 'multiapp'], route: 'multiapp' },
  // Folder Watchers
  { words: ['take me to folder watchers', 'go to folder watchers', 'open folder watchers',
            'folder watcher', 'folder watchers', 'watchers tab', 'file watcher', 'folder watcher tab'], route: 'folderwatchers' },
  // Playbooks
  { words: ['take me to playbooks', 'go to playbooks', 'open playbooks', 'playbooks tab',
            'yaml contracts', 'smart contracts', 'playbook', 'playbooks'], route: 'playbooks' },
  // Agents LLM/API (Connections hub)
  { words: ['take me to agents llm api', 'go to agents llm api', 'open agents llm api',
            'agents llm api', 'agents l l m api', 'agents and models', 'agents models',
            'agents and model', 'agents model', 'take me to agents', 'go to agents',
            'open agents', 'agents tab', 'llm api', 'l l m api', 'llm settings',
            'api providers', 'provider settings', 'agent connections', 'agents hub',
            'connections', 'agents'], route: 'agents' },
  // Connect AI / Model Registry
  { words: ['take me to connect ai', 'go to connect ai', 'open connect ai', 'connect ai',
            'connect a i', 'model registry', 'ai registry', 'api keys', 'api key settings',
            'model connections', 'cloud model connections', 'configure ai', 'configure a i'], route: 'ai' },
  // Catalog
  { words: ['take me to catalog', 'go to catalog', 'open catalog', 'catalog tab',
            'model catalog', 'model index', 'platform catalog', 'catalog'], route: 'catalog' },
  // OpenRouter
  { words: ['take me to openrouter', 'go to openrouter', 'open openrouter', 'openrouter',
            'open router', 'browse models', 'model marketplace', 'openrouter marketplace',
            'open router marketplace', 'browse openrouter', 'browse open router',
            'open router catalog', 'openrouter catalog', 'router catalog'], route: 'openrouter' },
  // Bridge Agent
  { words: ['take me to bridge agent', 'go to bridge agent', 'open bridge agent', 'bridge agent',
            'take me to bridge', 'go to bridge', 'open bridge', 'bridge tab', 'bridge nodes',
            'distributed bridge', 'distributed inference', 'bridge'], route: 'bridge' },
  // MCP Servers
  { words: ['take me to mcp servers', 'go to mcp servers', 'open mcp servers', 'mcp servers',
            'take me to mcp server', 'go to mcp server', 'open mcp server', 'mcp server',
            'take me to mcp', 'go to mcp', 'open mcp', 'm c p servers', 'm c p server',
            'm c p', 'tool integrations', 'tool integration', 'mcp'], route: 'mcp' },
  // External Apps
  { words: ['take me to external apps', 'go to external apps', 'open external apps',
            'external apps', 'external applications', 'take me to ext apps', 'go to ext apps',
            'open ext apps', 'ext apps', 'ext app', 'app registry', 'desktop apps',
            'authorized apps', 'apps registry', 'apps'], route: 'apps' },
  // Usage & Cost / Metrics
  { words: ['take me to usage and cost', 'go to usage and cost', 'open usage and cost',
            'usage and cost', 'usage cost', 'usage costs', 'usage and costs', 'usage metrics',
            'token usage', 'cost estimates', 'model performance', 'usage cost metrics',
            'usage'], route: 'metrics' },
  // Email Reputation / DMARC
  { words: ['take me to email reputation', 'go to email reputation', 'open email reputation',
            'email reputation section', 'e mail reputation', 'email rep', 'email reputation monitor',
            'dmarc', 'd marc', 'd mark', 'dmarc monitor', 'd marc monitor', 'd mark monitor',
            'domain reputation', 'email health', 'deliverability', 'spf', 'dkim', 'emailrep'], route: 'emailrep' },
  // Doc Extractor
  { words: ['take me to doc extractor', 'go to doc extractor', 'open doc extractor',
            'take me to extractor', 'go to extractor', 'open extractor', 'extractor',
            'document extractor', 'doc extraction', 'extract documents', 'document extraction',
            'extract docs', 'doc extractor'], route: 'docextractor' },
  // Video Editor
  { words: ['take me to video editor', 'go to video editor', 'open video editor', 'video editor',
            'take me to video', 'go to video', 'open video', 'video', 'videos',
            'session editor', 'session polish', 'edit video', 'video tab', 'editor tab', 'editor'], route: 'editor' },
  // Picture Editor
  { words: ['take me to picture editor', 'go to picture editor', 'open picture editor',
            'take me to picture', 'go to picture', 'open picture', 'picture', 'pictures',
            'take me to images', 'go to images', 'open images', 'images', 'image',
            'take me to image editor', 'go to image editor', 'open image editor',
            'picture editor', 'image editor', 'image studio', 'edit an image', 'edit a photo',
            'crop an image', 'resize a photo', 'photo editor', 'piceditor'], route: 'piceditor' },
  // Doc Creator / Schematic Creator
  { words: ['take me to doc creator', 'go to doc creator', 'open doc creator', 'doc creator',
            'take me to creator', 'go to creator', 'open creator', 'creator',
            'take me to document creator', 'go to document creator', 'open document creator',
            'document creator', 'documents', 'document', 'docs', 'go to documents',
            'create a document', 'create document', 'make a resume', 'make a schematic',
            'schematic creator', 'doc schematic', 'document studio', 'doccreator'], route: 'doccreator' },
  // Today's Brief / Briefing (CAT-2-004)
  { words: ['take me to briefing', 'go to briefing', 'open briefing', 'today\'s brief',
            'daily brief', 'morning brief', 'activity summary', 'briefing'], route: 'briefing' },
  // Journal / Thinking Timeline (CAT-2-004)
  { words: ['take me to journal', 'go to journal', 'open journal', 'thinking timeline',
            'thought journal', 'journal tab', 'journal'], route: 'journal' },
];

interface WebShortcut {
  label: string;
  url: string;
  words: string[];
}

const WEB_SHORTCUTS: WebShortcut[] = [
  {
    label: 'More AI repo',
    url: 'https://github.com/DougTrier/MoreAI',
    words: ['more ai repo', 'more ai repository', 'more ai github', 'more ai git hub', 'more ai source', 'more ai source code', 'trier os repo'],
  },
  {
    label: 'YouTube',
    url: 'https://www.youtube.com/',
    words: ['youtube', 'you tube', 'youtub', 'you tub', 'yt', 'youtube com', 'you tube com'],
  },
  {
    label: 'Google',
    url: 'https://www.google.com/',
    words: ['google', 'goggle', 'google com'],
  },
  {
    label: 'Craigslist',
    url: 'https://www.craigslist.org/',
    words: ['craigslist', 'craigs list', 'craiglist', 'craig list', 'craigslist com', 'craigs list com'],
  },
  {
    label: 'eBay',
    url: 'https://www.ebay.com/',
    words: ['ebay', 'e bay', 'ebay com', 'e bay com'],
  },
  {
    label: 'Bing',
    url: 'https://www.bing.com/',
    words: ['bing', 'bing com'],
  },
  {
    label: 'GitHub',
    url: 'https://github.com/',
    words: ['github', 'git hub', 'github com', 'git hub com'],
  },
  {
    label: 'Reddit',
    url: 'https://www.reddit.com/',
    words: ['reddit', 'redit', 'reddit com'],
  },
  {
    label: 'Amazon',
    url: 'https://www.amazon.com/',
    words: ['amazon', 'amazon com'],
  },
  {
    label: 'Walmart',
    url: 'https://www.walmart.com/',
    words: ['walmart', 'wal mart', 'walmart com', 'wal mart com'],
  },
  {
    label: 'Facebook',
    url: 'https://www.facebook.com/',
    words: ['facebook', 'face book', 'facebook com'],
  },
  {
    label: 'X',
    url: 'https://x.com/',
    words: ['x', 'twitter', 'x com', 'twitter com'],
  },
  {
    label: 'LinkedIn',
    url: 'https://www.linkedin.com/',
    words: ['linkedin', 'linked in', 'linkedin com', 'linked in com'],
  },
  {
    label: 'Wikipedia',
    url: 'https://www.wikipedia.org/',
    words: ['wikipedia', 'wiki pedia', 'wikipedia org'],
  },
  {
    label: 'DuckDuckGo',
    url: 'https://duckduckgo.com/',
    words: ['duckduckgo', 'duck duck go', 'duckduckgo com'],
  },
];

/**
 * Resolve user input to a quick-nav route, or null.
 * Matches exact input, "go <dest>", "<dest> tab/page/section",
 * "take me to <dest>", "dugbee take me to <dest>", etc.
 * Longer phrases in each entry are listed first; iteration order ensures specificity.
 */
function normalizeQuickNav(input: string): string {
  let text = input
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/[-_]/g, ' ')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  text = text
    // Common speech-to-text variants for the AI Colosseum tab.
    .replace(/\b(?:collosseum|colliseum|coliseum|kolosseum)\b/g, 'colosseum')
    .replace(/\b(?:a\s*i|ai)\s+column\s+(?:c\s*s|cs)\b/g, 'ai colosseum')
    .replace(/\b(?:a\s*i|ai)\s+columns?\b/g, 'ai colosseum')
    .replace(/\b(?:plat\s+form|flat\s+form|plant\s+form)\b/g, 'platform')
    .replace(/\bai\s+games?\b/g, 'ai game arena')
    .replace(/\bgame\s+arena\b/g, 'ai game arena');

  text = text
    // Strip common speech-recognition lead-in noise, e.g. "OI want to go to..."
    .replace(/^(?:oi|oh|o|uh|um)\s+(?=(?:i\s+)?(?:want|wanna|need|would)|take|go|open|show|switch|navigate|bring|send)/, '')
    // Strip direct address so "DugBee take me to voice" behaves like "take me to voice".
    .replace(/^(?:please\s+)?(?:(?:hey|ok|okay)\s+)?(?:dugbee\s+)?(?:please\s+)?/, '')
    .trim();

  const commandPrefixes = [
    /^(?:i\s+)?(?:want|wanna|need)\s+(?:to\s+)?(?:go|switch|navigate|move)\s+(?:to\s+)?(?:the\s+)?/,
    /^i\s+would\s+like\s+to\s+(?:go|switch|navigate|move)\s+(?:to\s+)?(?:the\s+)?/,
    /^(?:can you|could you|would you|please)\s+(?:take me to|bring me to|send me to|go to|open|launch|pull up|switch to|navigate to|show me|show)\s+(?:the\s+)?/,
    /^(?:let's|lets)\s+(?:go|switch|move)\s+(?:to\s+)?(?:the\s+)?/,
    /^(?:take me to|bring me to|send me to|go to|open|launch|pull up|switch to|navigate to|show me|show|open the|go)\s+(?:the\s+)?/,
  ];

  for (const prefix of commandPrefixes) {
    text = text.replace(prefix, '').trim();
  }

  return text
    .replace(/\s+(?:tab|page|section|workspace|studio|panel|screen|surface|area|now|please)$/, '')
    .trim();
}

/**
 * Resolve user input to a quick-nav route, or null.
 * Matches direct destinations and natural phrases such as "I want to go to
 * Picture Editor", "take me to sounds", or noisy STT like "OI want to go to
 * image editor".
 */
function resolveQuickNav(input: string): string | null {
  const lower = normalizeQuickNav(input);
  if (!lower) return null;

  const candidates = new Set<string>([lower]);
  if (lower.endsWith(' editor')) candidates.add(lower.replace(/\s+editor$/, ''));
  if (lower.endsWith(' creator')) candidates.add(lower.replace(/\s+creator$/, ''));
  if (lower.endsWith(' extractor')) candidates.add(lower.replace(/\s+extractor$/, ''));
  if (lower.endsWith(' workspace')) candidates.add(lower.replace(/\s+workspace$/, ''));

  for (const entry of QUICK_NAV) {
    for (const word of entry.words) {
      const normalizedWord = normalizeQuickNav(word);
      if (candidates.has(normalizedWord)) return entry.route;
    }
  }
  return null;
}

function normalizeWebShortcutTarget(input: string): string {
  return normalizeQuickNav(input)
    .replace(/\b(?:website|web site|site|page|homepage|home page)\b/g, ' ')
    .replace(/\b(?:in|inside|with|using)\s+(?:the\s+)?(?:ai\s+)?(?:webview|web view|browser|pop out|popout)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveWebShortcut(input: string): WebShortcut | null {
  const target = normalizeWebShortcutTarget(input);
  if (!target) return null;

  const candidates = new Set<string>([
    target,
    target.replace(/\s+/g, ''),
  ]);

  for (const shortcut of WEB_SHORTCUTS) {
    for (const word of shortcut.words) {
      const normalizedWord = normalizeWebShortcutTarget(word);
      if (candidates.has(normalizedWord) || candidates.has(normalizedWord.replace(/\s+/g, ''))) {
        return shortcut;
      }
    }
  }
  return null;
}

const EXTERNAL_APP_LAUNCH_TARGETS = [
  'task manager',
  'windows task manager',
  'taskmgr',
  'resource monitor',
  'resmon',
  'registry editor',
  'registry',
  'regedit',
  'task scheduler',
  'windows task scheduler',
  'task schedular',
  'windows task schedular',
  'settings',
  'windows settings',
  'system settings',
  'calendar',
  'windows calendar',
  'microsoft calendar',
  'photos',
  'microsoft photos',
  'windows photos',
  'pictures',
  'my pictures',
  'picture folder',
  'pictures folder',
  'windows pictures',
  'gallery',
  'windows gallery',
  'photo gallery',
  'photos gallery',
  'store',
  'microsoft store',
  'powerpoint',
  'microsoft powerpoint',
  'power point',
  'outlook',
  'microsoft outlook',
  'file explorer',
  'explorer',
  'windows explorer',
  'clock',
  'alarms',
  'movies and tv',
  'movies tv',
  'word',
  'microsoft word',
  'excel',
  'microsoft excel',
  'edge',
  'microsoft edge',
  'clipchamp',
  'microsoft clipchamp',
  'clickchamp',
  'microsoft clickchamp',
  'copilot',
  'microsoft copilot',
];

const BARE_EXTERNAL_APP_LAUNCH_TARGETS = new Set([
  'task manager',
  'windows task manager',
  'taskmgr',
  'resource monitor',
  'resmon',
  'registry editor',
  'registry',
  'regedit',
  'task scheduler',
  'windows task scheduler',
  'task schedular',
  'windows task schedular',
  'photos',
  'microsoft photos',
  'windows photos',
  'pictures',
  'my pictures',
  'picture folder',
  'pictures folder',
  'windows pictures',
  'gallery',
  'windows gallery',
  'photo gallery',
  'photos gallery',
  'store',
  'microsoft store',
  'clock',
  'alarms',
  'file explorer',
  'windows explorer',
]);

function isLikelyExternalAppLaunch(input: string): boolean {
  const quickTarget = normalizeQuickNav(input);
  let addressed = input
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/[-_]/g, ' ')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  addressed = addressed.replace(/^(?:hey|ok|okay)\s+/, '').trim();
  addressed = addressed.replace(/^(?:dugbee|coe|assistant)\s+/, '').trim();
  addressed = addressed.replace(/^please\s+/, '').trim();

  const target = addressed
    .replace(/^(?:open|launch|start|run|pull up)\s+(?:the\s+)?/, '')
    .trim();
  const hasLaunchVerb = target !== addressed;
  const candidates = [target, quickTarget].filter(Boolean);

  if (hasLaunchVerb) {
    return EXTERNAL_APP_LAUNCH_TARGETS.some(alias =>
      candidates.some(candidate => candidate === alias || candidate.includes(alias))
    );
  }

  return candidates.some(candidate => BARE_EXTERNAL_APP_LAUNCH_TARGETS.has(candidate));
}

interface WeatherRadarWebViewTarget {
  url: string;
  label: string;
  locationLabel: string;
  centered: boolean;
}

interface CoeWeatherAlertItem {
  id: string;
  event: string;
  headline: string;
  severity: string;
  urgency: string;
  certainty: string;
  areaDesc: string;
  effective?: string | null;
  expires?: string | null;
  sent?: string | null;
  description?: string | null;
  instruction?: string | null;
  web?: string | null;
  senderName?: string | null;
}

interface CoeWeatherAlertsToolResult {
  tool: 'weather.alerts';
  status: 'ok' | 'no_alerts' | 'needs_location' | 'error';
  provider: string;
  sourceUrl: string;
  generatedAt: string;
  locationLabel: string;
  locationConfidence: string;
  cacheTtlMs: number;
  alerts: CoeWeatherAlertItem[];
  error: string | null;
}

interface WeatherAlertNotice {
  alert: CoeWeatherAlertItem;
  result: CoeWeatherAlertsToolResult;
  locationContext: LocationContext | null;
}

interface WeatherAlertLookupAnswer {
  status: CoeWeatherAlertsToolResult['status'];
  response: string;
  speechText: string;
  result: CoeWeatherAlertsToolResult | null;
  locationContext: LocationContext | null;
}

const WEATHER_RADAR_WEBVIEW_LABEL = 'Local weather radar';
const WEATHER_RADAR_URL_BASE = 'https://www.windy.com/';
const DUGBEE_WEATHER_ALERT_CHECK_MS = 5 * 60 * 1000;
const DUGBEE_WEATHER_ALERT_LAST_SEEN_KEY = 'dugbee_weather_alert_last_seen_v1';

function isWeatherRadarRequest(input: string): boolean {
  const normalized = normalizeQuickNav(input);
  if (!normalized) return false;
  const hasRadarWord = /\b(?:radar|doppler|nexrad)\b/.test(normalized);
  const hasWeatherWord = /\b(?:weather|storm|storms|rain|raining|snow|snowing|precipitation|local|nearby|map|maps)\b/.test(normalized);
  const hasLocationPhrase = /\b(?:in|near|for|around|my area|near me)\b/.test(normalized);
  const weatherMapAction = /\b(?:weather|storm|rain|precipitation)\b.*\bmaps?\b|\bmaps?\b.*\b(?:weather|storm|rain|precipitation)\b/.test(normalized);
  const plainRadarAction = /^(?:radar|weather radar|local radar|show weather radar|open weather radar|radar map|radar maps|show radar map|open radar map|weather map|weather maps|open weather map|show weather map)$/.test(normalized);
  return weatherMapAction || (hasRadarWord && (hasWeatherWord || hasLocationPhrase || plainRadarAction));
}

function extractWeatherRadarManualLocation(input: string): LocationContext | null {
  const match = input.match(/\b(?:weather\s+)?(?:radar|doppler|nexrad|storm radar|rain radar)\b.*\b(?:in|near|for|around)\s+([^?.!]+)$/i);
  return match ? buildManualLocationContext(match[1]) : null;
}

function weatherRadarCoordinatePair(context: LocationContext | null | undefined): { lat: number; lon: number } | null {
  const lat = context?.lat;
  const lon = context?.lon;
  if (typeof lat !== 'number' || typeof lon !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

function weatherRadarLocationLabel(context: LocationContext | null | undefined): string {
  return context?.label
    || [context?.city, context?.state].filter(Boolean).join(', ')
    || context?.zip
    || context?.timezone
    || 'your area';
}

function buildWeatherRadarWebViewTarget(context: LocationContext | null | undefined): WeatherRadarWebViewTarget {
  const coordinates = weatherRadarCoordinatePair(context);
  const locationLabel = weatherRadarLocationLabel(context);
  if (!coordinates) {
    return {
      url: `${WEATHER_RADAR_URL_BASE}?radar`,
      label: WEATHER_RADAR_WEBVIEW_LABEL,
      locationLabel,
      centered: false,
    };
  }

  const lat = coordinates.lat.toFixed(4);
  const lon = coordinates.lon.toFixed(4);
  return {
    url: `${WEATHER_RADAR_URL_BASE}?radar,${lat},${lon},8`,
    label: WEATHER_RADAR_WEBVIEW_LABEL,
    locationLabel,
    centered: true,
  };
}

function isWeatherAlertRequest(input: string): boolean {
  const normalized = normalizeQuickNav(input);
  if (!normalized) return false;
  const alertPhrase = /\b(?:weather|storm|storms|tornado|tornados|tornadoes|severe weather|severe thunderstorm|flash flood|flood|winter storm|blizzard|hurricane)\s+(?:alerts?|warnings?|watches?|advisories?|outlooks?)\b/.test(normalized);
  const directPhrase = /\b(?:any|active|current|local|nearby|new)?\s*(?:weather\s+)?(?:alerts?|warnings?|watches?|advisories?)\b/.test(normalized);
  const askPhrase = /\b(?:are there|is there|do we have|check|show|tell me)\b.*\b(?:alerts?|warnings?|watches?|advisories?|tornado warning|severe weather)\b/.test(normalized);
  const tornadoSafetyPhrase = /\b(?:tornado|tornados|tornadoes|funnel cloud|funnel clouds)\b/.test(normalized);
  return alertPhrase || directPhrase || askPhrase || tornadoSafetyPhrase;
}

function extractWeatherAlertManualLocation(input: string): LocationContext | null {
  const match = input.match(/\b(?:weather\s+)?(?:alerts?|warnings?|watches?|advisories?|outlooks?|severe weather|tornado warning|storm warning)\b.*\b(?:in|near|for|around)\s+([^?.!]+)$/i);
  return match ? buildManualLocationContext(match[1]) : null;
}

function buildWeatherAlertsLookupInput(
  queryText: string,
  context: LocationContext | null | undefined,
): Record<string, unknown> {
  return {
    tool: 'weather.alerts',
    queryText,
    locationLabel: context?.label,
    locationConfidence: context?.confidence,
    city: context?.city,
    state: context?.state,
    country: context?.country,
    zip: context?.zip,
    timezone: context?.timezone,
    lat: context?.lat,
    lon: context?.lon,
  };
}

function weatherAlertPriority(alert: CoeWeatherAlertItem): number {
  const event = `${alert.event} ${alert.headline}`.toLowerCase();
  if (event.includes('tornado warning')) return 0;
  if (event.includes('severe thunderstorm warning') || event.includes('flash flood warning')) return 1;
  if (alert.severity === 'Extreme') return 0;
  if (alert.severity === 'Severe') return 1;
  if (alert.severity === 'Moderate') return 2;
  if (alert.severity === 'Minor') return 3;
  return 4;
}

function primaryWeatherAlert(alerts: CoeWeatherAlertItem[]): CoeWeatherAlertItem | null {
  if (!alerts.length) return null;
  return [...alerts].sort((a, b) => weatherAlertPriority(a) - weatherAlertPriority(b))[0] ?? null;
}

function weatherAlertKey(alert: CoeWeatherAlertItem): string {
  return [
    alert.id || alert.headline || alert.event,
    alert.expires || alert.effective || '',
  ].join('|');
}

function readLastWeatherAlertKey(): string | null {
  try { return localStorage.getItem(DUGBEE_WEATHER_ALERT_LAST_SEEN_KEY); } catch { return null; }
}

function rememberLastWeatherAlertKey(key: string): void {
  try { localStorage.setItem(DUGBEE_WEATHER_ALERT_LAST_SEEN_KEY, key); } catch { /* ignore */ }
}

function shouldPopWeatherAlert(alert: CoeWeatherAlertItem, lastKey: string | null, manual: boolean): boolean {
  if (manual) return true;
  if (weatherAlertKey(alert) === lastKey) return false;
  const priority = weatherAlertPriority(alert);
  return priority <= 2 || /\b(?:watch|warning)\b/i.test(`${alert.event} ${alert.headline}`);
}

function weatherAlertLocationLabel(
  result: CoeWeatherAlertsToolResult | null,
  context: LocationContext | null | undefined,
): string {
  return result?.locationLabel || weatherRadarLocationLabel(context);
}

function formatWeatherAlertDate(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

function weatherAlertDetailUrl(alert: CoeWeatherAlertItem, result: CoeWeatherAlertsToolResult): string {
  return alert.web || result.sourceUrl || 'https://www.weather.gov/alerts';
}

function composeWeatherAlertAnswer(
  result: CoeWeatherAlertsToolResult | null,
  context: LocationContext | null | undefined,
): WeatherAlertLookupAnswer {
  if (!result) {
    const response = 'I could not check weather alerts just now. The weather alert service did not return a usable response.';
    return { status: 'error', response, speechText: response, result: null, locationContext: context ?? null };
  }

  if (result.status === 'needs_location') {
    const response = 'I need a saved location before I can check local weather alerts. Add city, state, or ZIP in Settings > My Profile; Windows location does not need to be on.';
    return { status: result.status, response, speechText: response, result, locationContext: context ?? null };
  }

  if (result.status === 'error') {
    const response = `I could not reach National Weather Service alerts just now. ${result.error ?? 'Please try again shortly.'}`;
    return { status: result.status, response, speechText: response, result, locationContext: context ?? null };
  }

  const place = weatherAlertLocationLabel(result, context);
  const alert = primaryWeatherAlert(result.alerts);
  if (!alert) {
    const response = `No active National Weather Service alerts for ${place} right now. I will keep checking in the background when a saved location is available.`;
    return { status: 'no_alerts', response, speechText: response, result, locationContext: context ?? null };
  }

  const expires = formatWeatherAlertDate(alert.expires);
  const expiresText = expires ? ` Expires ${expires}.` : '';
  const countText = result.alerts.length === 1 ? '1 active weather alert' : `${result.alerts.length} active weather alerts`;
  const response = `${countText} for ${place}: ${alert.headline || alert.event}.${expiresText}`;
  const instruction = alert.instruction?.split(/\r?\n/).map(line => line.trim()).filter(Boolean)[0];
  const speechText = `Weather alert for ${place}. ${alert.headline || alert.event}.${instruction ? ` ${instruction}` : ''}`;
  return { status: 'ok', response, speechText, result, locationContext: context ?? null };
}

function weatherAlertLevel(alert: CoeWeatherAlertItem): 'extreme' | 'severe' | 'moderate' | 'minor' {
  const priority = weatherAlertPriority(alert);
  if (priority <= 0) return 'extreme';
  if (priority === 1) return 'severe';
  if (priority === 2) return 'moderate';
  return 'minor';
}

function isLikelyMisheardWorkspaceNav(input: string): boolean {
  const normalized = normalizeQuickNav(input);
  if (!normalized || resolveQuickNav(input)) return false;

  const raw = input
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const wordCount = normalized.split(/\s+/).length;
  const hasNavCommand =
    /^(?:please\s+)?(?:(?:hey|ok|okay)\s+)?(?:dugbee\s+)?(?:please\s+)?(?:take me to|bring me to|send me to|go to|open|switch to|navigate to|show me|show)\b/.test(raw);
  const mentionsTabSurface =
    /\b(?:tab|page|section|workspace|work space|screen|surface|menu|dropdown)\b/.test(raw);
  const looksLikeAiTab =
    /^(?:a\s*i|ai)\s+(?:col|coll|cole|call|column|columns|web|game|games)\b/.test(normalized);
  const hasInternalNavWord =
    /\b(?:chat|build|create|platform|webview|web|collaborate|collaboration|colosseum|column|columns|coliseum|collosseum|colliseum|arena|game|games|voice|music|settings|catalog|agents|manual|metrics|swarm|orchestra|email|reputation|dmarc|mcp|bridge|external|apps|usage|cost|connect|openrouter)\b/.test(normalized);

  return wordCount <= 5 && hasInternalNavWord && (hasNavCommand || mentionsTabSurface || looksLikeAiTab);
}

function normalizeDugBeeVoiceTranscript(text: string): string {
  const cleaned = text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\b(?:dug\s*bee|dug\s*be|dugg\s*bee|doug\s*bee|doug\s*be|duck\s*bee|dog\s*bee|dogbee|bug\s*bee|dub\s*bee|duff\s*bee|duffbee|duffy\s*bee|dugby|dougby)\b/gi, 'DugBee')
    .replace(/\b(?:more\s+(?:a\s*i|ai|eye)|moreai)\b/gi, 'More AI')
    .replace(/\b(?:c\s*o\s*e|co\s*e)\b/gi, 'COE')
    .replace(/\btalk\s+(?:two|too|2)\b/gi, 'Talk To')
    .replace(/\b(?:tryer|trier)\s+o\s*s\b/gi, 'Trier OS')
    .replace(/\bopen\s+router\b/gi, 'OpenRouter')
    .replace(/\bbit\s*net\b/gi, 'BitNet')
    .replace(/\b(?:collosseum|colliseum|coliseum|kolosseum)\b/gi, 'Colosseum')
    .replace(/\b(?:a\s*i|ai)\s+columns?\b/gi, 'AI Colosseum')
    // Model / provider names frequently misheard by browser STT
    .replace(/\b(?:llama|lamma|la\s*ma)\b/gi, 'Llama')
    .replace(/\b(?:olama|oh\s*llama|oh\s*lama|uh\s*lama)\b/gi, 'Ollama')
    .replace(/\b(?:anthropic|anthem\s*pic|ant\s*ropic)\b/gi, 'Anthropic')
    .replace(/\b(?:deep\s*seek|deeps\s*seek|deep\s*sick)\b/gi, 'DeepSeek')
    .replace(/\b(?:open\s*ai|open\s*a\s*i|open\s*eye)\b/gi, 'OpenAI')
    .replace(/\b(?:gpt|g\s*p\s*t)\b/g, 'GPT')
    .replace(/\b(?:llm|l\s*l\s*m)\b/gi, 'LLM')
    .replace(/\b(?:battle\s*ship)\b/gi, 'Battleship')
    .replace(/\b(?:monopoly|mono\s*poly)\b/gi, 'Monopoly')
    .replace(/\b(?:black\s*jack)\b/gi, 'Blackjack')
    .replace(/\b(?:word\s*le)\b/gi, 'Wordle')
    .replace(/\b(?:master\s*mind)\b/gi, 'Mastermind')
    .replace(/\s+/g, ' ')
    .trim();
  return canonicalizeDugBeeWakeText(cleaned);
}

function normalizeAssistantDirectedVoiceText(text: string): string {
  return normalizeDugBeeVoiceTranscript(text)
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasDugBeeWakePhrase(text: string): boolean {
  return hasSharedDugBeeWakePhrase(text);
}

function hasModelWakePhrase(text: string): boolean {
  const normalized = normalizeAssistantDirectedVoiceText(text);
  return /^(?:ok|okay|hey|hi|hello)\s+(?:bitnet|claude|chatgpt|gemini|deepseek|grok|mistral|openrouter|ollama)\b/.test(normalized);
}

function isLikelyHandoffProviderReply(text: string): boolean {
  const normalized = normalizeAssistantDirectedVoiceText(stripDugBeeAddress(text));
  if (!normalized) return false;
  const provider =
    '(?:chat\\s*g\\s*p\\s*t|chat\\s*g\\s*t\\s*p|chatgpt|open\\s*ai|openai|gpt|claude|clause|anthropic|deep\\s*seek|deepseek|gemini|google|mistral|minstral|open\\s*router|openrouter)';
  return new RegExp(`^(?:yes|yeah|yep|sure|ok|okay|please|go ahead)?\\s*(?:use|try|with|route to|send to)?\\s*${provider}\\b`, 'i').test(normalized)
    || new RegExp(`\\b(?:yes|yeah|yep|sure|ok|okay|use|try)\\b.{0,40}\\b${provider}\\b`, 'i').test(normalized);
}

function isWeatherVoiceQuestion(text: string): boolean {
  const normalized = normalizeAssistantDirectedVoiceText(text);
  if (!normalized) return false;
  const hasWeatherSubject = /\b(?:weather|whether|forecast|temperature|temp|outside|rain|raining|snow|snowing|storm|storms|wind|windy|humidity|umbrella|jacket|coat|hoodie|degrees)\b/.test(normalized);
  if (!hasWeatherSubject) return false;
  return /^(?:what|whats|what's|what is|how|hows|how's|how is|will|is|are|do|does|should|can|could|tell me|check|show me|give me)\b/.test(normalized)
    || /\b(?:weather|forecast|temperature|temp)\s+(?:today|now|outside|tomorrow|this week|for|in|near)\b/.test(normalized)
    || /\b(?:will it|is it|is there|do i|should i)\b.*\b(?:rain|snow|storm|umbrella|jacket|coat|hoodie)\b/.test(normalized);
}

function isExplicitDugBeeVoiceCommand(text: string): boolean {
  const normalized = normalizeAssistantDirectedVoiceText(text);
  if (!normalized) return false;
  if (/^(?:please\s+)?(?:open|launch|start|run|close|stop|mute|unmute|pull up|go to|take me to|bring me to|send me to|switch to|navigate to|show|show me|set|add|create|make|remind me|wake me|find|search for)\b/.test(normalized)) {
    return true;
  }
  return /^(?:what|whats|what's|tell me|check)\s+(?:the\s+)?(?:time|date|weather)\b/.test(normalized)
    || isWeatherVoiceQuestion(normalized)
    || /^(?:set|start|cancel|stop)\s+(?:a\s+)?(?:timer|alarm|reminder)\b/.test(normalized);
}

function shouldAcceptAutomaticVoiceTranscript(text: string): boolean {
  return hasDugBeeWakePhrase(text)
    || hasModelWakePhrase(text)
    || isLikelyHandoffProviderReply(text)
    || isExplicitDugBeeVoiceCommand(text);
}

function isLikelyUsefulManualVoiceTranscript(text: string): boolean {
  const normalized = normalizeAssistantDirectedVoiceText(text);
  if (!normalized) return false;
  if (shouldAcceptAutomaticVoiceTranscript(normalized)) return true;
  if (/^(?:who|what|when|where|why|how|tell me|explain|summari[sz]e|help|can you|could you|would you|please|i want|i need|write|create|make|build|open|go|navigate|switch|turn|run|download|install|setup|show|find|search|read|say|use|try|check|give me)\b/.test(normalized)) {
    return true;
  }
  return normalized.split(/\s+/).length >= 6;
}

function isZeroConfidenceSpeechResult(confidence: number | null): boolean {
  return confidence != null && confidence <= 0.01;
}

function buildSpeechRecognitionMissMessage(
  rawTranscript: string,
  normalizedTranscript: string,
  confidence: number | null,
  deviceLabel?: string,
): string {
  const heard = (rawTranscript || normalizedTranscript).trim();
  const confidenceText = confidence != null ? ` Confidence ${Math.round(confidence * 100)}%.` : '';
  const deviceText = deviceLabel ? ` Active input: ${deviceLabel}.` : '';
  if (isZeroConfidenceSpeechResult(confidence)) {
    return heard
      ? `Browser speech recognition guessed "${heard}" with 0% confidence, so More AI ignored it instead of treating it as what you said.${deviceText} Check the selected Windows input device or try push-to-talk once after switching microphones.`
      : `Browser speech recognition returned a 0% confidence result, so More AI ignored it.${deviceText} Check the selected Windows input device or try push-to-talk once after switching microphones.`;
  }
  return heard
    ? `Voice input heard "${heard}", but not a clear DugBee command. No action was run.${confidenceText}`
    : 'Voice input heard speech, but not enough clear words to run a DugBee command. No action was run.';
}

function isLocalBrainOfflineNotice(text: string): boolean {
  return /\b(?:isn't|is not|isnt)\s+running\s+right\s+now\b/i.test(text)
    || /\b(?:bitnet|ollama|local brain|selected dugbee brain)\b[\s\S]{0,120}\b(?:not available|request failed|offline|connection refused|running right now)\b/i.test(text);
}

function summarizeLiveProviderError(error: unknown): string {
  const raw = String(error ?? '').toLowerCase();
  if (/\b(?:timed out|timeout|deadline)\b/.test(raw)) return 'request timed out from the app process';
  if (/\b(?:certificate|cert|tls|ssl|rustls|unknown issuer|invalid peer)\b/.test(raw)) return 'TLS/certificate trust failed in the app process';
  if (/\b(?:dns|resolve|lookup|no such host|name or service)\b/.test(raw)) return 'DNS lookup failed in the app process';
  if (/\bproxy\b/.test(raw)) return 'proxy connection failed in the app process';
  if (/\b(?:connection refused|could not connect|failed to connect|connect error)\b/.test(raw)) return 'network connect failed in the app process';
  if (/\b429\b|too many requests|rate limit/.test(raw)) return 'provider rate-limited the request';
  if (/\b403\b|forbidden/.test(raw)) return 'provider denied the request';
  if (/\b5\d\d\b/.test(raw)) return 'provider returned a server error';
  if (/\b(?:request failed|error sending request)\b/.test(raw)) return 'network send failed in the app process';
  return 'app network request failed';
}

function weatherNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function weatherString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function weatherArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function weatherArrayNumber(container: Record<string, unknown>, key: string, index: number): number | null {
  return weatherNumber(weatherArray(container[key])[index]);
}

function weatherArrayString(container: Record<string, unknown>, key: string, index: number): string | null {
  return weatherString(weatherArray(container[key])[index]);
}

function weatherFallbackLocationLabel(input: CoeWeatherLookupInput): string {
  return input.locationLabel
    || [input.city, input.state, input.country, input.zip].filter(Boolean).join(', ')
    || 'your selected location';
}

async function lookupWeatherViaBrowserFetch(input: CoeWeatherLookupInput): Promise<CoeWeatherToolResult> {
  if (typeof input.lat !== 'number' || typeof input.lon !== 'number') {
    return {
      tool: input.tool,
      status: 'needs_location',
      provider: 'Open-Meteo',
      sourceUrl: 'https://open-meteo.com/',
      generatedAt: new Date().toISOString(),
      observedAt: null,
      locationLabel: weatherFallbackLocationLabel(input),
      locationConfidence: input.locationConfidence ?? 'unknown',
      stale: false,
      cacheTtlMs: getLiveContextCacheTtlMs(input.tool),
      current: null,
      daily: [],
      hourly: [],
      error: 'Browser fallback needs saved coordinates for this weather request.',
    };
  }

  const forecastDays = Math.max(1, Math.min(10, input.forecastDays || 1));
  const params = new URLSearchParams({
    latitude: String(input.lat),
    longitude: String(input.lon),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum',
    hourly: 'precipitation_probability,precipitation,weather_code',
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    precipitation_unit: 'inch',
    timezone: input.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'auto',
    forecast_days: String(forecastDays),
  });

  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`browser weather fetch returned HTTP ${response.status}`);
  }
  const json = await response.json() as Record<string, unknown>;
  const current = (json.current && typeof json.current === 'object' ? json.current : {}) as Record<string, unknown>;
  const daily = (json.daily && typeof json.daily === 'object' ? json.daily : {}) as Record<string, unknown>;
  const hourly = (json.hourly && typeof json.hourly === 'object' ? json.hourly : {}) as Record<string, unknown>;

  const parsedCurrent = Object.keys(current).length > 0 ? {
    temperatureF: weatherNumber(current.temperature_2m),
    feelsLikeF: weatherNumber(current.apparent_temperature),
    humidityPercent: weatherNumber(current.relative_humidity_2m),
    windMph: weatherNumber(current.wind_speed_10m),
    windDirectionDegrees: weatherNumber(current.wind_direction_10m),
    weatherCode: weatherNumber(current.weather_code),
    observedAt: weatherString(current.time),
  } : null;

  const dailyLength = weatherArray(daily.time).length;
  const parsedDaily = Array.from({ length: dailyLength }, (_, index) => {
    const date = weatherArrayString(daily, 'time', index);
    if (!date) return null;
    return {
      date,
      highF: weatherArrayNumber(daily, 'temperature_2m_max', index),
      lowF: weatherArrayNumber(daily, 'temperature_2m_min', index),
      weatherCode: weatherArrayNumber(daily, 'weather_code', index),
      precipitationProbabilityMax: weatherArrayNumber(daily, 'precipitation_probability_max', index),
      precipitationInches: weatherArrayNumber(daily, 'precipitation_sum', index),
    };
  }).filter((item): item is NonNullable<typeof item> => Boolean(item));

  const hourlyLength = Math.min(weatherArray(hourly.time).length, 72);
  const parsedHourly = Array.from({ length: hourlyLength }, (_, index) => {
    const time = weatherArrayString(hourly, 'time', index);
    if (!time) return null;
    return {
      time,
      precipitationProbability: weatherArrayNumber(hourly, 'precipitation_probability', index),
      precipitationInches: weatherArrayNumber(hourly, 'precipitation', index),
      weatherCode: weatherArrayNumber(hourly, 'weather_code', index),
    };
  }).filter((item): item is NonNullable<typeof item> => Boolean(item));

  return {
    tool: input.tool,
    status: 'ok',
    provider: 'Open-Meteo',
    sourceUrl: 'https://open-meteo.com/',
    generatedAt: new Date().toISOString(),
    observedAt: parsedCurrent?.observedAt ?? null,
    locationLabel: weatherFallbackLocationLabel(input),
    locationConfidence: input.locationConfidence ?? 'medium',
    stale: false,
    cacheTtlMs: getLiveContextCacheTtlMs(input.tool),
    current: parsedCurrent,
    daily: parsedDaily,
    hourly: parsedHourly,
    error: null,
  };
}

function scoreSpeechAlternative(transcript: string, confidence: number): number {
  const normalized = normalizeQuickNav(transcript);
  let score = Number.isFinite(confidence) ? confidence : 0;
  if (resolveQuickNav(transcript)) score += 0.35;
  if (isLikelyMisheardWorkspaceNav(transcript)) score += 0.25;
  if (/\b(?:dugbee|more ai|coe|talk to|timer|alarm|math|calculate|open|show|go|take|switch)\b/i.test(normalizeDugBeeVoiceTranscript(transcript))) {
    score += 0.12;
  }
  if (normalized.length >= 3) score += Math.min(0.08, normalized.length / 500);
  return score;
}

function getSpeechRecognitionAlternatives(result: SpeechRecognitionResult): SpeechRecognitionAuditAlternative[] {
  const alternatives: SpeechRecognitionAuditAlternative[] = [];
  for (let index = 0; index < result.length; index += 1) {
    const alternative = result[index];
    const transcript = alternative?.transcript?.trim() ?? '';
    if (!transcript) continue;
    const confidence = Number.isFinite(alternative.confidence) ? alternative.confidence : null;
    alternatives.push({
      transcript,
      normalized: normalizeDugBeeVoiceTranscript(transcript),
      confidence,
      score: scoreSpeechAlternative(transcript, confidence ?? 0),
      chosen: false,
    });
  }
  alternatives.sort((a, b) => b.score - a.score);
  if (alternatives[0]) alternatives[0].chosen = true;
  return alternatives;
}

function getBestSpeechRecognitionText(result: SpeechRecognitionResult): {
  text: string;
  alternatives: SpeechRecognitionAuditAlternative[];
  confidence: number | null;
} {
  const alternatives = getSpeechRecognitionAlternatives(result);
  const bestAlternative = alternatives[0] ?? null;
  return {
    text: bestAlternative?.normalized ?? '',
    alternatives,
    confidence: bestAlternative?.confidence ?? null,
  };
}

const DUGBEE_SESSION_INTRO_KEY = 'more_ai_dugbee_intro_spoken_session';
const DUGBEE_SESSION_UNKNOWN_KEY = 'more_ai_dugbee_unknown_spoken_session';
const DUGBEE_SESSION_UNKNOWN_ROTATION_KEY = 'more_ai_dugbee_unknown_clarification_index';

const DUGBEE_UNKNOWN_CLARIFICATIONS = [
  'I may have missed that. Which workspace, feature, or setting did you want?',
  'Could you say that another way? I can open a workspace, explain a feature, or take you to Manual.',
  'I caught part of that, but not enough to act. Try naming the tab or feature you want.',
  'That sounded unclear on my end. Do you want me to navigate somewhere, answer a question, or open Manual?',
];

function normalizeDugBeeResponseSignature(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[-_]/g, ' ')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function markSessionMessageOnce(key: string): boolean {
  try {
    if (sessionStorage.getItem(key) === 'true') return false;
    sessionStorage.setItem(key, 'true');
    return true;
  } catch {
    return true;
  }
}

function nextSessionClarification(): string {
  try {
    const current = parseInt(sessionStorage.getItem(DUGBEE_SESSION_UNKNOWN_ROTATION_KEY) ?? '0', 10);
    const index = Number.isFinite(current) ? current : 0;
    sessionStorage.setItem(
      DUGBEE_SESSION_UNKNOWN_ROTATION_KEY,
      String((index + 1) % DUGBEE_UNKNOWN_CLARIFICATIONS.length),
    );
    return DUGBEE_UNKNOWN_CLARIFICATIONS[index % DUGBEE_UNKNOWN_CLARIFICATIONS.length];
  } catch {
    return DUGBEE_UNKNOWN_CLARIFICATIONS[0];
  }
}

function applyDugBeeSessionResponseRules(res: BeeResponse, displayResponse: string): string {
  const signature = normalizeDugBeeResponseSignature(displayResponse);
  const isIntro =
    res.template_id === 'empty_input' ||
    signature.includes("i'm dugbee ask me anything") ||
    signature.includes("hey i'm dugbee your more ai guide");
  if (isIntro) {
    return markSessionMessageOnce(DUGBEE_SESSION_INTRO_KEY)
      ? displayResponse
      : 'I am here. What would you like to do next?';
  }

  const isUnknown =
    res.source === 'fallback' ||
    signature.includes("i'm dugbee and i'm not sure about that one yet") ||
    signature.includes('try asking about a specific feature workspace or setting');
  if (isUnknown) {
    return markSessionMessageOnce(DUGBEE_SESSION_UNKNOWN_KEY)
      ? displayResponse
      : nextSessionClarification();
  }

  return displayResponse;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readInt(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = parseInt(localStorage.getItem(key) ?? '', 10);
    return isNaN(v) ? fallback : Math.max(min, Math.min(max, v));
  } catch { return fallback; }
}

const getBeeSize = (h: number) => Math.round(h * BEE_SIZE_RATIO);
const getHomeY = (h: number) => Math.max(0, (h - getBeeSize(h)) / 2);

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `bee-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

const TTS_PRONUNCIATION_LEXICON_KEY = 'more_ai_tts_pronunciation_lexicon_v1';

interface TtsPronunciationRule {
  term: string;
  spoken: string;
  updatedAt: string;
  source?: string;
}

const DEFAULT_TTS_PRONUNCIATIONS: TtsPronunciationRule[] = [
  { term: 'Trier OS', spoken: 'Tree-er O S', updatedAt: 'builtin', source: 'builtin' },
  { term: 'Trier', spoken: 'Tree-er', updatedAt: 'builtin', source: 'builtin' },
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizePronunciationPart(text: string, maxLen: number): string {
  return text
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

function readUserTtsPronunciations(): TtsPronunciationRule[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(TTS_PRONUNCIATION_LEXICON_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((rule): TtsPronunciationRule | null => {
        const term = sanitizePronunciationPart(String(rule?.term ?? ''), 80);
        const spoken = sanitizePronunciationPart(String(rule?.spoken ?? ''), 120);
        if (!term || !spoken) return null;
        return {
          term,
          spoken,
          updatedAt: String(rule?.updatedAt ?? new Date().toISOString()),
          source: String(rule?.source ?? 'user'),
        };
      })
      .filter((rule): rule is TtsPronunciationRule => Boolean(rule));
  } catch {
    return [];
  }
}

function writeUserTtsPronunciation(rule: TtsPronunciationRule): void {
  try {
    const existing = readUserTtsPronunciations()
      .filter(item => item.term.toLowerCase() !== rule.term.toLowerCase());
    localStorage.setItem(TTS_PRONUNCIATION_LEXICON_KEY, JSON.stringify([rule, ...existing].slice(0, 100)));
  } catch { /* localStorage may be unavailable */ }
}

function parsePronunciationTeaching(input: string): TtsPronunciationRule | null {
  const text = sanitizePronunciationPart(stripDugBeeAddress(input), 180);
  const patterns = [
    /^(?:please\s+)?(?:teach|set|save|remember|correct|fix|change)\s+(?:the\s+)?(?:pronunciation\s+of\s+)?(?:pronounce\s+)?["']?(.+?)["']?\s+(?:as|like|to)\s+["']?(.+?)["']?$/i,
    /^(?:please\s+)?(?:i\s+)?pronounce\s+["']?(.+?)["']?\s+(?:as|like|to)\s+["']?(.+?)["']?$/i,
    /^(?:please\s+)?(?:i\s+)?say\s+["']?(.+?)["']?\s+(?:as|like)\s+["']?(.+?)["']?$/i,
    /^["']?(.+?)["']?\s+is\s+pronounced\s+["']?(.+?)["']?$/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const term = sanitizePronunciationPart(match[1] ?? '', 80);
    const spoken = sanitizePronunciationPart(match[2] ?? '', 120);
    if (term.length >= 2 && spoken.length >= 2) {
      return { term, spoken, updatedAt: new Date().toISOString(), source: 'user' };
    }
  }
  return null;
}

function applyTtsPronunciationLexicon(raw: string): string {
  const rules = [...readUserTtsPronunciations(), ...DEFAULT_TTS_PRONUNCIATIONS]
    .sort((a, b) => b.term.length - a.term.length);
  return rules.reduce((text, rule) => {
    const pattern = new RegExp(`\\b${escapeRegExp(rule.term)}\\b`, 'gi');
    return text.replace(pattern, rule.spoken);
  }, raw);
}

/** Strip emojis, markdown, and noise that makes TTS sound robotic or choppy. */
function cleanForTTS(raw: string): string {
  return raw
    // Remove emoji (broad unicode ranges)
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, '')
    .replace(/[\u{2600}-\u{27BF}]/gu, '')
    .replace(/[\u{FE00}-\u{FEFF}]/gu, '')
    // Strip markdown formatting — keep the inner text
    .replace(/\*{1,3}([^*\n]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_\n]+)_{1,3}/g, '$1')
    .replace(/`[^`\n]+`/g, '')          // inline code → drop entirely (sounds bad spoken)
    .replace(/```[\s\S]*?```/g, '')     // code blocks → drop
    .replace(/#{1,6}\s+/g, '')          // headings marker
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [text](url) → text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')    // images → drop
    // Clean up punctuation/spacing
    .replace(/^\s*[-*+•]\s+/gm, '')     // bullet points
    .replace(/^\s*\d+[.)]\s+/gm, '')    // numbered lists
    .replace(/\n{2,}/g, '. ')           // paragraph breaks → natural pause
    .replace(/\n/g, ' ')               // single newlines → space
    .replace(/\s{2,}/g, ' ')           // collapse whitespace
    .trim();
}

function applyTtsPronunciationHints(raw: string): string {
  return applyTtsPronunciationLexicon(raw)
    // Context-sensitive "record": More AI's Record button is the verb, not a vinyl album.
    .replace(/\b(album|vinyl|music)\s+record\b/gi, '$1 reckerd')
    .replace(/\brecord(?=\s+(?:player|album|vinyl|label|collection|store|needle|pressing|sleeve|scratch|sales|history|ledger|entry|row|database|data|result|results|of\b))/gi, 'reckerd')
    .replace(/\brecord(?=\s+(?:button|captures?|starts?|stops?|is|will|a|an|the|this|that|your|my|video|screen|session|meeting|audio|voice|clip|webcam|stream|broadcast|file|mp4|now|again|it|them|something))/gi, 'rih-kord')
    .replace(/\brecord\b/gi, 'rih-kord');
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function BeeStrip() {
  const { t } = useTranslation();

  // ── Resize state ─────────────────────────────────────────────────────────
  const [stripHeight, setStripHeight] = useState(() =>
    readInt('bee_strip_height', STRIP_H_DEFAULT, STRIP_H_MIN, STRIP_H_MAX));
  const beeSize = getBeeSize(stripHeight);
  const beeSizePx = `${beeSize}px`;
  const [ctrlWidth, setCtrlWidth] = useState(() =>
    readInt('bee_ctrl_width', CTRL_W_DEFAULT, CTRL_W_MIN, CTRL_W_MAX));

  // Persist on change
  useEffect(() => { localStorage.setItem('bee_strip_height', String(stripHeight)); }, [stripHeight]);
  useEffect(() => { localStorage.setItem('bee_ctrl_width',  String(ctrlWidth));   }, [ctrlWidth]);

  // One-time cleanup: remove stale keys + migrate old narrow ctrl width to new default.
  useEffect(() => {
    try { localStorage.removeItem('bee_wake_word_enabled'); } catch { /* ignore */ }
    // If saved width was below the new minimum (was 160–270), reset it to the new default
    try {
      const saved = parseInt(localStorage.getItem('bee_ctrl_width') ?? '', 10);
      if (!isNaN(saved) && saved < CTRL_W_MIN) {
        localStorage.setItem('bee_ctrl_width', String(CTRL_W_DEFAULT));
        setCtrlWidth(CTRL_W_DEFAULT);
      }
    } catch { /* ignore */ }
  }, []);

  // ── Core state ─────────────────────────────────────────────────────────────
  const [beeState, setBeeState]     = useState<BeeState>('idle');
  const [beeGlow, setBeeGlow]       = useState<DugBeeGlowColor>(readBeeGlowPreference);
  const [beeMotion, setBeeMotion]   = useState<BeeMotionMode>('normal');
  const [beeVanished, setBeeVanished] = useState(false);
  const [beeRoaming, setBeeRoaming] = useState(false);
  const [responseText, setResponseText] = useState('');
  const [intentLabel, setIntentLabel]   = useState('');
  const [inputValue, setInputValue]     = useState('');
  const [weatherAlertNotice, setWeatherAlertNotice] = useState<WeatherAlertNotice | null>(null);
  const [beeReminders, setBeeReminders] = useState<BeeReminder[]>([]);
  const [reminderNow, setReminderNow] = useState(() => Date.now());
  const [isMuted, setIsMuted] = useState<boolean>(() => {
    try { return readDugBeeQuietState(); } catch { return false; }
  });
  // COE-5-4: user-configurable silence grace window (0.8s / 1.5s / 3s)
  const [silenceThresholdMs, setSilenceThresholdMs] = useState<number>(() => {
    try { return parseInt(localStorage.getItem('coe_silence_ms') ?? '', 10) || 1500; } catch { return 1500; }
  });
  const [coeSpeechMode, setCoeSpeechMode] = useState<CoeSpeechMode>(() => {
    try { return parseCoeSpeechMode(localStorage.getItem('coe_speech_mode')); } catch { return 'normal'; }
  });
  // Voice input is a separate browser/WebView2 SpeechRecognition path from DugBee TTS.
  // Track it directly so unavailable or denied mic input never looks like a dead button.
  const [voiceInputHealth, setVoiceInputHealth] = useState<VoiceInputHealth>('unknown');
  const [voiceInputIssue, setVoiceInputIssue] = useState('');
  const lastVoiceAsrMissNoticeAtRef = useRef(0);
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory]         = useState<HistoryRow[]>([]);
  const [historyDrawerStyle, setHistoryDrawerStyle] = useState<CSSProperties>({});
  const [showVCC, setShowVCC]         = useState(false);
  // ── Push-to-Talk + Conversation Mode state ────────────────────────────────
  // SAFETY: only ONE SpeechRecognition instance ever exists at a time.
  // Conversation mode is safe because we only reopen the mic AFTER TTS finishes —
  // never two concurrent instances. The sequence is:
  //   user speaks → STT result → DugBee thinks → TTS plays → mic reopens
  const [isListening, setIsListening] = useState(false);
  const [conversationMode, setConversationMode] = useState<boolean>(() => {
    try { return localStorage.getItem('bee_conv_mode') === 'true'; } catch { return false; }
  });
  const conversationModeRef = useRef(false); // mirror for closure access
  const convPendingRef   = useRef(false);            // set after STT result; triggers mic reopen after TTS
  const prevBeeStateRef  = useRef<BeeState>('idle'); // detect speaking→idle transition
  const startPTTRef      = useRef<((opts?: { manual?: boolean }) => void) | null>(null); // always-current PTT fn for conv reopen
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const isListeningRef = useRef(false);
  const localBrainOfflineNoticeLastSeenAtRef = useRef(0);
  const pendingDugBeeReplyUntilRef = useRef(0);
  const pendingDugBeeActionRef = useRef<DugBeePendingVoiceAction | null>(null);
  const [pendingDugBeeReplyLabel, setPendingDugBeeReplyLabel] = useState('');
  const [voiceLog, setVoiceLog] = useState<VoiceExchange[]>([]);
  const [showVoiceLog, setShowVoiceLog] = useState(false);

  const appendVoiceLogEntry = useCallback((entry: Omit<VoiceExchange, 'id' | 'ts'>) => {
    const exchange: VoiceExchange = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      ...entry,
    };
    setVoiceLog(prev => [...prev.slice(-99), exchange]);
    setShowVoiceLog(true);
  }, []);

  const clearPendingDugBeeReply = useCallback(() => {
    pendingDugBeeReplyUntilRef.current = 0;
    pendingDugBeeActionRef.current = null;
    setPendingDugBeeReplyLabel('');
  }, []);

  const markPendingDugBeeReply = useCallback((label: string, ttlMs = 120_000, prompt = label) => {
    const action = buildDugBeePendingVoiceAction({
      prompt,
      action: 'provider_handoff',
      expectedAnswerType: 'provider_choice',
      ttlMs,
    });
    pendingDugBeeActionRef.current = action;
    pendingDugBeeReplyUntilRef.current = action.expiresAt;
    setPendingDugBeeReplyLabel(label);
    voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'waiting_for_answer');
  }, []);

  const hasActivePendingDugBeeReply = useCallback(() => {
    const expiresAt = pendingDugBeeActionRef.current?.expiresAt ?? pendingDugBeeReplyUntilRef.current;
    if (Date.now() <= expiresAt) return true;
    if (pendingDugBeeReplyUntilRef.current) clearPendingDugBeeReply();
    return false;
  }, [clearPendingDugBeeReply]);

  const syncPendingDugBeeReplyFromResponse = useCallback((response: string) => {
    const normalized = response.toLowerCase();
    if (
      /\bwhich\s+(?:available\s+)?api\s+provider\b/.test(normalized) ||
      /\breply\s+with\b[\s\S]{0,160}\b(?:chatgpt|chat gpt|claude|deepseek|deep seek|gemini|openrouter|open router|mistral)\b/.test(normalized)
    ) {
      markPendingDugBeeReply('Waiting for provider choice', 120_000, response);
      appendVoiceLogEntry({
        userText: 'DugBee asked a follow-up',
        answer: response,
        brainName: 'DugBee',
        brainIcon: 'DB',
        kind: 'pending',
      });
      return;
    }
    clearPendingDugBeeReply();
  }, [appendVoiceLogEntry, clearPendingDugBeeReply, markPendingDugBeeReply]);

  // Persist conversation mode preference and keep ref in sync
  useEffect(() => {
    try { localStorage.setItem('bee_conv_mode', String(conversationMode)); } catch {}
    conversationModeRef.current = conversationMode;
  }, [conversationMode]);
  useEffect(() => { isListeningRef.current = isListening; }, [isListening]);
  useEffect(() => {
    const supported = Boolean(getBrowserSpeechRecognitionCtor());
    setVoiceInputHealth(supported ? 'ready' : 'unavailable');
    setVoiceInputIssue(supported ? '' : beeVoiceContract.asr.unavailableMessage);
  }, []);
  const [agentAttribution, setAgentAttribution] = useState<string | null>(null); // "Claude" | "ChatGPT" | null

  // ── Voice chat log — running Q&A with the selected brain ─────────────────────
  // Shown in the expandable panel below the bee-brain-row indicator.
  // ── Active brain routing indicator — syncs with TalkToSelector via localStorage ──
  const [activeBrainId, setActiveBrainId] = useState<string>(() => {
    try { return localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local'; } catch { return 'dugbee_local'; }
  });
  // Real liveness: true=server responding, false=offline, null=still checking
  const [brainServerLive, setBrainServerLive] = useState<boolean | null>(null);
  const [showDiag, setShowDiag]       = useState(false);
  const [diagData, setDiagData]       = useState<Record<string, unknown> | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagAction, setDiagAction]   = useState<string | null>(null); // 'starting'|'killing'|'testing'|null
  const [diagError, setDiagError]     = useState<string | null>(null); // last start/stop error message
  const [diagVoiceTestResult, setDiagVoiceTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [diagLiveGateResult, setDiagLiveGateResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [diagPos, setDiagPos]         = useState({ top: 0, left: 0 });
  const diagBtnRef                    = useRef<HTMLButtonElement>(null);
  // Voice Library
  // Actual port bee_server.py is listening on (may differ from 7874 if fallback fired)
  const [beePort, setBeePort]                 = useState(7874);
  const [ttsStartupStatus, setTtsStartupStatus] = useState<TtsStartupStatus>('warming');
  const [ttsEngineLabel, setTtsEngineLabel]   = useState(DEFAULT_BEE_TTS_ENGINE_LABEL);
  const [showVoiceLib, setShowVoiceLib]       = useState(false);
  const [piperVoices, setPiperVoices]         = useState<PiperVoiceEntry[]>([]);
  const [edgeVoices, setEdgeVoices]           = useState<EdgeVoiceEntry[]>([]);
  const [voiceLibLoading, setVoiceLibLoading] = useState(false);
  const [voiceLibTab, setVoiceLibTab]         = useState<'edge' | 'piper'>('edge');
  const [voiceAction, setVoiceAction]         = useState<string | null>(null); // voice_id being acted on
  const pollTimerRef                          = useRef<ReturnType<typeof setInterval> | null>(null);
  // navConfirm removed — navigation is now immediate (no confirm step)

  // ── Refs ────────────────────────────────────────────────────────────────────
  const sessionId        = useRef(generateSessionId());
  const stripRef         = useRef<HTMLDivElement>(null);
  // Tracks when continuous silence began across no-speech restarts.
  // null = mic hasn't fired no-speech yet this session.
  // Set when first no-speech fires; reset when the user actually speaks.
  const silenceStartRef  = useRef<number | null>(null);
  const voiceInputDeviceLabelRef = useRef('');
  const zeroConfidenceSpeechMissesRef = useRef({ count: 0, lastAt: 0 });
  const voiceInputResetInFlightRef = useRef(false);
  const voiceInputLastResetAtRef = useRef(0);
  // ── Conversation session state machine ────────────────────────────────────
  // Counts how many agent responses have arrived since the user last spoke.
  // Conversation mode itself stays enabled until the user turns it off.
  const unansweredAgentTurnsRef  = useRef(0);
  // Always-fresh reference to `speak` for async voice callbacks.
  const speakRef         = useRef<(text: string, options?: CoeSpeakOptions) => Promise<void>>(async () => {});
  const logDugBeeVoiceEvent = useCallback((entry: DugBeeVoiceEventAudit) => {
    invoke('bee_log_voice_event', {
      sessionId: sessionId.current,
      requestId: entry.requestId ?? null,
      eventType: entry.eventType,
      eventSource: entry.eventSource ?? 'voice',
      rawTranscript: entry.rawTranscript ?? null,
      normalizedTranscript: entry.normalizedTranscript ?? null,
      alternativesJson: entry.alternatives ? JSON.stringify(entry.alternatives) : null,
      accepted: entry.accepted ?? null,
      decisionReason: entry.decisionReason ?? null,
      actionKind: entry.actionKind ?? null,
      actionTarget: entry.actionTarget ?? null,
      actionLabel: entry.actionLabel ?? null,
      confidence: entry.confidence ?? null,
    }).catch(() => {});
  }, []);
  const coeLatencyTurnRef = useRef<CoeLatencyTurnMeta | null>(null);
  const liveContextCacheRef = useRef<Map<string, { expiresAt: number; answer: CoeLiveContextAnswer }>>(new Map());
  const recentIntentsRef = useRef<CoeSessionIntentSummary[]>([]);
  const recentIntentSessionRef = useRef<string | null>(null);
  const weatherAlertCheckInFlightRef = useRef(false);
  const beeRequestSeqRef = useRef(0);
  const lastWeatherAlertKeyRef = useRef<string | null>(readLastWeatherAlertKey());
  const ringingReminderIdsRef = useRef<Set<string>>(new Set());
  const reminderRingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reminderRingKindRef = useRef<BeeReminderKind | null>(null);
  const voiceConversationStateRef = useRef<CoeVoiceConversationState>('idle');
  const coeSpeechModeRef = useRef<CoeSpeechMode>(coeSpeechMode);
  const lastVoiceDocumentTaskRef = useRef<LastVoiceDocumentTask | null>(null);
  const floaterRef       = useRef<HTMLDivElement>(null);
  const controlsRef      = useRef<HTMLDivElement>(null);
  const inputRef         = useRef<HTMLInputElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const historyDrawerRef = useRef<HTMLDivElement>(null);

  const positionHistoryDrawer = useCallback(() => {
    const button = historyButtonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const gap = 8;
    const viewportPadding = 12;
    const width = Math.min(360, Math.max(260, window.innerWidth - viewportPadding * 2));
    const top = rect.bottom + gap;
    const availableBelow = Math.max(160, window.innerHeight - top - viewportPadding);
    const left = Math.min(
      Math.max(viewportPadding, rect.right - width),
      Math.max(viewportPadding, window.innerWidth - width - viewportPadding),
    );
    setHistoryDrawerStyle({
      top,
      left,
      width,
      maxHeight: Math.min(320, availableBelow),
    });
  }, []);

  // COE-5-4 — silence threshold mirror (ms) for use inside startPTT closure
  const silenceThresholdRef = useRef(silenceThresholdMs);
  // COE-1 — beeState mirror for use in event handlers without stale closures
  const beeStateRef       = useRef<BeeState>('idle');
  // COE-1 — last tab greeted + when, for cooldown + repeat-guard logic
  const lastGreetedTabRef = useRef<string | null>(null);
  const lastGreetedAtRef  = useRef<number>(0);

  // Spring physics — in refs so RAF never triggers re-renders
  const beeSizeRef    = useRef(beeSize);
  const homeYRef      = useRef(getHomeY(stripHeight));
  const stripHeightRef = useRef(stripHeight);            // for Y-bounds in RAF
  const posRef        = useRef({ x: HOME_X, y: homeYRef.current });
  const velRef        = useRef({ x: 0,      y: 0 });
  const rafRef        = useRef<number>(0);
  const maxXRef       = useRef(400); // updated live from controlsRef
  // Bee flight state — horizontal drift direction + sine float phase
  const isAttentionRef  = useRef(false);
  const attentionTargetXRef = useRef<number | null>(null);
  const driftDirRef     = useRef(1);                           // +1 = right, -1 = left
  const floatPhaseRef   = useRef(Math.random() * Math.PI * 2); // randomise starting float phase
  const beeRoamingRef   = useRef(false);
  const roamVelRef      = useRef({ x: 2.6, y: 1.55 });
  const roamTargetRef   = useRef({ x: window.innerWidth * 0.66, y: window.innerHeight * 0.58 });
  const roamManualHoldUntilRef = useRef(0);
  const roamDragRef = useRef<{ active: boolean; moved: boolean; offsetX: number; offsetY: number }>({
    active: false,
    moved: false,
    offsetX: 0,
    offsetY: 0,
  });
  const beeVisualTimerRef = useRef<number | null>(null);
  const beeMotionTimerRef = useRef<number | null>(null);
  const beeVanishTimerRef = useRef<number | null>(null);
  const discoSynthRef = useRef<{ ctx: AudioContext; stop: () => void; timeout: number | null } | null>(null);
  const voiceOutputGuardUntilRef = useRef(0);
  const lastDugBeeJokeTopicRef = useRef<DugBeeJokeTopic | null>(null);
  const lastDugBeeJokeTextRef = useRef<string | null>(null);
  // TTS playback handle — lets us stop the current voice before starting a new one
  const ttsStopRef = useRef<(() => void) | null>(null);
  const ttsFetchAbortRef = useRef<AbortController | null>(null);
  const ttsSpeakSeqRef = useRef(0);
  const ttsReadyRef = useRef(false);
  const ttsEngineLabelRef = useRef(DEFAULT_BEE_TTS_ENGINE_LABEL);
  const ttsStartupPromiseRef = useRef<Promise<boolean> | null>(null);
  const ttsStartupSeqRef = useRef(0);
  const ttsFallbackRetryStartedAtRef = useRef<number | null>(null);
  const beePortRef = useRef(7874);
  const voiceBargeInStopRef = useRef<(() => void) | null>(null);
  const voiceBargeInUnavailableRef = useRef(false);
  const voiceBargeInCooldownUntilRef = useRef(0);
  const currentSpokenTextRef = useRef('');
  const bargeInAwaitingCorrectionRef = useRef<CoeVoiceBargeInDetail | null>(null);
  // Streaming TTS sentence queue — sentences arrive from ChatWorkspace as chunks complete
  const sentenceQueueRef   = useRef<Array<{ text: string; requestId?: string }>>([]);
  const queueDrainingRef   = useRef(false);

  // getUserMedia on mount removed — triggered WebView2 PermissionRequested before
  // the app was ready, causing a renderer crash.  Mic permission is now surfaced
  // on-demand via VCC → 🎧 Audio Test → Test Microphone.

  // Keep homeY + stripHeight in sync with strip height changes
  useEffect(() => {
    const nextBeeSize = getBeeSize(stripHeight);
    beeSizeRef.current = nextBeeSize;
    homeYRef.current    = getHomeY(stripHeight);
    stripHeightRef.current = stripHeight;
    if (!beeRoamingRef.current) {
      const yMax = Math.max(0, stripHeight - nextBeeSize);
      posRef.current.y = Math.max(0, Math.min(yMax, posRef.current.y));
    }
  }, [stripHeight]);

  // ── Bee flight loop — slow horizontal drift + gentle sinusoidal vertical float ──
  useEffect(() => {
    const animate = (timestamp: number) => {
      const isAttn = isAttentionRef.current;
      const pos    = posRef.current;
      const vel    = velRef.current;
      const homeY  = homeYRef.current;
      const maxX   = maxXRef.current;
      const stripH = stripHeightRef.current;
      const currentBeeSize = beeSizeRef.current;

      if (beeRoamingRef.current) {
        const maxRoamX = Math.max(0, window.innerWidth - currentBeeSize - 12);
        const maxRoamY = Math.max(0, window.innerHeight - currentBeeSize - 12);
        if (Date.now() >= roamManualHoldUntilRef.current) {
          const target = roamTargetRef.current;
          const dx = target.x - pos.x;
          const dy = target.y - pos.y;
          const distance = Math.max(0.001, Math.hypot(dx, dy));
          if (distance < 28) {
            roamTargetRef.current = {
              x: 24 + Math.random() * Math.max(24, maxRoamX - 32),
              y: 40 + Math.random() * Math.max(40, maxRoamY - 64),
            };
          } else {
            const roam = roamVelRef.current;
            const speed = 2.3 + Math.sin(timestamp / 900) * 0.55;
            roam.x = roam.x * 0.82 + (dx / distance) * speed * 0.18;
            roam.y = roam.y * 0.82 + (dy / distance) * speed * 0.18;
            pos.x = Math.max(8, Math.min(maxRoamX, pos.x + roam.x));
            pos.y = Math.max(8, Math.min(maxRoamY, pos.y + roam.y + Math.sin(timestamp / 420) * 0.38));
            if (pos.x <= 8 || pos.x >= maxRoamX || pos.y <= 8 || pos.y >= maxRoamY) {
              roamTargetRef.current = {
                x: 24 + Math.random() * Math.max(24, maxRoamX - 32),
                y: 40 + Math.random() * Math.max(40, maxRoamY - 64),
              };
            }
          }
        }
        vel.x = 0;
        vel.y = 0;
        if (floaterRef.current) {
          floaterRef.current.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
        }
        rafRef.current = requestAnimationFrame(animate);
        return;
      }

      const floatAmt = stripH * FLOAT_FRACTION; // ±5% of strip height
      const yMin = Math.max(0,               homeY - floatAmt);
      const yMax = Math.min(stripH - currentBeeSize, homeY + floatAmt);

      if (isAttn) {
        // ── Attention: spring to a steady hover position + tiny buzz ─────────
        const attnX = attentionTargetXRef.current ?? Math.max(20, maxX * 0.72);
        vel.x += (attnX - pos.x) * ATTN_SPRING;
        vel.y += (homeY  - pos.y) * ATTN_SPRING;
        vel.x *= ATTN_DAMPING;
        vel.y *= ATTN_DAMPING;
        vel.x += Math.sin(timestamp / 460)       * ATTN_HOVER_AMP;
        vel.y += Math.sin(timestamp / 640 + 1.1) * ATTN_HOVER_AMP;
        pos.x = Math.max(0,    Math.min(maxX,  pos.x + vel.x));
        pos.y = Math.max(yMin, Math.min(yMax,  pos.y + vel.y));

      } else {
        // ── Idle: slow horizontal drift with breathing speed + sine float ─────
        const driftSpeed = BEE_DRIFT_SPEED + Math.sin(timestamp / BEE_DRIFT_PERIOD * Math.PI * 2) * BEE_DRIFT_VAR;
        let nx = pos.x + driftSpeed * driftDirRef.current;
        if (nx >= maxX) { nx = maxX; driftDirRef.current = -1; }
        if (nx <= 0)    { nx = 0;    driftDirRef.current =  1; }

        floatPhaseRef.current += FLOAT_FREQ;
        const ny = Math.max(yMin, Math.min(yMax, homeY + Math.sin(floatPhaseRef.current) * floatAmt));

        pos.x = nx;
        pos.y = ny;
        vel.x = 0; vel.y = 0; // clear vel so attention spring starts from rest
      }

      if (floaterRef.current) {
        floaterRef.current.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
      }
      rafRef.current = requestAnimationFrame(animate);
    };
    rafRef.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafRef.current);
  }, []);

  // ── Keep maxXRef in sync — ResizeObserver instead of mousemove ──────────────
  useEffect(() => {
    const updateMaxX = () => {
      if (!stripRef.current || !controlsRef.current) return;
      const sr = stripRef.current.getBoundingClientRect();
      const cr = controlsRef.current.getBoundingClientRect();
      const currentBeeSize = beeSizeRef.current;
      maxXRef.current = Math.max(currentBeeSize, cr.left - sr.left - currentBeeSize - 16);
    };
    updateMaxX();
    const ro = new ResizeObserver(updateMaxX);
    if (stripRef.current)    ro.observe(stripRef.current);
    if (controlsRef.current) ro.observe(controlsRef.current);
    return () => ro.disconnect();
  }, []);

  // ── Attention mode — flip the flag; RAF handles the motion switch ────────────
  useEffect(() => {
    const attentionStates: BeeState[] = ['thinking', 'speaking', 'listening', 'alert', 'happy'];
    isAttentionRef.current = attentionStates.includes(beeState);
  }, [beeState]);

  // ── Close history on outside click ──────────────────────────────────────────
  useEffect(() => {
    if (!showHistory) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (historyButtonRef.current?.contains(target)) return;
      if (historyDrawerRef.current?.contains(target)) return;
      setShowHistory(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showHistory]);

  useEffect(() => {
    if (!showHistory) return;
    positionHistoryDrawer();
    window.addEventListener('resize', positionHistoryDrawer);
    window.addEventListener('scroll', positionHistoryDrawer, true);
    return () => {
      window.removeEventListener('resize', positionHistoryDrawer);
      window.removeEventListener('scroll', positionHistoryDrawer, true);
    };
  }, [positionHistoryDrawer, showHistory]);

  // ── Close diagnostics panel on outside click ─────────────────────────────────
  useEffect(() => {
    if (!showDiag) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      // Don't close if clicking the toggle button or inside the panel
      if (diagBtnRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-voice-control-center="true"], [data-bee-diag-trigger="true"]')) return;
      const panel = document.querySelector('.bee-diag-panel');
      if (panel && panel.contains(target)) return;
      setShowDiag(false);
    };
    // Slight delay so the open click doesn't immediately close it
    const tid = setTimeout(() => document.addEventListener('mousedown', handler), 50);
    return () => { clearTimeout(tid); document.removeEventListener('mousedown', handler); };
  }, [showDiag]);

  // ── Persist mute ────────────────────────────────────────────────────────────
  useEffect(() => {
    try {
      localStorage.setItem(DUGBEE_LEGACY_MUTE_STORAGE_KEY, String(isMuted));
      localStorage.setItem(DUGBEE_QUIET_STORAGE_KEY, String(isMuted));
    } catch {}
  }, [isMuted]);

  useEffect(() => {
    try { localStorage.setItem('bee_glow_color', beeGlow); } catch {}
  }, [beeGlow]);

  useEffect(() => () => {
    if (beeVisualTimerRef.current) window.clearTimeout(beeVisualTimerRef.current);
    if (beeMotionTimerRef.current) window.clearTimeout(beeMotionTimerRef.current);
    if (beeVanishTimerRef.current) window.clearTimeout(beeVanishTimerRef.current);
    if (discoSynthRef.current) discoSynthRef.current.stop();
  }, []);

  // ── Persist silence threshold + keep ref in sync (COE-5-4) ──────────────────
  useEffect(() => {
    silenceThresholdRef.current = silenceThresholdMs;
    try { localStorage.setItem('coe_silence_ms', String(silenceThresholdMs)); } catch {}
  }, [silenceThresholdMs]);

  useEffect(() => {
    coeSpeechModeRef.current = coeSpeechMode;
    try { localStorage.setItem('coe_speech_mode', coeSpeechMode); } catch {}
    window.dispatchEvent(new CustomEvent('coe:speech-mode-changed', { detail: { mode: coeSpeechMode } }));
  }, [coeSpeechMode]);

  useEffect(() => {
    const onSpeechMode = (event: Event) => {
      const nextMode = parseCoeSpeechMode((event as CustomEvent<{ mode?: unknown }>).detail?.mode, coeSpeechModeRef.current);
      setCoeSpeechMode(nextMode);
    };
    window.addEventListener('coe:speech-mode', onSpeechMode);
    return () => window.removeEventListener('coe:speech-mode', onSpeechMode);
  }, []);

  // ── Sync active brain ID from TalkToSelector ─────────────────────────────
  // Use CustomEvent ('bee:brain-changed') for same-window sync — window.storage
  // only fires across different browser tabs, never within the same app window.
  // Also keep the storage listener for cross-tab edge cases (e.g. devtools).
  useEffect(() => {
    const onBrainChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ id: string; label?: string }>).detail;
      if (detail?.id) {
        setActiveBrainId(detail.id);
        // Auto-enable conversation mode when a real model is selected so the
        // mic stays live for fluid back-and-forth — feels like talking to a person.
        if (detail.id !== 'dugbee_local') {
          setConversationMode(true);
        }
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'bee_talk_to_active' && e.newValue != null) {
        setActiveBrainId(e.newValue);
      }
      // COE-5-1: pre-warm active brain when COE is turned ON so first response
      // comes from a warm model rather than a cold-start idle state.
      if (e.key === 'coe_active' && e.newValue === 'true') {
        const brainId = localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local';
        if (brainId && brainId !== 'dugbee_local') {
          invoke<boolean>('dugbee_ping_brain', { brainId }).catch(() => {});
        }
      }
    };
    window.addEventListener('bee:brain-changed', onBrainChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('bee:brain-changed', onBrainChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // ── Real brain liveness polling ───────────────────────────────────────────
  // Ping the selected brain's server every 5 s so the bee-brain-row badge
  // shows actual status (green=live, red=offline) not just "selected".
  useEffect(() => {
    let alive = true;
    const ping = async (id: string) => {
      if (!id || id === 'dugbee_local') { if (alive) setBrainServerLive(null); return; }
      try {
        const live = await invoke<boolean>('dugbee_ping_brain', { brainId: id });
        if (alive) setBrainServerLive(live);
      } catch { if (alive) setBrainServerLive(null); }
    };
    ping(activeBrainId);
    const timer = setInterval(() => ping(activeBrainId), 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [activeBrainId]);

  // (conversation mode persists; persistent wake-word mode is not wired)

  // ── Resize — HEIGHT (bottom drag handle) ─────────────────────────────────────
  const onHeightDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startY  = e.clientY;
    const startH  = stripHeight;
    document.body.style.cursor = 'ns-resize';

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(STRIP_H_MIN, Math.min(STRIP_H_MAX, startH + (ev.clientY - startY)));
      setStripHeight(next);
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [stripHeight]);

  // ── Resize — CONTROLS WIDTH (left-edge drag handle on controls panel) ─────────
  const onCtrlDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX  = e.clientX;
    const startW  = ctrlWidth;
    document.body.style.cursor = 'ew-resize';

    const onMove = (ev: MouseEvent) => {
      // dragging LEFT = wider controls; dragging RIGHT = narrower
      const next = Math.max(CTRL_W_MIN, Math.min(CTRL_W_MAX, startW - (ev.clientX - startX)));
      setCtrlWidth(next);
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [ctrlWidth]);

  const stopDiscoSynth = useCallback(() => {
    const active = discoSynthRef.current;
    if (!active) return;
    discoSynthRef.current = null;
    if (active.timeout !== null) window.clearTimeout(active.timeout);
    active.stop();
  }, []);

  const playDiscoSynth = useCallback((durationMs = 7000) => {
    stopDiscoSynth();
    const AudioContextCtor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;

    const ctx = new AudioContextCtor();
    const startedAt = ctx.currentTime;
    const stopAt = startedAt + durationMs / 1000;
    const master = ctx.createGain();
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-24, startedAt);
    compressor.knee.setValueAtTime(24, startedAt);
    compressor.ratio.setValueAtTime(4, startedAt);
    compressor.attack.setValueAtTime(0.003, startedAt);
    compressor.release.setValueAtTime(0.18, startedAt);
    master.gain.setValueAtTime(0.0001, startedAt);
    master.gain.exponentialRampToValueAtTime(0.32, startedAt + 0.04);
    master.connect(compressor);
    compressor.connect(ctx.destination);

    const scheduleTone = (type: OscillatorType, freq: number, start: number, length: number, level: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, level), start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, Math.min(stopAt, start + length));
      osc.connect(gain);
      gain.connect(master);
      osc.start(start);
      osc.stop(Math.min(stopAt + 0.02, start + length + 0.03));
    };

    const scheduleKick = (start: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(135, start);
      osc.frequency.exponentialRampToValueAtTime(48, start + 0.14);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.72, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      osc.connect(gain);
      gain.connect(master);
      osc.start(start);
      osc.stop(start + 0.2);
    };

    const scheduleNoise = (start: number, length: number, level: number, cutoff: number) => {
      const samples = Math.max(1, Math.floor(ctx.sampleRate * length));
      const buffer = ctx.createBuffer(1, samples, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < samples; i += 1) {
        const decay = 1 - i / samples;
        data[i] = (Math.random() * 2 - 1) * decay;
      }
      const source = ctx.createBufferSource();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      source.buffer = buffer;
      filter.type = 'highpass';
      filter.frequency.setValueAtTime(cutoff, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(level, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
      source.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      source.start(start);
      source.stop(start + length + 0.01);
    };

    const bass = [55, 55, 82.41, 73.42, 65.41, 65.41, 98, 82.41];
    const lead = [440, 523.25, 659.25, 783.99, 659.25, 587.33, 523.25, 392];
    for (let beat = 0; beat < durationMs / 250; beat += 1) {
      const t = startedAt + beat * 0.25;
      if (beat % 4 === 0) scheduleKick(t);
      if (beat % 4 === 2) scheduleNoise(t + 0.01, 0.11, 0.19, 1800);
      scheduleTone('square', bass[beat % bass.length], t, 0.18, beat % 2 === 0 ? 0.18 : 0.12);
      if (beat % 2 === 0) scheduleTone('sawtooth', lead[(beat / 2) % lead.length], t + 0.055, 0.13, 0.07);
      scheduleNoise(t + 0.12, 0.04, beat % 2 === 0 ? 0.08 : 0.06, 5200);
    }

    void ctx.resume().catch(() => {});
    let timeout: number | null = null;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (timeout !== null) window.clearTimeout(timeout);
      if (discoSynthRef.current?.ctx === ctx) discoSynthRef.current = null;
      const now = ctx.currentTime;
      try {
        master.gain.cancelScheduledValues(now);
        master.gain.setTargetAtTime(0.0001, now, 0.04);
      } catch { /* ignore */ }
      window.setTimeout(() => {
        closeAudioContextQuietly(ctx);
      }, 180);
    };
    timeout = window.setTimeout(stop, durationMs);
    discoSynthRef.current = { ctx, stop, timeout };
    voiceOutputGuardUntilRef.current = Math.max(voiceOutputGuardUntilRef.current, Date.now() + durationMs + 250);
  }, [stopDiscoSynth]);

  const applyDugBeeVisualAction = useCallback((visual?: DugBeeVisualAction) => {
    if (!visual) return;

    const clearMotionTimer = () => {
      if (beeMotionTimerRef.current) {
        window.clearTimeout(beeMotionTimerRef.current);
        beeMotionTimerRef.current = null;
      }
    };
    const enterRoamMode = () => {
      clearMotionTimer();
      stopDiscoSynth();
      const stripRect = stripRef.current?.getBoundingClientRect();
      const currentBeeSize = beeSizeRef.current;
      const startX = Math.max(8, Math.min(window.innerWidth - currentBeeSize - 12, (stripRect?.left ?? 0) + posRef.current.x));
      const currentY = (stripRect?.top ?? 0) + posRef.current.y;
      const launchY = Math.max(currentY, window.innerHeight * 0.26);
      const startY = Math.max(8, Math.min(window.innerHeight - currentBeeSize - 12, launchY));
      posRef.current = { x: startX, y: startY };
      velRef.current = { x: 0, y: 0 };
      roamVelRef.current = {
        x: Math.random() > 0.5 ? 2.7 : -2.7,
        y: 2.0,
      };
      roamTargetRef.current = {
        x: 24 + Math.random() * Math.max(24, window.innerWidth - currentBeeSize - 56),
        y: Math.max(window.innerHeight * 0.34, 40 + Math.random() * Math.max(40, window.innerHeight - currentBeeSize - 104)),
      };
      attentionTargetXRef.current = null;
      beeRoamingRef.current = true;
      setBeeRoaming(true);
      setBeeVanished(false);
      setBeeMotion('normal');
      if (floaterRef.current) {
        floaterRef.current.style.transform = `translate(${startX}px, ${startY}px)`;
      }
    };
    const returnToBox = () => {
      if (beeVisualTimerRef.current) {
        window.clearTimeout(beeVisualTimerRef.current);
        beeVisualTimerRef.current = null;
      }
      if (beeVanishTimerRef.current) {
        window.clearTimeout(beeVanishTimerRef.current);
        beeVanishTimerRef.current = null;
      }
      clearMotionTimer();
      stopDiscoSynth();
      beeRoamingRef.current = false;
      setBeeRoaming(false);
      attentionTargetXRef.current = null;
      posRef.current = { x: HOME_X, y: homeYRef.current };
      velRef.current = { x: 0, y: 0 };
      driftDirRef.current = 1;
      setBeeVanished(false);
      setBeeMotion('normal');
      if (floaterRef.current) {
        floaterRef.current.style.transform = `translate(${HOME_X}px, ${homeYRef.current}px)`;
      }
    };

    if (visual.type === 'glow') {
      setBeeGlow(visual.color);
      return;
    }

    if (visual.type === 'normal_movement') {
      returnToBox();
      voiceOutputGuardUntilRef.current = 0;
      return;
    }

    if (visual.type === 'box') {
      returnToBox();
      voiceOutputGuardUntilRef.current = 0;
      return;
    }

    if (visual.type === 'roam' || visual.type === 'escape') {
      enterRoamMode();
      return;
    }

    if (visual.type === 'move') {
      const maxX = Math.max(0, maxXRef.current);
      const targetX =
        visual.target === 'left' ? Math.max(0, maxX * 0.08) :
        visual.target === 'right' ? Math.max(0, maxX * 0.92) :
        visual.target === 'center' ? Math.max(0, maxX * 0.50) :
        HOME_X;
      attentionTargetXRef.current = targetX;
      posRef.current.x = targetX;
      driftDirRef.current = visual.target === 'right' ? -1 : 1;
      if (floaterRef.current) {
        floaterRef.current.style.transform = `translate(${targetX}px, ${posRef.current.y}px)`;
      }
      if (beeVisualTimerRef.current) window.clearTimeout(beeVisualTimerRef.current);
      beeVisualTimerRef.current = window.setTimeout(() => {
        attentionTargetXRef.current = null;
      }, 6500);
      return;
    }

    if (visual.type === 'disappear') {
      if (beeVanishTimerRef.current) window.clearTimeout(beeVanishTimerRef.current);
      setBeeVanished(true);
      beeVanishTimerRef.current = window.setTimeout(() => {
        setBeeVanished(false);
        beeVanishTimerRef.current = null;
      }, 3000);
      return;
    }

    if (visual.type === 'fire') {
      clearMotionTimer();
      stopDiscoSynth();
      setBeeVanished(false);
      setBeeMotion('fire');
      beeMotionTimerRef.current = window.setTimeout(() => {
        setBeeMotion('normal');
        beeMotionTimerRef.current = null;
      }, 6200);
      return;
    }

    if (visual.type === 'magic') {
      clearMotionTimer();
      stopDiscoSynth();
      setBeeVanished(false);
      setBeeMotion('magic');
      beeMotionTimerRef.current = window.setTimeout(() => {
        setBeeMotion('normal');
        beeMotionTimerRef.current = null;
      }, 12000);
      return;
    }

    if (visual.type === 'card_table') {
      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'colosseum' }));
      clearMotionTimer();
      stopDiscoSynth();
      setBeeVanished(false);
      setBeeMotion('magic');
      beeMotionTimerRef.current = window.setTimeout(() => {
        setBeeMotion('normal');
        beeMotionTimerRef.current = null;
      }, 5000);
      return;
    }

    if (visual.type === 'dance') {
      setBeeMotion('dance');
      clearMotionTimer();
      playDiscoSynth(9000);
      beeMotionTimerRef.current = window.setTimeout(() => {
        setBeeMotion('normal');
        setBeeState(prev => prev === 'happy' ? 'idle' : prev);
        stopDiscoSynth();
        beeMotionTimerRef.current = null;
      }, 9000);
    }
  }, [playDiscoSynth, stopDiscoSynth]);

  const stopVoiceBargeInMonitor = useCallback(() => {
    if (voiceBargeInStopRef.current) {
      voiceBargeInStopRef.current();
      voiceBargeInStopRef.current = null;
    }
  }, []);

  const handleVoiceBargeInDetected = useCallback((interruptedText: string) => {
    const spokenText = interruptedText || currentSpokenTextRef.current;
    const detail = createVoiceBargeInDetail({
      stateBefore: voiceConversationStateRef.current,
      interruptedText: spokenText,
      sessionId: sessionId.current,
    });
    bargeInAwaitingCorrectionRef.current = detail;
    voiceBargeInCooldownUntilRef.current = Date.now() + DEFAULT_COE_VOICE_BARGE_IN_MONITOR.cooldownMs;
    voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'user_speech_detected');
    sentenceQueueRef.current = [];
    queueDrainingRef.current = false;
    convPendingRef.current = false;
    stopVoiceBargeInMonitor();
    beeRequestSeqRef.current += 1;
    ttsSpeakSeqRef.current += 1;
    if (ttsFetchAbortRef.current) {
      try { ttsFetchAbortRef.current.abort(); } catch { /* ignore */ }
      ttsFetchAbortRef.current = null;
    }
    if (ttsStopRef.current) {
      ttsStopRef.current();
      ttsStopRef.current = null;
    }
    window.speechSynthesis?.cancel();
    requestCoeAgentInterrupt({
      source: 'voice-barge-in',
      target: 'all',
      reason: 'User spoke over DugBee; stop current speech/model/tool work and wait for correction.',
      sessionId: sessionId.current,
      currentPhase: 'speaking',
      lastAction: spokenText,
      correctionPrompt: detail.correctionPrompt,
      nextCheckpointOnly: true,
    });
    window.dispatchEvent(new CustomEvent(COE_VOICE_BARGE_IN_EVENT, { detail }));
    setIntentLabel('voice barge-in');
    setResponseText('Stopped. What would you like to change?');
    setBeeState('listening');
    setTimeout(() => {
      if (bargeInAwaitingCorrectionRef.current) startPTTRef.current?.();
    }, 120);
  }, [stopVoiceBargeInMonitor]);

  const markVoiceBargeInUnavailable = useCallback((reason: string) => {
    voiceBargeInUnavailableRef.current = true;
    const detail = {
      reason,
      fallback: 'Phase 14D.5 push-to-interrupt remains available through Stop / Change Direction, panic stop, Escape, and Ctrl+.',
      disabledAt: new Date().toISOString(),
    };
    window.dispatchEvent(new CustomEvent(COE_VOICE_BARGE_IN_UNAVAILABLE_EVENT, { detail }));
  }, []);

  const startVoiceBargeInMonitor = useCallback((interruptedText: string) => {
    stopVoiceBargeInMonitor();
    if (Date.now() < voiceBargeInCooldownUntilRef.current) return;
    const hasMediaDevices = Boolean(navigator.mediaDevices?.getUserMedia);
    const isSpeaking = voiceConversationStateRef.current === 'speaking' || beeStateRef.current === 'speaking';
    if (!shouldStartVoiceBargeInMonitor({
      conversationMode: conversationModeRef.current,
      isMuted,
      isSpeaking,
      vadUnavailable: voiceBargeInUnavailableRef.current,
      hasMediaDevices,
    })) return;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let frameTimer: ReturnType<typeof setTimeout> | null = null;
    const config = DEFAULT_COE_VOICE_BARGE_IN_MONITOR;
    const startedAt = Date.now();

    const cleanup = () => {
      cancelled = true;
      if (frameTimer) clearTimeout(frameTimer);
      frameTimer = null;
      closeAudioContextQuietly(audioCtx);
      audioCtx = null;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
      }
      stream = null;
    };

    voiceBargeInStopRef.current = cleanup;
    navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    }).then(micStream => {
      if (cancelled) {
        for (const track of micStream.getTracks()) track.stop();
        return;
      }
      stream = micStream;
      const AudioContextCtor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) {
        markVoiceBargeInUnavailable('AudioContext unavailable for voice barge-in VAD.');
        cleanup();
        return;
      }
      audioCtx = new AudioContextCtor();
      const source = audioCtx.createMediaStreamSource(micStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      let speechFrames = 0;

      const sample = () => {
        if (cancelled) return;
        analyser.getByteTimeDomainData(data);
        let sumSquares = 0;
        for (let i = 0; i < data.length; i += 1) {
          const centered = (data[i] - 128) / 128;
          sumSquares += centered * centered;
        }
        const rms = Math.sqrt(sumSquares / data.length);
        if (Date.now() - startedAt >= config.startupGraceMs && rms >= config.rmsThreshold) {
          speechFrames += 1;
        } else {
          speechFrames = 0;
        }
        if (speechFrames >= config.minSpeechFrames) {
          cleanup();
          handleVoiceBargeInDetected(interruptedText);
          return;
        }
        frameTimer = setTimeout(sample, config.sampleMs);
      };

      frameTimer = setTimeout(sample, config.sampleMs);
    }).catch(err => {
      markVoiceBargeInUnavailable(`Microphone VAD unavailable: ${String(err)}`);
      cleanup();
    });
  }, [handleVoiceBargeInDetected, isMuted, markVoiceBargeInUnavailable, stopVoiceBargeInMonitor]);

  const markTtsStartupStatus = useCallback((status: TtsStartupStatus, engineLabel?: string) => {
    const nextEngineLabel = (engineLabel || '').trim()
      || (status === 'fallback' ? LOCAL_TTS_UNAVAILABLE_ENGINE_LABEL : ttsEngineLabelRef.current)
      || DEFAULT_BEE_TTS_ENGINE_LABEL;
    if (status === 'ready') {
      ttsFallbackRetryStartedAtRef.current = null;
    } else if (status === 'fallback' && ttsFallbackRetryStartedAtRef.current === null) {
      ttsFallbackRetryStartedAtRef.current = Date.now();
    }
    ttsEngineLabelRef.current = nextEngineLabel;
    setTtsEngineLabel(nextEngineLabel);
    setTtsStartupStatus(status);

    (window as Window & {
      __moreAiDugBeeTtsStatus?: { status: TtsStartupStatus; engineLabel: string; updatedAt: number };
    }).__moreAiDugBeeTtsStatus = {
      status,
      engineLabel: nextEngineLabel,
      updatedAt: Date.now(),
    };

    const eventName =
      status === 'ready' ? 'dugbee:tts-ready' :
      status === 'fallback' ? 'dugbee:tts-fallback' :
      'dugbee:tts-warming';
    window.dispatchEvent(new CustomEvent(eventName, {
      detail: { status, engineLabel: nextEngineLabel },
    }));
  }, []);

  const startPremiumTtsWarmup = useCallback((options: TtsWarmupOptions = {}): Promise<boolean> => {
    if (ttsReadyRef.current) return Promise.resolve(true);
    if (ttsStartupPromiseRef.current) return ttsStartupPromiseRef.current;

    const background = options.background === true;
    const startupSeq = ttsStartupSeqRef.current + 1;
    ttsStartupSeqRef.current = startupSeq;
    const startup = (async () => {
      if (!background) {
        markTtsStartupStatus('warming', DEFAULT_BEE_TTS_ENGINE_LABEL);
      }
      const deadline = Date.now() + TTS_STARTUP_GRACE_MS;
      let lastWarmupError = '';

      try {
        await invoke('start_bee_tts_server');
      } catch (err) {
        console.warn('[BeeStrip] Bee TTS startup warmup could not start server yet:', err);
      }

      while (Date.now() < deadline) {
        let port = beePortRef.current || beePort;
        try {
          const nextPort = await invoke<number>('bee_tts_port');
          if (nextPort > 0) {
            port = nextPort;
            beePortRef.current = nextPort;
            setBeePort(nextPort);
          }
        } catch { /* keep current port */ }

        try {
          const headers = await beeTtsAuthHeaders();
          const diagRes = await fetch(`http://127.0.0.1:${port}/diagnostics`, {
            headers,
            signal: AbortSignal.timeout(1500),
          });

          if (diagRes.ok) {
            const warmupMs = Math.max(1500, Math.min(6000, deadline - Date.now()));
            const jsonHeaders = await beeTtsJsonHeaders();
            const warmRes = await fetch(`http://127.0.0.1:${port}/speak`, {
              method: 'POST',
              headers: jsonHeaders,
              body: JSON.stringify({ text: TTS_WARMUP_TEXT }),
              signal: AbortSignal.timeout(warmupMs),
            });
            if (warmRes.ok) {
              const warmBuffer = await warmRes.arrayBuffer();
              if (!isUsableTtsAudioResponse(warmRes, warmBuffer)) {
                throw new Error(`bee_server /speak warmup returned unusable audio (${describeTtsAudioResponse(warmRes, warmBuffer)})`);
              }
              if (ttsStartupSeqRef.current !== startupSeq) return false;
              ttsReadyRef.current = true;
              markTtsStartupStatus(
                'ready',
                warmRes.headers.get(TTS_ENGINE_RESPONSE_HEADER) || DEFAULT_BEE_TTS_ENGINE_LABEL,
              );
              return true;
            }
            lastWarmupError = `bee_server /speak warmup returned ${warmRes.status}`;
          }
        } catch (err) {
          lastWarmupError = err instanceof Error ? err.message : String(err);
          // The server is still starting. Keep polling during the startup grace.
        }

        await wait(350);
      }

      if (ttsStartupSeqRef.current !== startupSeq) return false;
      if (lastWarmupError) {
        console.warn('[BeeStrip] Bee TTS warmup did not produce usable local audio:', lastWarmupError);
      }
      ttsReadyRef.current = false;
      if (!background) {
        markTtsStartupStatus('fallback', LOCAL_TTS_UNAVAILABLE_ENGINE_LABEL);
      }
      return false;
    })();

    ttsStartupPromiseRef.current = startup.finally(() => {
      if (ttsStartupSeqRef.current === startupSeq && !ttsReadyRef.current) {
        ttsStartupPromiseRef.current = null;
      }
    });
    return ttsStartupPromiseRef.current;
  }, [beePort, markTtsStartupStatus]);

  const waitForPremiumTtsReady = useCallback(async (timeoutMs = TTS_STARTUP_GRACE_MS): Promise<boolean> => {
    if (ttsReadyRef.current) return true;
    const startup = startPremiumTtsWarmup();
    return Promise.race([
      startup,
      wait(timeoutMs).then(() => false),
    ]);
  }, [startPremiumTtsWarmup]);

  useEffect(() => {
    beePortRef.current = beePort;
  }, [beePort]);

  useEffect(() => {
    void startPremiumTtsWarmup();
  }, [startPremiumTtsWarmup]);

  useEffect(() => {
    if (ttsStartupStatus !== 'fallback' || ttsReadyRef.current) return;
    let cancelled = false;
    const retryStartedAt = ttsFallbackRetryStartedAtRef.current ?? Date.now();
    ttsFallbackRetryStartedAtRef.current = retryStartedAt;

    const retryLocalTts = async () => {
      while (
        !cancelled
        && !ttsReadyRef.current
        && Date.now() - retryStartedAt < TTS_BACKGROUND_RETRY_MAX_MS
      ) {
        await wait(TTS_BACKGROUND_RETRY_INTERVAL_MS);
        if (cancelled || ttsReadyRef.current) break;
        const recovered = await startPremiumTtsWarmup({ background: true });
        if (recovered || cancelled || ttsReadyRef.current) break;
      }
    };

    void retryLocalTts();
    return () => { cancelled = true; };
  }, [ttsStartupStatus, startPremiumTtsWarmup]);

  useEffect(() => {
    const handleRetryLocalTts = () => {
      ttsReadyRef.current = false;
      ttsStartupPromiseRef.current = null;
      ttsFallbackRetryStartedAtRef.current = null;
      if (ttsFetchAbortRef.current) {
        try { ttsFetchAbortRef.current.abort(); } catch { /* ignore */ }
        ttsFetchAbortRef.current = null;
      }
      markTtsStartupStatus('warming', DEFAULT_BEE_TTS_ENGINE_LABEL);
      void startPremiumTtsWarmup();
    };
    window.addEventListener('dugbee:tts-retry-local', handleRetryLocalTts);
    return () => window.removeEventListener('dugbee:tts-retry-local', handleRetryLocalTts);
  }, [markTtsStartupStatus, startPremiumTtsWarmup]);

  // ── TTS — local Bee audio only (Edge Neural or Piper via bee_server) ────────
  //
  // SPEAKER ARBITRATION: this function is the single gateway for all TTS output.
  // It ALWAYS aborts any active speech recognizer before playing audio, so the
  // mic can never capture TTS speaker output and create a feedback loop.
  //
  // AWAITABLE: the local Bee TTS audio path resolves a Promise only when audio
  // playback is fully complete (not when it starts). This means
  // callers that do `await speak(...)` block until the voice finishes speaking —
  // the mic reopen logic in bee:chat-response-ready therefore fires AFTER TTS ends,
  // with an additional 500 ms debounce from the speaking→idle useEffect.
  const speak = useCallback(async (rawText: string, options: CoeSpeakOptions = {}) => {
    if (isMuted || shouldSuppressDugBeeProactiveOutput()) return;
    const allowBargeIn = options.allowBargeIn !== false;
    const requestId = options.requestId ?? null;
    const emitTtsPlaybackStatus = (status: 'started' | 'completed' | 'fallback' | 'failed' | 'stopped') => {
      window.dispatchEvent(new CustomEvent('dugbee:tts-playback', {
        detail: { requestId, status, at: Date.now() },
      }));
      if (requestId) {
        invoke('bee_log_event', {
          eventType: `tts.${status}`,
          eventSource: 'dugbee_tts',
          content: null,
          requestId,
        }).catch(() => {});
      }
    };
    const speakSeq = ttsSpeakSeqRef.current + 1;
    ttsSpeakSeqRef.current = speakSeq;
    if (ttsFetchAbortRef.current) {
      try { ttsFetchAbortRef.current.abort(); } catch { /* ignore */ }
      ttsFetchAbortRef.current = null;
    }
    window.speechSynthesis?.cancel();

    // ── Speaker arbitration — kill the mic before playing TTS ─────────────────
    // If the speech recognizer is running (e.g. during a no-speech restart cycle),
    // abort it now so it cannot transcribe speaker audio as user input.
    silenceStartRef.current = null; // stop any in-flight no-speech restart
    if (recognitionRef.current) {
      try { recognitionRef.current.abort(); } catch { /* ignore */ }
      recognitionRef.current = null;
      setIsListening(false);
      setBeeState(prev => prev === 'listening' ? 'idle' : prev);
    }

    // Stop whatever TTS is currently playing before starting a new one
    stopVoiceBargeInMonitor();
    if (ttsStopRef.current) { ttsStopRef.current(); ttsStopRef.current = null; }

    // Strip work-channel material before TTS so code, logs, JSON, and diffs never get read aloud.
    // Exact "say" playback skips this cleanup because the user asked DugBee to repeat literal text.
    const speechText = options.preserveText
      ? rawText.replace(/\r\n?/g, '\n').trim()
      : applyCoeSpeechPolicy(rawText, { maxWords: 220 }).speechText;
    const preferredSpeechMode = options.speechMode ?? coeSpeechModeRef.current;
    const activeSpeechMode = coeSpeechModeForText(speechText, preferredSpeechMode);
    const baseText = applyTtsPronunciationHints(options.preserveText ? speechText : cleanForTTS(speechText));
    const speechSegments = chunkCoeSpeechText(prepareCoeSpeechText(baseText, activeSpeechMode), activeSpeechMode);
    const text = speechSegments.join(activeSpeechMode === 'normal' ? ' ' : '. ... ');
    if (!text) return;
    emitTtsPlaybackStatus('started');
    const spellingTtsUnits = activeSpeechMode === 'spelling' ? splitSpellingTtsUnits(text) : [];
    const ttsUtterances = spellingTtsUnits.length ? spellingTtsUnits : [text];
    const spellingPauseMs = spellingTtsUnits.length ? coeSpeechPauseMs('spelling') : 0;
    currentSpokenTextRef.current = text;
    voiceOutputGuardUntilRef.current = Math.max(
      voiceOutputGuardUntilRef.current,
      Date.now() + TTS_ECHO_SUPPRESSION_MS,
    );
    const markCoeFirstAudio = () => {
      const active = coeLatencyTurnRef.current;
      if (!active) return;
      markCoeTrackerFirstAudio(active.tracker, {
        brainId: active.brainId,
        brainLabel: active.brainLabel,
        source: active.source ?? 'dugbee_tts',
        status: 'ok',
      });
    };

    if (!ttsReadyRef.current) {
      await waitForPremiumTtsReady(TTS_STARTUP_GRACE_MS);
    }

    let speakTimedOut = false;
    let speakTimeout: number | null = null;
    try {
      const headers = await beeTtsJsonHeaders();
      const speakAbort = new AbortController();
      ttsFetchAbortRef.current = speakAbort;
      speakTimeout = window.setTimeout(() => {
        speakTimedOut = true;
        speakAbort.abort();
      }, Math.max(15000, Math.min(60000, (ttsUtterances.length * 6000) + (spellingPauseMs * Math.max(0, ttsUtterances.length - 1)))));

      const fetchTtsAudioBuffer = async (utteranceText: string): Promise<{ buffer: ArrayBuffer; engineLabel: string | null }> => {
        const port = beePortRef.current || beePort;
        const res = await fetch(`http://127.0.0.1:${port}/speak`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ text: utteranceText }),
          signal: speakAbort.signal,
        });
        if (!res.ok) throw new Error(`bee_server /speak returned ${res.status}`);
        const engineLabel = res.headers.get(TTS_ENGINE_RESPONSE_HEADER);
        const buffer = await res.arrayBuffer();
        if (!isUsableTtsAudioResponse(res, buffer)) {
          throw new Error(`bee_server /speak returned unusable audio (${describeTtsAudioResponse(res, buffer)})`);
        }
        return { buffer, engineLabel };
      };

      if (activeSpeechMode === 'spelling' && ttsUtterances.length > 1) {
        const audioBufferPromises = ttsUtterances.map(fetchTtsAudioBuffer);
        const ctx = new AudioContext();
        const activeSources = new Set<AudioBufferSourceNode>();
        let stopped = false;
        let playbackFinished = false;
        let resolvePlayback!: () => void;
        const playbackDone = new Promise<void>(resolve => { resolvePlayback = resolve; });
        const finishPlayback = () => {
          if (playbackFinished) return;
          playbackFinished = true;
          if (speakSeq === ttsSpeakSeqRef.current) {
            setBeeState('idle');
            voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'tts_finished');
            voiceOutputGuardUntilRef.current = Math.max(
              voiceOutputGuardUntilRef.current,
              Date.now() + TTS_ECHO_SUPPRESSION_MS,
            );
          }
          stopVoiceBargeInMonitor();
          closeAudioContextQuietly(ctx);
          if (speakTimeout !== null) window.clearTimeout(speakTimeout);
          if (ttsFetchAbortRef.current === speakAbort) ttsFetchAbortRef.current = null;
          ttsStopRef.current = null;
          resolvePlayback();
        };

        ttsStopRef.current = () => {
          stopped = true;
          try { speakAbort.abort(); } catch { /* ignore */ }
          for (const source of activeSources) {
            try { source.stop(); } catch { /* ignore */ }
          }
          emitTtsPlaybackStatus('stopped');
          finishPlayback();
        };

        try {
          window.speechSynthesis?.cancel();
          setBeeState('speaking');
          voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'tts_started');

          for (let i = 0; i < audioBufferPromises.length; i += 1) {
            const audioResult = await audioBufferPromises[i];
            const arrayBuf = audioResult.buffer;
            if (audioResult.engineLabel) markTtsStartupStatus('ready', audioResult.engineLabel);
            if (speakSeq !== ttsSpeakSeqRef.current) {
              finishPlayback();
              return;
            }
            if (stopped) return;

            const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
            if (stopped || speakSeq !== ttsSpeakSeqRef.current) return;

            const source = ctx.createBufferSource();
            source.buffer = decoded;
            source.playbackRate.value = 1;
            source.connect(ctx.destination);
            activeSources.add(source);
            voiceOutputGuardUntilRef.current = Math.max(
              voiceOutputGuardUntilRef.current,
              Date.now() + (decoded.duration * 1000) + spellingPauseMs + TTS_ECHO_SUPPRESSION_MS,
            );
            const segmentDone = new Promise<void>((resolveSegment, rejectSegment) => {
              source.onended = () => {
                activeSources.delete(source);
                resolveSegment();
              };
              try { source.start(0); } catch (startErr) { rejectSegment(startErr); }
            });
            if (i === 0) markCoeFirstAudio();
            await Promise.race([segmentDone, playbackDone]);
            if (stopped || speakSeq !== ttsSpeakSeqRef.current) return;

            if (i < audioBufferPromises.length - 1) {
              voiceOutputGuardUntilRef.current = Math.max(
                voiceOutputGuardUntilRef.current,
                Date.now() + spellingPauseMs + TTS_ECHO_SUPPRESSION_MS,
              );
              await Promise.race([wait(spellingPauseMs), playbackDone]);
              if (stopped || speakSeq !== ttsSpeakSeqRef.current) return;
            }
          }

          if (!stopped && speakSeq === ttsSpeakSeqRef.current) {
            recordEnterpriseLastKnownGood(MORE_AI_LKG_TTS_KEY);
            emitTtsPlaybackStatus('completed');
          }
          finishPlayback();
          await playbackDone;
          return;
        } catch (spellingErr) {
          if (stopped || speakSeq !== ttsSpeakSeqRef.current) return;
          closeAudioContextQuietly(ctx);
          if (speakTimeout !== null) window.clearTimeout(speakTimeout);
          if (ttsFetchAbortRef.current === speakAbort) ttsFetchAbortRef.current = null;
          ttsStopRef.current = null;
          resolvePlayback();
          throw spellingErr;
        }
      }

      const audioBuffers: { buffer: ArrayBuffer; engineLabel: string | null }[] = [];
      let serverStatus: number | null = null;
      let serverFailure: string | null = null;
      for (const utteranceText of ttsUtterances) {
        try {
          audioBuffers.push(await fetchTtsAudioBuffer(utteranceText));
        } catch (fetchErr) {
          serverFailure = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
          serverStatus = fetchErr instanceof Error && /returned (\d+)/.test(fetchErr.message)
            ? Number(fetchErr.message.match(/returned (\d+)/)?.[1])
            : null;
          break;
        }
      }
      window.clearTimeout(speakTimeout);
      if (ttsFetchAbortRef.current === speakAbort) ttsFetchAbortRef.current = null;
      if (speakSeq !== ttsSpeakSeqRef.current) return;

      if (audioBuffers.length === ttsUtterances.length) {
        ttsReadyRef.current = true;
        markTtsStartupStatus(
          'ready',
          audioBuffers.find(result => result.engineLabel)?.engineLabel || DEFAULT_BEE_TTS_ENGINE_LABEL,
        );
        // Decode with Web Audio API — most reliable in Tauri WebView,
        // bypasses autoplay-policy edge cases that can corrupt HTMLAudioElement.
        const ctx      = new AudioContext();
        let   stopped  = false;

        // playbackDone resolves when audio finishes OR when forcibly stopped.
        // Without this Promise, `await speak()` returned before audio completed
        // and the mic would reopen while TTS was still playing.
        let resolvePlayback!: () => void;
        const playbackDone = new Promise<void>(resolve => { resolvePlayback = resolve; });

        ttsStopRef.current = () => {
          stopped = true;
          stopVoiceBargeInMonitor();
          closeAudioContextQuietly(ctx);
          if (speakSeq === ttsSpeakSeqRef.current) {
            setBeeState('idle');
            voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'tts_finished');
            voiceOutputGuardUntilRef.current = Math.max(
              voiceOutputGuardUntilRef.current,
              Date.now() + TTS_ECHO_SUPPRESSION_MS,
            );
          }
          emitTtsPlaybackStatus('stopped');
          resolvePlayback(); // unblock any awaiting caller
        };

        const arrayBuf = audioBuffers[0].buffer;

        try {
          if (activeSpeechMode === 'spelling' && audioBuffers.length > 1) {
            window.speechSynthesis?.cancel();
            setBeeState('speaking');
            voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'tts_started');
            markCoeFirstAudio();

            for (let i = 0; i < audioBuffers.length; i += 1) {
              const audioResult = audioBuffers[i];
              if (audioResult.engineLabel) markTtsStartupStatus('ready', audioResult.engineLabel);
              const decoded = await ctx.decodeAudioData(audioResult.buffer);
              if (speakSeq !== ttsSpeakSeqRef.current) {
                closeAudioContextQuietly(ctx);
                resolvePlayback();
                return;
              }
              if (stopped) { resolvePlayback(); return; }

              const source = ctx.createBufferSource();
              source.buffer = decoded;
              source.playbackRate.value = 1;
              source.connect(ctx.destination);
              voiceOutputGuardUntilRef.current = Math.max(
                voiceOutputGuardUntilRef.current,
                Date.now() + (decoded.duration * 1000) + spellingPauseMs + TTS_ECHO_SUPPRESSION_MS,
              );
              const segmentDone = new Promise<void>((resolveSegment, rejectSegment) => {
                source.onended = () => resolveSegment();
                try { source.start(0); } catch (startErr) { rejectSegment(startErr); }
              });
              await Promise.race([segmentDone, playbackDone]);
              if (stopped || speakSeq !== ttsSpeakSeqRef.current) return;

              if (i < audioBuffers.length - 1) {
                voiceOutputGuardUntilRef.current = Math.max(
                  voiceOutputGuardUntilRef.current,
                  Date.now() + spellingPauseMs + TTS_ECHO_SUPPRESSION_MS,
                );
                await Promise.race([wait(spellingPauseMs), playbackDone]);
                if (stopped || speakSeq !== ttsSpeakSeqRef.current) return;
              }
            }

            if (!stopped && speakSeq === ttsSpeakSeqRef.current) {
              recordEnterpriseLastKnownGood(MORE_AI_LKG_TTS_KEY);
              emitTtsPlaybackStatus('completed');
            }
            if (!stopped && speakSeq === ttsSpeakSeqRef.current) setBeeState('idle');
            stopVoiceBargeInMonitor();
            if (speakSeq === ttsSpeakSeqRef.current) {
              voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'tts_finished');
              voiceOutputGuardUntilRef.current = Math.max(
                voiceOutputGuardUntilRef.current,
                Date.now() + TTS_ECHO_SUPPRESSION_MS,
              );
            }
            closeAudioContextQuietly(ctx);
            ttsStopRef.current = null;
            resolvePlayback();
            await playbackDone;
            return;
          }

          const decoded = await ctx.decodeAudioData(arrayBuf);
          if (speakSeq !== ttsSpeakSeqRef.current) {
            closeAudioContextQuietly(ctx);
            resolvePlayback();
            return;
          }
          if (stopped) { resolvePlayback(); return; }

          const source = ctx.createBufferSource();
          const playbackRate = 1;
          source.buffer = decoded;
          source.playbackRate.value = playbackRate;
          source.connect(ctx.destination);
          window.speechSynthesis?.cancel();
          voiceOutputGuardUntilRef.current = Math.max(
            voiceOutputGuardUntilRef.current,
            Date.now() + ((decoded.duration / playbackRate) * 1000) + TTS_ECHO_SUPPRESSION_MS,
          );
          setBeeState('speaking');
          voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'tts_started');
          markCoeFirstAudio();
          source.start(0);
          if (allowBargeIn) startVoiceBargeInMonitor(text);
          source.onended = () => {
            if (!stopped && speakSeq === ttsSpeakSeqRef.current) setBeeState('idle');
            stopVoiceBargeInMonitor();
            if (speakSeq === ttsSpeakSeqRef.current) {
              if (!stopped) recordEnterpriseLastKnownGood(MORE_AI_LKG_TTS_KEY);
              if (!stopped) emitTtsPlaybackStatus('completed');
              voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'tts_finished');
              voiceOutputGuardUntilRef.current = Math.max(
                voiceOutputGuardUntilRef.current,
                Date.now() + TTS_ECHO_SUPPRESSION_MS,
              );
            }
            closeAudioContextQuietly(ctx);
            ttsStopRef.current = null;
            resolvePlayback(); // audio done — unblock caller
          };
        } catch (decodeErr) {
          console.error('[BeeStrip] AudioContext decode failed:', decodeErr);
          closeAudioContextQuietly(ctx);
          ttsStopRef.current = null;
          resolvePlayback();
          throw decodeErr;
        }

        await playbackDone; // wait until audio finishes or is stopped
        return;
      } else {
        console.warn(
          '[BeeStrip] bee_server /speak did not return all requested audio buffers:',
          serverFailure || serverStatus || 'unknown failure',
          '-- DugBee Local TTS is unavailable',
        );
        emitTtsPlaybackStatus('failed');
      }
    } catch (err) {
      if (speakTimeout !== null) window.clearTimeout(speakTimeout);
      const isAbortError = err instanceof DOMException && err.name === 'AbortError';
      if (isAbortError && !speakTimedOut) return;
      if (speakSeq !== ttsSpeakSeqRef.current) return;
      console.warn('[BeeStrip] bee_server /speak failed:', err, '-- DugBee Local TTS is unavailable');
      emitTtsPlaybackStatus('failed');
    }

    // DugBee TTS is local-only. Browser/WebView speech synthesis must never
    // impersonate DugBee, so stop here and surface the local voice failure.
    if (speakSeq !== ttsSpeakSeqRef.current) return;
    ttsReadyRef.current = false;
    markTtsStartupStatus('fallback', LOCAL_TTS_UNAVAILABLE_ENGINE_LABEL);
    stopVoiceBargeInMonitor();
    ttsStopRef.current = null;
    voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'error');
    setBeeState('alert');
    setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 1200);
  }, [isMuted, beePort, markTtsStartupStatus, startVoiceBargeInMonitor, stopVoiceBargeInMonitor, waitForPremiumTtsReady]);

  // Keep speakRef always pointing at the latest speak closure so that async
  // callbacks in startPTT never go stale.
  useEffect(() => { speakRef.current = speak; }, [speak]);

  useEffect(() => {
    const timer = window.setInterval(() => setReminderNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const cancelBeeReminder = useCallback((id: string) => {
    setBeeReminders(prev => prev.filter(reminder => reminder.id !== id));
    ringingReminderIdsRef.current.delete(id);
  }, []);

  useEffect(() => {
    const due = beeReminders.filter(reminder => reminder.status === 'active' && reminder.fireAt <= reminderNow);
    if (!due.length) return;

    setBeeReminders(prev => prev.map(reminder =>
      due.some(item => item.id === reminder.id) ? { ...reminder, status: 'ringing' } : reminder
    ));

    for (const reminder of due) {
      if (ringingReminderIdsRef.current.has(reminder.id)) continue;
      ringingReminderIdsRef.current.add(reminder.id);
      const response = reminder.kind === 'alarm'
        ? `Alarm: ${reminder.label}.`
        : `Timer done: ${reminder.label}.`;
      setBeeState('alert');
      setIntentLabel(`dugbee:${reminder.kind}`);
      setResponseText(response);
      if (!isMuted) void speakRef.current(response, { allowBargeIn: false });
    }
  }, [beeReminders, reminderNow, isMuted]);

  useEffect(() => {
    const ringing = beeReminders.filter(reminder => reminder.status === 'ringing');
    if (!ringing.length || isMuted) {
      if (reminderRingIntervalRef.current) {
        clearInterval(reminderRingIntervalRef.current);
        reminderRingIntervalRef.current = null;
      }
      reminderRingKindRef.current = null;
      return;
    }

    const preferredKind: BeeReminderKind = ringing.some(reminder => reminder.kind === 'alarm') ? 'alarm' : 'timer';
    if (reminderRingIntervalRef.current && reminderRingKindRef.current === preferredKind) return;

    if (reminderRingIntervalRef.current) clearInterval(reminderRingIntervalRef.current);
    reminderRingKindRef.current = preferredKind;
    playBeeReminderRingingPattern(preferredKind);
    reminderRingIntervalRef.current = setInterval(() => {
      playBeeReminderRingingPattern(preferredKind);
    }, preferredKind === 'alarm' ? 3300 : 2600);

    return () => {
      if (reminderRingIntervalRef.current) {
        clearInterval(reminderRingIntervalRef.current);
        reminderRingIntervalRef.current = null;
      }
      reminderRingKindRef.current = null;
    };
  }, [beeReminders, isMuted]);

  const markCoeFirstText = useCallback(() => {
    const active = coeLatencyTurnRef.current;
    if (!active) return;
    markCoeTrackerFirstText(active.tracker, {
      brainId: active.brainId,
      brainLabel: active.brainLabel,
      source: active.source ?? 'coe_response',
      status: 'ok',
    });
  }, []);

  const finishCoeLatencyTurn = useCallback((status: 'ok' | 'cancelled' | 'failed' = 'ok') => {
    const active = coeLatencyTurnRef.current;
    if (!active) return;
    finishCoeLatencyTracker(active.tracker, status, {
      brainId: active.brainId,
      brainLabel: active.brainLabel,
      source: active.source ?? 'coe_turn',
    });
    coeLatencyTurnRef.current = null;
  }, []);

  const lookupDugBeeWeatherAlerts = useCallback(async (
    queryText: string,
    options: { manual?: boolean } = {},
  ): Promise<WeatherAlertLookupAnswer> => {
    const useBackgroundGuard = options.manual !== true;
    if (useBackgroundGuard && weatherAlertCheckInFlightRef.current) {
      const response = 'I am already checking local weather alerts. One moment.';
      return { status: 'error', response, speechText: response, result: null, locationContext: null };
    }

    if (useBackgroundGuard) weatherAlertCheckInFlightRef.current = true;
    try {
      let savedProfile: SavedLocationProfile | null = null;
      try {
        savedProfile = await invoke<SavedLocationProfile | null>('get_location_profile');
      } catch {
        savedProfile = null;
      }

      const manualLocationContext = options.manual ? extractWeatherAlertManualLocation(queryText) : null;
      const savedLocationContext = buildLocationContextFromSavedProfile(savedProfile);
      const locationContext = resolveLiveContextLocation(queryText, [manualLocationContext, savedLocationContext]);

      if (locationContext.source === 'unknown') {
        const response = 'I need a saved location before I can monitor local weather alerts. Add city, state, or ZIP in Settings > My Profile; Windows location can stay off.';
        return { status: 'needs_location', response, speechText: response, result: null, locationContext };
      }

      let result: CoeWeatherAlertsToolResult | null = null;
      try {
        result = await invoke<CoeWeatherAlertsToolResult>('lookup_weather_alerts_live_context', {
          input: buildWeatherAlertsLookupInput(queryText, locationContext),
        });
      } catch (error) {
        const response = `I could not reach National Weather Service alerts just now. ${String(error)}`;
        return { status: 'error', response, speechText: response, result: null, locationContext };
      }

      const answer = composeWeatherAlertAnswer(result, locationContext);
      const alert = primaryWeatherAlert(result.alerts);
      if (
        alert
        && shouldPopWeatherAlert(alert, lastWeatherAlertKeyRef.current, options.manual === true)
        && !shouldSuppressDugBeeProactiveOutput()
      ) {
        const key = weatherAlertKey(alert);
        lastWeatherAlertKeyRef.current = key;
        rememberLastWeatherAlertKey(key);
        setWeatherAlertNotice({ alert, result, locationContext });
        if (!options.manual) {
          setBeeState('alert');
          setIntentLabel('weather.alerts');
          setResponseText(answer.response);
          if (!isMuted) void speakRef.current(answer.speechText, { allowBargeIn: false });
        }
      }

      return answer;
    } finally {
      if (useBackgroundGuard) weatherAlertCheckInFlightRef.current = false;
    }
  }, [isMuted]);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      if (cancelled) return;
      await lookupDugBeeWeatherAlerts('background weather alert check');
    };
    const initial = window.setTimeout(check, 4500);
    const interval = window.setInterval(check, DUGBEE_WEATHER_ALERT_CHECK_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [lookupDugBeeWeatherAlerts]);

  useEffect(() => {
    const onCoeSpeakText = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string; displayText?: string; mode?: CoeSpeechMode; requestId?: string }>).detail;
      const text = detail?.text?.trim();
      if (!text) return;
      if (shouldSuppressDugBeeProactiveOutput()) return;
      const speechMode = detail?.mode;
      if (speechMode && speechMode !== 'spelling') {
        setCoeSpeechMode(parseCoeSpeechMode(speechMode, coeSpeechModeRef.current));
      }
      if (detail?.displayText?.trim()) setResponseText(detail.displayText.trim());
      speakRef.current(text, { ...(speechMode ? { speechMode } : {}), requestId: detail?.requestId });
    };
    window.addEventListener('coe:speak-text', onCoeSpeakText);
    return () => window.removeEventListener('coe:speak-text', onCoeSpeakText);
  }, []);

  // Keep beeStateRef in sync so COE event handlers can read current state without
  // capturing stale closures.
  useEffect(() => { beeStateRef.current = beeState; }, [beeState]);

  // COE-1 — Tab awareness: greet the user when they switch tabs while COE is ON.
  // Guards: no interrupt if speaking/thinking, 60 s global cooldown, 5 min same-tab repeat guard.
  useEffect(() => {
    const handler = (e: Event) => {
      const { tab, timestamp } = (e as CustomEvent<{ tab: string; timestamp: number }>).detail;
      const greeting = TAB_GREETINGS[tab];
      if (!greeting) return;
      if (shouldSuppressDugBeeProactiveOutput()) return;

      // Never interrupt an active response
      const state = beeStateRef.current;
      if (state === 'speaking' || state === 'thinking') return;

      const lastTab = lastGreetedTabRef.current;
      const elapsed = timestamp - lastGreetedAtRef.current;

      // Same tab: only re-greet after 5 minutes away
      if (tab === lastTab && elapsed < 5 * 60 * 1000) return;

      // Global cooldown: 60 s between any tab-change greetings
      if (elapsed < 60_000) return;

      lastGreetedTabRef.current = tab;
      lastGreetedAtRef.current  = timestamp;
      speakRef.current(greeting);
    };

    window.addEventListener('coe:tab_changed', handler);
    return () => window.removeEventListener('coe:tab_changed', handler);
  }, []); // speakRef + beeStateRef are refs — stable, no deps needed

  // ── Voice read-back — speak the Chat model's response when voice-triggered ──
  // ChatWorkspace emits 'bee:chat-response-ready' when a bee:send-to-chat session
  // completes.  We truncate for TTS comfort (200 words) and strip markdown.
  //
  // speak() is now fully awaitable — it resolves only when audio finishes AND
  // kills any active SR at the start.  So:
  //   • No setBeeState wrappers needed here (speak() handles 'speaking'→'idle' internally)
  //   • The speaking→idle useEffect fires AFTER TTS completes, reopening the mic
  //     with the correct 500 ms debounce
  useEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent<{
        text: string;
        modelName: string;
        speak?: boolean;
        speechText?: string;
        speechPolicy?: {
          blocked?: boolean;
          blockedReasons?: string[];
          workChannelRequired?: boolean;
        };
        beeSessionId?: string;
        requestId?: string;
        inputText?: string;
        source?: string;
        coe?: {
          mode?: string;
          tab?: string;
          contextLabel?: string;
          inputSource?: string;
          sessionId?: string;
          brainId?: string;
          brainLabel?: string;
          latencyTurnId?: string;
          startedAtMs?: number;
        } | null;
      }>).detail;
      const { text } = detail;
      if (!text) return;
      if (detail.coe?.latencyTurnId && detail.coe.startedAtMs !== undefined) {
        const active = coeLatencyTurnRef.current;
        if (active?.tracker.turnId !== detail.coe.latencyTurnId) {
          coeLatencyTurnRef.current = {
            tracker: createCoeLatencyTracker(detail.coe.latencyTurnId, detail.coe.startedAtMs),
            brainId: detail.coe.brainId,
            brainLabel: detail.coe.brainLabel,
            source: detail.source ?? 'chat_model',
          };
        }
      }
      if (detail.coe) markCoeFirstText();
      // Agent responded — track for conversation session state machine.
      // (reset to 0 happens in rec.onresult when user speaks)
      invoke('bee_log_turn', {
        sessionId: detail.beeSessionId ?? sessionId.current, requestId: detail.requestId, turn: 'bee',
        inputText: detail.inputText ?? '', responseText: text,
        responseSource: detail.source ?? (detail.coe ? 'coe_chat_response' : 'chat_model'),
        intent: detail.coe ? `coe_chat_response:${detail.coe.mode ?? 'ask'}` : 'chat_response',
        intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      const coeResponseSessionId = detail.coe ? (detail.coe.sessionId ?? (() => {
        try { return localStorage.getItem('coe_session_id') ?? undefined; } catch { return undefined; }
      })()) : undefined;
      if (coeResponseSessionId) {
        invoke('coe_log_turn', {
          sessionId: coeResponseSessionId,
          role: 'assistant',
          content: text,
          tabContext: detail.coe?.tab ?? detail.coe?.contextLabel ?? '',
        }).catch(() => {});
      }
      if (detail.speak === false) {
        if (detail.coe) finishCoeLatencyTurn('ok');
        return;
      }
      unansweredAgentTurnsRef.current += 1;
      const speechPolicy = applyCoeSpeechPolicy(detail.speechText ?? text, {
        maxWords: 200,
        fallbackSummary: 'The model response is ready in the work panel. I will keep the spoken version short.',
      });
      // speak() aborts any live SR, sets 'speaking', plays audio, sets 'idle' when done
      await speak(speechPolicy.speechText, { requestId: detail.requestId });
      if (detail.coe) finishCoeLatencyTurn('ok');
    };
    window.addEventListener('bee:chat-response-ready', handler);
    return () => window.removeEventListener('bee:chat-response-ready', handler);
  }, [speak]);

  // ── Streaming TTS — speak each sentence as soon as it arrives from ChatWorkspace ──
  // ChatWorkspace dispatches 'bee:chat-sentence' for every completed sentence boundary
  // during a voice-triggered stream, rather than waiting for the full response.
  // Sentences are queued so overlapping TTS calls never collide.
  useEffect(() => {
    const drainQueue = async () => {
      if (queueDrainingRef.current) return;
      queueDrainingRef.current = true;
      try {
        while (sentenceQueueRef.current.length > 0) {
          const sentence = sentenceQueueRef.current.shift()!;
          await speakRef.current(sentence.text, { requestId: sentence.requestId });
        }
      } finally {
        queueDrainingRef.current = false;
      }
    };

    const handler = (e: Event) => {
      const { text, speechText, coe, requestId } = (e as CustomEvent<{
        text: string;
        speechText?: string;
        requestId?: string;
        coe?: {
          latencyTurnId?: string;
          startedAtMs?: number;
          brainId?: string;
          brainLabel?: string;
          source?: string;
        } | null;
      }>).detail;
      if (!text?.trim()) return;
      if (coe?.latencyTurnId && coe.startedAtMs !== undefined) {
        const active = coeLatencyTurnRef.current;
        if (active?.tracker.turnId !== coe.latencyTurnId) {
          coeLatencyTurnRef.current = {
            tracker: createCoeLatencyTracker(coe.latencyTurnId, coe.startedAtMs),
            brainId: coe.brainId,
            brainLabel: coe.brainLabel,
            source: coe.source ?? 'chat_sentence_stream',
          };
        }
        markCoeFirstText();
      }
      unansweredAgentTurnsRef.current += 1;
      const policy = applyCoeSpeechPolicy(speechText ?? text, { maxWords: 60, streaming: true });
      if (!policy.speechText) return;
      sentenceQueueRef.current.push({ text: policy.speechText.trim(), requestId });
      drainQueue();
    };

    window.addEventListener('bee:chat-sentence', handler);
    return () => {
      window.removeEventListener('bee:chat-sentence', handler);
      sentenceQueueRef.current = [];
    };
  }, []); // speakRef + unansweredAgentTurnsRef are refs — stable, no deps needed

  // ── COE-6: Per-Tab Collaboration Mode listeners ──────────────────────────────
  useEffect(() => {
    const handler = async (event: Event) => {
      const detail = (event as CustomEvent<CoePrewarmDetail>).detail;
      const brainId = detail?.brainId;
      if (!brainId) return;
      const startedAtMs = performanceNow();
      const turnId = `prewarm-${Date.now().toString(36)}`;

      if (!isLocalCoeBrain(brainId)) {
        recordCoeLatencyMetric({
          turnId,
          name: 'model_startup',
          valueMs: 0,
          at: Date.now(),
          brainId,
          brainLabel: detail.brainLabel,
          source: detail.source ?? 'coe_prewarm',
          status: 'ok',
        });
        return;
      }

      window.dispatchEvent(new CustomEvent(COE_LOCAL_MODEL_STARTING_EVENT, {
        detail: {
          brainId,
          brainLabel: detail.brainLabel,
          startedAtMs,
        },
      }));

      try {
        const alive = await invoke<boolean>('dugbee_ping_brain', { brainId });
        if (!alive) {
          // Server is not running at all — start it (BitNet engine or Ollama serve).
          await invoke('dugbee_start_local_brain', { brainId });
        }
        // Do NOT prewarm Ollama COE brain models into VRAM here.
        // Voice queries are infrequent; holding the brain model loaded with a 30m
        // keep_alive blocks Chat/IDE from getting VRAM and causes the slow-response
        // problem. The model loads on-demand when the first voice query fires.
        recordCoeLatencyMetric({
          turnId,
          name: 'model_startup',
          valueMs: Math.max(0, Math.round(performanceNow() - startedAtMs)),
          at: Date.now(),
          brainId,
          brainLabel: detail.brainLabel,
          source: detail.source ?? 'coe_prewarm',
          status: 'ok',
        });
      } catch {
        recordCoeLatencyMetric({
          turnId,
          name: 'model_startup',
          valueMs: Math.max(0, Math.round(performanceNow() - startedAtMs)),
          at: Date.now(),
          brainId,
          brainLabel: detail.brainLabel,
          source: detail.source ?? 'coe_prewarm',
          status: 'failed',
        });
      }
    };
    window.addEventListener(COE_PREWARM_EVENT, handler);
    return () => window.removeEventListener(COE_PREWARM_EVENT, handler);
  }, []);

  // Each workspace dispatches typed custom events when significant things happen.
  // BeeStrip announces them via DugBee voice when COE is active.
  // 60 s cooldown per event type prevents repetitive narration.
  useEffect(() => {
    const lastAt: Record<string, number> = {};
    const guard = (key: string, ms = 60_000): boolean => {
      const now = Date.now();
      if (now - (lastAt[key] ?? 0) < ms) return false;
      lastAt[key] = now;
      return true;
    };
    const canSpeak = () => {
      const state = beeStateRef.current;
      return state !== 'speaking' && state !== 'thinking';
    };
    const isCoeOn = () => localStorage.getItem('coe_active') === 'true';
    const coeAllowsSpeech = () => {
      try { return localStorage.getItem('coe_speak_replies') !== 'false'; }
      catch { return true; }
    };
    const canNarrate = () => isCoeOn() && coeAllowsSpeech() && canSpeak();

    // COE-6-2: Music generation
    const onMusic = (e: Event) => {
      if (!canNarrate()) return;
      const { type, style, duration, hasAudio } =
        (e as CustomEvent<{ type: string; style?: string; duration?: number; hasAudio?: boolean }>).detail;
      if (type === 'generating') {
        if (!guard('music:gen')) return;
        const dur = duration ?? 30;
        const styleNote = style && style.length > 0 ? ` using ${style}` : '';
        speakRef.current(`Generating ${dur} seconds${styleNote}. I'll let you know when it's ready.`);
      } else if (type === 'done') {
        if (!guard('music:done')) return;
        speakRef.current(hasAudio
          ? "Your track is done — want to hear it, or should I tweak the prompt?"
          : "Generation finished but there was an issue with the audio file.");
      }
    };

    // COE-6-3: AI Web navigation
    const onWeb = (e: Event) => {
      if (!canNarrate() || !guard('web:nav')) return;
      const { url, title } = (e as CustomEvent<{ url: string; title: string }>).detail;
      let hostname = url;
      try { hostname = new URL(url).hostname; } catch { /* keep raw url */ }
      const label = title || hostname;
      speakRef.current(`You're on ${label}. Want me to summarise the page, or are you looking for something specific?`);
    };

    // COE-6-4: Colosseum match events
    const onColosseum = (e: Event) => {
      if (!canNarrate()) return;
      const { type, matchType, outcome } =
        (e as CustomEvent<{ type: string; matchType?: string; outcome?: string }>).detail;
      if (type === 'started') {
        if (!guard('col:start')) return;
        const modeLabel = matchType === 'human_agent' ? 'human vs agent' : 'agent vs agent';
        speakRef.current(`Match started — ${modeLabel}. I'll watch and give you commentary when it's done.`);
      } else if (type === 'complete') {
        if (!guard('col:done')) return;
        const result = outcome?.includes('draw') ? 'a draw'
          : outcome?.includes('a_wins') ? 'Model A wins'
          : outcome?.includes('b_wins') ? 'Model B wins'
          : 'complete';
        speakRef.current(`Match ${result}. Want to see the stats, or run another?`);
      }
    };

    // COE-6-5: P2P peer events
    const onPeer = (e: Event) => {
      if (!canNarrate()) return;
      const { type } = (e as CustomEvent<{ type: string }>).detail;
      if (type === 'connected') {
        if (!guard('p2p:join', 30_000)) return;
        speakRef.current("Your peer just joined the session.");
      } else if (type === 'disconnected') {
        if (!guard('p2p:left', 30_000)) return;
        speakRef.current("Your peer left the session.");
      }
    };

    // Chat/swarm responses stay visual by default. Explicit readback is handled
    // through "DugBee, read response 1" so COE never narrates cards by surprise.
    const onChatResp = () => {
      // Intentionally silent.
    };

    window.addEventListener('coe:music_event',    onMusic);
    window.addEventListener('coe:web_navigated',  onWeb);
    window.addEventListener('coe:colosseum_event', onColosseum);
    window.addEventListener('coe:peer_event',     onPeer);
    window.addEventListener('coe:chat_response',  onChatResp);
    return () => {
      window.removeEventListener('coe:music_event',    onMusic);
      window.removeEventListener('coe:web_navigated',  onWeb);
      window.removeEventListener('coe:colosseum_event', onColosseum);
      window.removeEventListener('coe:peer_event',     onPeer);
      window.removeEventListener('coe:chat_response',  onChatResp);
    };
  }, []); // all refs — stable, no deps needed

  // ── 13-B-4: DugBee alarm fired ───────────────────────────────────────────────
  // Listens for bee:alarm_fired from the Rust alarm ticker, plays a chime,
  // and speaks the greeting via DugBee TTS.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<{ message: string }>('bee:alarm_fired', (e) => {
      if (shouldSuppressDugBeeProactiveOutput()) return;
      setBeeState('alert');
      playBeeReminderSound('alarm');
      setIntentLabel('dugbee:alarm');
      setResponseText(e.payload.message);
      speakRef.current(e.payload.message);
    }).then(fn => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []); // speakRef is a ref — stable

  const cancelDugBeeSpeechNow = useCallback((nextState: BeeState = 'muted') => {
    convPendingRef.current = false;
    bargeInAwaitingCorrectionRef.current = null;
    sentenceQueueRef.current = [];
    queueDrainingRef.current = false;
    stopVoiceBargeInMonitor();
    silenceStartRef.current = null;
    if (recognitionRef.current) {
      try { recognitionRef.current.abort(); } catch { /* ignore */ }
      recognitionRef.current = null;
    }
    isListeningRef.current = false;
    setIsListening(false);
    ttsSpeakSeqRef.current += 1;
    if (ttsFetchAbortRef.current) {
      try { ttsFetchAbortRef.current.abort(); } catch { /* ignore */ }
      ttsFetchAbortRef.current = null;
    }
    if (ttsStopRef.current) { ttsStopRef.current(); ttsStopRef.current = null; }
    stopDiscoSynth();
    window.speechSynthesis?.cancel();
    voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'stop_all');
    setBeeState(nextState);
  }, [stopDiscoSynth, stopVoiceBargeInMonitor]);

  // ── Submit ──────────────────────────────────────────────────────────────────
  const handleSubmit = useCallback(async (text: string, options: BeeSubmitOptions = {}) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (isDugBeeQuietRequest(trimmed)) {
      writeDugBeeQuietState(true, options.source ?? 'dugbee-request');
      setIsMuted(true);
      setConversationMode(false);
      cancelDugBeeSpeechNow('muted');
      setIntentLabel('quiet');
      setResponseText('Quiet mode is on. I will stay quiet until you call DugBee again.');
      return;
    }
    if (isMuted) {
      if (isDugBeeWakeFromQuietRequest(trimmed)) {
        writeDugBeeQuietState(false, options.source ?? 'dugbee-wake');
        setIsMuted(false);
        setBeeState('idle');
        setIntentLabel('awake');
        if (isSharedDugBeeWakeOnly(trimmed) || /(?:talk|speak|wake|unmute|come back|voice back on)/i.test(stripDugBeeAddress(trimmed))) {
          setResponseText('DugBee is awake.');
          return;
        }
      } else {
        setBeeState('muted');
        setIntentLabel('quiet');
        setResponseText('Quiet mode is on. Type "DugBee" when you want me again.');
        return;
      }
    }
    if (beeState === 'thinking') {
      setIntentLabel('request busy');
      setResponseText('I am finishing the current request. Send the next one when this finishes.');
      return;
    }
    const requestSeq = beeRequestSeqRef.current + 1;
    beeRequestSeqRef.current = requestSeq;
    const requestId = options.requestId ?? generateSessionId();
    const isCurrentBeeRequest = () => beeRequestSeqRef.current === requestSeq;
    const cleanedTrimmed = stripDugBeeAddress(trimmed);
    if (options.source === 'voice') {
      logDugBeeVoiceEvent({
        requestId,
        eventType: 'voice_router_started',
        eventSource: 'router',
        rawTranscript: trimmed,
        normalizedTranscript: cleanedTrimmed,
        accepted: true,
        decisionReason: 'submitted_to_router',
      });
    }
    const isPotentialHandoffReply =
      isDugBeeContinuationReply(cleanedTrimmed) || isLikelyHandoffProviderReply(cleanedTrimmed);
    const isReplyToPendingDugBee =
      hasActivePendingDugBeeReply() &&
      isPotentialHandoffReply;
    if (isReplyToPendingDugBee) {
      voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'execution_started');
      appendVoiceLogEntry({
        userText: stripDugBeeAddress(trimmed),
        answer: pendingDugBeeReplyLabel || 'Accepted pending DugBee reply',
        brainName: 'You',
        brainIcon: 'YOU',
        kind: 'reply',
      });
    }
    if (!isReplyToPendingDugBee) clearPendingDugBeeReply();
    if (isMoreAiSafeModeEnabled()) {
      const selectedBrainId = (() => {
        try { return localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local'; } catch { return 'dugbee_local'; }
      })();
      if (isExternalDugBeeNetworkRequest(cleanedTrimmed) || isProviderBackedDugBeeBrain(selectedBrainId)) {
        setIntentLabel('safe mode');
        setResponseText('Safe Mode is on. External DugBee network requests are disabled, but local questions, math, timers, local diagnostics, and local-only skills still work.');
        setBeeState('alert');
        setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 3000);
        return;
      }
    }
    const pendingBargeIn = options.source === 'voice' ? bargeInAwaitingCorrectionRef.current : null;
    const bargeInCorrectionText = pendingBargeIn
      ? buildVoiceBargeInCorrectionPrompt(cleanedTrimmed, pendingBargeIn.interruptedText)
      : null;
    if (pendingBargeIn) {
      bargeInAwaitingCorrectionRef.current = null;
      voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'speech_final');
    }
    if (options.source === 'voice') {
      voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'model_started');
    }
    const coeActiveNow = (() => {
      try { return localStorage.getItem('coe_active') === 'true'; } catch { return false; }
    })();
    const isCoeTurn = options.source === 'coe-command-bar' || coeActiveNow;
    const coeTab = options.tab ?? getActiveAppTabForCoe();
    const coeSpeakReplies = options.source === 'coe-command-bar'
      ? options.speakReplies !== false
      : true;
    const coeSessionId = isCoeTurn ? (() => {
      try { return localStorage.getItem('coe_session_id') ?? undefined; } catch { return undefined; }
    })() : undefined;
    const carryoverSessionId = coeSessionId ?? sessionId.current;
    recentIntentsRef.current = clearSessionIntentsForNewSession(
      recentIntentSessionRef.current,
      carryoverSessionId,
      recentIntentsRef.current,
    );
    recentIntentSessionRef.current = carryoverSessionId;
    if (isCoeTurn && options.latencyTurnId && options.startedAtMs !== undefined) {
      coeLatencyTurnRef.current = {
        tracker: createCoeLatencyTracker(options.latencyTurnId, options.startedAtMs),
        brainId: options.brainId,
        brainLabel: options.brainLabel,
        source: options.fastPath ? `deterministic:${options.fastPath.route}` : options.source ?? 'coe_command',
      };
    }
    const logCoeTurn = (role: 'user' | 'assistant' | 'bee', content: string, tabContext = coeTab) => {
      if (!isCoeTurn || !coeSessionId || !content.trim()) return;
      invoke('coe_log_turn', {
        sessionId: coeSessionId,
        role,
        content,
        tabContext,
      }).catch(() => {});
    };
    const rememberIntent = (intent: CoeSessionIntentSummary | null | undefined) => {
      recentIntentsRef.current = pushSessionIntent(recentIntentsRef.current, intent);
    };
    const makeCoeMeta = () => isCoeTurn ? {
      mode: options.mode ?? 'ask',
      tab: coeTab,
      contextLabel: options.contextLabel ?? coeTab,
      brainId: options.brainId,
      brainLabel: options.brainLabel,
      brainMode: options.brainMode,
      sessionId: coeSessionId,
      speakReplies: coeSpeakReplies,
      inputSource: options.source ?? 'dugbee-input',
      capabilityDecision: options.capabilityDecision,
      latencyTurnId: options.latencyTurnId,
      startedAtMs: options.startedAtMs,
      requestId,
      recentIntents: recentIntentsRef.current.slice(0, 3),
    } : null;
    const logBeeEvent = (eventType: string, eventSource: string, content?: string | null) => {
      invoke('bee_log_event', {
        eventType,
        eventSource,
        content: content ?? null,
        requestId,
      }).catch(() => {});
    };
    const speakWithRequest = (speechText: string, speakOptions: CoeSpeakOptions = {}) => (
      speak(speechText, { ...speakOptions, requestId })
    );
    logBeeEvent('request.received', 'dugbee_request', JSON.stringify({
      source: options.source ?? 'dugbee-input',
      coe: isCoeTurn,
    }));

    const readbackRequest = parseChatResponseReadbackRequest(cleanedTrimmed);
    if (readbackRequest) {
      setBeeState('happy');
      setIntentLabel('chat:read-response');
      setResponseText(`Reading response ${readbackRequest.index}.`);
      markCoeFirstText();
      logBeeEvent('skill.started', 'chat_response_readback', JSON.stringify({ index: readbackRequest.index }));
      window.dispatchEvent(new CustomEvent('bee:read-chat-response', {
        detail: {
          index: readbackRequest.index,
          requestId,
          beeSessionId: sessionId.current,
          inputText: cleanedTrimmed,
        },
      }));
      setTimeout(() => {
        setResponseText('');
        setBeeState(prev => prev === 'happy' ? (isMuted ? 'muted' : 'idle') : prev);
      }, 1800);
      return;
    }

    const answerLocalDugBeeSkill = async (
      response: string,
      intent: string,
      responseSource: string,
      state: BeeState = 'speaking',
      speechText = response,
      latencyStatus: 'ok' | 'failed' = 'ok',
    ) => {
      setBeeState(state);
      setIntentLabel(intent);
      setResponseText(response);
      markCoeFirstText();
      logBeeEvent('skill.completed', responseSource, JSON.stringify({ intent, status: latencyStatus }));
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: cleanedTrimmed, responseText: response, responseSource,
        intent, intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.surface_awareness',
        source: 'coe_awareness',
        label: intent,
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies && speechText.trim()) await speakWithRequest(speechText, { allowBargeIn: false });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn(latencyStatus);
    };

    if (options.source === 'voice' && isDugBeeWakeOnly(trimmed)) {
      conversationModeRef.current = true;
      setConversationMode(true);
      convPendingRef.current = false;
      silenceStartRef.current = Date.now();
      setIntentLabel('wake word');
      setResponseText('Listening...');
      setBeeState('idle');
      voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'mic_started');
      return;
    }

    const pendingHandoff = await invoke<unknown>('dugbee_brain_get_handoff_proposal').catch(() => null);
    if (pendingHandoff && !isPotentialHandoffReply) {
      await invoke('dugbee_brain_decline_handoff').catch(() => null);
      logBeeEvent('handoff.declined', 'new_local_request');
    }
    if (pendingHandoff && isPotentialHandoffReply) {
      setBeeState('thinking');
      setResponseText('');
      setIntentLabel('handoff');
      const startMs = Date.now();
      try {
        logBeeEvent('skill.started', 'brain_handoff_reply');
        const res = await invoke<BeeResponse>('bee_get_response', {
          userText: cleanedTrimmed,
          requestId,
        });
        if (!isCurrentBeeRequest()) return;
        const latencyMs = Date.now() - startMs;
        const displayResponse = applyDugBeeSessionResponseRules(res, res.response);
        setBeeState('speaking');
        setResponseText(displayResponse);
        syncPendingDugBeeReplyFromResponse(displayResponse);
        voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'completed');
        setIntentLabel(res.intent ?? 'handoff_reply');
        markCoeFirstText();
        logBeeEvent('skill.completed', res.source, JSON.stringify({ intent: res.intent ?? 'handoff_reply' }));
        invoke('bee_log_turn', {
          sessionId: sessionId.current, requestId, turn: 'user',
          inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
          intent: null, intentConfidence: null, latencyMs: null,
        }).catch(() => {});
        invoke('bee_log_turn', {
          sessionId: sessionId.current, requestId, turn: 'bee',
          inputText: cleanedTrimmed, responseText: displayResponse, responseSource: res.source,
          intent: res.intent ?? 'handoff_reply', intentConfidence: res.confidence, latencyMs,
        }).catch(() => {});
        logCoeTurn('user', cleanedTrimmed);
        logCoeTurn('assistant', displayResponse);
        if (!isMuted && coeSpeakReplies) await speakWithRequest(displayResponse);
        else setBeeState(isMuted ? 'muted' : 'idle');
        finishCoeLatencyTurn('ok');
      } catch (err) {
        if (!isCurrentBeeRequest()) return;
        const safeError = redactOnboardingSecrets(err instanceof Error ? err.message : String(err));
        const response = `I could not complete that handoff: ${safeError || 'unknown error'}. I stayed on local DugBee.`;
        setBeeState('alert');
        setResponseText(response);
        clearPendingDugBeeReply();
        voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'blocked');
        setIntentLabel('handoff:error');
        markCoeFirstText();
        logBeeEvent('skill.failed', 'brain_handoff_reply', safeError);
        if (!isMuted && coeSpeakReplies) await speakWithRequest(response);
        else setBeeState(isMuted ? 'muted' : 'idle');
        finishCoeLatencyTurn('failed');
      }
      return;
    }

    const appIdentityResponse = getDugBeeAppIdentityResponse(cleanedTrimmed);
    if (appIdentityResponse) {
      await answerLocalDugBeeSkill(appIdentityResponse, 'app:identity', 'dugbee_app_identity');
      return;
    }

    const timeDateResponse = getDugBeeTimeDateResponse(cleanedTrimmed);
    if (timeDateResponse) {
      await answerLocalDugBeeSkill(timeDateResponse.response, timeDateResponse.intent, 'dugbee_time_date');
      return;
    }

    if (isDugBeeDatabaseHealthQuestion(cleanedTrimmed)) {
      try {
        logBeeEvent('tool.started', 'database_health');
        const report = await invoke<DugBeeDatabaseHealthReport>('get_database_health_report');
        await answerLocalDugBeeSkill(
          summarizeDugBeeDatabaseHealth(report),
          'system:database-health',
          'dugbee_database_health',
        );
      } catch (err) {
        await answerLocalDugBeeSkill(
          `I could not read Database Health right now: ${String(err)}. Open Settings, Database Health, then Copy Diagnostics for the detailed report.`,
          'system:database-health',
          'dugbee_database_health',
          'alert',
          undefined,
          'failed',
        );
      }
      return;
    }

    const mathAnswer = getDugBeeMathResponse(cleanedTrimmed);
    if (mathAnswer) {
      await answerLocalDugBeeSkill(mathAnswer.response, 'dugbee:math', 'dugbee_math');
      return;
    }

    const reminderIntent = classifyBeeReminderIntent(cleanedTrimmed);
    if (reminderIntent) {
      const nowMs = Date.now();
      if (reminderIntent.action === 'status') {
        await answerLocalDugBeeSkill(
          buildBeeReminderStatusResponse(beeReminders, nowMs),
          'dugbee:reminder-status',
          'dugbee_reminder',
        );
        return;
      }

      if (reminderIntent.action === 'cancel') {
        const cancelKind = reminderIntent.kind;
        const matching = beeReminders.filter(reminder =>
          cancelKind === 'any' || reminder.kind === cancelKind
        );
        setBeeReminders(prev => prev.filter(reminder =>
          !(cancelKind === 'any' || reminder.kind === cancelKind)
        ));
        for (const reminder of matching) ringingReminderIdsRef.current.delete(reminder.id);
        const noun = cancelKind === 'timer' ? 'timer'
          : cancelKind === 'alarm' ? 'alarm'
          : 'timer or alarm';
        const pluralNoun = cancelKind === 'timer' ? 'timers'
          : cancelKind === 'alarm' ? 'alarms'
          : 'timers or alarms';
        const response = matching.length > 0
          ? `Cancelled ${matching.length} ${matching.length === 1 ? noun : pluralNoun}.`
          : `No active ${pluralNoun} to cancel.`;
        await answerLocalDugBeeSkill(response, `dugbee:${cancelKind}-cancel`, 'dugbee_reminder');
        return;
      }

      if (reminderIntent.action === 'set' && reminderIntent.kind !== 'any') {
        if (!reminderIntent.fireAt) {
          const response = reminderIntent.kind === 'timer'
            ? 'Tell me how long the timer should run, like "set a timer for 10 minutes."'
            : 'Tell me when the alarm should fire, like "set an alarm for 6:30 AM" or "set an alarm in 20 minutes."';
          await answerLocalDugBeeSkill(response, `dugbee:${reminderIntent.kind}`, 'dugbee_reminder', 'alert', response, 'failed');
          return;
        }

        const reminder: BeeReminder = {
          id: createBeeReminderId(reminderIntent.kind),
          kind: reminderIntent.kind,
          label: reminderIntent.label ?? (reminderIntent.kind === 'timer' ? 'Timer' : 'Alarm'),
          fireAt: reminderIntent.fireAt,
          createdAt: nowMs,
          status: 'active',
        };
        setReminderNow(nowMs);
        setBeeReminders(prev => [...prev.filter(item => item.status !== 'ringing'), reminder]
          .sort((a, b) => a.fireAt - b.fireAt)
          .slice(0, 6));
        await answerLocalDugBeeSkill(
          buildBeeReminderSetResponse(reminder, nowMs),
          `dugbee:${reminder.kind}`,
          'dugbee_reminder',
        );
        return;
      }
    }

    const personalityIntent: DugBeePersonalityIntent | null = classifyDugBeePersonalityIntent(cleanedTrimmed, {
      lastJokeTopic: lastDugBeeJokeTopicRef.current,
      lastJokeText: lastDugBeeJokeTextRef.current,
    });
    if (personalityIntent) {
      applyDugBeeVisualAction(personalityIntent.visual);
      const response = personalityIntent.response;
      const speechText = personalityIntent.speechText ?? response;
      const isPlayfulVisual = ['dance', 'fire', 'magic', 'card_table', 'disappear', 'roam', 'escape'].includes(personalityIntent.visual?.type ?? '');
      if (personalityIntent.source === 'dugbee_joke') {
        const topic = personalityIntent.intent.split(':')[1] as DugBeeJokeTopic | undefined;
        if (topic && DUGBEE_JOKE_TOPICS.includes(topic)) {
          lastDugBeeJokeTopicRef.current = topic;
          lastDugBeeJokeTextRef.current = response;
        }
      }
      setBeeState(isPlayfulVisual ? 'happy' : 'speaking');
      setIntentLabel(personalityIntent.intent);
      setResponseText(response);
      markCoeFirstText();
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: cleanedTrimmed, responseText: response, responseSource: personalityIntent.source,
        intent: personalityIntent.intent, intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.surface_awareness',
        source: 'coe_awareness',
        label: personalityIntent.intent,
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies && speechText.trim()) await speakWithRequest(speechText, { allowBargeIn: false });
      else if (!isPlayfulVisual) setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    const pronunciationRule = parsePronunciationTeaching(cleanedTrimmed);
    if (pronunciationRule) {
      writeUserTtsPronunciation(pronunciationRule);
      const response = `Got it. I will pronounce ${pronunciationRule.term} as ${pronunciationRule.spoken}.`;
      setBeeState('speaking');
      setIntentLabel('voice:pronunciation');
      setResponseText(response);
      markCoeFirstText();
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: cleanedTrimmed, responseText: response, responseSource: 'tts_pronunciation',
        intent: 'voice:pronunciation', intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      if (!isMuted && coeSpeakReplies) await speakWithRequest(response);
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    const onboardingRequest = classifyGuidedOnboardingRequest(cleanedTrimmed);
    if (onboardingRequest) {
      setBeeState(onboardingRequest.kind === 'credential_guard' ? 'alert' : 'thinking');
      setIntentLabel('coe:onboarding');
      const plan = buildGuidedOnboardingPlan(onboardingRequest);
      const safeInputText = redactOnboardingSecrets(cleanedTrimmed);
      if (plan.pendingIntent) {
        try {
          sessionStorage.setItem(COE_PENDING_ONBOARDING_SESSION_KEY, JSON.stringify(plan.pendingIntent));
        } catch { /* session storage may be unavailable */ }
      }
      window.dispatchEvent(new CustomEvent(COE_GUIDED_ONBOARDING_EVENT, { detail: plan }));
      setBeeState(onboardingRequest.kind === 'credential_guard' ? 'alert' : 'speaking');
      setResponseText(plan.response);
      markCoeFirstText();
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: safeInputText, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: safeInputText, responseText: plan.response, responseSource: 'coe_guided_onboarding',
        intent: plan.intentLabel, intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', safeInputText);
      logCoeTurn('assistant', plan.response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.surface_awareness',
        source: 'capability_broker',
        label: `${plan.request.capability}:${plan.primaryReadiness.providerId}`,
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies) await speakWithRequest(plan.speechText);
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn(onboardingRequest.kind === 'credential_guard' ? 'failed' : 'ok');
      return;
    }

    const locationIntent = classifyLocationRequest(cleanedTrimmed);
    if (locationIntent) {
      setBeeState('thinking');
      setIntentLabel(locationIntent);
      let savedProfile: SavedLocationProfile | null = null;
      try {
        savedProfile = await invoke<SavedLocationProfile | null>('get_location_profile');
      } catch {
        savedProfile = null;
      }
      let locationContext = buildLocationContextFromSavedProfile(savedProfile);
      if (!locationContext && locationIntent === 'location:current') {
        const notice = 'I need one-time current-location permission for this. I will use it for this request only and will not save it unless you choose to save it in Settings.';
        setResponseText(notice);
        markCoeFirstText();
        locationContext = await requestPermissionedCurrentLocationContext();
      }
      const answer = buildLocationAnswer(cleanedTrimmed, [locationContext]);
      if (answer) {
        setBeeState('speaking');
        setResponseText(answer.response);
        markCoeFirstText();
        setIntentLabel(answer.intent);
        invoke('bee_log_turn', {
          sessionId: sessionId.current, requestId, turn: 'user',
          inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
          intent: null, intentConfidence: null, latencyMs: null,
        }).catch(() => {});
        invoke('bee_log_turn', {
          sessionId: sessionId.current, requestId, turn: 'bee',
          inputText: cleanedTrimmed, responseText: answer.response, responseSource: 'location_context',
          intent: answer.intent, intentConfidence: answer.confidence === 'exact' ? 1.0 : answer.confidence === 'high' ? 0.9 : answer.confidence === 'medium' ? 0.65 : 0.35, latencyMs: 0,
        }).catch(() => {});
        logCoeTurn('user', cleanedTrimmed);
        logCoeTurn('assistant', answer.response);
        rememberIntent(buildSessionIntentSummary({
          topic: 'location',
          tool: sessionIntentToolForLocationIntent(answer.intent),
          source: 'location_context',
          locationContext,
          label: answer.intent,
          tab: coeTab,
        }));
        if (!isMuted && coeSpeakReplies) await speakWithRequest(answer.response);
        else setBeeState(isMuted ? 'muted' : 'idle');
        finishCoeLatencyTurn('ok');
        return;
      }
    }

    const weatherAlertRequest = isWeatherAlertRequest(cleanedTrimmed);
    if (weatherAlertRequest) {
      setBeeState('thinking');
      setIntentLabel('weather.alerts');
      logBeeEvent('network.started', 'weather_alerts_nws');
      const answer = await lookupDugBeeWeatherAlerts(cleanedTrimmed, { manual: true });
      logBeeEvent('network.completed', 'weather_alerts_nws', JSON.stringify({ status: answer.status }));
      setBeeState(answer.status === 'ok' ? 'alert' : answer.status === 'no_alerts' ? 'speaking' : 'alert');
      setResponseText(answer.response);
      markCoeFirstText();
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: cleanedTrimmed, responseText: answer.response, responseSource: 'weather_alerts_nws',
        intent: 'weather.alerts', intentConfidence: answer.status === 'ok' ? 0.98 : 0.75, latencyMs: null,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', answer.response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'weather',
        tool: 'weather.alerts',
        source: 'live_context',
        locationContext: answer.locationContext,
        label: answer.result?.provider ?? 'National Weather Service alerts',
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies) await speakWithRequest(answer.speechText, { allowBargeIn: false });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn(answer.status === 'error' ? 'failed' : 'ok');
      return;
    }

    const weatherRadarRequest = isWeatherRadarRequest(cleanedTrimmed);
    if (weatherRadarRequest) {
      setBeeState('thinking');
      setIntentLabel('weather.radar');
      let savedProfile: SavedLocationProfile | null = null;
      try {
        savedProfile = await invoke<SavedLocationProfile | null>('get_location_profile');
      } catch {
        savedProfile = null;
      }

      const manualLocationContext = extractWeatherRadarManualLocation(cleanedTrimmed);
      const savedLocationContext = buildLocationContextFromSavedProfile(savedProfile);
      const radarLocationContext = resolveLiveContextLocation(cleanedTrimmed, [manualLocationContext, savedLocationContext]);

      const radarTarget = buildWeatherRadarWebViewTarget(radarLocationContext);
      const response = radarTarget.centered
        ? `Opening local weather radar for ${radarTarget.locationLabel} in AI WebView.`
        : 'Opening the weather map in AI WebView.';
      setResponseText(response);
      markCoeFirstText();
      setIntentLabel('weather.radar');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: cleanedTrimmed, responseText: response, responseSource: 'weather_radar_webview',
        intent: 'weather.radar', intentConfidence: radarTarget.centered ? 0.95 : 0.7, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.navigation',
        source: 'quick_nav',
        locationContext: radarLocationContext,
        label: radarTarget.label,
        tab: 'webview',
      }));
      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'webview' }));
      queueAiWebViewOpen({ url: radarTarget.url, label: radarTarget.label, source: 'dugbee-weather-radar' });
      setBeeState('happy');
      if (!isMuted && coeSpeakReplies) await speakWithRequest(response, { allowBargeIn: false });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    const liveContextIntent = classifyLiveContextRequest(cleanedTrimmed, toRecentLiveIntents(recentIntentsRef.current));
    if (liveContextIntent) {
      setBeeState('thinking');
      setIntentLabel(liveContextIntent.tool);
      let savedProfile: SavedLocationProfile | null = null;
      try {
        savedProfile = await invoke<SavedLocationProfile | null>('get_location_profile');
      } catch {
        savedProfile = null;
      }

      const savedLocationContext = buildLocationContextFromSavedProfile(savedProfile);
      let liveLocationContext = resolveLiveContextLocation(cleanedTrimmed, [savedLocationContext]);
      if (liveContextIntent.topic === 'weather' && liveContextIntent.needsLocation && liveLocationContext.source === 'unknown') {
        const notice = 'I need a location before I can check live weather. I can try a one-time current-location lookup for this request, and I will not save it.';
        setResponseText(notice);
        markCoeFirstText();
        const permissionedContext = await requestPermissionedCurrentLocationContext();
        liveLocationContext = resolveLiveContextLocation(cleanedTrimmed, [savedLocationContext, permissionedContext]);
      }

      let answer: CoeLiveContextAnswer;
      if (liveContextIntent.topic === 'weather') {
        const responseMode = inferWeatherResponseMode(cleanedTrimmed);
        const cacheKey = `${buildLiveContextCacheKey(liveContextIntent, liveLocationContext)}:${responseMode}`;
        const cached = liveContextCacheRef.current.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          answer = cached.answer;
        } else {
          const weatherInput = buildWeatherLookupInput(liveContextIntent, liveLocationContext);
          try {
            logBeeEvent('network.started', 'weather_open_meteo', JSON.stringify({ tool: liveContextIntent.tool }));
            const result = await invoke<CoeWeatherToolResult>('lookup_weather_live_context', {
              input: weatherInput,
            });
            answer = composeWeatherLiveContextAnswer(liveContextIntent, result, liveLocationContext, responseMode);
            logBeeEvent('network.completed', 'weather_open_meteo', JSON.stringify({ status: answer.status }));
            if (answer.status === 'ok') {
              liveContextCacheRef.current.set(cacheKey, {
                expiresAt: Date.now() + answer.cacheTtlMs,
                answer,
              });
            }
          } catch (rustWeatherError) {
            try {
              logBeeEvent('network.fallback_started', 'weather_browser_fetch', JSON.stringify({ tool: liveContextIntent.tool }));
              const browserResult = await lookupWeatherViaBrowserFetch(weatherInput);
              answer = composeWeatherLiveContextAnswer(liveContextIntent, browserResult, liveLocationContext, responseMode);
              logBeeEvent('network.completed', 'weather_browser_fetch', JSON.stringify({ status: answer.status }));
              if (answer.status === 'ok') {
                liveContextCacheRef.current.set(cacheKey, {
                  expiresAt: Date.now() + answer.cacheTtlMs,
                  answer,
                });
              }
            } catch (browserWeatherError) {
              const response = `I could not reach the live weather provider just now. Details: ${summarizeLiveProviderError(rustWeatherError)}; browser fallback ${summarizeLiveProviderError(browserWeatherError)}.`;
              logBeeEvent('network.failed', 'weather_open_meteo', JSON.stringify({ tool: liveContextIntent.tool }));
              answer = {
                response,
                speechText: response,
                source: 'weather_open_meteo',
                status: 'error',
                intent: liveContextIntent,
                cacheTtlMs: getLiveContextCacheTtlMs(liveContextIntent.tool),
              };
            }
          }
        }
      } else if (liveContextIntent.topic === 'sports') {
        const responseMode = inferWeatherResponseMode(cleanedTrimmed);
        const cacheKey = `${buildLiveContextCacheKey(liveContextIntent, null)}:${responseMode}`;
        const cached = liveContextCacheRef.current.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          answer = cached.answer;
        } else {
          try {
            logBeeEvent('network.started', 'sports_espn', JSON.stringify({ tool: liveContextIntent.tool }));
            const result = await invoke<CoeSportsToolResult>('lookup_sports_live_context', {
              input: buildSportsLookupInput(liveContextIntent),
            });
            answer = composeSportsLiveContextAnswer(liveContextIntent, result, responseMode);
            logBeeEvent('network.completed', 'sports_espn', JSON.stringify({ status: answer.status }));
            if (answer.status === 'ok') {
              liveContextCacheRef.current.set(cacheKey, {
                expiresAt: Date.now() + answer.cacheTtlMs,
                answer,
              });
            }
          } catch (error) {
            const response = `I could not reach the live sports provider just now. ${String(error)}`;
            logBeeEvent('network.failed', 'sports_espn', JSON.stringify({ tool: liveContextIntent.tool }));
            answer = {
              response,
              speechText: response,
              source: 'sports_espn',
              status: 'error',
              intent: liveContextIntent,
              cacheTtlMs: getLiveContextCacheTtlMs(liveContextIntent.tool),
            };
          }
        }
      } else {
        ttsReadyRef.current = false;
        markTtsStartupStatus('fallback', LOCAL_TTS_UNAVAILABLE_ENGINE_LABEL);
        const cacheKey = buildLiveContextCacheKey(liveContextIntent, liveLocationContext);
        const cached = liveContextCacheRef.current.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          answer = cached.answer;
        } else {
          try {
            logBeeEvent('network.started', 'news_google_rss', JSON.stringify({ tool: liveContextIntent.tool }));
            const result = await invoke<CoeNewsToolResult>('lookup_news_live_context', {
              input: buildNewsLookupInput(liveContextIntent, liveLocationContext),
            });
            answer = composeNewsLiveContextAnswer(liveContextIntent, result);
            logBeeEvent('network.completed', 'news_google_rss', JSON.stringify({ status: answer.status }));
            if (answer.status === 'ok') {
              liveContextCacheRef.current.set(cacheKey, {
                expiresAt: Date.now() + answer.cacheTtlMs,
                answer,
              });
            }
          } catch (error) {
            logBeeEvent('network.failed', 'news_google_rss', String(error));
            const unavailableAnswer = composeNewsEventsProviderUnavailable(liveContextIntent, liveLocationContext);
            try {
              logBeeEvent('handoff.prepared', 'news_events_live_context', JSON.stringify({ tool: liveContextIntent.tool }));
              const handoffPrompt = await invoke<string>('dugbee_brain_prepare_one_shot_handoff', {
                userQuestion: cleanedTrimmed,
                sessionSummary: `Live news/events request ${liveContextIntent.tool} could not reach Google News RSS. If the selected provider cannot browse live web sources, say that directly and do not invent current headlines.`,
              });
              answer = {
                ...unavailableAnswer,
                response: handoffPrompt || unavailableAnswer.response,
                speechText: handoffPrompt || unavailableAnswer.speechText,
              };
            } catch (handoffError) {
              logBeeEvent('handoff.prepare_failed', 'news_events_live_context', String(handoffError));
              answer = unavailableAnswer;
            }
          }
        }
      }

      setBeeState(answer.status === 'ok' ? 'speaking' : 'alert');
      setResponseText(answer.response);
      if (answer.intent.topic === 'weather') clearPendingDugBeeReply();
      else syncPendingDugBeeReplyFromResponse(answer.response);
      markCoeFirstText();
      setIntentLabel(answer.intent.tool);
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: cleanedTrimmed, responseText: answer.response, responseSource: 'live_context',
        intent: answer.intent.tool, intentConfidence: answer.status === 'ok' ? 0.95 : 0.7, latencyMs: null,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', answer.response);
      if (answer.status === 'ok' || answer.status === 'needs_provider') {
        rememberIntent(buildSessionIntentSummary({
          topic: answer.intent.topic,
          tool: answer.intent.tool,
          source: 'live_context',
          locationContext: liveLocationContext,
          locationRef: answer.intent.topic === 'sports' ? (answer.intent.sportsTeam ?? answer.intent.query) : undefined,
          label: answer.intent.query,
          tab: coeTab,
          dayOffset: answer.intent.dayOffset,
          forecastDays: answer.intent.forecastDays,
          sportsLeague: answer.intent.sportsLeague,
          sportsTeam: answer.intent.sportsTeam,
        }));
      }
      if (!isMuted && coeSpeakReplies && answer.speechText.trim()) await speakWithRequest(answer.speechText);
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn(answer.status === 'error' ? 'failed' : 'ok');
      return;
    }

    if (isCoeTurn && isCoeRecallRequest(cleanedTrimmed)) {
      setBeeState('thinking');
      setIntentLabel('coe_session:recap');
      let rows: CoeSessionTurn[] = [];
      if (coeSessionId) {
        try {
          rows = sanitizeCoeSessionTurns(await invoke<CoeSessionTurn[]>('coe_get_session_history', {
            sessionId: coeSessionId,
            limit: 24,
          }));
        } catch {
          rows = [];
        }
      }
      const response = buildCoeSessionRecallResponse(rows);
      setBeeState('speaking');
      setResponseText(response);
      markCoeFirstText();
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: cleanedTrimmed, responseText: response, responseSource: 'coe_session_recall',
        intent: 'coe_session:recap', intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      if (!isMuted && coeSpeakReplies) await speakWithRequest(response);
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    const voiceRepeatIntent = classifyCoeVoiceDocumentRepeatRequest(cleanedTrimmed);
    if (voiceRepeatIntent) {
      const lastTask = lastVoiceDocumentTaskRef.current;
      let response = 'Tell me what you want me to repeat, and I will say it slowly.';
      let speechText = response;
      let speechMode: CoeSpeechMode = 'slow';
      let intentLabel = 'voice:repeat';
      let targetLabel = 'repeat_last';

      if (lastTask) {
        if (voiceRepeatIntent === 'spell_last' && lastTask.targetText) {
          response = formatSpellingForSpeech(lastTask.targetText);
          speechText = formatSpellingForTts(lastTask.targetText);
          speechMode = 'spelling';
          intentLabel = 'voice:spelling';
          targetLabel = lastTask.targetText;
          lastVoiceDocumentTaskRef.current = {
            intent: 'spell_text',
            targetText: lastTask.targetText,
            responseText: response,
            speechText,
            speechMode,
          };
        } else {
          response = lastTask.responseText;
          speechText = lastTask.speechText;
          speechMode = lastTask.speechMode;
          intentLabel =
            lastTask.intent === 'spell_text' ? 'voice:spelling' :
            lastTask.intent === 'read_slowly' ? 'voice:slow_read' :
            'voice:dictation';
          targetLabel = lastTask.targetText || lastTask.intent;
        }
      }

      setBeeState('speaking');
      setResponseText(response);
      markCoeFirstText();
      setIntentLabel(intentLabel);
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'voice_document',
        tool: intentLabel === 'voice:spelling' ? 'voice.spell_text' : 'voice.read_slowly',
        source: 'voice_document',
        label: targetLabel,
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies) await speakWithRequest(speechText, { allowBargeIn: false, speechMode });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn(lastTask ? 'ok' : 'failed');
      return;
    }

    const voiceDocIntent = classifyCoeVoiceDocumentRequest(cleanedTrimmed);
    if (voiceDocIntent.intent === 'set_speech_mode') {
      setCoeSpeechMode(voiceDocIntent.speechMode);
      coeSpeechModeRef.current = voiceDocIntent.speechMode;
      const label = COE_SPEECH_MODE_LABELS[voiceDocIntent.speechMode];
      const response = `${label} speaking mode is on.`;
      setBeeState('speaking');
      setResponseText(response);
      markCoeFirstText();
      setIntentLabel('voice:speech_mode');
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'voice_document',
        tool: 'voice.speech_mode',
        source: 'voice_document',
        label: voiceDocIntent.speechMode,
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies) await speakWithRequest(response);
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }
    if (voiceDocIntent.intent === 'spell_text') {
      const target = voiceDocIntent.targetText;
      const response = target
        ? formatSpellingForSpeech(target)
        : 'Tell me the word or phrase you want spelled, and I will say it slowly letter by letter.';
      const speechText = target ? formatSpellingForTts(target) : response;
      if (target) {
        lastVoiceDocumentTaskRef.current = {
          intent: 'spell_text',
          targetText: target,
          responseText: response,
          speechText,
          speechMode: 'spelling',
        };
      }
      setBeeState('speaking');
      setResponseText(response);
      markCoeFirstText();
      setIntentLabel('voice:spelling');
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'voice_document',
        tool: 'voice.spell_text',
        source: 'voice_document',
        label: target || 'spell_text',
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies) await speakWithRequest(speechText, { allowBargeIn: false, speechMode: target ? 'spelling' : 'slow' });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }
    if (voiceDocIntent.intent === 'read_slowly' || voiceDocIntent.intent === 'dictate_text') {
      const target = voiceDocIntent.targetText;
      const shouldPersistSpeechMode = !target;
      if (shouldPersistSpeechMode) {
        setCoeSpeechMode(voiceDocIntent.speechMode);
        coeSpeechModeRef.current = voiceDocIntent.speechMode;
      }
      const response = target
        ? target
        : `${COE_SPEECH_MODE_LABELS[voiceDocIntent.speechMode]} mode is on. I will speak in shorter chunks so you can write or type along.`;
      if (target) {
        lastVoiceDocumentTaskRef.current = {
          intent: voiceDocIntent.intent,
          targetText: target,
          responseText: response,
          speechText: response,
          speechMode: voiceDocIntent.speechMode,
        };
      }
      setBeeState('speaking');
      setResponseText(response);
      markCoeFirstText();
      setIntentLabel(voiceDocIntent.intent === 'dictate_text' ? 'voice:dictation' : 'voice:slow_read');
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'voice_document',
        tool: voiceDocIntent.intent === 'dictate_text' ? 'voice.dictation' : 'voice.read_slowly',
        source: 'voice_document',
        label: target || voiceDocIntent.intent,
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies) await speakWithRequest(response, {
        allowBargeIn: false,
        speechMode: target ? voiceDocIntent.speechMode : undefined,
      });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    // ── Quick-nav shortcuts — "IDE", "chat", "colosseum", "go to music" etc. ──
    // Runs BEFORE the template engine so short inputs navigate instantly.
    const externalAppLaunch = isLikelyExternalAppLaunch(cleanedTrimmed);
    const webShortcut = externalAppLaunch ? null : resolveWebShortcut(cleanedTrimmed);
    if (webShortcut) {
      const response = `Opening ${webShortcut.label} in AI WebView.`;
      setResponseText(response);
      markCoeFirstText();
      setIntentLabel('web navigation');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: trimmed, responseText: response, responseSource: 'quick_nav',
        intent: 'web_navigation', intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.navigation',
        source: 'quick_nav',
        label: webShortcut.label,
        tab: 'webview',
      }));
      if (options.source === 'voice') {
        logDugBeeVoiceEvent({
          requestId,
          eventType: 'voice_action',
          eventSource: 'router',
          rawTranscript: trimmed,
          normalizedTranscript: cleanedTrimmed,
          accepted: true,
          decisionReason: 'web_shortcut',
          actionKind: 'navigation',
          actionTarget: 'webview',
          actionLabel: webShortcut.label,
          confidence: 1.0,
        });
      }
      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'webview' }));
      queueAiWebViewOpen({ url: webShortcut.url, label: webShortcut.label, source: 'dugbee' });
      setBeeState('happy');
      if (!isMuted && coeSpeakReplies) await speakWithRequest(response, { allowBargeIn: false });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    const quickRoute = externalAppLaunch ? null : resolveQuickNav(cleanedTrimmed);
    if (quickRoute) {
      const label = NAV_LABELS[quickRoute] ?? quickRoute;
      const tabId = ROUTE_TO_TAB[quickRoute] ?? quickRoute;
      setResponseText(`➡️ Taking you to ${label} now.`);
      markCoeFirstText();
      setIntentLabel('navigation');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: trimmed, responseText: `Taking you to ${label} now.`, responseSource: 'quick_nav',
        intent: 'navigation', intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', `Taking you to ${label} now.`);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.navigation',
        source: 'quick_nav',
        label,
        tab: tabId,
      }));
      if (options.source === 'voice') {
        logDugBeeVoiceEvent({
          requestId,
          eventType: 'voice_action',
          eventSource: 'router',
          rawTranscript: trimmed,
          normalizedTranscript: cleanedTrimmed,
          accepted: true,
          decisionReason: 'quick_nav',
          actionKind: 'navigation',
          actionTarget: tabId,
          actionLabel: label,
          confidence: 1.0,
        });
      }
      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: tabId }));
      setBeeState('happy');
      if (!isMuted && coeSpeakReplies) await speakWithRequest(`Taking you to ${label} now.`, { allowBargeIn: false });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    const uiNavTarget = externalAppLaunch ? null : resolveHumanUiNavigationTarget(cleanedTrimmed, coeTab);
    if (uiNavTarget) {
      const tabId = uiNavTarget.routeId;
      const targetLabel = uiNavTarget.kind === 'surface'
        ? uiNavTarget.tabLabel
        : `${uiNavTarget.label} in ${uiNavTarget.tabLabel}`;
      const response = uiNavTarget.kind === 'control' && uiNavTarget.isCurrentSurface
        ? `${uiNavTarget.label} is here on ${uiNavTarget.tabLabel}.`
        : `Taking you to ${targetLabel} now.`;
      setResponseText(`-> ${response}`);
      markCoeFirstText();
      setIntentLabel('ui navigation');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: trimmed, responseText: response, responseSource: 'quick_nav_ui_map',
        intent: 'navigation', intentConfidence: 0.92, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.navigation',
        source: 'quick_nav',
        label: targetLabel,
        tab: tabId,
      }));
      if (options.source === 'voice') {
        logDugBeeVoiceEvent({
          requestId,
          eventType: 'voice_action',
          eventSource: 'router',
          rawTranscript: trimmed,
          normalizedTranscript: cleanedTrimmed,
          accepted: true,
          decisionReason: 'ui_navigation_map',
          actionKind: 'navigation',
          actionTarget: tabId,
          actionLabel: targetLabel,
          confidence: 0.92,
        });
      }
      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: tabId }));
      if (uiNavTarget.pointTarget) {
        window.setTimeout(() => {
          const coeWin = window as Window & { setCoeAiCursor?: (pos: { x: number; y: number } | null, target?: string) => void };
          const coord = coeLocate(uiNavTarget.pointTarget);
          if (coord && coeWin.setCoeAiCursor) coeWin.setCoeAiCursor(coord, uiNavTarget.pointTarget);
        }, uiNavTarget.isCurrentSurface ? 80 : 350);
      }
      setBeeState('happy');
      if (!isMuted && coeSpeakReplies) await speakWithRequest(response, { allowBargeIn: false });
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    if (isLikelyMisheardWorkspaceNav(trimmed)) {
      const heard = normalizeQuickNav(trimmed);
      const response =
        `I heard "${heard}", but I don't know that tab. Try Chat, Build, AI Colosseum, AI WebView, Collaborate, Create, or Platform.`;
      setBeeState('alert');
      setResponseText(response);
      markCoeFirstText();
      setIntentLabel('navigation');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: trimmed, responseText: response, responseSource: 'quick_nav_unknown',
        intent: 'navigation_unknown', intentConfidence: 0.55, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.navigation',
        source: 'quick_nav_unknown',
        label: heard || 'unknown tab',
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies) await speakWithRequest(response);
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('failed');
      return;
    }

    // ── Simon Says — "say [text]" or "simon says [text]" ──────────────────────
    const simonMatch =
      trimmed.match(/^(?:dugbee\s+)?say\s+(.+)/i) ??
      trimmed.match(/^simon says?\s+(.+)/i);
    if (simonMatch) {
        const textToSay = simonMatch[1].trim();
        if (textToSay) {
        setBeeState('speaking');
        setResponseText(`🗣️ "${textToSay}"`);
        markCoeFirstText();
        setIntentLabel('echo');
        invoke('bee_log_turn', {
          sessionId: sessionId.current, requestId, turn: 'user',
          inputText: trimmed, responseText: '', responseSource: 'user',
          intent: null, intentConfidence: null, latencyMs: null,
        }).catch(() => {});
        invoke('bee_log_turn', {
          sessionId: sessionId.current, requestId, turn: 'bee',
          inputText: trimmed, responseText: textToSay, responseSource: 'echo',
          intent: 'echo', intentConfidence: 1.0, latencyMs: 0,
        }).catch(() => {});
        logCoeTurn('user', cleanedTrimmed);
        logCoeTurn('assistant', textToSay);
        if (!isMuted && coeSpeakReplies) await speakWithRequest(textToSay, { preserveText: true });
        else setBeeState(isMuted ? 'muted' : 'idle');
        finishCoeLatencyTurn('ok');
        return;
      }
    }

    // ── Routing phrase handling after typed/browser-ASR text exists ──────────
    // "OK Claude - question"  /  "Hey Chat GPT - question"  /
    // "Hi Open AI - question"  /  "OK Deep Seek - question"  etc.
    //
    // The model phrase (1–3 words) overrides the TALK TO: dropdown for this query.
    // A separator (dash, em-dash, comma) is REQUIRED between the model name and the
    // question so "Hey there, how are you?" is NOT accidentally intercepted.
    // Supported prefixes: ok, okay, hey, hi, hello
    // Supported model phrases: see WAKE_WORD_BRAIN_IDS above (includes spaced variants)
    const awareness = answerCoeAppAwarenessQuestion(cleanedTrimmed, coeTab);
    if (awareness) {
      setBeeState('speaking');
      setResponseText(awareness.response);
      markCoeFirstText();
      setIntentLabel(awareness.intent);
      if (awareness.pointTarget) {
        const coeWin = window as Window & { setCoeAiCursor?: (pos: { x: number; y: number } | null, target?: string) => void };
        const coord = coeLocate(awareness.pointTarget);
        if (coord && coeWin.setCoeAiCursor) coeWin.setCoeAiCursor(coord, awareness.pointTarget);
      }
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: trimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: trimmed, responseText: awareness.response, responseSource: 'coe_awareness',
        intent: awareness.intent, intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', awareness.response);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.surface_awareness',
        source: 'coe_awareness',
        label: awareness.intent,
        tab: coeTab,
      }));
      if (!isMuted && coeSpeakReplies) await speakWithRequest(awareness.response);
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');
      return;
    }

    const ideVoiceCommand = classifyCoeIdeVoiceCommand(cleanedTrimmed);
    if (ideVoiceCommand) {
      window.dispatchEvent(new CustomEvent(COE_IDE_VOICE_COMMAND_EVENT, { detail: ideVoiceCommand }));
      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'ide' }));
      const response =
        ideVoiceCommand.kind === 'run_tests'
          ? 'I prepared that in the IDE with command approval still governed.'
          : 'I prepared that in the IDE using the open project context.';
      await answerLocalDugBeeSkill(
        response,
        `ide_voice:${ideVoiceCommand.kind}`,
        'dugbee_ide_voice_command',
        'happy',
        response,
      );
      return;
    }

    const capabilityDecision = isCoeTurn ? options.capabilityDecision : undefined;
    if (capabilityDecision && (capabilityDecision.path !== 'answer_directly' || capabilityDecision.permissionBlocked)) {
      const notice = capabilityDecision.visibleStatus || capabilityDecision.safeUserMessage;
      const isUnavailable = capabilityDecision.path === 'explain_unavailable';
      setBeeState(isUnavailable ? 'alert' : 'happy');
      setResponseText(notice);
      markCoeFirstText();
      setIntentLabel(capabilityDecision.taskType ? `coe:${capabilityDecision.taskType}` : 'coe:capability');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: cleanedTrimmed, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: cleanedTrimmed, responseText: notice, responseSource: 'coe_capability_broker',
        intent: capabilityDecision.taskType ? `coe:${capabilityDecision.taskType}` : capabilityDecision.path,
        intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      logCoeTurn('user', cleanedTrimmed);
      logCoeTurn('assistant', notice);
      rememberIntent(buildSessionIntentSummary({
        topic: 'app',
        tool: 'app.surface_awareness',
        source: 'capability_broker',
        label: capabilityDecision.taskType ?? capabilityDecision.path,
        tab: coeTab,
      }));
      window.dispatchEvent(new CustomEvent('coe:capability-handoff', { detail: capabilityDecision }));
      if (capabilityDecision.path === 'delegate' && capabilityDecision.primarySurfaceId) {
        window.dispatchEvent(new CustomEvent('navigate:tab', { detail: capabilityDecision.primarySurfaceId }));
      }

      const selectedBrainNow = (() => {
        try { return localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local'; } catch { return 'dugbee_local'; }
      })();
      if (isUnavailable || selectedBrainNow === 'dugbee_local') {
        if (!isMuted && coeSpeakReplies) await speakWithRequest(notice);
        else setBeeState(isMuted ? 'muted' : 'idle');
        setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 2500);
        finishCoeLatencyTurn(isUnavailable ? 'failed' : 'ok');
        return;
      }
    }

    let activeText = cleanedTrimmed;
    const wakeMatch = cleanedTrimmed.match(
      /^(?:ok|okay|hey|hi|hello)\s+([\w]+(?:\s+[\w]+){0,2})\s*[-–—,]\s*(.+)/i
    );
    if (wakeMatch) {
      const modelKey  = wakeMatch[1].toLowerCase().trim();
      const question  = wakeMatch[2].trim();
      const brainId   = WAKE_WORD_BRAIN_IDS[modelKey];
      const brainArg  = brainId ? brainArgForWakeWordId(brainId) : null;
      if (brainId && brainArg) {
        // Only override the Rust brain if the current selection is different.
        // If the user already has e.g. "deepseek-v4-flash" selected and says
        // "OK DeepSeek - …", we keep their catalog model — just enable escalation.
        const wakeType = (brainArg as Record<string, string>).type ?? '';
        let needsBrainSwitch = true;
        try {
          await invoke('dugbee_brain_get_state');
          // If there's already a session active with the same provider, don't override
          const currentId = (() => { try { return localStorage.getItem('bee_talk_to_active') ?? ''; } catch { return ''; } })();
          // Same top-level provider type means no switch needed
          if (currentId && currentId !== 'dugbee_local') {
            // Map active ids to their brain type string
            const idToType: Record<string, string> = {
              deepseek_api: 'deep_seek', anthropic_api: 'anthropic',
              openai_api: 'open_a_i', google_api: 'google',
              groq_api: 'groq', mistral_api: 'mistral',
              xai_api: 'xai', openrouter_api: 'open_router',
              bitnet: 'bit_net',
            };
            const currentType = idToType[currentId] ?? (isOllamaTalkToId(currentId) ? 'ollama' : '');
            if (currentType && currentType === wakeType) needsBrainSwitch = false;
          }
        } catch { /* non-fatal — fall through to switch */ }

        if (needsBrainSwitch) {
          // catalog_model_* entries need an async DB resolve before we can set the brain
          let resolvedBrainArg: Record<string, unknown> | null = brainArg;
          if ((brainArg as Record<string, string>).type === '__catalog_resolve__') {
            try {
              const resolved = await invoke<Record<string, unknown> | null>(
                'dugbee_resolve_catalog_model', { brainId }
              );
              resolvedBrainArg = resolved ?? null;
            } catch { resolvedBrainArg = null; }
          }
          if (resolvedBrainArg) {
            try {
              await invoke('dugbee_brain_set_default', { brain: resolvedBrainArg });
            } catch (e) { console.warn('[BeeStrip] routing phrase brain set failed:', e); }
          }
          try { localStorage.setItem('bee_talk_to_active', brainId); } catch {}
          window.dispatchEvent(new CustomEvent('bee:brain-changed', { detail: { id: brainId } }));
          setActiveBrainId(brainId);
          window.dispatchEvent(new CustomEvent('bee:add-to-chat', {
            detail: { talkToId: brainId, group: 'api' },
          }));
        }
        // Always ensure auto-escalate is on with zero threshold for routing phrases
        try {
          await invoke('dugbee_brain_set_auto_escalate', { enabled: true, threshold: 0.0 });
        } catch (e) { console.warn('[BeeStrip] routing phrase escalate set failed:', e); }

        // For local brains: if the server isn't running, start it before asking
        const isLocal = brainId === 'bitnet' || isOllamaTalkToId(brainId);
        if (isLocal) {
          try {
            const alive = await invoke<boolean>('dugbee_ping_brain', { brainId });
            if (!alive) {
              setBeeState('thinking');
              setResponseText(`⏳ Starting ${modelKey} server — just a moment…`);
              markCoeFirstText();
              window.dispatchEvent(new CustomEvent(COE_LOCAL_MODEL_STARTING_EVENT, {
                detail: {
                  brainId,
                  brainLabel: modelKey,
                  startedAtMs: performanceNow(),
                },
              }));
              await invoke('dugbee_start_local_brain', { brainId });
              // Poll until up or 30 s timeout
              const deadline = Date.now() + 30_000;
              let up = false;
              while (Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 1500));
                const nowAlive = await invoke<boolean>('dugbee_ping_brain', { brainId });
                setBrainServerLive(nowAlive);
                if (nowAlive) { up = true; break; }
              }
              if (!up) {
                setResponseText(`⚠️ ${modelKey} server didn't start in time. Is the engine installed?`);
                setBeeState('alert');
                setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 4000);
                finishCoeLatencyTurn('failed');
                return;
              }
            } else {
              setBrainServerLive(true);
            }
          } catch { /* ping/start errors are non-fatal — let query fail naturally */ }
        }

        // Continue with just the question, not the full "OK Claude - question" string
        activeText = question;
      }
    }

    // ── Chat-voice mode ──────────────────────────────────────────────────────
    // When a real model is selected in TALK TO (not DugBee-only), voice input
    // goes straight to Chat as a prompt.  The agent responds in the Chat panel
    // like any typed message — DugBee is just the voice input layer.
    // Re-read localStorage here because routing phrase handling may have just updated it.
    const effectiveBrainId = (() => {
      try { return localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local'; } catch { return 'dugbee_local'; }
    })();
    // COE-active turns stay in the DugBee/COE brain lane below instead of the Chat bridge.
    const shouldRouteModelTurnToChat = effectiveBrainId !== 'dugbee_local' && !isCoeTurn;
    if (shouldRouteModelTurnToChat) {
      const userChatText = stripDugBeeAddress(activeText);
      const chatText = bargeInCorrectionText ?? userChatText;
      rememberIntent(inferSessionIntentFromText(userChatText, coeTab));
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: userChatText, responseText: '', responseSource: options.source === 'coe-command-bar' ? 'coe_command_bar' : 'dugbee_chat_bridge',
        intent: isCoeTurn ? 'coe_chat_bridge' : 'chat_bridge', intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      logCoeTurn('user', userChatText);
      logBeeEvent('model.handoff', 'dugbee_chat_bridge', JSON.stringify({ talkToId: effectiveBrainId }));
      window.dispatchEvent(new CustomEvent('bee:send-to-chat', {
        detail: {
          text: chatText,
          talkToId: effectiveBrainId,
          requestId,
          source: options.source ?? 'dugbee-input',
          // Chat/swarm cards are visual by default. DugBee reads a card only
          // when the user explicitly asks, e.g. "read response 1."
          speakReplies: false,
          beeSessionId: sessionId.current,
          coe: makeCoeMeta(),
        },
      }));
      setBeeState('happy');
      const friendlyName = (() => {
        if (effectiveBrainId === 'anthropic_api')  return 'Claude';
        if (effectiveBrainId === 'openai_api')     return 'ChatGPT';
        if (effectiveBrainId === 'google_api')     return 'Gemini';
        if (effectiveBrainId === 'deepseek_api')   return 'DeepSeek';
        if (effectiveBrainId === 'groq_api')       return 'Groq';
        if (effectiveBrainId === 'mistral_api')    return 'Mistral';
        if (effectiveBrainId === 'xai_api')        return 'Grok';
        if (effectiveBrainId === 'openrouter_api') return 'OpenRouter';
        if (effectiveBrainId === 'bitnet')         return 'BitNet';
        if (isOllamaTalkToId(effectiveBrainId)) return decodeOllamaTalkToId(effectiveBrainId) ?? effectiveBrainId;
        try { return localStorage.getItem('bee_talk_to_label') ?? 'Chat'; } catch { return 'Chat'; }
      })();
      setResponseText(`📤 Sent to ${friendlyName} in Chat`);
      markCoeFirstText();
      setTimeout(() => { setResponseText(''); setBeeState(isMuted ? 'muted' : 'idle'); }, 2500);
      return;
    }

    setBeeState('thinking');
    setResponseText('');
    setIntentLabel('');
    const startMs = Date.now();
    try {
      const brainRequestText = bargeInCorrectionText ?? activeText;
      logBeeEvent('skill.started', 'bee_get_response');
      const res = await invoke<BeeResponse>('bee_get_response', { userText: brainRequestText, requestId });
      if (!isCurrentBeeRequest()) return;
      const latencyMs = Date.now() - startMs;
      logBeeEvent('skill.completed', res.source, JSON.stringify({ intent: res.intent ?? null, source: res.source }));

      // COE-3-4: extract [POINT: selector] directives and strip from display/spoken text
      const { clean: cleanedResponse, selectors: pointSelectors } = extractPointDirectives(res.response);
      if (pointSelectors.length > 0) {
        const coeWin = window as Window & { setCoeAiCursor?: (pos: { x: number; y: number } | null, target?: string) => void };
        if (coeWin.setCoeAiCursor) {
          for (const sel of pointSelectors) {
            const coord = coeLocate(sel);
            if (coord) { coeWin.setCoeAiCursor(coord, sel); break; } // point at first found element
          }
        }
      }
      const rawDisplayResponse = pointSelectors.length > 0 ? cleanedResponse : res.response;
      const displayResponse = applyDugBeeSessionResponseRules(res, rawDisplayResponse);
      recordEnterpriseLastKnownGood(MORE_AI_LKG_DUGBEE_SKILL_KEY);
      if (isExternalDugBeeNetworkRequest(brainRequestText)) {
        recordEnterpriseLastKnownGood(MORE_AI_LKG_NETWORK_SKILL_KEY);
      }

      const attrMatch = displayResponse.match(/^(Claude|ChatGPT|the local model)\s+says?:\s*/i);
      setAgentAttribution(attrMatch ? attrMatch[1] : null);
      setResponseText(displayResponse);
      markCoeFirstText();
      setIntentLabel(res.intent ?? '');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'user',
        inputText: activeText, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, requestId, turn: 'bee',
        inputText: activeText, responseText: displayResponse, responseSource: res.source,
        intent: res.intent, intentConfidence: res.confidence, latencyMs,
      }).catch(() => {});
      logCoeTurn('user', stripDugBeeAddress(activeText));
      logCoeTurn('assistant', displayResponse);

      // ── Voice log — push to inline chat log if this came from a real brain ──
      // (template/fallback responses are DugBee answering from skills, not a model)
      if (res.source === 'brain' || res.source === 'brain:premium') {
        const curBrainLabel = (() => {
          const id = (localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local');
          if (!id || id === 'dugbee_local') return null;
          if (id === 'anthropic_api')  return { icon: '🎭', name: 'Claude' };
          if (id === 'openai_api')     return { icon: '🤖', name: 'ChatGPT' };
          if (id === 'google_api')     return { icon: '🔮', name: 'Gemini' };
          if (id === 'deepseek_api')   return { icon: '🌊', name: 'DeepSeek' };
          if (id === 'groq_api')       return { icon: '⚡', name: 'Groq' };
          if (id === 'mistral_api')    return { icon: '🌬️', name: 'Mistral' };
          if (id === 'xai_api')        return { icon: '✦', name: 'Grok' };
          if (id === 'openrouter_api') return { icon: '🔀', name: 'OpenRouter' };
          if (id === 'bitnet')         return { icon: '⚡', name: 'BitNet' };
          if (isOllamaTalkToId(id)) return { icon: '🦙', name: `Ollama · ${decodeOllamaTalkToId(id) ?? id}` };
          // Catalog model UUID — use stored display label
          const lbl = (() => { try { return localStorage.getItem('bee_talk_to_label') ?? ''; } catch { return ''; } })();
          return { icon: '🤖', name: lbl || id };
        })();
        if (curBrainLabel) {
          appendVoiceLogEntry({
            userText: stripDugBeeAddress(activeText),
            answer: displayResponse,
            brainName: curBrainLabel.name,
            brainIcon: curBrainLabel.icon,
            kind: 'exchange',
          });
        }

      }

      const isOfflineNotice = isLocalBrainOfflineNotice(displayResponse);
      let shouldSpeakDisplayResponse = !isMuted && coeSpeakReplies;
      if (isOfflineNotice) {
        const now = Date.now();
        shouldSpeakDisplayResponse = shouldSpeakDisplayResponse
          && options.source !== 'voice'
          && now - localBrainOfflineNoticeLastSeenAtRef.current > 60_000;
        localBrainOfflineNoticeLastSeenAtRef.current = now;
      }
      if (shouldSpeakDisplayResponse) await speakWithRequest(displayResponse);
      else setBeeState(isMuted ? 'muted' : 'idle');
      finishCoeLatencyTurn('ok');

      if (res.navigate_to) {
        const label = NAV_LABELS[res.navigate_to] ?? res.navigate_to;
        const tabId = ROUTE_TO_TAB[res.navigate_to] ?? res.navigate_to;
        const navDoneResponse = t('bee.nav.done', 'Done! You\'re now in {label}.').replace('{label}', label);
        if (options.source === 'voice') {
          logDugBeeVoiceEvent({
            requestId,
            eventType: 'voice_action',
            eventSource: 'router',
            rawTranscript: trimmed,
            normalizedTranscript: cleanedTrimmed,
            accepted: true,
            decisionReason: 'bee_response_navigate_to',
            actionKind: 'navigation',
            actionTarget: tabId,
            actionLabel: label,
            confidence: typeof res.confidence === 'number' ? res.confidence : null,
          });
        }
        window.dispatchEvent(new CustomEvent('navigate:tab', { detail: tabId }));
        setResponseText(navDoneResponse);
        markCoeFirstText();
        setBeeState('happy');
        if (!isMuted && coeSpeakReplies) await speakWithRequest(navDoneResponse, { allowBargeIn: false });
        else setBeeState(isMuted ? 'muted' : 'idle');
      }
    } catch (err) {
      if (!isCurrentBeeRequest()) return;
      ttsReadyRef.current = false;
      markTtsStartupStatus('fallback', LOCAL_TTS_UNAVAILABLE_ENGINE_LABEL);
      console.error('[BeeStrip] bee_get_response error:', err);
      logBeeEvent('skill.failed', 'bee_get_response');
      setResponseText(t('bee.error', 'I hit a snag — try again in a moment.'));
      setBeeState('alert');
      markCoeFirstText();
      const safeError = redactOnboardingSecrets(err instanceof Error ? err.message : String(err));
      setResponseText(
        t(
          'bee.error',
          'DugBee request failed: {error}. Local questions, math, timers, app navigation help, and local diagnostics still work. Check provider keys, network/AV policy, or try a local-only request.',
        ).replace('{error}', safeError || 'unknown error'),
      );
      finishCoeLatencyTurn('failed');
      setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 3000);
    }
  }, [appendVoiceLogEntry, applyDugBeeVisualAction, beeReminders, beeState, cancelDugBeeSpeechNow, clearPendingDugBeeReply, finishCoeLatencyTurn, hasActivePendingDugBeeReply, isMuted, logDugBeeVoiceEvent, markCoeFirstText, markTtsStartupStatus, pendingDugBeeReplyLabel, speak, syncPendingDugBeeReplyFromResponse]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { handleSubmit(inputValue); setInputValue(''); }
  };
  const handleSendClick = () => {
    handleSubmit(inputValue); setInputValue(''); inputRef.current?.focus();
  };

  useEffect(() => {
    const onCoeSubmit = (event: Event) => {
      const detail = (event as CustomEvent<CoeSubmitDetail>).detail;
      const text = detail?.text?.trim();
      if (!text) return;
      handleSubmit(text, { ...detail, source: 'coe-command-bar' });
    };
    window.addEventListener('coe:submit-text', onCoeSubmit);
    return () => window.removeEventListener('coe:submit-text', onCoeSubmit);
  }, [handleSubmit]);

  // executeNavigation removed — navigation fires immediately in handleSubmit

  // ── Voice diagnostics ────────────────────────────────────────────────────────

  /** Refresh the actual port from Rust (SERVER_PORT_ACTUAL) and store it. */
  const refreshBeePort = useCallback(async () => {
    try {
      const port = await invoke<number>('bee_tts_port');
      if (port > 0) {
        beePortRef.current = port;
        setBeePort(port);
      }
      return port;
    } catch { return 7874; }
  }, []);

  const fetchDiag = useCallback(async () => {
    setDiagLoading(true);
    // Always get the latest port before fetching — in case a fallback was used
    const port = await refreshBeePort();
    try {
      const headers = await beeTtsAuthHeaders();
      const serverRes = await fetch(`http://127.0.0.1:${port}/diagnostics`, {
        headers,
        signal: AbortSignal.timeout(3000),
      });
      if (serverRes.ok) {
        setDiagData(await serverRes.json());
      } else {
        setDiagData({ server: 'error', last_error: `HTTP ${serverRes.status}` });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setDiagData({ server: 'offline', last_error: msg || 'Connection refused — server not running', last_fallback_reason: 'bee_server.py not running — DugBee Local TTS unavailable' });
    } finally {
      setDiagLoading(false);
    }
  }, [refreshBeePort]);

  // ── Auto-refresh diagnostics while panel is open and server is offline ───────
  useEffect(() => {
    if (!showDiag) return;
    if (diagData?.server === 'online') return;
    // Poll every 3 s until the server comes online or the panel closes
    const timer = setInterval(async () => {
      await fetchDiag();
    }, 3000);
    return () => clearInterval(timer);
  }, [showDiag, diagData?.server, fetchDiag]);

  const toggleDiag = useCallback((anchorRect?: DOMRect) => {
    setShowDiag(prev => {
      if (!prev) {
        fetchDiag(); // refresh on open
        // Calculate viewport position for the fixed portal panel
        const rect = anchorRect ?? diagBtnRef.current?.getBoundingClientRect();
        if (rect) {
          const PANEL_W = 334;
          // Open BELOW the button, LEFT-aligned to button's right edge
          // so the panel grows downward and to the left
          const rawLeft = rect.right - PANEL_W;
          const clampedLeft = Math.max(8, Math.min(rawLeft, window.innerWidth - PANEL_W - 8));
          setDiagPos({
            top: rect.bottom + 6,
            left: clampedLeft,
          });
        } else {
          setDiagPos({
            top: 96,
            left: Math.max(8, window.innerWidth - 342),
          });
        }
      }
      return !prev;
    });
  }, [beePort, fetchDiag]);

  const startBeeServer = useCallback(async () => {
    setDiagAction('starting');
    setDiagError(null);
    try {
      await invoke('start_bee_tts_server');
      setDiagError(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn('[BeeStrip] start_bee_tts_server error:', msg);
      setDiagError(msg);
    }
    // Wait a moment then refresh diagnostics
    setTimeout(async () => { await fetchDiag(); setDiagAction(null); }, 2000);
  }, [fetchDiag]);

  const killBeeServer = useCallback(async () => {
    setDiagAction('killing');
    setDiagError(null);
    try {
      await invoke('stop_bee_tts_server');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn('[BeeStrip] stop_bee_tts_server error:', msg);
      setDiagError(msg);
    }
    setTimeout(async () => { await fetchDiag(); setDiagAction(null); }, 800);
  }, [fetchDiag]);

  const restartBeeServer = useCallback(async () => {
    setDiagAction('restarting');
    setDiagError(null);
    try {
      await invoke('stop_bee_tts_server');
    } catch { /* ok if not running */ }
    // stop_bee_tts_server already waits 500 ms internally; add a bit more buffer
    await new Promise(r => setTimeout(r, 600));
    try {
      await invoke('start_bee_tts_server');
      setDiagError(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn('[BeeStrip] restart start error:', msg);
      setDiagError(msg);
    }
    setTimeout(async () => { await fetchDiag(); setDiagAction(null); }, 2000);
  }, [fetchDiag]);

  const testBeeVoice = useCallback(async () => {
    setDiagAction('testing');
    setDiagVoiceTestResult(null);
    try {
      const headers = await beeTtsJsonHeaders();
      const port = beePortRef.current || beePort;
      const res = await fetch(`http://127.0.0.1:${port}/speak`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: "DugBee voice test. Neural voice confirmed." }),
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) {
        const buf = await res.arrayBuffer();
        if (!isUsableTtsAudioResponse(res, buf)) {
          throw new Error(`Bee TTS returned unusable audio (${describeTtsAudioResponse(res, buf)}).`);
        }
        const ctx = new AudioContext();
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.connect(ctx.destination);
        src.start(0);
        src.onended = () => {
          closeAudioContextQuietly(ctx);
        };
        setDiagVoiceTestResult({
          ok: true,
          message: `Decoded ${decoded.duration.toFixed(2)}s of ${res.headers.get(TTS_ENGINE_RESPONSE_HEADER) || 'Bee TTS'} audio and started playback.`,
        });
      } else {
        throw new Error(`Bee TTS /speak returned HTTP ${res.status}.`);
      }
    } catch (e) {
      console.warn('[BeeStrip] voice test failed:', e);
      setDiagVoiceTestResult({
        ok: false,
        message: `Audio decode/playback failed: ${e instanceof Error ? e.message : String(e)}. Check Bee TTS logs and repair Edge/Piper assets.`,
      });
    }
    setTimeout(async () => { await fetchDiag(); setDiagAction(null); }, 1500);
  }, [beePort, fetchDiag]);

  const runBeeTtsLiveGate = useCallback(async () => {
    setDiagAction('live gate');
    setDiagError(null);
    setDiagLiveGateResult(null);
    try {
      const report = await invoke<{
        ok: boolean;
        port: number;
        diagnostics_status?: number | null;
        diagnostics_server?: string | null;
        speak_status?: number | null;
        audio_bytes: number;
        engine_header?: string | null;
        script_source?: string | null;
        log_dir?: string | null;
        failure?: string | null;
      }>('bee_tts_live_diagnostics_gate');
      if (report.ok) {
        setDiagLiveGateResult({
          ok: true,
          message: `Live gate passed on port ${report.port}: ${report.audio_bytes} bytes from ${report.engine_header || 'Bee TTS'} (${report.script_source || 'unknown script source'}).`,
        });
      } else {
        setDiagLiveGateResult({
          ok: false,
          message: `Live gate failed on port ${report.port}: ${report.failure || 'unknown failure'}; diagnostics=${report.diagnostics_status ?? 'n/a'} server=${report.diagnostics_server || 'unknown'} speak=${report.speak_status ?? 'n/a'}.`,
        });
      }
    } catch (e) {
      setDiagLiveGateResult({
        ok: false,
        message: `Live gate command failed: ${e instanceof Error ? e.message : String(e)}.`,
      });
    }
    await fetchDiag();
    setDiagAction(null);
  }, [fetchDiag]);

  // ── Voice Library ────────────────────────────────────────────────────────────

  const loadVoiceLib = useCallback(async () => {
    setVoiceLibLoading(true);
    try {
      const headers = await beeTtsAuthHeaders();
      const port = beePortRef.current || beePort;
      const [piperRes, edgeRes] = await Promise.all([
        fetch(`http://127.0.0.1:${port}/voices`, {
          headers,
          signal: AbortSignal.timeout(4000),
        }),
        fetch(`http://127.0.0.1:${port}/voices/edge`, {
          headers,
          signal: AbortSignal.timeout(4000),
        }),
      ]);
      if (piperRes.ok) {
        const d = await piperRes.json();
        setPiperVoices(d.voices ?? []);
      }
      if (edgeRes.ok) {
        const d = await edgeRes.json();
        setEdgeVoices(d.voices ?? []);
      }
    } catch {
      // server offline — leave lists empty
    }
    setVoiceLibLoading(false);
  }, [beePort]);

  const startVoiceDownload = useCallback(async (voiceId: string) => {
    setVoiceAction(voiceId);
    try {
      const jsonHeaders = await beeTtsJsonHeaders();
      const authHeaders = await beeTtsAuthHeaders();
      const port = beePortRef.current || beePort;
      await fetch(`http://127.0.0.1:${port}/voices/download`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ voice_id: voiceId }),
        signal: AbortSignal.timeout(4000),
      });
      // Poll for progress every 2s
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      pollTimerRef.current = setInterval(async () => {
        try {
          const pollPort = beePortRef.current || port;
          const r = await fetch(`http://127.0.0.1:${pollPort}/voices/progress/${voiceId}`,
            { headers: authHeaders, signal: AbortSignal.timeout(3000) });
          if (r.ok) {
            const d = await r.json();
            setPiperVoices(prev => prev.map(v =>
              v.voice_id === voiceId
                ? { ...v, download_status: d.status, download_progress: d.progress,
                    downloaded: d.status === 'done', download_error: d.error ?? null }
                : v
            ));
            if (d.status === 'done' || d.status === 'error') {
              if (pollTimerRef.current) clearInterval(pollTimerRef.current);
              setVoiceAction(null);
              await loadVoiceLib();
            }
          }
        } catch { /* poll error — ignore */ }
      }, 2000);
    } catch (e) {
      console.warn('[BeeStrip] voice download failed:', e);
      setVoiceAction(null);
    }
  }, [beePort, loadVoiceLib]);

  const activatePiperVoice = useCallback(async (voiceId: string) => {
    setVoiceAction(voiceId);
    try {
      const headers = await beeTtsJsonHeaders();
      const port = beePortRef.current || beePort;
      const r = await fetch(`http://127.0.0.1:${port}/voices/activate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ voice_id: voiceId }),
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        await loadVoiceLib();
        await fetchDiag();
      }
    } catch (e) {
      console.warn('[BeeStrip] voice activate failed:', e);
    }
    setVoiceAction(null);
  }, [beePort, loadVoiceLib, fetchDiag]);

  const setEdgeVoice = useCallback(async (voiceId: string) => {
    setVoiceAction(voiceId);
    try {
      const headers = await beeTtsJsonHeaders();
      const port = beePortRef.current || beePort;
      const r = await fetch(`http://127.0.0.1:${port}/voices/set_edge_voice`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ voice: voiceId }),
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        await loadVoiceLib();
        await fetchDiag();
      }
    } catch (e) {
      console.warn('[BeeStrip] set edge voice failed:', e);
    }
    setVoiceAction(null);
  }, [beePort, loadVoiceLib, fetchDiag]);

  const toggleVoiceLib = useCallback(() => {
    setShowVoiceLib(prev => {
      const next = !prev;
      if (next) { loadVoiceLib(); }
      return next;
    });
  }, [loadVoiceLib]);

  // Cleanup poll timer on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (reminderRingIntervalRef.current) clearInterval(reminderRingIntervalRef.current);
    };
  }, []);

  // ── Mute ────────────────────────────────────────────────────────────────────
  const toggleMute = useCallback(() => {
    setIsMuted(prev => {
      const next = !prev;
      if (next) {
        writeDugBeeQuietState(true, 'bee-mute-button');
        setConversationMode(false);
        cancelDugBeeSpeechNow('muted');
      }
      else {
        writeDugBeeQuietState(false, 'bee-mute-button');
        setBeeState('idle');
      }
      return next;
    });
  }, [cancelDugBeeSpeechNow]);

  // ── Push-to-Talk helpers ────────────────────────────────────────────────────
  const stopListening = useCallback(() => {
    silenceStartRef.current = null; // clear silence grace window on explicit stop
    if (recognitionRef.current) {
      try { recognitionRef.current.abort(); } catch { /* ignore */ }
      recognitionRef.current = null;
    }
    isListeningRef.current = false;
    setIsListening(false);
    setBeeState(prev => prev === 'listening' ? 'idle' : prev);
  }, [stopDiscoSynth]);

  const resetBrowserSpeechRecognitionMic = useCallback(async (reason: string): Promise<boolean> => {
    const now = Date.now();
    if (voiceInputResetInFlightRef.current) return false;
    if (now - voiceInputLastResetAtRef.current < VOICE_ASR_MIC_RESET_COOLDOWN_MS) return false;

    voiceInputResetInFlightRef.current = true;
    voiceInputLastResetAtRef.current = now;
    stopListening();
    await wait(150);

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('navigator.mediaDevices.getUserMedia is unavailable');
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const audioTrack = stream.getAudioTracks()[0] ?? stream.getTracks()[0];
      const deviceLabel = audioTrack?.label?.trim() || '';
      if (deviceLabel) voiceInputDeviceLabelRef.current = deviceLabel;
      stream.getTracks().forEach(track => track.stop());

      if (navigator.mediaDevices.enumerateDevices) {
        try { await navigator.mediaDevices.enumerateDevices(); } catch { /* device refresh is best-effort */ }
      }

      zeroConfidenceSpeechMissesRef.current = { count: 0, lastAt: 0 };
      silenceStartRef.current = null;
      const resetMessage = deviceLabel
        ? `More AI reset the browser microphone stream for ${deviceLabel}. Try DugBee again.`
        : 'More AI reset the browser microphone stream. Try DugBee again.';
      setVoiceInputHealth(getBrowserSpeechRecognitionCtor() ? 'ready' : 'unavailable');
      setVoiceInputIssue(resetMessage);
      appendVoiceLogEntry({
        userText: 'Browser ASR mic stream reset',
        answer: `${resetMessage} Trigger: ${reason}.`,
        brainName: 'Voice input',
        brainIcon: 'MIC',
        kind: 'system',
      });
      window.setTimeout(() => {
        setVoiceInputIssue(current => current === resetMessage ? '' : current);
      }, 6500);

      if (conversationModeRef.current) {
        window.setTimeout(() => {
          if (
            conversationModeRef.current &&
            !isListeningRef.current &&
            !recognitionRef.current &&
            Date.now() >= voiceOutputGuardUntilRef.current
          ) {
            startPTTRef.current?.();
          }
        }, 300);
      }
      return true;
    } catch (error) {
      const message = `More AI tried to reset the browser microphone stream but Windows/WebView did not reopen it: ${String(error)}`;
      setVoiceInputHealth('degraded');
      setVoiceInputIssue(message);
      appendVoiceLogEntry({
        userText: 'Browser ASR mic stream reset failed',
        answer: message,
        brainName: 'Voice input',
        brainIcon: 'MIC',
        kind: 'system',
      });
      return false;
    } finally {
      voiceInputResetInFlightRef.current = false;
    }
  }, [appendVoiceLogEntry, stopListening]);

  const reportSpeechRecognitionMiss = useCallback((
    rawTranscript: string,
    normalizedTranscript: string,
    confidence: number | null,
  ) => {
    const now = Date.now();
    if (now - lastVoiceAsrMissNoticeAtRef.current < 2500) return;
    lastVoiceAsrMissNoticeAtRef.current = now;
    const heard = (rawTranscript || normalizedTranscript).trim();
    const zeroConfidence = isZeroConfidenceSpeechResult(confidence);
    const deviceLabel = voiceInputDeviceLabelRef.current.trim();
    let message = buildSpeechRecognitionMissMessage(rawTranscript, normalizedTranscript, confidence, deviceLabel);
    let pausedConversationMode = false;
    let scheduledMicReset = false;
    if (zeroConfidence) {
      const streak = zeroConfidenceSpeechMissesRef.current;
      const withinSameRun = now - streak.lastAt < VOICE_ASR_MIC_RESET_WINDOW_MS;
      zeroConfidenceSpeechMissesRef.current = {
        count: withinSameRun ? streak.count + 1 : 1,
        lastAt: now,
      };
      if (zeroConfidenceSpeechMissesRef.current.count >= VOICE_ASR_MIC_RESET_MISS_THRESHOLD) {
        scheduledMicReset = true;
        message += ' More AI is resetting the browser microphone stream now, the same way toggling the Windows mic can clear a stale input path.';
        window.setTimeout(() => {
          void resetBrowserSpeechRecognitionMic('repeated zero-confidence SpeechRecognition guesses');
        }, 250);
      }
      if (zeroConfidenceSpeechMissesRef.current.count >= 3 && conversationModeRef.current) {
        pausedConversationMode = true;
        setConversationMode(false);
        message += ' Conversation mode was paused because the recognizer keeps returning zero-confidence guesses.';
      }
    } else {
      zeroConfidenceSpeechMissesRef.current = { count: 0, lastAt: 0 };
    }
    setVoiceInputHealth('degraded');
    setVoiceInputIssue(message);
    setBeeState('alert');
    setIntentLabel('voice:not understood');
    setResponseText(message);
    appendVoiceLogEntry({
      userText: zeroConfidence
        ? (heard ? `Recognizer guessed at 0%: ${heard}` : 'Recognizer returned 0% confidence')
        : (heard ? `Heard: ${heard}` : 'Heard unclear speech'),
      answer: zeroConfidence
        ? `${message}${pausedConversationMode || scheduledMicReset ? '' : ' If this repeats, turn conversation mode off, check Windows Sound Settings input, then try one push-to-talk recording.'}`
        : `${message} Try saying "DugBee, what time is it" again with the microphone closer, or check the selected Windows input device.`,
      brainName: 'Voice input',
      brainIcon: 'MIC',
      kind: 'system',
    });
    window.setTimeout(() => {
      setVoiceInputHealth(getBrowserSpeechRecognitionCtor() ? 'ready' : 'unavailable');
      setVoiceInputIssue(current => current === message ? '' : current);
      setBeeState(prev => prev === 'alert' ? (isMuted ? 'muted' : 'idle') : prev);
    }, 6500);
  }, [appendVoiceLogEntry, isMuted, resetBrowserSpeechRecognitionMic]);

  const startPTT = useCallback((opts?: { manual?: boolean }) => {
    const manual = opts?.manual === true;
    if (!manual && Date.now() < voiceOutputGuardUntilRef.current) return;
    // Manual mic clicks toggle listening. Automatic conversation-mode restarts
    // are idempotent so they cannot accidentally turn the feature off.
    if (isListeningRef.current || recognitionRef.current) {
      if (manual) {
        if (conversationModeRef.current) setConversationMode(false);
        stopListening();
      }
      return;
    }

    const SR = getBrowserSpeechRecognitionCtor();
    if (!SR) {
      console.warn('[DugBee] SpeechRecognition not available in this browser');
      if (conversationModeRef.current) setConversationMode(false);
      setVoiceInputHealth('unavailable');
      setVoiceInputIssue(beeVoiceContract.asr.unavailableMessage);
      setBeeState('alert');
      setIntentLabel('voice input unavailable');
      setResponseText(beeVoiceContract.asr.unavailableMessage);
      setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 5000);
      return;
    }

    // Ensure any stale instance is dead before creating a new one
    stopListening();

    // ── Bluetooth microphone wake-up ──────────────────────────────────────────
    // Browser SpeechRecognition does NOT automatically switch a Bluetooth headset into its
    // microphone profile (HFP/AG Audio). We call getUserMedia first — this forces
    // the OS/Bluetooth stack to activate the mic pipeline before SpeechRecognition
    // tries to open it. Without this, AirPods (and other BT headsets) correctly
    // show as the default input in Windows but produce only silence.
    // We immediately stop the stream after it opens — we only need the side-effect.
    const doStartRecognition = () => {
      const rec = new SR();
    rec.lang = 'en-US';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 5;

    // Local flag: this session ended because of no-speech (should restart, not stop).
    let noSpeechRestart = false;
    let handledFinalResult = false;
    let latestInterimText = '';
    let endedWithBlockingError = false;
    let preserveVoiceInputIssue = false;

    rec.onstart = () => {
      voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'mic_started');
      isListeningRef.current = true;
      setVoiceInputHealth('listening');
      setVoiceInputIssue('');
      setIsListening(true);
      setBeeState('listening');
    };

    rec.onresult = (event: SpeechRecognitionEvent) => {
      silenceStartRef.current = null;       // user spoke — reset silence tracking
      unansweredAgentTurnsRef.current = 0;  // user responded — reset session counter
      const finalParts: string[] = [];
      const finalAlternatives: SpeechRecognitionAuditAlternative[] = [];
      let finalConfidence: number | null = null;
      let interimText = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const {
          text: bestText,
          alternatives,
          confidence,
        } = getBestSpeechRecognitionText(result);
        if (!bestText) continue;
        if (result.isFinal) {
          finalParts.push(bestText);
          finalAlternatives.push(...alternatives);
          if (finalConfidence === null) finalConfidence = confidence;
        } else {
          interimText = bestText;
        }
      }
      if (interimText) {
        latestInterimText = interimText;
        setInputValue(interimText);
        setIntentLabel('voice:hearing');
      }
      const text = normalizeDugBeeVoiceTranscript(finalParts.join(' ') || '');
      if (!text || handledFinalResult) return;
      handledFinalResult = true;
      latestInterimText = '';
      setInputValue('');
      const rawTranscript = finalAlternatives.filter(item => item.chosen).map(item => item.transcript).join(' ') || text;
      logDugBeeVoiceEvent({
        eventType: 'speech_final',
        rawTranscript,
        normalizedTranscript: text,
        alternatives: finalAlternatives,
        confidence: finalConfidence,
      });
      const guardActive = Date.now() < voiceOutputGuardUntilRef.current
        || beeStateRef.current === 'speaking'
        || voiceConversationStateRef.current === 'speaking';
      if (text && (guardActive || isLikelyDugBeeEcho(text, currentSpokenTextRef.current))) {
        // Ignore DugBee's own speaker audio. Conversation mode remains enabled
        // and will reopen after the output guard expires.
        logDugBeeVoiceEvent({
          eventType: 'speech_ignored',
          rawTranscript,
          normalizedTranscript: text,
          alternatives: finalAlternatives,
          accepted: false,
          decisionReason: guardActive ? 'dugbee_output_guard' : 'dugbee_echo',
          confidence: finalConfidence,
        });
        if (conversationModeRef.current) {
          silenceStartRef.current = Date.now();
          noSpeechRestart = true;
        }
        stopListening();
        return;
      }
      const acceptsPendingContinuation = hasActivePendingDugBeeReply() && isDugBeeContinuationReply(text);
      if (!manual && conversationModeRef.current && !acceptsPendingContinuation && !shouldAcceptAutomaticVoiceTranscript(text)) {
        setIntentLabel('voice:ambient ignored');
        logDugBeeVoiceEvent({
          eventType: 'speech_ignored',
          rawTranscript,
          normalizedTranscript: text,
          alternatives: finalAlternatives,
          accepted: false,
          decisionReason: 'ambient_not_directed',
          confidence: finalConfidence,
        });
        preserveVoiceInputIssue = true;
        reportSpeechRecognitionMiss(rawTranscript, text, finalConfidence);
        silenceStartRef.current = Date.now();
        noSpeechRestart = true;
        try { rec.stop(); } catch { stopListening(); }
        return;
      }
      if (manual && !isLikelyUsefulManualVoiceTranscript(text)) {
        setIntentLabel('voice:not understood');
        logDugBeeVoiceEvent({
          eventType: 'speech_ignored',
          rawTranscript,
          normalizedTranscript: text,
          alternatives: finalAlternatives,
          accepted: false,
          decisionReason: 'manual_unclear_asr',
          confidence: finalConfidence,
        });
        preserveVoiceInputIssue = true;
        reportSpeechRecognitionMiss(rawTranscript, text, finalConfidence);
        try { rec.stop(); } catch { stopListening(); }
        return;
      }
      if (text) {
        zeroConfidenceSpeechMissesRef.current = { count: 0, lastAt: 0 };
        voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'speech_final');
        logDugBeeVoiceEvent({
          eventType: 'speech_accepted',
          rawTranscript,
          normalizedTranscript: text,
          alternatives: finalAlternatives,
          accepted: true,
          decisionReason: acceptsPendingContinuation ? 'pending_reply' : 'voice_command',
          confidence: finalConfidence,
        });
        handleSubmit(text, { source: 'voice' });
        // If conversation mode is on, schedule mic reopen AFTER DugBee finishes speaking.
        // The actual reopen fires in the beeState speaking→idle useEffect below.
        if (conversationModeRef.current) convPendingRef.current = true;
      }
      stopListening();
    };

    rec.onerror = (event: SpeechRecognitionErrorEvent) => {
      if (event.error === 'no-speech') {
        if (conversationModeRef.current) {
          silenceStartRef.current = Date.now();
          noSpeechRestart = true;
          return;
        }

        // Track cumulative silence. Plain push-to-talk gets a short grace
        // window; conversation mode above stays armed until the user turns it off.
        const now = Date.now();
        if (silenceStartRef.current === null) silenceStartRef.current = now;
        const silenceMs = now - silenceStartRef.current;

        if (silenceMs < silenceThresholdRef.current) {
          noSpeechRestart = true; // onend will trigger a fresh startPTT call
          return;                 // don't call stopListening()
        }

        // >= threshold ms of silence: let this one-shot push-to-talk session end.
        silenceStartRef.current = null;
        noSpeechRestart = false;
        const bluetoothWarning = (window as typeof window & { __bee_bluetooth_mic_warning?: boolean })
          .__bee_bluetooth_mic_warning;
        const message = bluetoothWarning
          ? t(
              'bee.voiceInput.bluetoothMic',
              'Bluetooth headset detected but microphone not found. On Windows, right-click the speaker icon → Sound Settings → Input → select your headset\'s "Hands-Free" or "AG Audio" device.',
            )
          : t('bee.voiceInput.noSpeech', 'I did not hear anything. Check the selected microphone or try again.');
        preserveVoiceInputIssue = true;
        setVoiceInputHealth('ready');
        setVoiceInputIssue(message);
        setBeeState('alert');
        setIntentLabel('voice:no speech');
        setResponseText(message);
        setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 5000);
      } else if (event.error === 'aborted') {
        silenceStartRef.current = null;
        noSpeechRestart = false;
        if (!preserveVoiceInputIssue) {
          setVoiceInputHealth(getBrowserSpeechRecognitionCtor() ? 'ready' : 'unavailable');
          setVoiceInputIssue('');
        }
      } else {
        console.warn('[DugBee PTT] error:', event.error);
        endedWithBlockingError = true;
        preserveVoiceInputIssue = true;
        voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'error');
        const permissionBlocked = isSpeechRecognitionPermissionError(event.error);
        const message = permissionBlocked
          ? t(
              'bee.voiceInput.permissionDenied',
              'Microphone or browser speech recognition permission was denied. Allow microphone access for More AI, then try push-to-talk again.',
            )
          : `${beeVoiceContract.asr.degradedMessage} (${event.error})`;
        if (permissionBlocked && conversationModeRef.current) setConversationMode(false);
        setVoiceInputHealth(permissionBlocked ? 'denied' : 'degraded');
        setVoiceInputIssue(message);
        setBeeState('alert');
        setIntentLabel('voice input degraded');
        setResponseText(message);
        setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 5000);
      }
      stopListening();
    };

    rec.onend = () => {
      recognitionRef.current = null;
      isListeningRef.current = false;
      setIsListening(false);
      if (!endedWithBlockingError && !preserveVoiceInputIssue) {
        setVoiceInputHealth(getBrowserSpeechRecognitionCtor() ? 'ready' : 'unavailable');
      }
      setBeeState(prev => prev === 'listening' ? 'idle' : prev);
      const acceptedAutomaticFallback = Boolean(
        latestInterimText
          && noSpeechRestart
          && !manual
          && conversationModeRef.current
          && (
            shouldAcceptAutomaticVoiceTranscript(latestInterimText) ||
            (hasActivePendingDugBeeReply() && isDugBeeContinuationReply(latestInterimText))
          ),
      );
      if (!handledFinalResult && latestInterimText && (!noSpeechRestart || acceptedAutomaticFallback)) {
        const fallbackRawText = latestInterimText;
        const fallbackText = normalizeDugBeeVoiceTranscript(latestInterimText);
        latestInterimText = '';
        setInputValue('');
        if (fallbackText && !isLikelyDugBeeEcho(fallbackText, currentSpokenTextRef.current)) {
          const acceptsPendingFallback = hasActivePendingDugBeeReply() && isDugBeeContinuationReply(fallbackText);
          if (!manual && conversationModeRef.current && !acceptsPendingFallback && !shouldAcceptAutomaticVoiceTranscript(fallbackText)) {
            setIntentLabel('voice:ambient ignored');
            logDugBeeVoiceEvent({
              eventType: 'speech_ignored',
              rawTranscript: fallbackRawText,
              normalizedTranscript: fallbackText,
              accepted: false,
              decisionReason: 'ambient_not_directed_interim_fallback',
              confidence: null,
            });
            preserveVoiceInputIssue = true;
            reportSpeechRecognitionMiss(fallbackRawText, fallbackText, null);
            silenceStartRef.current = Date.now();
            noSpeechRestart = true;
            return;
          }
          handledFinalResult = true;
          noSpeechRestart = false;
          silenceStartRef.current = null;
          voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'speech_final');
          logDugBeeVoiceEvent({
            eventType: 'speech_accepted',
            rawTranscript: fallbackRawText,
            normalizedTranscript: fallbackText,
            accepted: true,
            decisionReason: acceptsPendingFallback ? 'pending_reply_interim_fallback' : 'voice_command_interim_fallback',
            confidence: null,
          });
          handleSubmit(fallbackText, { source: 'voice' });
          if (conversationModeRef.current) convPendingRef.current = true;
        }
      }
      // Restart immediately if we got a no-speech (user is thinking — keep mic hot)
      if (noSpeechRestart && silenceStartRef.current !== null) {
        noSpeechRestart = false;
        setTimeout(() => {
          // Only restart if the user has not disabled listening and no session is active.
          if (
            conversationModeRef.current &&
            silenceStartRef.current !== null &&
            !isListeningRef.current &&
            !recognitionRef.current
          ) {
            startPTTRef.current?.();
          }
        }, 150);
      }
    };

      recognitionRef.current = rec;
      try { rec.start(); } catch (e) {
        console.warn('[DugBee PTT] start failed:', e);
        if (conversationModeRef.current) setConversationMode(false);
        const message = t(
          'bee.voiceInput.startFailed',
          'Browser speech recognition could not start. Check microphone permission and try push-to-talk again.',
        );
        setVoiceInputHealth('degraded');
        setVoiceInputIssue(message);
        setBeeState('alert');
        setIntentLabel('voice input degraded');
        setResponseText(message);
        setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 5000);
        stopListening();
      }
    }; // end doStartRecognition

    // Wake up Bluetooth microphone before starting recognition.
    // getUserMedia forces the OS/Bluetooth stack to switch to HFP mic mode.
    // The stream is immediately released — only the activation side-effect matters.
    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true })
        .then(stream => {
          const audioTrack = stream.getAudioTracks()[0] ?? stream.getTracks()[0];
          if (audioTrack?.label) voiceInputDeviceLabelRef.current = audioTrack.label;
          // Stop all tracks immediately — we only needed the device activation
          stream.getTracks().forEach(t => t.stop());
          doStartRecognition();
        })
        .catch(() => {
          // getUserMedia failed (permission denied or no device) — start anyway
          // so the user sees the SpeechRecognition error with actionable guidance
          doStartRecognition();
        });
    } else {
      doStartRecognition();
    }
  }, [isMuted, stopListening, handleSubmit, hasActivePendingDugBeeReply, logDugBeeVoiceEvent, reportSpeechRecognitionMiss, t]);

  // Keep ref current so the conv-mode auto-reopen can always call latest startPTT
  startPTTRef.current = startPTT;

  // Conversation mode stays armed until the user turns it off. Browser ASR can
  // end individual recognition sessions after silence, so More AI restarts the
  // session while the feature remains enabled.
  useEffect(() => {
    if (!conversationMode || isMuted || isListeningRef.current || recognitionRef.current) return;
    if (beeState === 'speaking' || beeState === 'thinking' || beeState === 'muted') return;
    const outputGuardDelayMs = voiceOutputGuardUntilRef.current - Date.now();
    if (outputGuardDelayMs > 0) {
      const t = window.setTimeout(() => {
        if (
          conversationModeRef.current &&
          !isListeningRef.current &&
          !recognitionRef.current &&
          beeStateRef.current !== 'speaking' &&
          beeStateRef.current !== 'thinking' &&
          beeStateRef.current !== 'muted' &&
          Date.now() >= voiceOutputGuardUntilRef.current
        ) {
          startPTTRef.current?.();
        }
      }, outputGuardDelayMs + 120);
      return () => window.clearTimeout(t);
    }
    const t = window.setTimeout(() => {
      if (
        conversationModeRef.current &&
        !isListeningRef.current &&
        !recognitionRef.current &&
        beeStateRef.current !== 'speaking' &&
        beeStateRef.current !== 'thinking' &&
        beeStateRef.current !== 'muted' &&
        Date.now() >= voiceOutputGuardUntilRef.current
      ) {
        startPTTRef.current?.();
      }
    }, 250);
    return () => window.clearTimeout(t);
  }, [conversationMode, isListening, isMuted, beeState, beeMotion]);

  // ── Conversation mode: auto-reopen mic after TTS finishes speaking ──────────
  // Fires only when beeState transitions FROM 'speaking' → 'idle' with a pending
  // PTT result. Always sequential: TTS ends completely before mic opens.
  useEffect(() => {
    if (beeState === 'idle' && prevBeeStateRef.current === 'speaking' && convPendingRef.current) {
      convPendingRef.current = false;
      const delayMs = Math.max(500, voiceOutputGuardUntilRef.current - Date.now() + 120);
      const t = setTimeout(() => {
        if (conversationModeRef.current) startPTTRef.current?.();
      }, delayMs);
      return () => clearTimeout(t);
    }
    prevBeeStateRef.current = beeState;
  }, [beeState]);

  // ── STOP ALL — interrupt TTS + listening + conversation mode ──────────────
  const stopAll = useCallback(() => {
    convPendingRef.current = false;          // cancel any pending conv-mode reopen
    bargeInAwaitingCorrectionRef.current = null;
    unansweredAgentTurnsRef.current = 0;     // reset conversation session state
    stopListening();                         // also clears silenceStartRef
    stopVoiceBargeInMonitor();
    ttsSpeakSeqRef.current += 1;
    if (ttsFetchAbortRef.current) {
      try { ttsFetchAbortRef.current.abort(); } catch { /* ignore */ }
      ttsFetchAbortRef.current = null;
    }
    if (ttsStopRef.current) { ttsStopRef.current(); ttsStopRef.current = null; }
    stopDiscoSynth();
    window.speechSynthesis?.cancel();
    setBeeState('idle');
    voiceConversationStateRef.current = nextVoiceBargeInState(voiceConversationStateRef.current, 'stop_all');
    finishCoeLatencyTurn('cancelled');
    invoke('vc_stop_all').catch(() => {});
  }, [finishCoeLatencyTurn, stopDiscoSynth, stopListening, stopVoiceBargeInMonitor]);

  useEffect(() => {
    const onCoePanicStop = () => stopAll();
    window.addEventListener(COE_PANIC_STOP_EVENT, onCoePanicStop);
    return () => window.removeEventListener(COE_PANIC_STOP_EVENT, onCoePanicStop);
  }, [stopAll]);

  useEffect(() => {
    const onQuietChanged = (event: Event) => {
      const quiet = Boolean((event as CustomEvent<{ quiet?: boolean }>).detail?.quiet);
      setIsMuted(quiet);
      if (quiet) {
        setConversationMode(false);
        cancelDugBeeSpeechNow('muted');
      } else {
        setBeeState(prev => prev === 'muted' ? 'idle' : prev);
      }
    };
    const onCancelSpeech = () => {
      cancelDugBeeSpeechNow(readDugBeeQuietState() ? 'muted' : 'idle');
    };
    window.addEventListener(DUGBEE_QUIET_CHANGED_EVENT, onQuietChanged);
    window.addEventListener(DUGBEE_CANCEL_SPEECH_EVENT, onCancelSpeech);
    return () => {
      window.removeEventListener(DUGBEE_QUIET_CHANGED_EVENT, onQuietChanged);
      window.removeEventListener(DUGBEE_CANCEL_SPEECH_EVENT, onCancelSpeech);
    };
  }, [cancelDugBeeSpeechNow]);

  // ── History ─────────────────────────────────────────────────────────────────
  const toggleHistory = useCallback(async () => {
    if (!showHistory) {
      try {
        const rows = await invoke<HistoryRow[]>('bee_get_history', {
          sessionId: sessionId.current, limit: 40,
        });
        setHistory(rows);
      } catch {}
    }
    setShowHistory(v => !v);
  }, [showHistory]);

  useEffect(() => {
    const onOpenHistory = () => {
      if (!showHistory) void toggleHistory();
    };
    window.addEventListener('coe:open-history', onOpenHistory);
    return () => window.removeEventListener('coe:open-history', onOpenHistory);
  }, [showHistory, toggleHistory]);

  const onBeeAvatarMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!beeRoamingRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = floaterRef.current?.getBoundingClientRect();
    const offsetX = e.clientX - (rect?.left ?? posRef.current.x);
    const offsetY = e.clientY - (rect?.top ?? posRef.current.y);
    roamDragRef.current = { active: true, moved: false, offsetX, offsetY };
    roamManualHoldUntilRef.current = Date.now() + 60_000;
    document.body.style.cursor = 'grabbing';

    const onMove = (ev: MouseEvent) => {
      if (!roamDragRef.current.active) return;
      roamDragRef.current.moved = true;
      const currentBeeSize = beeSizeRef.current;
      const maxRoamX = Math.max(0, window.innerWidth - currentBeeSize - 12);
      const maxRoamY = Math.max(0, window.innerHeight - currentBeeSize - 12);
      const nextX = Math.max(8, Math.min(maxRoamX, ev.clientX - roamDragRef.current.offsetX));
      const nextY = Math.max(8, Math.min(maxRoamY, ev.clientY - roamDragRef.current.offsetY));
      posRef.current = { x: nextX, y: nextY };
      roamTargetRef.current = { x: nextX, y: nextY };
      roamVelRef.current = { x: 0, y: 0 };
      if (floaterRef.current) {
        floaterRef.current.style.transform = `translate(${nextX}px, ${nextY}px)`;
      }
    };

    const onUp = () => {
      roamDragRef.current.active = false;
      document.body.style.cursor = '';
      roamManualHoldUntilRef.current = Date.now() + 1200;
      const currentBeeSize = beeSizeRef.current;
      const maxRoamX = Math.max(0, window.innerWidth - currentBeeSize - 12);
      const maxRoamY = Math.max(0, window.innerHeight - currentBeeSize - 12);
      roamTargetRef.current = {
        x: 24 + Math.random() * Math.max(24, maxRoamX - 32),
        y: 40 + Math.random() * Math.max(40, maxRoamY - 64),
      };
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, []);

  // ── Derived brain label — shown in indicator row + push-to-talk title ───────
  // `trigger` is the exact routing phrase shown inline so the user always
  // knows how to route by typed input or push-to-talk: "OK BitNet -", "OK Claude -", etc.
  const brainLabel = (() => {
    const id = activeBrainId;
    if (!id || id === 'dugbee_local') return null;  // null = DugBee-only mode
    if (id === 'bitnet')         return { icon: '⚡',  name: 'BitNet (local)', trigger: 'OK BitNet -',    isLocal: true };
    if (id === 'anthropic_api')  return { icon: '🎭', name: 'Claude',         trigger: 'OK Claude -',    isLocal: false };
    if (id === 'openai_api')     return { icon: '🤖', name: 'ChatGPT',        trigger: 'OK ChatGPT -',   isLocal: false };
    if (id === 'google_api')     return { icon: '🔮', name: 'Gemini',         trigger: 'OK Gemini -',    isLocal: false };
    if (id === 'deepseek_api')   return { icon: '🌊', name: 'DeepSeek',       trigger: 'OK DeepSeek -',  isLocal: false };
    if (id === 'groq_api')       return { icon: '⚡',  name: 'Groq',           trigger: 'OK Groq -',      isLocal: false };
    if (id === 'mistral_api')    return { icon: '🌬️', name: 'Mistral',        trigger: 'OK Mistral -',   isLocal: false };
    if (id === 'xai_api')        return { icon: '✦',  name: 'Grok',           trigger: 'OK Grok -',      isLocal: false };
    if (id === 'openrouter_api') return { icon: '🔀', name: 'OpenRouter',     trigger: 'OK OpenRouter -',isLocal: false };
    if (isOllamaTalkToId(id)) {
      const model = decodeOllamaTalkToId(id) ?? id;
      return { icon: '🦙', name: `Ollama · ${model}`, trigger: 'OK Ollama -', isLocal: true };
    }
    // CLI bridge apps
    if (id === 'claude_cli')   return { icon: '🖥️', name: 'Claude CLI',  trigger: 'OK Claude -',    isLocal: false };
    if (id === 'chatgpt_cli')  return { icon: '🖥️', name: 'ChatGPT CLI', trigger: 'OK ChatGPT -',   isLocal: false };
    // Catalog API model (UUID) — show stored display name if available
    const storedLabel = (() => { try { return localStorage.getItem('bee_talk_to_label') ?? ''; } catch { return ''; } })();
    return { icon: '🤖', name: storedLabel || 'API Model', trigger: '', isLocal: false };
  })();

  // ── Derived ─────────────────────────────────────────────────────────────────
  const effectiveState: BeeState = isMuted ? 'muted' : beeState;
  const displayText =
    effectiveState === 'thinking' ? '' :
    responseText                  ? responseText :
    effectiveState === 'muted'    ? t('bee.placeholder.muted', 'Quiet mode is on - I will stay quiet until you need me.') :
    t('bee.placeholder', 'Ask Bee anything…');
  const responseClass = [
    'bee-response-text',
    !responseText && effectiveState !== 'muted' && effectiveState !== 'thinking' ? 'bee-response--idle' : '',
    effectiveState === 'alert' ? 'bee-response--alert' : '',
  ].filter(Boolean).join(' ');
  const activeBeeReminders = beeReminders
    .filter(reminder => reminder.status === 'active' || reminder.status === 'ringing')
    .sort((a, b) => {
      if (a.status === 'ringing' && b.status !== 'ringing') return -1;
      if (b.status === 'ringing' && a.status !== 'ringing') return 1;
      return a.fireAt - b.fireAt;
    });
  const visibleBeeReminders = activeBeeReminders.slice(0, 3);
  const hiddenBeeReminderCount = Math.max(0, activeBeeReminders.length - visibleBeeReminders.length);
  const ttsStatusLabel =
    ttsStartupStatus === 'ready' ? 'Voice: ready' :
    ttsStartupStatus === 'fallback' ? 'Voice: fallback' :
    'Voice: warming';
  const ttsStatusColor =
    ttsStartupStatus === 'ready' ? '#86efac' :
    ttsStartupStatus === 'fallback' ? '#fca5a5' :
    '#facc15';
  const voiceInputStatusLabel =
    voiceInputHealth === 'listening' ? t('bee.voiceInput.listening', 'Hearing') :
    voiceInputHealth === 'unavailable' ? t('bee.voiceInput.unavailable', 'Voice unavailable') :
    voiceInputHealth === 'denied' ? t('bee.voiceInput.denied', 'Mic denied') :
    voiceInputHealth === 'degraded' ? t('bee.voiceInput.degraded', 'Voice issue') :
    voiceInputHealth === 'unknown' ? t('bee.voiceInput.checking', 'Checking mic') :
    '';
  const voiceInputDiagTone =
    voiceInputHealth === 'ready' || voiceInputHealth === 'listening' ? 'ok' :
    voiceInputHealth === 'unknown' || voiceInputHealth === 'degraded' ? 'warn' :
    'err';
  const voiceInputStatusVisible =
    isListening ||
    voiceInputHealth === 'unavailable' ||
    voiceInputHealth === 'denied' ||
    voiceInputHealth === 'degraded';
  const voiceInputStatusTitle = voiceInputIssue || beeVoiceContract.asr.shortHint;
  const pttTitle = isListening
    ? t('bee.voiceInput.cancel', 'Listening... click to cancel')
    : voiceInputIssue
      ? voiceInputIssue
      : brainLabel
        ? `${beeVoiceContract.asr.statusLabel}: speak to ${brainLabel.name} via DugBee`
        : `${beeVoiceContract.asr.statusLabel}: speak to DugBee (built-in skills)`;
  const stripClass = [
    'bee-strip',
    beeMotion === 'dance' ? 'bee-strip--disco' : '',
    beeRoaming ? 'bee-strip--roaming' : '',
  ].filter(Boolean).join(' ');
  const floaterClass = [
    'bee-floater',
    beeRoaming ? 'bee-floater--roaming' : '',
  ].filter(Boolean).join(' ');
  const avatarClass = [
    'bee-avatar-wrap',
    `bee-state--${effectiveState}`,
    `bee-glow--${beeGlow}`,
    beeMotion !== 'normal' ? `bee-motion--${beeMotion}` : '',
    beeVanished ? 'bee-vanished' : '',
  ].filter(Boolean).join(' ');
  const weatherAlertNoticeLevel = weatherAlertNotice
    ? weatherAlertLevel(weatherAlertNotice.alert)
    : 'minor';
  const beeFloaterTransform = `translate(${posRef.current.x}px, ${posRef.current.y}px)`;
  const beeFloaterStyle = {
    transform: beeFloaterTransform,
    zIndex: beeRoaming ? BEE_TOP_LAYER_Z_INDEX : undefined,
    width: beeSizePx,
    height: beeSizePx,
    '--bee-size': beeSizePx,
  } as CSSProperties;
  const beeFloaterNode = (
    <div
      ref={floaterRef}
      className={floaterClass}
      data-testid="dugbee-floater"
      data-roaming={beeRoaming ? 'true' : 'false'}
      style={beeFloaterStyle}
      aria-hidden="true"
    >
      <div
        className={avatarClass}
        onMouseDown={onBeeAvatarMouseDown}
        onClick={(e) => {
          if (beeRoamingRef.current) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          inputRef.current?.focus();
        }}
        title={beeRoaming ? 'Drag DugBee to place him. Say "go home" or "get back in the box" to return.' : t('bee.focus', 'Click to focus the Bee input')}
      >
        <img src={theBeeImg} alt="Bee Bot" className="bee-avatar-img" draggable={false} />
        <div className="bee-think-ring" aria-hidden="true" />
        <div className="bee-alert-dot"  aria-hidden="true" />
        <div className="bee-mute-badge" aria-hidden="true">🔕</div>
      </div>
    </div>
  );

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <>
      <div
        className={stripClass}
        data-testid="dugbee-strip"
        ref={stripRef}
        style={{ height: stripHeight, '--bee-size': beeSizePx } as CSSProperties}
        role="complementary"
        aria-label="Bee Bot assistant"
      >
      {/* ── Bottom drag handle — resize height ── */}
      <div
        className="bee-resize-h"
        onMouseDown={onHeightDragStart}
        title={t('bee.resize.height', 'Drag to resize Bee strip height')}
        aria-hidden="true"
      />

      {/* ── Floating bee — inline while boxed; body portal while escaped ── */}
      {!beeRoaming && beeFloaterNode}

      {/* ── Response text — fills the strip ── */}
      <div className="bee-content">
        {visibleBeeReminders.length > 0 && (
          <div className="bee-reminder-stack" aria-label="DugBee timers and alarms">
            {visibleBeeReminders.map(reminder => {
              const reminderAction = reminder.status === 'ringing' ? 'Stop' : 'Cancel';
              return (
                <div
                  key={reminder.id}
                  className={`bee-reminder-card bee-reminder-card--${reminder.kind} bee-reminder-card--${reminder.status}`}
                  data-testid={`dugbee-${reminder.kind}-card`}
                >
                  <span className="bee-reminder-kind">
                    {reminder.kind === 'alarm' ? 'ALARM' : 'TIMER'}
                  </span>
                  <span className="bee-reminder-body">
                    <span className="bee-reminder-label">{reminder.label}</span>
                    <span className="bee-reminder-time">{formatBeeReminderDisplay(reminder, reminderNow)}</span>
                  </span>
                  <button
                    type="button"
                    className={`bee-reminder-cancel${reminder.status === 'ringing' ? ' bee-reminder-stop' : ''}`}
                    title={`${reminderAction} ${reminder.kind}`}
                    aria-label={`${reminderAction} ${reminder.kind}`}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      cancelBeeReminder(reminder.id);
                    }}
                  >
                    {reminder.status === 'ringing' ? 'Stop' : '×'}
                  </button>
                </div>
              );
            })}
            {hiddenBeeReminderCount > 0 && (
              <span className="bee-reminder-more">+{hiddenBeeReminderCount}</span>
            )}
          </div>
        )}
        {effectiveState === 'thinking' ? (
          <div className="bee-thinking-row">
            <span className="bee-thinking-label">{t('bee.thinking', 'Thinking')}</span>
            <span className="bee-thinking-dots" aria-hidden="true">
              <span /><span /><span />
            </span>
          </div>
        ) : (
          <>
            {agentAttribution && responseText && (
              <div className="bee-attribution-badge">
                {agentAttribution === 'Claude' ? '🟣' : agentAttribution === 'ChatGPT' ? '🟢' : '🔵'} {agentAttribution} says
              </div>
            )}
            <div className={responseClass} data-testid="dugbee-response">{displayText}</div>
            {intentLabel && <div className="bee-intent-badge">{intentLabel}</div>}
          </>
        )}
      </div>

      {/* ── Controls panel — right side, user-resizable width ── */}
      <div
        className="bee-controls"
        ref={controlsRef}
        style={{ width: ctrlWidth }}
      >
        {/* Left-edge width drag handle */}
        <div
          className="bee-resize-w"
          onMouseDown={onCtrlDragStart}
          title={t('bee.resize.width', 'Drag to resize Bee controls width')}
          aria-hidden="true"
        />

        <div className="bee-input-row">
          <div className="bee-input-wrap">
            <input
              ref={inputRef}
              className="bee-input"
              data-testid="dugbee-input"
              type="text"
              placeholder={brainLabel ? `Ask ${brainLabel.name} via DugBee…` : t('bee.placeholder', 'Ask DugBee…')}
              value={inputValue}
              onChange={e => setInputValue(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={effectiveState === 'thinking'}
              maxLength={400}
              aria-label="Ask Bee Bot"
            />
            <button
              className="bee-send-btn"
              data-testid="dugbee-send"
              onClick={handleSendClick}
              disabled={!inputValue.trim() || effectiveState === 'thinking'}
              title={t('bee.btn.ask', 'Ask')}
              aria-label="Send message to Bee"
            >›</button>
          </div>

          <div style={{ display: 'none', position: 'relative', flexShrink: 0 }}>
            <button
              ref={historyButtonRef}
              className="bee-history-btn"
              onClick={toggleHistory}
              title={t('bee.btn.history', 'Conversation history')}
              aria-label="Bee Bot conversation history"
              aria-expanded={showHistory}
            >📜</button>
            {showHistory && typeof document !== 'undefined' && createPortal(
              <div
                className="bee-history-drawer"
                ref={historyDrawerRef}
                style={historyDrawerStyle}
                role="dialog"
                aria-label={t('bee.btn.history', 'Conversation history')}
              >
                {history.length === 0 ? (
                  <div className="bee-history-empty">{t('bee.history.empty', 'No conversation yet this session.')}</div>
                ) : (
                  [...history].reverse().map(row => (
                    <div key={row.id} className="bee-history-item">
                      <div className={`bee-history-item__role${row.turn === 'user' ? ' bee-history-item__role--user' : ''}`}>
                        {row.turn === 'user' ? t('bee.history.you', 'You') : `🐝 ${t('bee.history.bee', 'Bee')}`}
                      </div>
                      <div className="bee-history-item__text">
                        {row.turn === 'user' ? row.input_text : row.response_text}
                      </div>
                      {row.intent && <div className="bee-history-item__meta">{row.intent}</div>}
                    </div>
                  ))
                )}
              </div>,
              document.body,
            )}
          </div>

          <button
            className={`bee-mute-btn${isMuted ? ' bee-mute-btn--active' : ''}`}
            onClick={toggleMute}
            title={isMuted ? t('bee.mute.unmute', 'Unmute Bee') : t('bee.mute.mute', 'Mute Bee')}
            aria-label={isMuted ? t('bee.mute.unmute', 'Unmute Bee Bot') : t('bee.mute.mute', 'Mute Bee Bot')}
            aria-pressed={isMuted}
            style={{ flexShrink: 0 }}
          >{isMuted ? '🔕' : '🔔'}</button>

          {/* ── Push-to-Talk mic button ── */}
          <button
            className={[
              'bee-ptt-btn',
              isListening ? 'bee-ptt-btn--active' : '',
              voiceInputHealth === 'unavailable' || voiceInputHealth === 'denied' || voiceInputHealth === 'degraded'
                ? 'bee-ptt-btn--problem'
                : '',
            ].filter(Boolean).join(' ')}
            onClick={() => startPTT({ manual: true })}
            title={pttTitle}
            aria-label={isListening ? 'Cancel voice input' : 'Push to talk'}
            aria-pressed={isListening}
            style={{ flexShrink: 0 }}
          >{isListening ? '🎙️' : '🎤'}</button>

          {pendingDugBeeReplyLabel && (
            <span
              className="bee-pending-reply"
              title="DugBee is waiting for your answer. You can say yes, go ahead, continue, or name an available provider."
              aria-live="polite"
            >
              {pendingDugBeeReplyLabel}
            </span>
          )}

          {voiceInputStatusVisible && (
            <span
              className={`bee-voice-input-status bee-voice-input-status--${voiceInputHealth}`}
              title={voiceInputStatusTitle}
              aria-live="polite"
            >
              {voiceInputStatusLabel}
            </span>
          )}

          {/* ── Conversation mode toggle ── */}
          <button
            className={`bee-conv-btn${conversationMode ? ' bee-conv-btn--active' : ''}`}
            onClick={() => {
              if (conversationMode) {
                convPendingRef.current = false;
                stopListening();
                setConversationMode(false);
                return;
              }
              if (!getBrowserSpeechRecognitionCtor()) {
                const message = beeVoiceContract.asr.unavailableMessage;
                setVoiceInputHealth('unavailable');
                setVoiceInputIssue(message);
                setBeeState('alert');
                setIntentLabel('voice input unavailable');
                setResponseText(message);
                setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 5000);
                return;
              }
              setVoiceInputHealth('ready');
              setVoiceInputIssue('');
              setConversationMode(true);
            }}
            title={conversationMode
              ? `${beeVoiceContract.conversation.shortHint}${brainLabel ? ` Active target: ${brainLabel.name}.` : ''} Click to stop.`
              : `${beeVoiceContract.conversation.shortHint}${brainLabel ? ` Target: ${brainLabel.name}.` : ''}`}
            aria-label={conversationMode ? 'Disable conversation mode' : 'Enable conversation mode'}
            aria-pressed={conversationMode}
            style={{ flexShrink: 0 }}
          >{conversationMode ? '💬' : '💬'}</button>

          {/* ── COE-5-4: Silence threshold selector ── */}
          <div
            style={{ display: 'none', alignItems: 'center', gap: 2, flexShrink: 0 }}
            title="DugBee speaking speed - applies to COE, Chat, IDE agents, and document agents"
            aria-label="DugBee speaking speed"
          >
            {COE_SPEECH_MODES.map(mode => (
              <button
                key={mode}
                onClick={() => setCoeSpeechMode(mode)}
                style={{
                  fontSize: 10, padding: '2px 5px', borderRadius: 4, cursor: 'pointer', lineHeight: 1.2,
                  background: coeSpeechMode === mode ? 'rgba(245,158,11,0.25)' : 'rgba(255,255,255,0.07)',
                  color: coeSpeechMode === mode ? '#fbbf24' : '#64748b',
                  border: coeSpeechMode === mode ? '1px solid rgba(245,158,11,0.55)' : '1px solid rgba(255,255,255,0.08)',
                  fontWeight: coeSpeechMode === mode ? 700 : 400,
                }}
                title={`${COE_SPEECH_MODE_LABELS[mode]} speaking speed`}
                aria-pressed={coeSpeechMode === mode}
              >
                {mode === 'normal' ? 'Normal' : mode === 'slow' ? 'Slow' : 'Dict'}
              </button>
            ))}
          </div>

          {conversationMode && (
            <div
              style={{ display: 'none', alignItems: 'center', gap: 2, flexShrink: 0 }}
              title="Silence grace window - push-to-talk timeout; conversation mode stays armed"
            >
              {([800, 1500, 3000] as const).map(ms => (
                <button
                  key={ms}
                  onClick={() => setSilenceThresholdMs(ms)}
                  style={{
                    fontSize: 10, padding: '2px 5px', borderRadius: 4, cursor: 'pointer', lineHeight: 1.2,
                    background: silenceThresholdMs === ms ? 'rgba(99,102,241,0.35)' : 'rgba(255,255,255,0.07)',
                    color: silenceThresholdMs === ms ? '#a5b4fc' : '#64748b',
                    border: silenceThresholdMs === ms ? '1px solid rgba(99,102,241,0.5)' : '1px solid rgba(255,255,255,0.08)',
                    fontWeight: silenceThresholdMs === ms ? 700 : 400,
                  }}
                  title={`Silence timeout: ${ms === 800 ? '0.8s (fast)' : ms === 1500 ? '1.5s (default)' : '3s (patient)'}`}
                  aria-pressed={silenceThresholdMs === ms}
                >
                  {ms === 800 ? '0.8s' : ms === 1500 ? '1.5s' : '3s'}
                </button>
              ))}
            </div>
          )}

          {/* ── Voice Control Center button ── */}
          <button
            className={`bee-vcc-btn${showVCC ? ' bee-vcc-btn--active' : ''}`}
            onClick={(e) => { e.stopPropagation(); setShowVCC(v => !v); }}
            title="Voice Control Center — agents, panel mode, briefing queue"
            aria-label="Open Voice Control Center"
            aria-expanded={showVCC}
            style={{ flexShrink: 0 }}
          >🗣️</button>

          {/* ── Voice diagnostics button ── */}
          <span
            className={`bee-tts-status bee-tts-status--${ttsStartupStatus}`}
            title={ttsStartupStatus === 'ready'
              ? `Polished DugBee TTS is ready. Engine: ${ttsEngineLabel}.`
              : ttsStartupStatus === 'fallback'
                ? `Polished DugBee TTS did not become ready in time. Current engine: ${ttsEngineLabel}.`
                : `Warming polished DugBee TTS before first speech. Engine: ${ttsEngineLabel}.`}
            style={{
              display: 'none',
              flexShrink: 0,
              fontSize: 10,
              lineHeight: 1,
              padding: '4px 6px',
              borderRadius: 5,
              color: ttsStatusColor,
              border: `1px solid ${ttsStatusColor}66`,
              background: 'rgba(15,23,42,0.78)',
              whiteSpace: 'nowrap',
            }}
          >
            {ttsStatusLabel}
          </span>

          <div style={{ flexShrink: 0 }}>
            <button
              ref={diagBtnRef}
              data-testid="bee-tts-diagnostics-button"
              className={`bee-diag-btn${showDiag ? ' bee-diag-btn--active' : ''}`}
              onClick={() => toggleDiag()}
              title="Voice diagnostics — current engine, latency, fallback reason"
              aria-label="DugBee voice diagnostics"
              aria-expanded={showDiag}
            >📊</button>
            {showDiag && createPortal(
              <div
                className="bee-diag-panel"
                style={{
                  position: 'fixed',
                  top: diagPos.top,
                  left: diagPos.left,
                  zIndex: BEE_TOP_LAYER_Z_INDEX,
                }}
              >
                <div className="bee-diag-header">
                  🎙️ Voice Diagnostics
                  <button className="bee-diag-refresh" onClick={fetchDiag} disabled={diagLoading || !!diagAction} title="Refresh">↻</button>
                </div>

                {/* ── Server controls ── */}
                <div className="bee-diag-controls">
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--start"
                    onClick={startBeeServer}
                    disabled={!!diagAction}
                    title={`Start bee_server.py on port ${beePort}`}
                  >{diagAction === 'starting' ? '…' : '▶ Start'}</button>
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--restart"
                    onClick={restartBeeServer}
                    disabled={!!diagAction}
                    title="Kill then restart bee_server.py"
                  >{diagAction === 'restarting' ? '…' : '↺ Restart'}</button>
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--kill"
                    onClick={killBeeServer}
                    disabled={!!diagAction}
                    title="Kill bee_server.py process"
                  >{diagAction === 'killing' ? '…' : '■ Kill'}</button>
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--test"
                    onClick={testBeeVoice}
                    disabled={!!diagAction}
                    title="Send a test phrase to the voice server"
                  >{diagAction === 'testing' ? '…' : '🔊 Test'}</button>
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--test"
                    onClick={runBeeTtsLiveGate}
                    disabled={!!diagAction}
                    title="Run the native Bee TTS live diagnostics gate"
                  >{diagAction === 'live gate' ? '…' : '✓ Gate'}</button>
                </div>
                {diagAction && (
                  <div className="bee-diag-row" style={{ color: '#f6ad55', fontSize: '0.73rem' }}>
                    ⏳ {diagAction}…
                  </div>
                )}
                {diagError && !diagAction && (
                  <div className="bee-diag-row bee-diag-row--error" style={{ fontSize: '0.72rem' }}>
                    <span className="bee-diag-key">⚠ Error</span>
                    <span className="bee-diag-val bee-diag-val--err" style={{ wordBreak: 'break-all' }}>{diagError}</span>
                  </div>
                )}

                {diagVoiceTestResult && !diagAction && (
                  <div className={`bee-diag-row ${diagVoiceTestResult.ok ? '' : 'bee-diag-row--error'}`} data-testid="bee-tts-audio-decode-result" style={{ fontSize: '0.72rem' }}>
                    <span className="bee-diag-key">Audio decode</span>
                    <span className={`bee-diag-val bee-diag-val--${diagVoiceTestResult.ok ? 'ok' : 'err'}`} style={{ wordBreak: 'break-all' }}>
                      {diagVoiceTestResult.message}
                    </span>
                  </div>
                )}
                {diagLiveGateResult && !diagAction && (
                  <div className={`bee-diag-row ${diagLiveGateResult.ok ? '' : 'bee-diag-row--error'}`} data-testid="bee-tts-live-gate-result" style={{ fontSize: '0.72rem' }}>
                    <span className="bee-diag-key">Live gate</span>
                    <span className={`bee-diag-val bee-diag-val--${diagLiveGateResult.ok ? 'ok' : 'err'}`} style={{ wordBreak: 'break-all' }}>
                      {diagLiveGateResult.message}
                    </span>
                  </div>
                )}
                <div
                  className={`bee-diag-row ${voiceInputDiagTone === 'err' ? 'bee-diag-row--error' : voiceInputDiagTone === 'warn' ? 'bee-diag-row--warn' : ''}`}
                  data-testid="bee-asr-status"
                  style={{ fontSize: '0.72rem' }}
                >
                  <span className="bee-diag-key">Speech input</span>
                  <span className={`bee-diag-val bee-diag-val--${voiceInputDiagTone}`}>
                    {beeVoiceContract.asr.statusLabel}: {voiceInputStatusLabel || voiceInputHealth}
                  </span>
                </div>
                {voiceInputIssue && (
                  <div className="bee-diag-row bee-diag-row--warn" data-testid="bee-asr-last-issue" style={{ fontSize: '0.72rem' }}>
                    <span className="bee-diag-key">Last heard</span>
                    <span className="bee-diag-val bee-diag-val--warn" style={{ wordBreak: 'break-word' }}>{voiceInputIssue}</span>
                  </div>
                )}

                {diagLoading ? (
                  <div className="bee-diag-row">Loading…</div>
                ) : diagData ? (
                  <>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Sidecar</span>
                      <span className={`bee-diag-val bee-diag-val--${diagData.server === 'online' ? 'ok' : 'err'}`}>
                        {String(diagData.server ?? 'unknown')}
                      </span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Active engine</span>
                      <span className="bee-diag-val">{String(diagData.last_engine_used || diagData.preferred_engine || '—')}</span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Edge TTS</span>
                      <span className={`bee-diag-val bee-diag-val--${diagData.edge_tts_available ? 'ok' : 'err'}`}>
                        {diagData.edge_tts_available ? `✓ ${String(diagData.edge_voice || '')}` : '✗ not available'}
                      </span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Piper (offline)</span>
                      <span className={`bee-diag-val bee-diag-val--${diagData.piper_ready ? 'ok' : 'warn'}`}>
                        {diagData.piper_ready ? '✓ ready' : '✗ not ready'}
                      </span>
                    </div>
                    {diagData.piper_binary_path && (
                      <div className="bee-diag-row" data-testid="bee-tts-piper-binary">
                        <span className="bee-diag-key">Piper binary</span>
                        <span className={`bee-diag-val bee-diag-val--${diagData.piper_binary_ready ? 'ok' : 'warn'}`} style={{ wordBreak: 'break-all' }}>
                          {diagData.piper_binary_ready ? 'present' : 'missing'}: {String(diagData.piper_binary_path)}
                        </span>
                      </div>
                    )}
                    {diagData.piper_active_voice_model_path && (
                      <div className="bee-diag-row" data-testid="bee-tts-piper-active-voice">
                        <span className="bee-diag-key">Piper voice</span>
                        <span className={`bee-diag-val bee-diag-val--${diagData.piper_active_voice_downloaded ? 'ok' : 'warn'}`} style={{ wordBreak: 'break-all' }}>
                          {diagData.piper_active_voice_downloaded ? 'downloaded' : 'needs download'}: {String(diagData.piper_active_voice_model_path)}
                        </span>
                      </div>
                    )}
                    {diagData.piper_repair_message && (
                      <div className={`bee-diag-row ${diagData.piper_repair_status === 'ready' ? '' : 'bee-diag-row--warn'}`} data-testid="bee-tts-piper-repair">
                        <span className="bee-diag-key">Piper repair</span>
                        <span className={`bee-diag-val bee-diag-val--${diagData.piper_repair_status === 'ready' ? 'ok' : 'warn'}`} style={{ wordBreak: 'break-all' }}>
                          {String(diagData.piper_repair_message)}
                        </span>
                      </div>
                    )}
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Last latency</span>
                      <span className="bee-diag-val">{diagData.last_latency_ms ? `${Number(diagData.last_latency_ms).toFixed(0)} ms` : '—'}</span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Calls (edge/piper/web)</span>
                      <span className="bee-diag-val">{Number(diagData.edge_success_count ?? 0)}/{Number(diagData.piper_success_count ?? 0)}/{Number(diagData.web_fallback_count ?? 0)}</span>
                    </div>
                    <div className="bee-diag-row" data-testid="bee-tts-selected-port">
                      <span className="bee-diag-key">Selected port</span>
                      <span className="bee-diag-val">{beePort}</span>
                    </div>
                    {diagData.script_source && (
                      <div className="bee-diag-row" data-testid="bee-tts-script-source">
                        <span className="bee-diag-key">Script source</span>
                        <span className="bee-diag-val">{String(diagData.script_source)}</span>
                      </div>
                    )}
                    {diagData.script_path && (
                      <div className="bee-diag-row" data-testid="bee-tts-script-path">
                        <span className="bee-diag-key">Script path</span>
                        <span className="bee-diag-val" style={{ wordBreak: 'break-all' }}>{String(diagData.script_path)}</span>
                      </div>
                    )}
                    {diagData.python_path && (
                      <div className="bee-diag-row" data-testid="bee-tts-python-path">
                        <span className="bee-diag-key">Python path</span>
                        <span className="bee-diag-val" style={{ wordBreak: 'break-all' }}>{String(diagData.python_path)}</span>
                      </div>
                    )}
                    {diagData.log_dir && (
                      <div className="bee-diag-row" data-testid="bee-tts-log-dir">
                        <span className="bee-diag-key">Log folder</span>
                        <span className="bee-diag-val" style={{ wordBreak: 'break-all' }}>{String(diagData.log_dir)}</span>
                      </div>
                    )}
                    {diagData.tts_storage_root && (
                      <div className="bee-diag-row" data-testid="bee-tts-storage-root">
                        <span className="bee-diag-key">Bee TTS storage</span>
                        <span className="bee-diag-val" style={{ wordBreak: 'break-all' }}>{String(diagData.tts_storage_root)}</span>
                      </div>
                    )}
                    {(() => {
                      const probe = diagData.tts_storage_probe as Record<string, unknown> | undefined;
                      if (!probe) return null;
                      const ok = probe.ok === true;
                      const detail = String(probe.detail ?? (ok ? 'writable' : 'unavailable'));
                      const likelyCause = probe.likely_cause ? ` (${String(probe.likely_cause)})` : '';
                      return (
                        <div className={`bee-diag-row ${ok ? '' : 'bee-diag-row--error'}`} data-testid="bee-tts-storage-probe">
                          <span className="bee-diag-key">TTS write probe</span>
                          <span className={`bee-diag-val bee-diag-val--${ok ? 'ok' : 'err'}`} style={{ wordBreak: 'break-all' }}>
                            {ok ? 'writable' : `blocked${likelyCause}`}: {detail}
                          </span>
                        </div>
                      );
                    })()}
                    {diagData.last_error && (
                      <div className="bee-diag-row bee-diag-row--error">
                        <span className="bee-diag-key">Last error</span>
                        <span className="bee-diag-val bee-diag-val--err" style={{ wordBreak: 'break-all' }}>{String(diagData.last_error)}</span>
                      </div>
                    )}
                    {diagData.last_fallback_reason && (
                      <div className="bee-diag-row bee-diag-row--warn">
                        <span className="bee-diag-key">Fallback reason</span>
                        <span className="bee-diag-val" style={{ wordBreak: 'break-all' }}>{String(diagData.last_fallback_reason)}</span>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="bee-diag-row bee-diag-val--err">Could not reach bee_server.py on port {beePort}</div>
                )}

                {/* ── Voice Library ── */}
                <button
                  className={`bee-voicelib-toggle${showVoiceLib ? ' bee-voicelib-toggle--open' : ''}`}
                  onClick={toggleVoiceLib}
                  title="Browse and download additional voices"
                >
                  🎤 Voice Library {showVoiceLib ? '▲' : '▼'}
                </button>

                {showVoiceLib && (
                  <div className="bee-voicelib">
                    {/* Tab bar */}
                    <div className="bee-voicelib-tabs">
                      <button
                        className={`bee-voicelib-tab${voiceLibTab === 'edge' ? ' bee-voicelib-tab--active' : ''}`}
                        onClick={() => setVoiceLibTab('edge')}
                      >☁ Edge Neural</button>
                      <button
                        className={`bee-voicelib-tab${voiceLibTab === 'piper' ? ' bee-voicelib-tab--active' : ''}`}
                        onClick={() => setVoiceLibTab('piper')}
                      >📴 Piper (Offline)</button>
                      <button className="bee-voicelib-refresh" onClick={loadVoiceLib} disabled={voiceLibLoading} title="Refresh voice list">↻</button>
                    </div>

                    {voiceLibLoading && <div className="bee-diag-row" style={{ fontSize: '0.72rem', color: '#a0aec0' }}>Loading…</div>}

                    {/* Edge voices tab */}
                    {voiceLibTab === 'edge' && !voiceLibLoading && (
                      <div className="bee-voicelib-list">
                        {edgeVoices.length === 0
                          ? <div className="bee-diag-row" style={{ fontSize: '0.72rem', color: '#fc8181' }}>Server offline — start the sidecar first</div>
                          : edgeVoices.map(v => (
                          <div key={v.id} className={`bee-voice-row${v.active ? ' bee-voice-row--active' : ''}`}>
                            <div className="bee-voice-info">
                              <span className="bee-voice-name">{v.name}</span>
                              <span className="bee-voice-meta">{v.lang} · {v.gender}</span>
                              <span className="bee-voice-desc">{v.style}</span>
                            </div>
                            <div className="bee-voice-actions">
                              {v.active
                                ? <span className="bee-voice-active-badge">✓ Active</span>
                                : <button
                                    className="bee-voice-use-btn"
                                    disabled={voiceAction === v.id}
                                    onClick={() => setEdgeVoice(v.id)}
                                  >{voiceAction === v.id ? '…' : 'Use'}</button>
                              }
                            </div>
                          </div>
                        ))}
                        <div style={{ fontSize: '0.67rem', color: '#718096', padding: '4px 2px', marginTop: 2 }}>
                          ☁ Edge voices require internet. No download needed.
                        </div>
                      </div>
                    )}

                    {/* Piper offline voices tab */}
                    {voiceLibTab === 'piper' && !voiceLibLoading && (
                      <div className="bee-voicelib-list">
                        {piperVoices.length === 0
                          ? <div className="bee-diag-row" style={{ fontSize: '0.72rem', color: '#fc8181' }}>Server offline — start the sidecar first</div>
                          : piperVoices.map(v => (
                          <div key={v.voice_id} className={`bee-voice-row${v.active ? ' bee-voice-row--active' : ''}`}>
                            <div className="bee-voice-info">
                              <span className="bee-voice-name">{v.name}</span>
                              <span className="bee-voice-meta">{v.lang} · {v.gender} · {v.size_mb} MB</span>
                              <span className="bee-voice-desc">{v.description}</span>
                              {/* Progress bar during download */}
                              {v.download_status === 'downloading' && v.download_progress != null && (
                                <div className="bee-voice-progress-bar">
                                  <div className="bee-voice-progress-fill" style={{ width: `${v.download_progress}%` }} />
                                  <span className="bee-voice-progress-label">{v.download_progress}%</span>
                                </div>
                              )}
                              {v.download_status === 'error' && (
                                <span style={{ fontSize: '0.67rem', color: '#fc8181' }}>✗ {v.download_error ?? 'Download failed'}</span>
                              )}
                            </div>
                            <div className="bee-voice-actions">
                              {v.active && v.downloaded
                                ? <span className="bee-voice-active-badge">✓ Active</span>
                                : v.downloaded
                                  ? <button
                                      className="bee-voice-use-btn"
                                      disabled={voiceAction === v.voice_id}
                                      onClick={() => activatePiperVoice(v.voice_id)}
                                    >{voiceAction === v.voice_id ? '…' : 'Use'}</button>
                                  : v.download_status === 'downloading'
                                    ? <span style={{ fontSize: '0.7rem', color: '#f6ad55' }}>↓ {v.download_progress ?? 0}%</span>
                                    : <button
                                        className="bee-voice-dl-btn"
                                        disabled={voiceAction === v.voice_id}
                                        onClick={() => startVoiceDownload(v.voice_id)}
                                      >{voiceAction === v.voice_id ? '…' : '↓ Download'}</button>
                              }
                            </div>
                          </div>
                        ))}
                        <div style={{ fontSize: '0.67rem', color: '#718096', padding: '4px 2px', marginTop: 2 }}>
                          📴 Piper voices work offline once downloaded.
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>,
              document.body
            )}
          </div>

        </div>

        {/* ── Brain routing indicator — separate row BELOW the input row ── */}
        <div className="bee-brain-row">
          {brainLabel ? (
            <>
              <span className="bee-brain-arrow">🐝 →</span>
              <span className="bee-brain-icon">{brainLabel.icon}</span>
              <span className="bee-brain-name">{brainLabel.name}</span>
              {/* Real status badge — pings the actual server for local brains */}
              {brainLabel.isLocal ? (
                brainServerLive === null
                  ? <span className="bee-brain-live bee-brain-live--checking">…</span>
                  : brainServerLive
                    ? <span className="bee-brain-live">LIVE</span>
                    : <span className="bee-brain-live bee-brain-live--offline">OFFLINE</span>
              ) : (
                <span className="bee-brain-live">LIVE</span>
              )}
              {brainLabel.trigger && (
                <span className="bee-brain-trigger" title={beeVoiceContract.wakeWord.shortHint}>
                  {brainLabel.trigger}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="bee-brain-arrow">🐝</span>
              <span className="bee-brain-name bee-brain-name--local">Built-in skills only</span>
            </>
          )}
          {/* Voice log toggle — appears when log has entries */}
          {voiceLog.length > 0 && (
            <button
              className={`bee-log-toggle${showVoiceLog ? ' bee-log-toggle--open' : ''}`}
              onClick={() => setShowVoiceLog(v => !v)}
              title={showVoiceLog ? 'Hide voice chat log' : `Show voice chat log (${voiceLog.length} exchange${voiceLog.length !== 1 ? 's' : ''})`}
            >
              💬 {voiceLog.length}
            </button>
          )}
          {/* Clear log */}
          {voiceLog.length > 0 && (
            <button
              className="bee-log-clear"
              onClick={() => { setVoiceLog([]); setShowVoiceLog(false); }}
              title="Clear voice chat log"
            >✕</button>
          )}
        </div>
      </div>

      {/* ── Voice chat log — inline panel just below the bee strip ── */}
      {showVoiceLog && voiceLog.length > 0 && createPortal(
        <div
          className="bee-voice-log"
          role="log"
          aria-label="Voice chat log"
          style={{
            position: 'fixed',
            top: (stripRef.current?.getBoundingClientRect().bottom ?? 100) + 2,
            right: 0,
            left: (controlsRef.current?.getBoundingClientRect().left ?? window.innerWidth - 440),
            bottom: 'auto',
          }}
        >
          <div className="bee-voice-log__header">
            <span className="bee-voice-log__title">🐝 Voice Chat Log</span>
            <span className="bee-voice-log__hint">Say "OK Claude - question" to route by name</span>
            <button
              className="bee-voice-log__close"
              onClick={() => setShowVoiceLog(false)}
              title="Collapse log"
            >▲</button>
          </div>
          <div className="bee-voice-log__body">
            {voiceLog.map(ex => (
              <div key={ex.id} className={`bee-vex${ex.kind === 'system' ? ' bee-vex--system' : ''}`}>
                <div className="bee-vex__q">
                  <span className="bee-vex__role bee-vex__role--you">You</span>
                  <span className="bee-vex__text">{ex.userText}</span>
                  {/* Send to Chat — pre-fills Chat input + navigates */}
                  <button
                    className="bee-vex__send-to-chat"
                    title={`Take "${ex.userText}" to Chat workspace`}
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent('bee:prefill-chat', {
                        detail: { text: ex.userText, brainName: ex.brainName }
                      }));
                      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'chat' }));
                    }}
                  >📋 Chat</button>
                </div>
                <div className="bee-vex__a">
                  <span className="bee-vex__role">
                    {ex.brainIcon} {ex.brainName}
                  </span>
                  <span className="bee-vex__text">{ex.answer}</span>
                </div>
              </div>
            ))}
          </div>
        </div>,
        document.body
      )}

      {weatherAlertNotice && createPortal(
        <div
          className="bee-weather-alert-overlay"
          role="alertdialog"
          aria-modal="false"
          aria-label="National Weather Service alert"
        >
          <div className={`bee-weather-alert-card bee-weather-alert-card--${weatherAlertNoticeLevel}`}>
            <div className="bee-weather-alert-banner">
              <span className="bee-weather-alert-banner__label">
                {weatherAlertNotice.alert.event || 'Weather Alert'}
              </span>
              <span className="bee-weather-alert-banner__place">
                {weatherAlertLocationLabel(weatherAlertNotice.result, weatherAlertNotice.locationContext)}
              </span>
              <button
                type="button"
                className="bee-weather-alert-close"
                onClick={() => setWeatherAlertNotice(null)}
                aria-label="Dismiss weather alert"
                title="Dismiss"
              >
                ×
              </button>
            </div>
            <div className="bee-weather-alert-body">
              <div className="bee-weather-alert-headline">
                {weatherAlertNotice.alert.headline || weatherAlertNotice.alert.event}
              </div>
              <div className="bee-weather-alert-meta">
                <span>{weatherAlertNotice.alert.severity || 'Alert'}</span>
                {weatherAlertNotice.alert.urgency && <span>{weatherAlertNotice.alert.urgency}</span>}
                {weatherAlertNotice.alert.expires && (
                  <span>Expires {formatWeatherAlertDate(weatherAlertNotice.alert.expires)}</span>
                )}
              </div>
              {weatherAlertNotice.alert.instruction && (
                <div className="bee-weather-alert-instruction">
                  {weatherAlertNotice.alert.instruction}
                </div>
              )}
              {!weatherAlertNotice.alert.instruction && weatherAlertNotice.alert.description && (
                <div className="bee-weather-alert-instruction">
                  {weatherAlertNotice.alert.description}
                </div>
              )}
              <div className="bee-weather-alert-actions">
                <button
                  type="button"
                  className="bee-weather-alert-action bee-weather-alert-action--primary"
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'webview' }));
                    queueAiWebViewOpen({
                      url: weatherAlertDetailUrl(weatherAlertNotice.alert, weatherAlertNotice.result),
                      label: `NWS ${weatherAlertNotice.alert.event || 'Weather Alert'}`,
                      source: 'dugbee-weather-alert',
                    });
                  }}
                >
                  Open NWS Details
                </button>
                <button
                  type="button"
                  className="bee-weather-alert-action"
                  onClick={() => setWeatherAlertNotice(null)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── Voice Control Center — slide-up panel above the bee strip ── */}
      {showVCC && createPortal(
        <VoiceControlCenter
          onClose={() => setShowVCC(false)}
          onStop={stopAll}
          onSendText={(text) => { handleSubmit(text); }}
          isSpeaking={beeState === 'speaking'}
          isListening={isListening}
          onStartListening={startPTT}
          isConversationMode={conversationMode}
          beeSessionId={sessionId.current}
          speechMode={coeSpeechMode}
          onSpeechModeChange={setCoeSpeechMode}
          silenceThresholdMs={silenceThresholdMs}
          onSilenceThresholdChange={setSilenceThresholdMs}
          ttsStartupStatus={ttsStartupStatus}
          ttsEngineLabel={ttsEngineLabel}
          diagnosticsOpen={showDiag}
          onOpenDiagnostics={toggleDiag}
        />,
        document.body
      )}
      </div>
      {beeRoaming && typeof document !== 'undefined' && createPortal(
        beeFloaterNode,
        document.body,
      )}
    </>
  );
}
