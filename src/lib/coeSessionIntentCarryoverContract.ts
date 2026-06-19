import {
  classifyLocationRequest,
  redactPreciseLocationText,
  sanitizeLocationContextForMemory,
  type LocationContext,
  type LocationSource,
} from './coeLocationContext';
import type {
  CoeLiveContextTool,
  CoeLiveContextTopic,
  CoeRecentLiveIntent,
} from './coeLiveContextContract';

export type CoeSessionIntentTopic =
  | CoeLiveContextTopic
  | 'location'
  | 'coding'
  | 'app'
  | 'voice_document';

export type CoeSessionIntentTool =
  | CoeLiveContextTool
  | 'location.current'
  | 'location.zip'
  | 'location.area_code'
  | 'coding.context'
  | 'coding.audit'
  | 'coding.fix'
  | 'app.navigation'
  | 'app.surface_awareness'
  | 'voice.spell_text'
  | 'voice.dictation'
  | 'voice.read_slowly'
  | 'voice.save_document'
  | 'voice.speech_mode';

export type CoeSessionIntentSource =
  | 'live_context'
  | 'location_context'
  | 'chat_bridge'
  | 'coe_awareness'
  | 'quick_nav'
  | 'quick_nav_unknown'
  | 'voice_document'
  | 'capability_broker'
  | 'inferred';

export type CoeSessionIntentPrivacy =
  | 'none'
  | 'city_state'
  | 'session_only'
  | 'precise_redacted';

export interface CoeSessionIntentSummary {
  topic: CoeSessionIntentTopic;
  tool: CoeSessionIntentTool;
  locationRef: string;
  resolvedAt: string;
  source: CoeSessionIntentSource;
  carryoverSafe: boolean;
  privacy: CoeSessionIntentPrivacy;
  label?: string;
  tab?: string;
  dayOffset?: number;
  forecastDays?: number;
  sportsLeague?: string | null;
  sportsTeam?: string | null;
}

export interface BuildSessionIntentSummaryInput {
  topic: CoeSessionIntentTopic;
  tool: CoeSessionIntentTool;
  source: CoeSessionIntentSource;
  locationContext?: LocationContext | null;
  locationRef?: string;
  label?: string;
  tab?: string;
  resolvedAt?: string;
  carryoverSafe?: boolean;
  dayOffset?: number;
  forecastDays?: number;
  sportsLeague?: string | null;
  sportsTeam?: string | null;
}

export interface CoeCarryoverResolution {
  kind:
    | 'none'
    | 'clear'
    | 'weather_followup'
    | 'location_followup'
    | 'coding_followup'
    | 'news_followup'
    | 'events_followup'
    | 'sports_followup'
    | 'app_followup'
    | 'voice_document_followup';
  inheritsFrom: CoeSessionIntentSummary | null;
  reason: string;
  topic?: CoeSessionIntentTopic;
  tool?: CoeSessionIntentTool;
}

const LIVE_CONTEXT_TOOLS = new Set<CoeSessionIntentTool>([
  'weather.current',
  'weather.forecast',
  'weather.precipitation_risk',
  'weather.jacket_judgment',
  'weather.alerts',
  'news.topics_today',
  'news.local_events',
  'news.location_search',
  'sports.scoreboard',
]);

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function privacyForContext(context: LocationContext | null | undefined): CoeSessionIntentPrivacy {
  if (!context || context.source === 'unknown') return 'none';
  if (context.source === 'os_geolocation' || typeof context.lat === 'number' || typeof context.lon === 'number') {
    return 'precise_redacted';
  }
  if (context.sessionOnly || context.source === 'manual_query') return 'session_only';
  return 'city_state';
}

export function sanitizeIntentLocationRef(value: string | null | undefined): string {
  const redacted = redactPreciseLocationText(value ?? '')
    .replace(/\b\d{5}(?:-\d{4})?\b/g, '[redacted-zip]')
    .replace(/\s+/g, ' ')
    .trim();
  return redacted || 'unknown';
}

export function buildSessionLocationRef(context: LocationContext | null | undefined, fallback?: string): string {
  const safe = sanitizeLocationContextForMemory(context);
  const cityState = [safe?.city, safe?.state].filter(Boolean).join(', ');
  const sourceLabel = contextSourceLabel(safe?.source);
  return sanitizeIntentLocationRef(cityState || safe?.label || fallback || sourceLabel);
}

export function contextSourceLabel(source: LocationSource | undefined): string {
  if (source === 'saved_profile') return 'saved location profile';
  if (source === 'os_geolocation') return 'permissioned current location';
  if (source === 'manual_query') return 'manual location for this request';
  if (source === 'ip_fallback') return 'low-confidence IP location';
  return 'unknown';
}

