export const COE_LOCATION_CONTEXT_EVENT = 'coe:location-context-changed';

export type LocationSource =
  | 'saved_profile'
  | 'os_geolocation'
  | 'manual_query'
  | 'ip_fallback'
  | 'unknown';

export type LocationConfidence = 'exact' | 'high' | 'medium' | 'low' | 'unknown';

export interface SavedLocationProfile {
  homeZip: string;
  city: string;
  state: string;
  country: string;
  timezone: string;
  latitude?: number | null;
  longitude?: number | null;
  allowPreciseStorage: boolean;
  savedAt: string;
}

export interface LocationContext {
  source: LocationSource;
  confidence: LocationConfidence;
  verifiedAt: string;
  lat?: number;
  lon?: number;
  accuracyMeters?: number;
  city?: string;
  state?: string;
  country?: string;
  zip?: string;
  timezone?: string;
  label?: string;
  expiresAt?: string;
  sessionOnly?: boolean;
  userApprovedStorage?: boolean;
}

export interface LocationAnswer {
  intent: 'location:zip' | 'location:current' | 'location:area_code';
  response: string;
  source: LocationSource;
  confidence: LocationConfidence;
}

export interface GeoToolResult {
  tool: 'geo.resolve_place' | 'geo.reverse_geocode' | 'geo.lookup_zip' | 'geo.lookup_area_code';
  status: 'ok' | 'ambiguous' | 'needs_provider' | 'not_found';
  confidence: LocationConfidence;
  summary: string;
  context?: Partial<LocationContext>;
  regions?: string[];
}

const SOURCE_RANK: Record<LocationSource, number> = {
  saved_profile: 100,
  os_geolocation: 85,
  manual_query: 70,
  ip_fallback: 25,
  unknown: 0,
};

const CONFIDENCE_RANK: Record<LocationConfidence, number> = {
  exact: 5,
  high: 4,
  medium: 3,
  low: 2,
  unknown: 1,
};

const AREA_CODE_REGIONS: Record<string, string[]> = {
  '212': ['Manhattan, New York City'],
  '315': ['Central New York'],
  '332': ['Manhattan, New York City overlay'],
  '347': ['New York City outer boroughs overlay'],
  '516': ['Nassau County, New York'],
  '585': ['Rochester and western New York'],
  '607': ['Southern Tier and parts of central New York'],
  '631': ['Suffolk County, New York'],
  '646': ['Manhattan, New York City overlay'],
  '716': ['Buffalo and western New York'],
  '718': ['New York City outer boroughs'],
  '845': ['Hudson Valley, New York'],
  '914': ['Westchester County, New York'],
  '917': ['New York City mobile/overlay area'],
  '929': ['New York City outer boroughs overlay'],
};

