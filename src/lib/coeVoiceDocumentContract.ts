// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

import type { CoeSurfaceAction, CoeSurfacePermissionMode } from './coeSurfaceContract';

export type CoeSpeechMode = 'normal' | 'slow' | 'dictation' | 'spelling';

export type CoeVoiceDocumentIntent =
  | 'transcribe_text'
  | 'cleanup_text'
  | 'spell_text'
  | 'read_slowly'
  | 'dictate_text'
  | 'save_document'
  | 'set_speech_mode'
  | 'unknown';

export type CoeVoiceDocumentRepeatIntent = 'repeat_last' | 'spell_last' | 'read_last';

export type CoeDocumentFormat = 'docx' | 'markdown' | 'txt' | 'html' | 'print';

export interface CoeVoiceIntentMatch {
  intent: CoeVoiceDocumentIntent;
  speechMode: CoeSpeechMode;
  targetText: string | null;
  cleanupTarget: 'notes' | 'email' | 'lyrics' | 'script' | 'documentation' | 'document' | null;
}

export interface CoeDocumentSaveRequest {
  filename: string | null;
  format: CoeDocumentFormat;
  requiresConfirmation: true;
  reason: string;
}

export interface CoeDocumentSnapshot {
  docTitle: string;
  docType: string;
  activeDocId: string | null;
  blockCount: number;
  chatInput: string;
  highlightedText: string;
  messageCount: number;
  mode: string;
  hasUnsavedContent: boolean;
  exportFormats: CoeDocumentFormat[];
}

export interface CoeVoiceSnapshot {
  profileCount: number;
  selectedProfileName: string | null;
  selectedView: string;
  voiceModelCount: number;
  selectedVoiceModelName: string | null;
  extractRunning: boolean;
  trainRunning: boolean;
  cloneRunning: boolean;
  sfxRunning: boolean;
  audioDeviceError: string | null;
  speechMode: CoeSpeechMode;
}

export const COE_SPEECH_MODES: CoeSpeechMode[] = ['normal', 'slow', 'dictation'];

export const COE_SPEECH_MODE_LABELS: Record<CoeSpeechMode, string> = {
  normal: 'Normal',
  slow: 'Slow',
  dictation: 'Dictation',
  spelling: 'Spelling',
};

export const COE_VOICE_ACTIONS: CoeSurfaceAction[] = [
  {
    id: 'voice.ask_state',
    label: 'Ask about Voice Studio',
    description: 'Answer questions about the current voice profile, model, audio device, and running voice job state.',
    mode: 'ask',
    safety: 'ask',
    humanAliases: ['what voice is selected', 'what is voice studio doing', 'voice status'],
  },
  {
    id: 'voice.set_speech_mode',
    label: 'Set DugBee speaking speed',
    description: 'Switch DugBee output between Normal, Slow, and Dictation modes for every model speaking through DugBee.',
    mode: 'guide',
    safety: 'guide',
    humanAliases: ['speak slower', 'dictation mode', 'normal speed'],
  },
  {
    id: 'voice.spell_text',
    label: 'Spell text slowly',
    description: 'Speak letters slowly with clear pauses and optional phonetic hints.',
    mode: 'guide',
    safety: 'guide',
    humanAliases: ['spell that', 'how do you spell', 'say it letter by letter'],
  },
  {
    id: 'voice.transcribe_dictation',
    label: 'Transcribe dictated text',
    description: 'Capture dictated text and route cleanup/save work through Doc Creator confirmation.',
    mode: 'draft',
    safety: 'draft',
    requiresConfirmation: true,
    humanAliases: ['transcribe this', 'dictate a note', 'save my voice note'],
  },
];