export function sessionIntentToolForLocationIntent(intent: 'location:zip' | 'location:current' | 'location:area_code'): CoeSessionIntentTool {
  if (intent === 'location:zip') return 'location.zip';
  if (intent === 'location:area_code') return 'location.area_code';
  return 'location.current';
}

export function buildSessionIntentSummary(input: BuildSessionIntentSummaryInput): CoeSessionIntentSummary {
  return {
    topic: input.topic,
    tool: input.tool,
    locationRef: input.locationRef
      ? sanitizeIntentLocationRef(input.locationRef)
      : buildSessionLocationRef(input.locationContext),
    resolvedAt: input.resolvedAt ?? nowIso(),
    source: input.source,
    carryoverSafe: input.carryoverSafe !== false,
    privacy: privacyForContext(input.locationContext),
    label: input.label?.trim() || undefined,
    tab: input.tab?.trim() || undefined,
    dayOffset: input.dayOffset,
    forecastDays: input.forecastDays,
    sportsLeague: input.sportsLeague,
    sportsTeam: input.sportsTeam,
  };
}

export function pushSessionIntent(
  history: CoeSessionIntentSummary[],
  next: CoeSessionIntentSummary | null | undefined,
  limit = 3,
): CoeSessionIntentSummary[] {
  if (!next || !next.carryoverSafe) return history.slice(0, limit);
  return [next, ...history].slice(0, Math.max(1, limit));
}

export function clearSessionIntentsForNewSession(
  previousSessionId: string | null | undefined,
  nextSessionId: string | null | undefined,
  history: CoeSessionIntentSummary[],
): CoeSessionIntentSummary[] {
  if (previousSessionId && nextSessionId && previousSessionId !== nextSessionId) return [];
  return history;
}

