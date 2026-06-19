import { isCoeRecallRequest } from './coeSessionMemoryContract';
import { classifyCoeVoiceDocumentRequest } from './coeVoiceDocumentContract';
import { isOllamaTalkToId } from './talkToModelIdentity';

export const COE_LATENCY_METRIC_EVENT = 'coe:latency-metric';
export const COE_PREWARM_EVENT = 'coe:prewarm-brain';
export const COE_LOCAL_MODEL_STARTING_EVENT = 'coe:local-model-starting';
export const COE_TTS_FIRST_SENTENCE_EVENT = 'coe:tts-first-sentence';
export const COE_FIRST_TEXT_EVENT = 'coe:first-text';
export const COE_TURN_COMPLETE_EVENT = 'coe:turn-complete';

export type CoeLatencyMetricName =
  | 'time_to_first_text'
  | 'time_to_first_audio'
  | 'total_latency'
  | 'model_startup';

export type CoeFastPathRoute =
  | 'navigation'
  | 'voice_document'
  | 'session_recall'
  | 'surface_awareness'
  | 'echo';

export interface CoeFastPathDecision {
  route: CoeFastPathRoute;
  reason: string;
}

export interface CoeLatencyMetric {
  turnId: string;
  name: CoeLatencyMetricName;
  valueMs: number;
  at: number;
  brainId?: string;
  brainLabel?: string;
  source?: string;
  status?: 'ok' | 'cancelled' | 'failed';
}

export interface CoeLatencyTracker {
  turnId: string;
  startedAtMs: number;
  firstTextAtMs: number | null;
  firstAudioAtMs: number | null;
  completedAtMs: number | null;
}

export interface CoePrewarmDetail {
  brainId: string;
  brainLabel: string;
  requestedAt: number;
  source: string;
}

export interface CoeLocalModelStartingDetail {
  brainId: string;
  brainLabel: string;
  startedAtMs: number;
}

const SIMPLE_NAV_PREFIX_RE =
  /^(?:oi\s+|oh\s+|o\s+|uh\s+|um\s+)?(?:(?:please\s+)?(?:(?:take|bring|send)\s+me\s+to|go\s+to|open|switch\s+to|navigate\s+to|show(?:\s+me)?|(?:i\s+)?(?:want|wanna|need)\s+to\s+(?:go|switch|navigate|move)\s+to|i\s+would\s+like\s+to\s+(?:go|switch|navigate|move)\s+to)\s+)/i;

const SURFACE_AWARENESS_RE =
  /\b(?:what\s+(?:am\s+i|are\s+we)\s+(?:looking\s+at|on)|what\s+can\s+i\s+do\s+here|where\s+(?:am\s+i|is\s+the)|show\s+me\s+(?:this|the)\s+(?:screen|page|workspace)|explain\s+this\s+(?:screen|page|workspace))\b/i;