export const COE_DOCUMENT_ACTIONS: CoeSurfaceAction[] = [
  {
    id: 'doccreator.ask_state',
    label: 'Ask about Doc Creator',
    description: 'Answer questions about the current document, profile, mode, save state, and export options.',
    mode: 'ask',
    safety: 'ask',
    humanAliases: ['what document is open', 'what can i save', 'what format is this'],
  },
  {
    id: 'doccreator.cleanup_dictation',
    label: 'Clean up dictated text',
    description: 'Prepare dictated text as notes, email, lyrics, scripts, or documentation without saving files.',
    mode: 'draft',
    safety: 'draft',
    humanAliases: ['clean this up', 'make this into notes', 'turn this into an email'],
  },
  {
    id: 'doccreator.prepare_transcript',
    label: 'Prepare transcript document',
    description: 'Turn dictated or transcribed text into a Doc Creator draft that can be reviewed before saving.',
    mode: 'draft',
    safety: 'draft',
    humanAliases: ['transcribe and save', 'dictate document', 'voice note document'],
  },
  {
    id: 'doccreator.prepare_save_document',
    label: 'Save as document',
    description: 'Prepare a filename and export format, then require explicit confirmation before writing files.',
    mode: 'do',
    safety: 'do_confirm',
    requiresConfirmation: true,
    humanAliases: ['save as document', 'export this', 'make a word doc', 'save as pdf'],
  },
];