function explicitTopicForText(text: string): CoeSessionIntentTopic | null {
  const normalized = normalizeText(text);
  if (!normalized) return null;
  if (classifyLocationRequest(text)) return 'location';
  if (/\b(weather|temperature|forecast|outside|rain|raining|snow|snowing|umbrella|jacket|coat|hoodie|wind|humidity|degrees|outlook)\b/.test(normalized)) {
    return 'weather';
  }
  if (/\b(news|headlines|top stories|important news topics|what happened today)\b/.test(normalized)) return 'news';
  if (/\b(events|things to do|what is happening|what's happening|happening at|happening near|going on near)\b/.test(normalized)) return 'events';
  if (/\b(score|scores|game|match|playing|play|final|won|winning|schedule|nfl|nba|mlb|nhl|wnba|football|baseball|basketball|hockey)\b/.test(normalized)) return 'sports';
  if (/\b(code|coding|ide|monaco|file|function|component|audit|bug|fix|test|build|typescript|rust|python|node)\b/.test(normalized)) return 'coding';
  if (/\b(take me to|go to|open|navigate|button|screen|tab|workspace|settings|manual)\b/.test(normalized)) return 'app';
  if (/\b(spell|dictate|transcribe|read slowly|save.*document|write.*document)\b/.test(normalized)) return 'voice_document';
  return null;
}

function isAmbiguousContinuation(text: string): boolean {
  const normalized = normalizeText(text);
  return /\b(what about|how about|and then|after that|day after|tomorrow|what else|anything else|more|continue|keep going|same place|there)\b/.test(normalized);
}

export function shouldClearCarryoverForExplicitTopic(text: string, history: CoeSessionIntentSummary[]): boolean {
  const explicitTopic = explicitTopicForText(text);
  const latest = history.find((intent) => intent.carryoverSafe);
  return Boolean(explicitTopic && latest && explicitTopic !== latest.topic);
}

function kindForTopic(topic: CoeSessionIntentTopic): CoeCarryoverResolution['kind'] {
  if (topic === 'weather') return 'weather_followup';
  if (topic === 'location') return 'location_followup';
  if (topic === 'coding') return 'coding_followup';
  if (topic === 'news') return 'news_followup';
  if (topic === 'events') return 'events_followup';
  if (topic === 'sports') return 'sports_followup';
  if (topic === 'app') return 'app_followup';
  return 'voice_document_followup';
}

export function classifyCarryoverRequest(text: string, history: CoeSessionIntentSummary[]): CoeCarryoverResolution {
  const usableHistory = history.filter((intent) => intent.carryoverSafe).slice(0, 3);
  const latest = usableHistory[0] ?? null;
  if (!latest) {
    return { kind: 'none', inheritsFrom: null, reason: 'No recent resolved intents are available.' };
  }
  if (shouldClearCarryoverForExplicitTopic(text, usableHistory)) {
    return { kind: 'clear', inheritsFrom: null, reason: 'The user named a new explicit topic.' };
  }
  if (!isAmbiguousContinuation(text)) {
    return { kind: 'none', inheritsFrom: null, reason: 'The request is not an ambiguous follow-up.' };
  }
  return {
    kind: kindForTopic(latest.topic),
    inheritsFrom: latest,
    reason: 'Ambiguous follow-up inherits the most recent carryover-safe intent.',
    topic: latest.topic,
    tool: latest.tool,
  };
}

export function isLiveContextIntentSummary(summary: CoeSessionIntentSummary): summary is CoeSessionIntentSummary & {
  topic: CoeLiveContextTopic;
  tool: CoeLiveContextTool;
} {
  return LIVE_CONTEXT_TOOLS.has(summary.tool);
}

export function toRecentLiveIntents(history: CoeSessionIntentSummary[]): CoeRecentLiveIntent[] {
  return history
    .filter(isLiveContextIntentSummary)
    .map((intent) => ({
      topic: intent.topic,
      tool: intent.tool,
      locationRef: intent.locationRef,
      resolvedAt: intent.resolvedAt,
      dayOffset: intent.dayOffset,
      forecastDays: intent.forecastDays,
      sportsLeague: intent.sportsLeague,
      sportsTeam: intent.sportsTeam,
    }));
}

export function inferSessionIntentFromText(text: string, tab?: string): CoeSessionIntentSummary | null {
  const normalized = normalizeText(text);
  if (!normalized) return null;

  const locationIntent = classifyLocationRequest(text);
  if (locationIntent) {
    return buildSessionIntentSummary({
      topic: 'location',
      tool: sessionIntentToolForLocationIntent(locationIntent),
      source: 'inferred',
      label: locationIntent,
      tab,
    });
  }

  if (/\b(audit|review|inspect|scan)\b/.test(normalized) && /\b(code|repo|file|project|ide|monaco|build|runtime)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'coding', tool: 'coding.audit', source: 'inferred', label: text, tab });
  }
  if (/\b(fix|repair|patch|debug|error|bug|failing|broken)\b/.test(normalized) && /\b(code|file|component|build|test|runtime|ide|monaco|app)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'coding', tool: 'coding.fix', source: 'inferred', label: text, tab });
  }
  if (/\b(code|coding|ide|monaco|typescript|rust|python|node|function|component|module|build|test)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'coding', tool: 'coding.context', source: 'inferred', label: text, tab });
  }
  if (/\b(news|headlines|top stories|important news topics|what happened today)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'news', tool: 'news.topics_today', source: 'inferred', label: text, tab });
  }
  if (/\b(events|things to do|what is happening|what's happening|happening near|going on near)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'events', tool: 'news.local_events', source: 'inferred', label: text, tab });
  }
  if (/\b(score|scores|game|match|playing|play|final|won|winning|schedule|nfl|nba|mlb|nhl|wnba|football|baseball|basketball|hockey)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'sports', tool: 'sports.scoreboard', source: 'inferred', label: text, tab });
  }
  if (/\b(take me to|go to|open|navigate)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'app', tool: 'app.navigation', source: 'inferred', label: text, tab });
  }
  if (/\b(spell)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'voice_document', tool: 'voice.spell_text', source: 'inferred', label: text, tab });
  }
  if (/\b(dictate|transcribe)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'voice_document', tool: 'voice.dictation', source: 'inferred', label: text, tab });
  }
  if (/\b(read slowly|slowly read)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'voice_document', tool: 'voice.read_slowly', source: 'inferred', label: text, tab });
  }
  if (/\b(save.*document|write.*document|create.*document)\b/.test(normalized)) {
    return buildSessionIntentSummary({ topic: 'voice_document', tool: 'voice.save_document', source: 'inferred', label: text, tab });
  }
  return null;
}

export function buildRecentIntentPromptBlock(history: CoeSessionIntentSummary[] | null | undefined): string {
  const recent = (history ?? []).filter((intent) => intent.carryoverSafe).slice(0, 3);
  if (recent.length === 0) return '';
  const lines = recent.map((intent) => {
    const label = intent.label ? `; label=${sanitizeIntentLocationRef(intent.label)}` : '';
    const tab = intent.tab ? `; tab=${intent.tab}` : '';
    const sports = intent.topic === 'sports'
      ? `; league=${intent.sportsLeague ?? 'unknown'}; team=${intent.sportsTeam ?? intent.locationRef}`
      : '';
    return `- ${intent.tool} (${intent.topic}); locationRef=${intent.locationRef}; source=${intent.source}; resolvedAt=${intent.resolvedAt}${label}${tab}${sports}`;
  });
  return `

Recent resolved user intents (newest first, max 3):
${lines.join('\n')}
Use this only for ambiguous follow-ups like "what about tomorrow", "and the day after", "what else", or "continue". Explicit new topics override carryover. Do not reveal precise private location; locationRef is already redacted for prompt safety.`;
}
