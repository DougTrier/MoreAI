import {
  hasDugBeeWakePhrase,
  isDugBeeWakeOnly,
  normalizeDugBeeText,
  stripDugBeeAddressFromText,
} from './dugbeeWake';

export const DUGBEE_QUIET_STORAGE_KEY = 'dugbee_quiet_until_wake';
export const DUGBEE_LEGACY_MUTE_STORAGE_KEY = 'bee_muted';
export const DUGBEE_STARTUP_QUIET_COMPAT_STORAGE_KEY = 'coe_startup_welcome_quiet';
export const DUGBEE_QUIET_CHANGED_EVENT = 'dugbee:quiet-state-changed';
export const DUGBEE_CANCEL_SPEECH_EVENT = 'dugbee:cancel-speech';

export interface DugBeeQuietStateChange {
  quiet: boolean;
  source: string;
  at: number;
}

type StorageReader = (key: string) => string | null | undefined;
type StorageWriter = (key: string, value: string) => void;

const QUIET_PATTERNS = [
  /\b(?:dugbee\s+)?(?:be\s+)?quiet\b/,
  /\b(?:dugbee\s+)?(?:stay\s+)?silent\b/,
  /\b(?:dugbee\s+)?stop\s+(?:talking|speaking|narrating|commentary)\b/,
  /\b(?:dugbee\s+)?turn\s+off\s+(?:your\s+)?(?:voice|speech|commentary|banter)\b/,
  /\b(?:dugbee\s+)?mute\b/,
  /\bmute\s+(?:dugbee|the\s+bee|bee)\b/,
  /\b(?:shush|hush)\b/,
  /\bnot\s+now\s+(?:dugbee|bee)\b/,
];

const WAKE_PATTERNS = [
  /\b(?:talk|speak|start\s+talking|come\s+back|wake\s+up|unmute|turn\s+(?:your\s+)?voice\s+back\s+on|you\s+can\s+talk)\b/,
  /\b(?:dugbee|the\s+bee|bee)\s+(?:talk|speak|wake|unmute|come\s+back)\b/,
];

export function readDugBeeQuietState(read?: StorageReader): boolean {
  const reader = read ?? ((key: string) => {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  });
  return reader(DUGBEE_QUIET_STORAGE_KEY) === 'true'
    || reader(DUGBEE_LEGACY_MUTE_STORAGE_KEY) === 'true'
    || reader(DUGBEE_STARTUP_QUIET_COMPAT_STORAGE_KEY) === 'true';
}

export function writeDugBeeQuietState(
  quiet: boolean,
  source = 'unknown',
  write?: StorageWriter,
): DugBeeQuietStateChange {
  const writer = write ?? ((key: string, value: string) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  });
  writer(DUGBEE_QUIET_STORAGE_KEY, String(quiet));
  writer(DUGBEE_LEGACY_MUTE_STORAGE_KEY, String(quiet));
  writer(DUGBEE_STARTUP_QUIET_COMPAT_STORAGE_KEY, String(quiet));
  const detail: DugBeeQuietStateChange = { quiet, source, at: Date.now() };
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<DugBeeQuietStateChange>(DUGBEE_QUIET_CHANGED_EVENT, { detail }));
    if (quiet) {
      window.dispatchEvent(new CustomEvent(DUGBEE_CANCEL_SPEECH_EVENT, { detail }));
    }
  }
  return detail;
}

export function isDugBeeQuietRequest(text: string): boolean {
  const normalized = normalizeDugBeeText(text);
  const stripped = normalizeDugBeeText(stripDugBeeAddressFromText(text));
  return QUIET_PATTERNS.some(pattern => pattern.test(normalized) || pattern.test(stripped));
}

export function isDugBeeWakeFromQuietRequest(text: string): boolean {
  const normalized = normalizeDugBeeText(text);
  const stripped = normalizeDugBeeText(stripDugBeeAddressFromText(text));
  if (isDugBeeWakeOnly(text)) return true;
  if (hasDugBeeWakePhrase(text) && !isDugBeeQuietRequest(text)) return true;
  return WAKE_PATTERNS.some(pattern => pattern.test(normalized) || pattern.test(stripped));
}

export function shouldSuppressDugBeeProactiveOutput(read?: StorageReader): boolean {
  return readDugBeeQuietState(read);
}
