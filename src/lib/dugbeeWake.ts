// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

export interface DugBeeWakeMatch {
  rest: string;
  wakePhrase: string;
  fuzzy: boolean;
}

const LEADING_WAKE_FILLERS = new Set(['hey', 'hi', 'hello', 'please']);

export const DUGBEE_WAKE_ALIASES = [
  'dugbee',
  'dug bee',
  'dugbe',
  'dug be',
  'dugg bee',
  'dougbee',
  'doug bee',
  'dougbe',
  'doug be',
  'doug b',
  'dougie bee',
  'dugby',
  'dougby',
  'duggy bee',
  'duggie bee',
  'dug b',
  'dubbee',
  'dub bee',
  'dubbe',
  'duck b',
  'duckbee',
  'duck bee',
  'dogbee',
  'dog bee',
  'doggy bee',
  'duffbee',
  'duff bee',
  'duffy bee',
  'more ai',
  'coe',
  'c o e',
  'cognitive operating environment',
  'the bee',
].sort((a, b) => b.length - a.length);

export const DUGBEE_WAKE_POSITIVE_EXAMPLES = [
  'DugBee open chat',
  'Dug Bee what is the news',
  'Doug Bee go to IDE',
  'Doug B open settings',
  'Doggy Bee what page am I on',
  'dugg bee continue',
  'Duff Bee use ChatGPT',
  'DugBee use DeepSeek',
];

export const DUGBEE_WAKE_NEGATIVE_EXAMPLES = [
  'busy bee open the notes',
  'honey bee search the web',
  'queen bee tell me a joke',
  'spelling bee read response one',
  'let it be',
  'ok',
  'okay',
  'ok open chat',
  'okay use deepseek',
];

const WAKE_COMMAND_RE = /^(?:open|launch|start|run|close|stop|mute|unmute|pull up|go to|take me to|bring me to|send me to|switch to|navigate to|show|show me|set|add|create|make|remind me|wake me|find|search|search for|read|speak|say|use|try|ask|tell|what|whats|what's|check|continue|can you|could you|would you|please)\b/;

export function normalizeDugBeeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function aliasToRegexSource(alias: string): string {
  return alias.split(/\s+/).map(escapeRegex).join(String.raw`\s*`);
}

const DUGBEE_WAKE_ALIAS_RE = new RegExp(
  String.raw`\b(?:${DUGBEE_WAKE_ALIASES.map(aliasToRegexSource).join('|')})\b`,
  'gi',
);

const DUGBEE_WAKE_PREFIX_RE = new RegExp(
  String.raw`^\s*(?:(?:hey|hi|hello|please)[\s,;:.-]+)?(?:${DUGBEE_WAKE_ALIASES.map(aliasToRegexSource).join('|')})[\s,;:.-]+`,
  'i',
);

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return b.length;
  if (!b) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, index) => index);
  const curr = Array.from({ length: b.length + 1 }, () => 0);
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + cost,
      );
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length] ?? 99;
}

function isCloseDugBeeFirstWord(word: string, rest: string): boolean {
  if (!word) return false;
  if (['dug', 'dugg', 'doug', 'dog', 'doggy', 'duck', 'dub', 'duff', 'duffy', 'dougie', 'duggy', 'duggie'].includes(word)) return true;
  if (/^du[a-z]{1,4}$/.test(word)) return true;
  if (levenshteinDistance(word, 'dug') <= 1) return true;
  if (levenshteinDistance(word, 'doug') <= 1) return true;
  if (levenshteinDistance(word, 'duff') <= 1) return true;
  if (word === 'bug') return WAKE_COMMAND_RE.test(rest);
  return false;
}

export function matchDugBeeAddressPrefix(text: string): DugBeeWakeMatch | null {
  const normalized = normalizeDugBeeText(text);
  if (!normalized) return null;

  const rawWords = normalized.split(/\s+/);
  let start = 0;
  while (start < rawWords.length && start < 2 && LEADING_WAKE_FILLERS.has(rawWords[start])) {
    start += 1;
  }
  const words = rawWords.slice(start);
  const candidate = words.join(' ');
  if (!candidate) return null;

  for (const alias of DUGBEE_WAKE_ALIASES) {
    if (candidate === alias) {
      return { rest: '', wakePhrase: alias, fuzzy: false };
    }
    if (candidate.startsWith(`${alias} `)) {
      return { rest: candidate.slice(alias.length + 1).trim(), wakePhrase: alias, fuzzy: false };
    }
  }

  const twoWordBee = candidate.match(/^([a-z]{2,8})\s+(?:bee|be)(?:\s+(.+))?$/);
  if (twoWordBee) {
    const first = twoWordBee[1] ?? '';
    const rest = (twoWordBee[2] ?? '').trim();
    if (isCloseDugBeeFirstWord(first, rest)) {
      return { rest, wakePhrase: `${first} bee`, fuzzy: true };
    }
  }

  return null;
}

export function stripDugBeeAddressFromText(text: string): string {
  const direct = text.replace(DUGBEE_WAKE_PREFIX_RE, '').trim();
  if (direct !== text.trim()) return direct || text.trim();
  const match = matchDugBeeAddressPrefix(text);
  return match ? (match.rest || text.trim()) : text.trim();
}

export function hasDugBeeWakePhrase(text: string): boolean {
  return matchDugBeeAddressPrefix(text) !== null;
}

export function isDugBeeWakeOnly(text: string): boolean {
  const match = matchDugBeeAddressPrefix(text);
  return Boolean(match && !match.rest);
}

export function canonicalizeDugBeeWakeText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return text;
  const direct = trimmed.replace(DUGBEE_WAKE_PREFIX_RE, 'DugBee ');
  if (direct !== trimmed) return direct.replace(/\s+/g, ' ').trim();
  const match = matchDugBeeAddressPrefix(trimmed);
  if (match) return match.rest ? `DugBee ${match.rest}` : 'DugBee';
  return trimmed.replace(DUGBEE_WAKE_ALIAS_RE, 'DugBee').replace(/\s+/g, ' ').trim();
}

export function isDugBeeContinuationReply(text: string): boolean {
  const normalized = normalizeDugBeeText(stripDugBeeAddressFromText(text));
  if (!normalized) return false;
  if ([
    'ok',
    'okay',
    'yes',
    'yeah',
    'yep',
    'sure',
    'do it',
    'do that',
    'go ahead',
    'continue',
    'use that',
    'use it',
    'try it',
    'give it a try',
    'that one',
    'sounds good',
    'yes please',
    'please',
  ].includes(normalized)) {
    return true;
  }
  return /^(?:yes|yeah|yep|sure|ok|okay|please)\s+(?:use|try|send to|route to)\s+/.test(normalized);
}