const NATO: Record<string, string> = {
  a: 'Alpha',
  b: 'Bravo',
  c: 'Charlie',
  d: 'Delta',
  e: 'Echo',
  f: 'Foxtrot',
  g: 'Golf',
  h: 'Hotel',
  i: 'India',
  j: 'Juliett',
  k: 'Kilo',
  l: 'Lima',
  m: 'Mike',
  n: 'November',
  o: 'Oscar',
  p: 'Papa',
  q: 'Quebec',
  r: 'Romeo',
  s: 'Sierra',
  t: 'Tango',
  u: 'Uniform',
  v: 'Victor',
  w: 'Whiskey',
  x: 'X-ray',
  y: 'Yankee',
  z: 'Zulu',
};

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9:/\\._@+-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanTarget(value: string | null | undefined): string | null {
  const text = (value ?? '')
    .replace(/^[:\-.,\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

export function parseCoeSpeechMode(value: unknown, fallback: CoeSpeechMode = 'normal'): CoeSpeechMode {
  if (value === 'slow' || value === 'dictation' || value === 'normal') return value;
  return fallback;
}

export function coeSpeechRate(mode: CoeSpeechMode): number {
  if (mode === 'spelling') return 1.0;
  if (mode === 'dictation') return 0.62;
  if (mode === 'slow') return 0.78;
  return 1.0;
}

export function coeSpeechPauseMs(mode: CoeSpeechMode): number {
  if (mode === 'spelling') return 75;
  if (mode === 'dictation') return 550;
  if (mode === 'slow') return 275;
  return 0;
}

export function classifyCoeVoiceDocumentRequest(text: string): CoeVoiceIntentMatch {
  const original = text.trim();
  const normalized = normalize(original);
  if (!normalized) {
    return { intent: 'unknown', speechMode: 'normal', targetText: null, cleanupTarget: null };
  }

  const modeMatch = normalized.match(/\b(?:set|use|turn on|switch to)?\s*(normal|slow|dictation)\s+(?:speech|speaking|voice|mode|speed)\b/);
  if (modeMatch) {
    return {
      intent: 'set_speech_mode',
      speechMode: parseCoeSpeechMode(modeMatch[1]),
      targetText: null,
      cleanupTarget: null,
    };
  }

  const spellAgain =
    /\b(?:can you|could you|would you|please)?\s*spell\s+(?:that|it|this)\s*(?:again|one more time|another time)?\b/.test(normalized) ||
    /\bsay\s+(?:that|it|this)\s+letter\s+by\s+letter\s*(?:again|one more time)?\b/.test(normalized);
  if (spellAgain) {
    return {
      intent: 'spell_text',
      speechMode: 'spelling',
      targetText: null,
      cleanupTarget: null,
    };
  }

  const spellMatch =
    original.match(/\bhow do you spell\s+(.+)$/i) ??
    original.match(/\bspell\s+(?!(?:that|it|this)\b)(?:the word\s+)?(.+)$/i) ??
    original.match(/\bsay\s+(.+?)\s+letter by letter\b/i);
  if (spellMatch || /\bsay it letter by letter\b/.test(normalized)) {
    return {
      intent: 'spell_text',
      speechMode: 'spelling',
      targetText: cleanTarget(spellMatch?.[1] ?? null),
      cleanupTarget: null,
    };
  }

  const readSlowMatch =
    original.match(/\bread\s+(?:this|that|it)?\s*slowly[:\s-]*(.+)$/i) ??
    original.match(/\bsay\s+(?:this|that|it)?\s*slowly[:\s-]*(.+)$/i);
  if (readSlowMatch || /\b(read that slowly|read it slowly|speak slower|slow down)\b/.test(normalized)) {
    return {
      intent: 'read_slowly',
      speechMode: 'slow',
      targetText: cleanTarget(readSlowMatch?.[1] ?? null),
      cleanupTarget: null,
    };
  }

  if (/\b(save as document|save this document|export this|make a word doc|make a pdf|save to file)\b/.test(normalized)) {
    return {
      intent: 'save_document',
      speechMode: 'normal',
      targetText: cleanTarget(original.replace(/.*?\b(?:save as document|save this document|export this|make a word doc|make a pdf|save to file)\b/i, '')),
      cleanupTarget: 'document',
    };
  }

  const cleanupTarget =
    /\bemail\b/.test(normalized) ? 'email'
      : /\blyrics?\b/.test(normalized) ? 'lyrics'
        : /\bscript\b/.test(normalized) ? 'script'
          : /\b(documentation|docs?)\b/.test(normalized) ? 'documentation'
            : /\bnotes?\b/.test(normalized) ? 'notes'
              : /\bdocument\b/.test(normalized) ? 'document'
                : null;
  if (/\b(clean up|clean this up|clean that up|clean it up|cleanup|turn this into|make this into|format this as|polish this)\b/.test(normalized)) {
    return {
      intent: 'cleanup_text',
      speechMode: 'normal',
      targetText: cleanTarget(original.replace(/.*?\b(?:clean up|clean this up|clean that up|clean it up|cleanup|turn this into|make this into|format this as|polish this)\b/i, '')),
      cleanupTarget: cleanupTarget ?? 'notes',
    };
  }

  const dictateMatch =
    original.match(/\bdictate\s+(?:this|a|an)?\s*[:\s-]*(.+)$/i) ??
    original.match(/\btranscribe\s+(?:this|that)?\s*[:\s-]*(.+)$/i);
  if (dictateMatch || /\b(dictate this|transcribe this|speech to text|voice note|write down what i say)\b/.test(normalized)) {
    return {
      intent: /\btranscribe|speech to text|voice note|write down/.test(normalized) ? 'transcribe_text' : 'dictate_text',
      speechMode: 'dictation',
      targetText: cleanTarget(dictateMatch?.[1] ?? null),
      cleanupTarget: cleanupTarget ?? null,
    };
  }

  return { intent: 'unknown', speechMode: 'normal', targetText: null, cleanupTarget: null };
}

export function classifyCoeVoiceDocumentRepeatRequest(text: string): CoeVoiceDocumentRepeatIntent | null {
  const normalized = normalize(text);
  if (!normalized) return null;

  if (/\b(?:can you|could you|would you|please)?\s*spell\s+(?:that|it|this)\s*(?:again|one more time|another time)?\b/.test(normalized)) {
    return 'spell_last';
  }

  if (/\b(?:can you|could you|would you|please)?\s*(?:read|say)\s+(?:that|it|this)\s+back(?:\s+to\s+me)?\s*(?:again|one more time)?\b/.test(normalized)) {
    return 'read_last';
  }

  if (
    /\b(?:do|say|read|repeat)\s+(?:that|it|this)\s+(?:again|one more time|another time)\b/.test(normalized) ||
    /\b(?:one more time|do that one more time|again please|repeat that|repeat it|say that again|say it again)\b/.test(normalized)
  ) {
    return 'repeat_last';
  }

  return null;
}

export function formatSpellingForSpeech(text: string, withPhonetics = false): string {
  const target = text
    .trim()
    .replace(/^[\s"'“”‘’()[\]{}]+/, '')
    .replace(/[\s"'“”‘’()[\]{}]+$/, '')
    .replace(/[.!?,;:]+$/, '');
  if (!target) return '';
  const parts: string[] = [];
  for (const char of target) {
    if (char === ' ') {
      parts.push('space');
      continue;
    }
    const lower = char.toLowerCase();
    if (/[a-z]/.test(lower)) {
      parts.push(withPhonetics ? `${char.toUpperCase()} as in ${NATO[lower]}` : char.toUpperCase());
    } else if (/\d/.test(char)) {
      parts.push(char);
    } else if (char === '-') {
      parts.push('dash');
    } else if (char === '_') {
      parts.push('underscore');
    } else if (char === '.') {
      parts.push('dot');
    } else if (char === '@') {
      parts.push('at');
    } else if (char === '/') {
      parts.push('slash');
    } else if (char === '\\') {
      parts.push('backslash');
    } else {
      parts.push(`${char}`);
    }
  }
  return parts.join(withPhonetics ? '. ... ' : ', ');
}

export function formatSpellingForTts(text: string, withPhonetics = false): string {
  const displayText = formatSpellingForSpeech(text, withPhonetics);
  if (!displayText) return '';
  if (withPhonetics) return displayText.endsWith('.') ? displayText : `${displayText}.`;
  return `${displayText.split(', ').join('. ')}.`;
}

function looksLikeDictationSensitiveText(text: string): boolean {
  return /(?:https?:\/\/|www\.|[A-Z]:\\|\/[A-Za-z0-9_.-]+|[\w.+-]+@[\w.-]+|\d{3}[-.\s]\d{3}[-.\s]\d{4}|[`{}()[\];=<>]|\\)/.test(text);
}

export function coeSpeechModeForText(text: string, currentMode: CoeSpeechMode): CoeSpeechMode {
  const intent = classifyCoeVoiceDocumentRequest(text);
  if (intent.intent === 'spell_text') return 'spelling';
  if (intent.intent === 'dictate_text' || intent.intent === 'transcribe_text') {
    return 'dictation';
  }
  if (intent.intent === 'read_slowly') return 'slow';
  if (looksLikeDictationSensitiveText(text) && currentMode !== 'normal') return 'dictation';
  return currentMode;
}

export function prepareCoeSpeechText(text: string, mode: CoeSpeechMode): string {
  if (mode !== 'dictation') return text;
  return text
    .replace(/https?:\/\//gi, (match) => match.replace('://', ' colon slash slash '))
    .replace(/\./g, ' dot ')
    .replace(/\//g, ' slash ')
    .replace(/\\/g, ' backslash ')
    .replace(/@/g, ' at ')
    .replace(/-/g, ' dash ')
    .replace(/_/g, ' underscore ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function chunkCoeSpeechText(text: string, mode: CoeSpeechMode): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (mode === 'spelling') return [trimmed];
  if (mode === 'normal' && trimmed.length <= 1200) return [trimmed];

  const maxWords = mode === 'dictation' ? 6 : 14;
  const sentences = trimmed
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const segments: string[] = [];
  for (const sentence of sentences.length ? sentences : [trimmed]) {
    const words = sentence.split(/\s+/);
    for (let i = 0; i < words.length; i += maxWords) {
      segments.push(words.slice(i, i + maxWords).join(' '));
    }
  }
  return segments;
}

export function parseDocumentFormat(text: string, fallback: CoeDocumentFormat = 'docx'): CoeDocumentFormat {
  const normalized = normalize(text);
  if (/\b(markdown|md)\b/.test(normalized)) return 'markdown';
  if (/\b(text|txt|plain text)\b/.test(normalized)) return 'txt';
  if (/\b(html|web page)\b/.test(normalized)) return 'html';
  if (/\b(pdf|print)\b/.test(normalized)) return 'print';
  if (/\b(word|docx|document)\b/.test(normalized)) return 'docx';
  return fallback;
}

export function buildCoeDocumentSaveRequest(text: string, snapshot?: Partial<CoeDocumentSnapshot>): CoeDocumentSaveRequest {
  const quoted = text.match(/["']([^"']{1,120})["']/)?.[1]?.trim() ?? null;
  const named = text.match(/\b(?:named|called|filename|file name)\s+([A-Za-z0-9 _.-]{2,120})/i)?.[1]?.trim() ?? null;
  const filename = cleanTarget(quoted ?? named ?? snapshot?.docTitle ?? null);
  return {
    filename,
    format: parseDocumentFormat(text),
    requiresConfirmation: true,
    reason: 'Saving or exporting a document writes to disk and must be confirmed by the user.',
  };
}

export function coeDocumentModeForIntent(intent: CoeVoiceDocumentIntent): CoeSurfacePermissionMode {
  if (intent === 'save_document') return 'do';
  if (intent === 'unknown') return 'ask';
  return 'draft';
}

function clip(value: string, max = 1000): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

export function buildCoeDocumentSafeSummary(snapshot: CoeDocumentSnapshot): string {
  return [
    `Document title: ${snapshot.docTitle || 'Untitled'}.`,
    `Document type: ${snapshot.docType}.`,
    `Mode: ${snapshot.mode}.`,
    `Active document ID: ${snapshot.activeDocId ?? 'none'}.`,
    `Blocks: ${snapshot.blockCount}; messages: ${snapshot.messageCount}.`,
    `Chat input: ${snapshot.chatInput.trim() ? `${snapshot.chatInput.trim().length} chars pending` : 'empty'}.`,
    `Highlighted text: ${snapshot.highlightedText.trim() ? `${snapshot.highlightedText.trim().length} chars selected` : 'none'}.`,
    `Unsaved content possible: ${snapshot.hasUnsavedContent ? 'yes' : 'no'}.`,
    `Export formats: ${snapshot.exportFormats.join(', ')}.`,
  ].join(' ');
}

export function buildCoeVoiceSafeSummary(snapshot: CoeVoiceSnapshot): string {
  return [
    `Voice profiles: ${snapshot.profileCount}; selected profile: ${snapshot.selectedProfileName ?? 'none'}.`,
    `Current Voice Studio view: ${snapshot.selectedView}.`,
    `Trained voice models: ${snapshot.voiceModelCount}; selected model: ${snapshot.selectedVoiceModelName ?? 'none'}.`,
    `Jobs running: extract ${snapshot.extractRunning ? 'yes' : 'no'}, train ${snapshot.trainRunning ? 'yes' : 'no'}, clone ${snapshot.cloneRunning ? 'yes' : 'no'}, sound FX ${snapshot.sfxRunning ? 'yes' : 'no'}.`,
    `Audio device error: ${snapshot.audioDeviceError ?? 'none'}.`,
    `DugBee speech mode: ${snapshot.speechMode}.`,
  ].join(' ');
}

export function buildCoeDocumentPrompt(intent: CoeVoiceDocumentIntent, userIntent: string, snapshot: CoeDocumentSnapshot): string {
  const match = classifyCoeVoiceDocumentRequest(userIntent);
  const target = match.targetText ? `\n\nDictated/source text:\n${clip(match.targetText, 2400)}` : '';
  const current = snapshot.highlightedText.trim()
    ? `\n\nSelected text to use:\n${clip(snapshot.highlightedText.trim(), 1800)}`
    : snapshot.chatInput.trim()
      ? `\n\nPending input to use:\n${clip(snapshot.chatInput.trim(), 1800)}`
      : '';
  const guardrail = 'Do not save, export, overwrite, or claim a file was written. Prepare draft content only unless the user confirms a save/export action.';

  if (intent === 'cleanup_text') {
    const targetKind = match.cleanupTarget ?? 'notes';
    return `${userIntent.trim()}\n\nClean up the dictated text into ${targetKind}. Keep the user's meaning, remove filler words, fix punctuation, and make it easy to paste into Doc Creator. ${guardrail}${target}${current}`;
  }
  if (intent === 'transcribe_text' || intent === 'dictate_text') {
    return `${userIntent.trim()}\n\nPrepare this as a clear transcript/document draft. Add headings only when helpful. Keep names, numbers, addresses, URLs, commands, paths, and code exact. ${guardrail}${target}${current}`;
  }
  if (intent === 'save_document') {
    const saveRequest = buildCoeDocumentSaveRequest(userIntent, snapshot);
    return `${userIntent.trim()}\n\nPrepare a save/export checklist for Doc Creator. Proposed filename: ${saveRequest.filename ?? 'ask the user'}. Proposed format: ${saveRequest.format}. Explicit confirmation is required before any file write or export. Current context: ${buildCoeDocumentSafeSummary(snapshot)}`;
  }
  return `${userIntent.trim()}\n\nAnswer using Doc Creator context. ${guardrail}\n\nCurrent context: ${buildCoeDocumentSafeSummary(snapshot)}`;
}
