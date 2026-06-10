// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * consoleCapture.ts — Structured Debug Context Buffer
 *
 * Intercepts console.error / console.warn / console.log and keeps a ring
 * buffer of the last MAX_ENTRIES. Call buildDebugContext() to get a
 * structured block ready for prompt injection.
 *
 * Philosophy: NEVER auto-inject. User explicitly clicks "Attach Debug Context."
 */

import { redactPreciseLocationText } from './coeLocationContext';

const MAX_ENTRIES = 100;

export interface LogEntry {
  level: 'error' | 'warn' | 'log' | 'info';
  message: string;
  ts: string; // "HH:MM:SS"
}

const buffer: LogEntry[] = [];

function ts(): string {
  return new Date().toISOString().replace('T', ' ').substring(11, 19);
}

// Tauri framework internals that are noise, not real errors
const NOISE_PATTERNS = [
  /ipc.*fallback/i,
  /postmessage.*ipc/i,
  /tauri.*protocol/i,
  /custom protocol.*fail/i,
  /\[tauri\]/i,
  /tauri:\/\//i,
  /couldn.t find callback id/i,
];

function isNoise(message: string): boolean {
  return NOISE_PATTERNS.some(p => p.test(message));
}

// Strip ANSI/VT100 escape sequences so terminal color codes from Vite, Cargo,
// and other CLI tools don't appear as replacement-character boxes in the UI.
// eslint-disable-next-line no-control-regex
const ANSI_RE = /[\x1b\x9b](?:[@-Z\\-_]|\[[0-9;]*[A-Za-z]|\][^\x07]*\x07)/g;
function stripAnsi(s: string): string {
  // Also strip bare non-printable control characters (NUL, BEL, BS, etc.)
  // eslint-disable-next-line no-control-regex
  return s.replace(ANSI_RE, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function push(level: LogEntry['level'], args: any[]) {
  const message = redactPreciseLocationText(stripAnsi(
    args
      .map(a => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch { return String(a); }
      })
      .join(' ')
  ));
  if (isNoise(message)) return;
  buffer.push({ level, message, ts: ts() });
  if (buffer.length > MAX_ENTRIES) buffer.shift();
}

export function installConsoleCapture() {
  const origError = console.error.bind(console);
  const origWarn  = console.warn.bind(console);
  const origLog   = console.log.bind(console);
  const origInfo  = console.info.bind(console);

  // Suppress known framework noise from the console entirely (not just the buffer).
  // origWarn/origError are called only when the message is not noise.
  console.error = (...a) => { if (!isNoise(a.map(String).join(' '))) origError(...a); push('error', a); };
  console.warn  = (...a) => { if (!isNoise(a.map(String).join(' '))) origWarn(...a);  push('warn',  a); };
  console.log   = (...a) => { origLog(...a);   push('log',   a); };
  console.info  = (...a) => { origInfo(...a);  push('info',  a); };

  window.addEventListener('error', e => {
    push('error', [`[Uncaught] ${e.error?.stack ?? e.message ?? String(e)}`]);
  });

  window.addEventListener('unhandledrejection', e => {
    push('error', [`[Promise] ${e.reason?.stack ?? String(e.reason ?? 'Unhandled rejection')}`]);
  });
}

export interface DebugContextSummary {
  errorCount: number;
  warnCount: number;
  logCount: number;
}

export function getLogSummary(): DebugContextSummary {
  return {
    errorCount: buffer.filter(e => e.level === 'error').length,
    warnCount:  buffer.filter(e => e.level === 'warn').length,
    logCount:   buffer.filter(e => e.level === 'log' || e.level === 'info').length,
  };
}

export function buildDebugContext(maxEntries = 40): string {
  const recent = buffer.slice(-maxEntries);
  const errors  = recent.filter(e => e.level === 'error').map(e => `[${e.ts}] ${e.message}`);
  const warnings = recent.filter(e => e.level === 'warn').map(e => `[${e.ts}] ${e.message}`);
  const logs    = recent.filter(e => e.level === 'log' || e.level === 'info').slice(-10).map(e => `[${e.ts}] ${e.message}`);

  const ctx = {
    debug_context: {
      recent_errors:   errors.length   > 0 ? errors   : null,
      recent_warnings: warnings.length > 0 ? warnings : null,
      recent_logs:     logs.length     > 0 ? logs     : null,
      environment: {
        platform: 'tauri',
        mode: import.meta.env.MODE ?? 'production',
      },
    },
  };

  return '```json\n' + JSON.stringify(ctx, null, 2) + '\n```';
}

export function clearLogs() {
  buffer.length = 0;
}