export function makeCoeLatencyTurnId(now = Date.now()): string {
  return `coe-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function performanceNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}

export function createCoeLatencyTracker(turnId = makeCoeLatencyTurnId(), startedAtMs = performanceNow()): CoeLatencyTracker {
  return {
    turnId,
    startedAtMs,
    firstTextAtMs: null,
    firstAudioAtMs: null,
    completedAtMs: null,
  };
}

export function buildCoeLatencyMetric(
  tracker: CoeLatencyTracker,
  name: CoeLatencyMetricName,
  observedAtMs = performanceNow(),
  extra: Omit<CoeLatencyMetric, 'turnId' | 'name' | 'valueMs' | 'at'> = {},
): CoeLatencyMetric {
  const baseAt = name === 'model_startup' ? 0 : tracker.startedAtMs;
  return {
    ...extra,
    turnId: tracker.turnId,
    name,
    valueMs: Math.max(0, Math.round(observedAtMs - baseAt)),
    at: Date.now(),
  };
}

export function recordCoeLatencyMetric(metric: CoeLatencyMetric): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(COE_LATENCY_METRIC_EVENT, { detail: metric }));
}

export function markCoeTrackerFirstText(
  tracker: CoeLatencyTracker | null,
  extra: Omit<CoeLatencyMetric, 'turnId' | 'name' | 'valueMs' | 'at'> = {},
): boolean {
  if (!tracker || tracker.firstTextAtMs !== null) return false;
  tracker.firstTextAtMs = performanceNow();
  recordCoeLatencyMetric(buildCoeLatencyMetric(tracker, 'time_to_first_text', tracker.firstTextAtMs, extra));
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(COE_FIRST_TEXT_EVENT, { detail: { turnId: tracker.turnId, at: Date.now() } }));
  }
  return true;
}

export function markCoeTrackerFirstAudio(
  tracker: CoeLatencyTracker | null,
  extra: Omit<CoeLatencyMetric, 'turnId' | 'name' | 'valueMs' | 'at'> = {},
): boolean {
  if (!tracker || tracker.firstAudioAtMs !== null) return false;
  tracker.firstAudioAtMs = performanceNow();
  recordCoeLatencyMetric(buildCoeLatencyMetric(tracker, 'time_to_first_audio', tracker.firstAudioAtMs, extra));
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(COE_TTS_FIRST_SENTENCE_EVENT, { detail: { turnId: tracker.turnId, at: Date.now() } }));
  }
  return true;
}

export function finishCoeLatencyTracker(
  tracker: CoeLatencyTracker | null,
  status: CoeLatencyMetric['status'] = 'ok',
  extra: Omit<CoeLatencyMetric, 'turnId' | 'name' | 'valueMs' | 'at' | 'status'> = {},
): boolean {
  if (!tracker || tracker.completedAtMs !== null) return false;
  tracker.completedAtMs = performanceNow();
  recordCoeLatencyMetric(buildCoeLatencyMetric(tracker, 'total_latency', tracker.completedAtMs, { ...extra, status }));
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(COE_TURN_COMPLETE_EVENT, { detail: { turnId: tracker.turnId, status, at: Date.now() } }));
  }
  return true;
}

export function firstCompleteSentence(text: string): string | null {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const match = clean.match(/^(.{8,}?[.!?])(?:\s|$)/);
  if (match?.[1]) return match[1].trim();
  return clean.length <= 96 ? clean : null;
}

export function isLocalCoeBrain(brainId: string | null | undefined): boolean {
  const id = (brainId ?? '').toLowerCase();
  return id === 'bitnet' || isOllamaTalkToId(id) || id.startsWith('llama_') || id.includes('llama.cpp');
}

export function classifyCoeFastPath(text: string): CoeFastPathDecision | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (isCoeRecallRequest(trimmed)) {
    return { route: 'session_recall', reason: 'COE can answer session recall from local memory without a model turn.' };
  }

  const voiceDocIntent = classifyCoeVoiceDocumentRequest(trimmed);
  if (voiceDocIntent.intent !== 'unknown') {
    return { route: 'voice_document', reason: `COE can handle ${voiceDocIntent.intent} through the built-in voice/document contract.` };
  }

  if (SIMPLE_NAV_PREFIX_RE.test(trimmed)) {
    return { route: 'navigation', reason: 'COE can resolve common human navigation phrases before model routing.' };
  }

  if (SURFACE_AWARENESS_RE.test(trimmed)) {
    return { route: 'surface_awareness', reason: 'COE can answer basic screen-awareness questions from the UI map.' };
  }

  if (/^(?:dugbee\s+)?say\s+.+/i.test(trimmed) || /^simon says?\s+.+/i.test(trimmed)) {
    return { route: 'echo', reason: 'COE can speak requested text directly through the DugBee voice channel.' };
  }

  return null;
}

export function shouldUseDeterministicCoeRouter(text: string): boolean {
  return classifyCoeFastPath(text) !== null;
}