function clean(value: string | null | undefined, max = 120): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function nowIso(): string {
  return new Date().toISOString();
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeCountry(value: string | null | undefined, hasLocationFields: boolean): string {
  const cleaned = clean(value, 40);
  const lower = cleaned.toLowerCase().replace(/\./g, '');
  if (['us', 'usa', 'u s', 'united states', 'united states of america'].includes(lower)) return 'US';
  if (cleaned.length === 2) return cleaned.toUpperCase();
  return cleaned || (hasLocationFields ? 'US' : '');
}

function normalizeState(value: string | null | undefined, country: string): string {
  const cleaned = clean(value, 40);
  if (!cleaned) return '';
  if (country === 'US' || cleaned.length <= 3) return cleaned.toUpperCase();
  return cleaned.replace(/\w\S*/g, (part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase());
}

export function normalizeZip(value: string | null | undefined): string {
  const match = clean(value).match(/\b\d{5}(?:-\d{4})?\b/);
  return match ? match[0] : '';
}

export function normalizeLocationProfile(profile: Partial<SavedLocationProfile> | null | undefined): SavedLocationProfile {
  const homeZip = normalizeZip(profile?.homeZip);
  const city = clean(profile?.city, 80);
  const country = normalizeCountry(profile?.country, Boolean(homeZip || city || profile?.state));
  return {
    homeZip,
    city,
    state: normalizeState(profile?.state, country),
    country,
    timezone: clean(profile?.timezone, 80) || Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    latitude: finiteNumber(profile?.latitude) ?? null,
    longitude: finiteNumber(profile?.longitude) ?? null,
    allowPreciseStorage: profile?.allowPreciseStorage === true,
    savedAt: profile?.savedAt || nowIso(),
  };
}

export function buildLocationContextFromSavedProfile(profile: SavedLocationProfile | null | undefined): LocationContext | null {
  if (!profile) return null;
  const normalized = normalizeLocationProfile(profile);
  if (!normalized.homeZip && !normalized.city && !normalized.state && !normalized.country && !normalized.timezone) return null;
  const hasCoordinates = typeof normalized.latitude === 'number' && typeof normalized.longitude === 'number';
  const confidence: LocationConfidence = hasCoordinates && (normalized.city || normalized.homeZip)
    ? 'high'
    : normalized.homeZip && normalized.city && normalized.state
    ? 'high'
    : normalized.city && normalized.state
      ? 'medium'
      : 'low';
  const labelParts = normalized.country === 'US'
    ? [normalized.city, normalized.state]
    : [normalized.city, normalized.state, normalized.country];
  return {
    source: 'saved_profile',
    confidence,
    verifiedAt: normalized.savedAt || nowIso(),
    lat: normalized.latitude ?? undefined,
    lon: normalized.longitude ?? undefined,
    city: normalized.city || undefined,
    state: normalized.state || undefined,
    country: normalized.country || undefined,
    zip: normalized.homeZip || undefined,
    timezone: normalized.timezone || undefined,
    userApprovedStorage: normalized.allowPreciseStorage,
    label: labelParts.filter(Boolean).join(', ') || normalized.homeZip || normalized.timezone || 'saved location profile',
  };
}

export function buildManualLocationContext(placeLabel: string, verifiedAt = nowIso()): LocationContext | null {
  const label = clean(placeLabel, 120).replace(/[?.!,;:]+$/g, '').trim();
  if (!label) return null;
  const parts = label.split(',').map((part) => part.trim()).filter(Boolean);
  return {
    source: 'manual_query',
    confidence: 'medium',
    verifiedAt,
    city: parts[0],
    state: parts[1]?.toUpperCase(),
    label,
    sessionOnly: true,
    userApprovedStorage: false,
  };
}

export function requestPermissionedCurrentLocationContext(): Promise<LocationContext | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          source: 'os_geolocation',
          confidence: position.coords.accuracy <= 100 ? 'high' : 'medium',
          verifiedAt: nowIso(),
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          accuracyMeters: position.coords.accuracy,
          sessionOnly: true,
          userApprovedStorage: false,
        });
      },
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60_000 },
    );
  });
}

export function locationSourceRank(context: LocationContext, manualOverride = false): number {
  const sourceRank = context.source === 'manual_query' && manualOverride ? 110 : SOURCE_RANK[context.source];
  return sourceRank + CONFIDENCE_RANK[context.confidence] / 10;
}

export function chooseBestLocationContext(candidates: Array<LocationContext | null | undefined>, options: { manualOverride?: boolean } = {}): LocationContext {
  const usable = candidates.filter((candidate): candidate is LocationContext => Boolean(candidate));
  if (usable.length === 0) {
    return { source: 'unknown', confidence: 'unknown', verifiedAt: nowIso(), sessionOnly: true };
  }
  return [...usable].sort((a, b) => locationSourceRank(b, options.manualOverride) - locationSourceRank(a, options.manualOverride))[0];
}

