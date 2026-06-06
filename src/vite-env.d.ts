// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/// <reference types="vite/client" />

// ── Web Speech API — not yet in TypeScript's bundled DOM lib ──────────────────

interface SpeechRecognitionResultAlt {
  readonly transcript: string;
  readonly confidence: number;
}

interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  item(index: number): SpeechRecognitionResultAlt;
  [index: number]: SpeechRecognitionResultAlt;
}

interface SpeechRecognitionResultList {
  readonly length: number;
  item(index: number): SpeechRecognitionResult;
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionEvent extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent extends Event {
  readonly error: string;
  readonly message: string;
}

interface SpeechRecognition extends EventTarget {
  continuous: boolean;
  grammars: unknown;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  serviceURI: string;
  abort(): void;
  start(): void;
  stop(): void;
  onaudioend:   ((this: SpeechRecognition, ev: Event) => unknown) | null;
  onaudiostart: ((this: SpeechRecognition, ev: Event) => unknown) | null;
  onend:        ((this: SpeechRecognition, ev: Event) => unknown) | null;
  onerror:      ((this: SpeechRecognition, ev: SpeechRecognitionErrorEvent) => unknown) | null;
  onnomatch:    ((this: SpeechRecognition, ev: SpeechRecognitionEvent) => unknown) | null;
  onresult:     ((this: SpeechRecognition, ev: SpeechRecognitionEvent) => unknown) | null;
  onsoundend:   ((this: SpeechRecognition, ev: Event) => unknown) | null;
  onsoundstart: ((this: SpeechRecognition, ev: Event) => unknown) | null;
  onspeechend:  ((this: SpeechRecognition, ev: Event) => unknown) | null;
  onspeechstart:((this: SpeechRecognition, ev: Event) => unknown) | null;
  onstart:      ((this: SpeechRecognition, ev: Event) => unknown) | null;
}

declare var SpeechRecognition: {
  prototype: SpeechRecognition;
  new(): SpeechRecognition;
};

declare var webkitSpeechRecognition: {
  prototype: SpeechRecognition;
  new(): SpeechRecognition;
};
