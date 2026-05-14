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
];

function isNoise(message: string): boolean {
  return NOISE_PATTERNS.some(p => p.test(message));
}

function push(level: LogEntry['level'], args: any[]) {
  const message = args
    .map(a => {
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch { return String(a); }
    })
    .join(' ');
  if (isNoise(message)) return;
  buffer.push({ level, message, ts: ts() });
  if (buffer.length > MAX_ENTRIES) buffer.shift();
}

export function installConsoleCapture() {
  const origError = console.error.bind(console);
  const origWarn  = console.warn.bind(console);
  const origLog   = console.log.bind(console);
  const origInfo  = console.info.bind(console);

  console.error = (...a) => { origError(...a); push('error', a); };
  console.warn  = (...a) => { origWarn(...a);  push('warn',  a); };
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