export function classifyLocationRequest(text: string): LocationAnswer['intent'] | null {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  if (/\barea code \d{3}\b/.test(normalized) || /\bwhat(?:'s| is)? \d{3} area code\b/.test(normalized)) {
    return 'location:area_code';
  }
  if (/\b(where am i|what is my location|what's my location|current location|my current location|my address|where do i live)\b/.test(normalized)) {
    return 'location:current';
  }
  if (/\b(my|current|saved|home)\s+(zip|zipcode|zip code|postal code)\b/.test(normalized)) {
    return 'location:zip';
  }
  if (/\bwhat(?:'s| is)?\s+(my|the)\s+(zip|zipcode|zip code|postal code)\b/.test(normalized)) {
    return 'location:zip';
  }
  return null;
}

export function extractAreaCode(text: string): string | null {
  return text.match(/\b(?:area code\s*)?(\d{3})(?:\s*area code)?\b/i)?.[1] ?? null;
}

export function extractManualLocationOverride(text: string): LocationContext | null {
  const match = text.match(/\b(?:weather|forecast|news|events?|happening|rain|temperature)\b.*\b(?:in|near|for)\s+([^?.!]+)$/i);
  return match ? buildManualLocationContext(match[1]) : null;
}

export function lookupAreaCode(areaCode: string): GeoToolResult {
  const normalized = areaCode.match(/\d{3}/)?.[0] ?? '';
  const regions = AREA_CODE_REGIONS[normalized];
  if (!regions) {
    return {
      tool: 'geo.lookup_area_code',
      status: 'needs_provider',
      confidence: 'low',
      summary: `Area code ${normalized || areaCode} needs a configured geo provider. Area codes are not exact location signals.`,
    };
  }
  return {
    tool: 'geo.lookup_area_code',
    status: regions.length > 1 ? 'ambiguous' : 'ok',
    confidence: 'low',
    regions,
    summary: `Area code ${normalized} is commonly associated with ${regions.join(' or ')}. Area codes can move with mobile numbers and overlays, so this does not locate a person or device.`,
  };
}

export function lookupZip(zip: string): GeoToolResult {
  const normalized = normalizeZip(zip);
  if (!normalized) {
    return {
      tool: 'geo.lookup_zip',
      status: 'not_found',
      confidence: 'unknown',
      summary: 'I need a five-digit ZIP code before I can look that up.',
    };
  }
  return {
    tool: 'geo.lookup_zip',
    status: 'needs_provider',
    confidence: 'unknown',
    summary: `ZIP ${normalized} is valid-looking, but ZIP-to-city lookup needs a configured geo provider before I should claim the city or timezone.`,
  };
}

export function resolvePlace(place: string): GeoToolResult {
  const label = clean(place, 120);
  return {
    tool: 'geo.resolve_place',
    status: label ? 'needs_provider' : 'not_found',
    confidence: 'unknown',
    summary: label
      ? `Place lookup for "${label}" needs a configured geocoding provider before I should claim coordinates.`
      : 'I need a place name before I can resolve it.',
  };
}

export function reverseGeocode(context: Partial<LocationContext>): GeoToolResult {
  if (typeof context.lat !== 'number' || typeof context.lon !== 'number') {
    return {
      tool: 'geo.reverse_geocode',
      status: 'not_found',
      confidence: 'unknown',
      summary: 'Reverse geocoding needs latitude and longitude from a trusted permissioned source.',
    };
  }
  return {
    tool: 'geo.reverse_geocode',
    status: 'needs_provider',
    confidence: 'unknown',
    summary: 'Reverse geocoding needs a configured provider before I should claim an address or ZIP.',
  };
}

export function canAssertExactLocation(context: LocationContext | null | undefined): boolean {
  if (!context) return false;
  if (context.source === 'saved_profile' && Boolean(context.zip) && context.userApprovedStorage === true) return true;
  if (context.source === 'os_geolocation' && typeof context.accuracyMeters === 'number') {
    return context.accuracyMeters <= 50 && context.userApprovedStorage === true;
  }
  return false;
}

export function locationConfidencePhrase(context: LocationContext | null | undefined): string {
  if (!context || context.source === 'unknown') return "I don't have a trusted location yet.";
  if (context.source === 'ip_fallback') return 'I only have a low-confidence city-level IP estimate.';
  if (context.source === 'os_geolocation') {
    return typeof context.accuracyMeters === 'number'
      ? `Your device gave me a permissioned location with about ${Math.round(context.accuracyMeters)} meters of accuracy.`
      : 'Your device gave me a permissioned location, but without a clear accuracy radius.';
  }
  if (context.source === 'manual_query') return 'I can use that location for this request only.';
  return 'I can use your saved location profile.';
}

export function buildLocationAnswer(text: string, candidates: Array<LocationContext | null | undefined> = []): LocationAnswer | null {
  const intent = classifyLocationRequest(text);
  if (!intent) return null;
  if (intent === 'location:area_code') {
    const areaCode = extractAreaCode(text);
    const result = lookupAreaCode(areaCode ?? '');
    return {
      intent,
      response: result.summary,
      source: 'manual_query',
      confidence: 'low',
    };
  }

  const manual = extractManualLocationOverride(text);
  const context = chooseBestLocationContext([...candidates, manual], { manualOverride: Boolean(manual) });
  if (intent === 'location:zip') {
    if (context.source === 'saved_profile' && context.zip) {
      return {
        intent,
        response: `Your saved ZIP code is ${context.zip}. I have that from your saved location profile, not from guessing.`,
        source: context.source,
        confidence: context.confidence,
      };
    }
    if (context.source === 'ip_fallback') {
      return {
        intent,
        response: "I only have a low-confidence city-level IP estimate, so I can't tell your exact ZIP. Save your ZIP in Settings > My Profile, or ask me to use current location once.",
        source: context.source,
        confidence: context.confidence,
      };
    }
    if (context.source === 'os_geolocation') {
      return {
        intent,
        response: "I have a one-time device location, but I cannot convert that into a ZIP without a configured reverse-geocoding provider. Save your ZIP in Settings > My Profile for exact ZIP-based answers.",
        source: context.source,
        confidence: context.confidence,
      };
    }
    return {
      intent,
      response: "I don't know your ZIP yet. Add it in Settings > My Profile, or ask me to use your current location once for a location-based answer.",
      source: context.source,
      confidence: context.confidence,
    };
  }

  if (context.source === 'saved_profile') {
    const where = [context.city, context.state].filter(Boolean).join(', ');
    const zip = context.zip ? ` ZIP ${context.zip}` : '';
    return {
      intent,
      response: `Your saved location profile says ${where || 'a saved location'}${zip}. I can use that for local context, but I will not treat it as an exact address.`,
      source: context.source,
      confidence: context.confidence,
    };
  }
  if (context.source === 'os_geolocation') {
    return {
      intent,
      response: `${locationConfidencePhrase(context)} I can use it for this request, but I will not save it unless you explicitly choose that.`,
      source: context.source,
      confidence: context.confidence,
    };
  }
  if (context.source === 'ip_fallback') {
    return {
      intent,
      response: "I only have a low-confidence city-level IP estimate. That is not exact, so I can't say exactly where you are.",
      source: context.source,
      confidence: context.confidence,
    };
  }
  return {
    intent,
    response: "I don't have a trusted current location yet. You can save city, state, ZIP, and timezone in Settings > My Profile, or give permission for a one-time current-location lookup when a live tool needs it.",
    source: context.source,
    confidence: context.confidence,
  };
}

export function redactPreciseLocationText(value: string): string {
  return value
    .replace(/\b-?\d{1,2}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}\b/g, '[redacted-location]')
    .replace(/\b(?:lat(?:itude)?|lon(?:gitude)?)\s*[:=]?\s*-?\d{1,3}\.\d{4,}\b/gi, '[redacted-location]')
    .replace(/\b(?:my\s+home|home|my|current|saved)\s+(?:zip|zipcode|zip code|postal code)\s*(?:is|:|=)?\s*\d{5}(?:-\d{4})?\b/gi, '[redacted-zip]')
    .replace(/\b\d{1,6}\s+[A-Za-z0-9.'-]+(?:\s+[A-Za-z0-9.'-]+){0,4}\s+(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|boulevard|blvd|circle|cir|way|parkway|pkwy)\b\.?/gi, '[redacted-address]');
}

export function sanitizeLocationContextForMemory(context: LocationContext | null | undefined): Partial<LocationContext> | null {
  if (!context) return null;
  const safe: Partial<LocationContext> = {
    source: context.source,
    confidence: context.confidence,
    verifiedAt: context.verifiedAt,
    city: context.city,
    state: context.state,
    country: context.country,
    timezone: context.timezone,
    label: context.label,
    sessionOnly: context.sessionOnly,
  };
  if (context.userApprovedStorage === true) {
    safe.zip = context.zip;
    safe.lat = context.lat;
    safe.lon = context.lon;
    safe.accuracyMeters = context.accuracyMeters;
    safe.userApprovedStorage = true;
  }
  return safe;
}
