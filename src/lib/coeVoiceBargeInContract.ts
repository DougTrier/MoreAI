export const COE_VOICE_BARGE_IN_EVENT = 'coe:voice-barge-in';
export const COE_VOICE_BARGE_IN_UNAVAILABLE_EVENT = 'coe:voice-barge-in-unavailable';

export type CoeVoiceConversationState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'responding'
  | 'coding';

export type CoeVoiceConversationEvent =
  | 'mic_started'
  | 'speech_final'
  | 'model_started'
  | 'first_text'
  | 'tts_started'
  | 'tts_finished'
  | 'user_speech_detected'
  | 'user_interrupt'
  | 'stop_all'
  | 'error';

export interface CoeVoiceBargeInDetail {
  source: 'vad' | 'push_to_interrupt' | 'keyboard' | 'manual';
  stateBefore: CoeVoiceConversationState;
  interruptedText: string;
  detectedAt: string;
  targetLatencyMs: number;
  correctionPrompt: string;
  sessionId?: string;
}

export interface CoeVoiceBargeInMonitorConfig {
  sampleMs: number;
  rmsThreshold: number;
  minSpeechFrames: number;
  startupGraceMs: number;
  cooldownMs: number;
  targetLatencyMs: number;
}

export const DEFAULT_COE_VOICE_BARGE_IN_MONITOR: CoeVoiceBargeInMonitorConfig = {
  sampleMs: 80,
  rmsThreshold: 0.045,
  minSpeechFrames: 2,
  startupGraceMs: 250,
  cooldownMs: 1200,
  targetLatencyMs: 200,
};

export function nextVoiceBargeInState(
  current: CoeVoiceConversationState,
  event: CoeVoiceConversationEvent,
): CoeVoiceConversationState {
  if (event === 'stop_all' || event === 'error') return 'idle';
  if (event === 'mic_started') return 'listening';
  if (event === 'speech_final' || event === 'model_started') return 'thinking';
  if (event === 'first_text') return 'responding';
  if (event === 'tts_started') return 'speaking';
  if (event === 'tts_finished') return 'idle';
  if (event === 'user_speech_detected') return 'listening';
  if (event === 'user_interrupt') {
    return current === 'coding' ? 'listening' : 'listening';
  }
  return current;
}

export function shouldStartVoiceBargeInMonitor(input: {
  conversationMode: boolean;
  isMuted: boolean;
  isSpeaking: boolean;
  vadUnavailable: boolean;
  hasMediaDevices: boolean;
}): boolean {
  return Boolean(
    input.conversationMode &&
    !input.isMuted &&
    input.isSpeaking &&
    !input.vadUnavailable &&
    input.hasMediaDevices,
  );
}

export function trimInterruptedSpeech(text: string, maxChars = 360): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trim()}...`;
}

export function buildVoiceBargeInCorrectionPrompt(
  correction: string,
  interruptedText: string,
): string {
  const interrupted = trimInterruptedSpeech(interruptedText) || 'the previous spoken response';
  const cleanCorrection = correction.replace(/\s+/g, ' ').trim();
  if (!cleanCorrection) return '';
  return [
    'VOICE BARGE-IN CORRECTION',
    `User interrupted: ${interrupted}`,
    `Correction: ${cleanCorrection}`,
    'Treat the correction as part of the interrupted turn, not as a new unrelated request.',
    'Stop or change the previous direction wherever it conflicts with the correction.',
  ].join('\n');
}

export function createVoiceBargeInDetail(input: {
  source?: CoeVoiceBargeInDetail['source'];
  stateBefore: CoeVoiceConversationState;
  interruptedText: string;
  sessionId?: string;
  detectedAt?: string;
  targetLatencyMs?: number;
}): CoeVoiceBargeInDetail {
  const interruptedText = trimInterruptedSpeech(input.interruptedText);
  return {
    source: input.source ?? 'vad',
    stateBefore: input.stateBefore,
    interruptedText,
    sessionId: input.sessionId,
    detectedAt: input.detectedAt ?? new Date().toISOString(),
    targetLatencyMs: input.targetLatencyMs ?? DEFAULT_COE_VOICE_BARGE_IN_MONITOR.targetLatencyMs,
    correctionPrompt: buildVoiceBargeInCorrectionPrompt('[waiting for user correction]', interruptedText),
  };
}

export function isVoiceBargeInPrompt(text: string): boolean {
  return text.includes('VOICE BARGE-IN CORRECTION') &&
    text.includes('User interrupted:') &&
    text.includes('Correction:');
}
