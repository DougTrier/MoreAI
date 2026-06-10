// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

import type { CoeSurfaceAction, CoeSurfacePermissionMode } from './coeSurfaceContract';

export type CoeMusicActionKind =
  | 'ask_music_state'
  | 'draft_lyrics'
  | 'revise_lyrics'
  | 'suggest_styles'
  | 'suggest_title'
  | 'explain_backend_failure'
  | 'start_generation';

export interface CoeMusicSnapshot {
  lyrics: string;
  prompt: string;
  styles: string;
  genreChips: string[];
  vocalStyle: string;
  quality: string;
  title: string;
  bpm: string;
  songKey: string;
  durationSeconds: number;
  guidance: number;
  modelId: string;
  selectedSoundStyleName: string | null;
  selectedVoiceName: string | null;
  engineStatus: 'idle' | 'loading' | 'ready' | 'error';
  engineMessage: string | null;
  modelCached: boolean | null;
  isCreating: boolean;
  createPhase: string | null;
  createError: string | null;
  audioStatus: string | null;
  libraryCount: number;
  selectedSongTitle: string | null;
}

export interface CoeMusicDraftPolicy {
  allowed: boolean;
  needsConfirmation: boolean;
  reason: string;
}

export type CoeMusicDraftTarget = 'lyrics' | 'styles' | 'title';

export const COE_MUSIC_ACTIONS: CoeSurfaceAction[] = [
  {
    id: 'music.ask_state',
    label: 'Ask about Music Studio',
    description: 'Answer questions about the current Music Studio fields, selected model, and engine state.',
    mode: 'ask',
    safety: 'ask',
    humanAliases: ['what am i making', 'what is set up here', 'why did music fail'],
  },
  {
    id: 'music.draft_lyrics',
    label: 'Draft lyrics',
    description: 'Place lyric drafts into the Lyrics field only when empty or after overwrite confirmation.',
    mode: 'draft',
    safety: 'draft',
    humanAliases: ['write lyrics', 'draft lyrics', 'make a song'],
  },
  {
    id: 'music.revise_lyrics',
    label: 'Revise lyrics',
    description: 'Prepare a revised lyric draft that preserves the user intent and requires confirmation before replacing text.',
    mode: 'draft',
    safety: 'draft',
    requiresConfirmation: true,
    humanAliases: ['revise these lyrics', 'rewrite my song', 'improve the chorus'],
  },
  {
    id: 'music.suggest_styles',
    label: 'Suggest styles',
    description: 'Suggest genre tags, style prompts, BPM, mood, and arrangement ideas without starting generation.',
    mode: 'draft',
    safety: 'draft',
    humanAliases: ['suggest styles', 'what genre', 'make it sound like'],
  },
  {
    id: 'music.suggest_title',
    label: 'Suggest title',
    description: 'Suggest song title ideas without overwriting the existing title unless confirmed.',
    mode: 'draft',
    safety: 'draft',
    humanAliases: ['song title', 'name this song', 'title ideas'],
  },
  {
    id: 'music.explain_backend_failure',
    label: 'Explain music backend failure',
    description: 'Explain engine/offline/failure state in plain language and suggest safe next checks.',
    mode: 'guide',
    safety: 'guide',
    humanAliases: ['why did generation fail', 'music engine offline', 'server error'],
  },
  {
    id: 'music.start_generation',
    label: 'Start music generation',
    description: 'Start the Create Track flow only after explicit user confirmation.',
    mode: 'do',
    safety: 'do_confirm',
    requiresConfirmation: true,
    humanAliases: ['create track', 'generate song', 'start generation'],
  },
];

function clean(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function clip(value: string, max = 1000): string {
  return value.length > max ? `${value.slice(0, max - 1)}...` : value;
}

function fieldState(value: string): string {
  const text = clean(value);
  return text ? `${text.length} chars` : 'empty';
}

export function buildCoeMusicSafeSummary(snapshot: CoeMusicSnapshot): string {
  const soundStyle = snapshot.selectedSoundStyleName ?? 'none';
  const voice = snapshot.selectedVoiceName ?? 'default ACE-Step voice';
  const engine = snapshot.engineMessage
    ? `${snapshot.engineStatus} (${clip(snapshot.engineMessage, 180)})`
    : snapshot.engineStatus;
  return [
    `Lyrics: ${fieldState(snapshot.lyrics)}.`,
    `Prompt box: ${fieldState(snapshot.prompt)}.`,
    `Styles: ${fieldState(snapshot.styles)}.`,
    `Genre chips: ${snapshot.genreChips.join(', ')}.`,
    `Title: ${clean(snapshot.title) || 'empty'}.`,
    `Vocal setting: ${snapshot.vocalStyle}.`,
    `Quality: ${snapshot.quality}; duration ${snapshot.durationSeconds}s; guidance ${snapshot.guidance}.`,
    `BPM/key: ${clean(snapshot.bpm) || 'auto'} / ${clean(snapshot.songKey) || 'auto'}.`,
    `Model: ${snapshot.modelId}; cached: ${snapshot.modelCached === null ? 'unknown' : snapshot.modelCached ? 'yes' : 'no'}.`,
    `Sound style: ${soundStyle}; voice profile: ${voice}.`,
    `Engine: ${engine}.`,
    `Create state: ${snapshot.isCreating ? `creating (${snapshot.createPhase ?? 'unknown phase'})` : 'idle'}.`,
    `Last error: ${clean(snapshot.createError) || 'none'}.`,
    `Audio status: ${clean(snapshot.audioStatus) || 'none'}.`,
    `Library: ${snapshot.libraryCount} tracks; selected song: ${snapshot.selectedSongTitle ?? 'none'}.`,
  ].join(' ');
}

export function classifyCoeMusicRequest(text: string): CoeMusicActionKind | 'unknown' {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return 'unknown';
  if (/\b(error|failed|failure|offline|server|backend|engine|not working|won t start)\b/.test(normalized)) return 'explain_backend_failure';
  if (/\b(create|generate|render|make)\b/.test(normalized) && /\b(track|song|music|audio)\b/.test(normalized)) return 'start_generation';
  if (/\b(revise|rewrite|improve|change|edit)\b/.test(normalized) && /\b(lyrics|verse|chorus|song)\b/.test(normalized)) return 'revise_lyrics';
  if (/\b(lyrics|verse|chorus|bridge|song words|write a song|draft a song)\b/.test(normalized)) return 'draft_lyrics';
  if (/\b(style|styles|genre|vibe|mood|bpm|arrangement|sound like|instrumental|vocals)\b/.test(normalized)) return 'suggest_styles';
  if (/\b(title|name this|song name)\b/.test(normalized)) return 'suggest_title';
  if (/\b(what|where|why|current|settings|state|set up)\b/.test(normalized)) return 'ask_music_state';
  return 'unknown';
}

export function coeMusicModeForAction(kind: CoeMusicActionKind): CoeSurfacePermissionMode {
  if (kind === 'ask_music_state') return 'ask';
  if (kind === 'explain_backend_failure') return 'guide';
  if (kind === 'start_generation') return 'do';
  return 'draft';
}

export function canApplyMusicDraft(target: CoeMusicDraftTarget, currentValue: string, confirmed = false): CoeMusicDraftPolicy {
  const occupied = clean(currentValue).length > 0;
  if (!occupied) {
    return {
      allowed: true,
      needsConfirmation: false,
      reason: `${target} field is empty; draft can be placed without replacing user text.`,
    };
  }
  if (confirmed) {
    return {
      allowed: true,
      needsConfirmation: false,
      reason: `User confirmed replacing the existing ${target} text.`,
    };
  }
  return {
    allowed: false,
    needsConfirmation: true,
    reason: `The ${target} field already contains user text. COE must ask before overwriting it.`,
  };
}

export function buildCoeMusicBackendFailureExplanation(snapshot: CoeMusicSnapshot): string {
  if (snapshot.engineStatus === 'ready' && !snapshot.createError) {
    return 'The music engine is currently marked ready. If generation still failed, inspect the last generation log, selected model, LoRA/voice profile, and output settings before retrying.';
  }
  if (snapshot.engineStatus === 'loading') {
    return `The music engine is still loading. Current status: ${snapshot.engineMessage || snapshot.audioStatus || 'starting engine'}. Wait for "Engine ready" before creating audio.`;
  }
  if (snapshot.engineStatus === 'error' || snapshot.createError) {
    return `Music generation is blocked by an engine error. ${snapshot.createError || snapshot.engineMessage || 'No detailed error was captured.'} Safe next checks: confirm the selected ACE-Step model is installed or cached, restart the audio engine, and try lyrics-only drafting through Ollama if the audio backend is unavailable.`;
  }
  return 'The music engine is not loaded yet. Music Studio can still draft lyrics and style prompts, but Create Track requires the ACE-Step engine to be loaded and confirmed by the user.';
}

export function buildCoeMusicDraftPrompt(kind: CoeMusicActionKind, userIntent: string, snapshot: CoeMusicSnapshot): string {
  const summary = buildCoeMusicSafeSummary(snapshot);
  const existingLyrics = clean(snapshot.lyrics) ? `\n\nExisting lyrics to preserve unless the user approves a replacement:\n${clip(snapshot.lyrics, 1800)}` : '';
  const existingStyles = clean(snapshot.styles) ? `\n\nExisting style prompt:\n${clip(snapshot.styles, 600)}` : '';
  const guardrail = 'Do not start generation, export audio, overwrite fields, or claim audio was created. Draft only. Existing lyrics/styles/title require user confirmation before replacement.';

  if (kind === 'explain_backend_failure') {
    return `${buildCoeMusicBackendFailureExplanation(snapshot)}\n\nContext: ${summary}`;
  }
  if (kind === 'revise_lyrics') {
    return `${userIntent.trim()}\n\nRevise the current lyrics while preserving the user's intent, emotional direction, song structure, and any memorable lines. Output complete lyrics only, with section labels in square brackets. ${guardrail}${existingLyrics}${existingStyles}`;
  }
  if (kind === 'suggest_styles') {
    return `${userIntent.trim()}\n\nSuggest concise Music Studio settings: genre tags, style prompt, BPM range, vocal direction, and 3 arrangement ideas. Keep it short and actionable. ${guardrail}\n\nCurrent context: ${summary}`;
  }
  if (kind === 'suggest_title') {
    return `${userIntent.trim()}\n\nSuggest 10 song titles. Favor titles that match the current lyrics/styles. Do not overwrite the title field without confirmation. Current context: ${summary}${existingLyrics}${existingStyles}`;
  }
  if (kind === 'start_generation') {
    return `${userIntent.trim()}\n\nPrepare a Create Track checklist only. Confirm lyrics, styles, title, quality, model, duration, vocal setting, and engine readiness. Do not start generation until the user presses Create Track. Current context: ${summary}`;
  }
  if (kind === 'draft_lyrics') {
    return `${userIntent.trim()}\n\nWrite a complete song with real lyric lines. Use section labels in square brackets, then 4 concise lines per main section. Output only the lyrics. ${guardrail}${existingStyles}`;
  }
  return `${userIntent.trim()}\n\nAnswer using the current Music Studio context only. ${guardrail}\n\nCurrent context: ${summary}`;
}
