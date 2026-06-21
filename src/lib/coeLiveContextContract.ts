import {
  chooseBestLocationContext,
  extractManualLocationOverride,
  type LocationConfidence,
  type LocationContext,
} from './coeLocationContext';

export type CoeLiveContextTopic = 'weather' | 'news' | 'events' | 'sports';

export type CoeLiveContextTool =
  | 'weather.current'
  | 'weather.forecast'
  | 'weather.precipitation_risk'
  | 'weather.jacket_judgment'
  | 'weather.alerts'
  | 'news.topics_today'
  | 'news.local_events'
  | 'news.location_search'
  | 'sports.scoreboard';

export interface CoeRecentLiveIntent {
  topic: CoeLiveContextTopic;
  tool: CoeLiveContextTool;
  locationRef: string;
  resolvedAt: string;
  dayOffset?: number;
  forecastDays?: number;
  weatherPhenomenon?: WeatherPhenomenon | null;
  weatherAlertKind?: WeatherAlertKind | null;
  sportsLeague?: string | null;
  sportsTeam?: string | null;
}

export interface CoeLiveContextIntent {
  topic: CoeLiveContextTopic;
  tool: CoeLiveContextTool;
  query: string;
  dayOffset: number;
  forecastDays: number;
  needsLocation: boolean;
  weatherPhenomenon?: WeatherPhenomenon | null;
  weatherAlertKind?: WeatherAlertKind | null;
  sportsLeague?: string | null;
  sportsTeam?: string | null;
}

export interface CoeWeatherLookupInput {
  tool: CoeLiveContextTool;
  queryText: string;
  dayOffset: number;
  forecastDays: number;
  locationLabel?: string;
  locationConfidence?: LocationConfidence;
  city?: string;
  state?: string;
  country?: string;
  zip?: string;
  timezone?: string;
  lat?: number;
  lon?: number;
}

export interface CoeWeatherCurrent {
  temperatureF: number | null;
  feelsLikeF: number | null;
  humidityPercent: number | null;
  windMph: number | null;
  windDirectionDegrees: number | null;
  weatherCode: number | null;
  observedAt: string | null;
}

export interface CoeWeatherDaily {
  date: string;
  highF: number | null;
  lowF: number | null;
  weatherCode: number | null;
  precipitationProbabilityMax: number | null;
  precipitationInches: number | null;
}

export interface CoeWeatherHourly {
  time: string;
  precipitationProbability: number | null;
  precipitationInches: number | null;
  weatherCode: number | null;
}

export interface CoeWeatherToolResult {
  tool: CoeLiveContextTool;
  status: 'ok' | 'needs_location' | 'error';
  provider: 'Open-Meteo';
  sourceUrl: string;
  generatedAt: string;
  observedAt: string | null;
  locationLabel: string;
  locationConfidence: LocationConfidence;
  stale: boolean;
  cacheTtlMs: number;
  current: CoeWeatherCurrent | null;
  daily: CoeWeatherDaily[];
  hourly: CoeWeatherHourly[];
  error: string | null;
}

export interface CoeSportsLookupInput {
  tool: CoeLiveContextTool;
  queryText: string;
  league?: string | null;
  team?: string | null;
  dayOffset: number;
}

export interface CoeNewsLookupInput {
  tool: CoeLiveContextTool;
  queryText: string;
  locationLabel?: string;
  city?: string;
  state?: string;
  country?: string;
}

export interface CoeNewsItemSummary {
  title: string;
  publisher: string | null;
  publishedAt: string | null;
  link: string;
}

export interface CoeNewsToolResult {
  tool: CoeLiveContextTool;
  status: 'ok' | 'no_results' | 'error';
  provider: 'Google News RSS';
  sourceUrl: string;
  generatedAt: string;
  stale: boolean;
  cacheTtlMs: number;
  queryLabel: string;
  items: CoeNewsItemSummary[];
  error: string | null;
}

export interface CoeSportsTeamScore {
  displayName: string;
  shortDisplayName: string;
  abbreviation: string;
  homeAway: 'home' | 'away' | string;
  score: string;
  winner: boolean | null;
}

export interface CoeSportsEventSummary {
  id: string;
  league: string;
  leagueName: string;
  name: string;
  shortName: string;
  startTime: string | null;
  statusState: 'pre' | 'in' | 'post' | string;
  statusDescription: string;
  statusDetail: string;
  period: number | null;
  displayClock: string | null;
  venue: string | null;
  competitors: CoeSportsTeamScore[];
  sourceUrl: string;
}

export interface CoeSportsToolResult {
  tool: CoeLiveContextTool;
  status: 'ok' | 'not_playing' | 'needs_team' | 'error';
  provider: 'ESPN';
  sourceUrl: string;
  generatedAt: string;
  stale: boolean;
  cacheTtlMs: number;
  queryTeam: string | null;
  league: string | null;
  events: CoeSportsEventSummary[];
  error: string | null;
}

export interface CoeLiveContextAnswer {
  response: string;
  speechText: string;
  source: 'weather_open_meteo' | 'news_google_rss' | 'news_provider_unavailable' | 'sports_espn';
  status: 'ok' | 'needs_location' | 'needs_provider' | 'error';
  intent: CoeLiveContextIntent;
  cacheTtlMs: number;
}

export type WeatherResponseMode = 'normal' | 'verbose' | 'debug';
export type WeatherPhenomenon =
  | 'rain'
  | 'snow'
  | 'hail'
  | 'flood'
  | 'wind'
  | 'tornado'
  | 'lightning'
  | 'thunderstorm'
  | 'severe_thunderstorm'
  | 'winter_storm'
  | 'precipitation';
export type WeatherAlertKind = 'watch' | 'warning' | 'advisory' | 'outlook';

export const COE_LIVE_CONTEXT_CACHE_POLICY_MS: Record<CoeLiveContextTool, number> = {
  'weather.current': 5 * 60 * 1000,
  'weather.forecast': 30 * 60 * 1000,
  'weather.precipitation_risk': 10 * 60 * 1000,
  'weather.jacket_judgment': 5 * 60 * 1000,
  'weather.alerts': 5 * 60 * 1000,
  'news.topics_today': 5 * 60 * 1000,
  'news.local_events': 10 * 60 * 1000,
  'news.location_search': 5 * 60 * 1000,
  'sports.scoreboard': 30 * 1000,
};

const WEATHER_CONDITIONS: Record<number, string> = {
  0: 'clear',
  1: 'mostly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'foggy',
  48: 'foggy with frost',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'heavy drizzle',
  56: 'freezing drizzle',
  57: 'heavy freezing drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  66: 'freezing rain',
  67: 'heavy freezing rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  77: 'snow grains',
  80: 'light rain showers',
  81: 'rain showers',
  82: 'heavy rain showers',
  85: 'snow showers',
  86: 'heavy snow showers',
  95: 'thunderstorms',
  96: 'thunderstorms with hail',
  99: 'severe thunderstorms with hail',
};

const RAIN_WEATHER_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82]);
const SNOW_WEATHER_CODES = new Set([71, 73, 75, 77, 85, 86]);
const HAIL_WEATHER_CODES = new Set([96, 99]);
const THUNDERSTORM_WEATHER_CODES = new Set([95, 96, 99]);

interface SportsTeamAlias {
  team: string;
  league: string;
  terms: string[];
}

const SPORTS_TEAM_ALIASES: SportsTeamAlias[] = [
  { team: 'Chicago Bears', league: 'nfl', terms: ['chicago bears', 'bears'] },
  { team: 'Arizona Cardinals', league: 'nfl', terms: ['arizona cardinals', 'cardinals'] },
  { team: 'Atlanta Falcons', league: 'nfl', terms: ['atlanta falcons', 'falcons'] },
  { team: 'Baltimore Ravens', league: 'nfl', terms: ['baltimore ravens', 'ravens'] },
  { team: 'Buffalo Bills', league: 'nfl', terms: ['buffalo bills', 'bills'] },
  { team: 'Carolina Panthers', league: 'nfl', terms: ['carolina panthers', 'panthers'] },
  { team: 'Cincinnati Bengals', league: 'nfl', terms: ['cincinnati bengals', 'bengals'] },
  { team: 'Cleveland Browns', league: 'nfl', terms: ['cleveland browns', 'browns'] },
  { team: 'Dallas Cowboys', league: 'nfl', terms: ['dallas cowboys', 'cowboys'] },
  { team: 'Denver Broncos', league: 'nfl', terms: ['denver broncos', 'broncos'] },
  { team: 'Detroit Lions', league: 'nfl', terms: ['detroit lions', 'lions'] },
  { team: 'Green Bay Packers', league: 'nfl', terms: ['green bay packers', 'packers'] },
  { team: 'Houston Texans', league: 'nfl', terms: ['houston texans', 'texans'] },
  { team: 'Indianapolis Colts', league: 'nfl', terms: ['indianapolis colts', 'colts'] },
  { team: 'Jacksonville Jaguars', league: 'nfl', terms: ['jacksonville jaguars', 'jaguars', 'jags'] },
  { team: 'Kansas City Chiefs', league: 'nfl', terms: ['kansas city chiefs', 'chiefs'] },
  { team: 'Las Vegas Raiders', league: 'nfl', terms: ['las vegas raiders', 'raiders'] },
  { team: 'Los Angeles Chargers', league: 'nfl', terms: ['los angeles chargers', 'la chargers', 'chargers'] },
  { team: 'Los Angeles Rams', league: 'nfl', terms: ['los angeles rams', 'la rams', 'rams'] },
  { team: 'Miami Dolphins', league: 'nfl', terms: ['miami dolphins', 'dolphins'] },
  { team: 'Minnesota Vikings', league: 'nfl', terms: ['minnesota vikings', 'vikings'] },
  { team: 'New England Patriots', league: 'nfl', terms: ['new england patriots', 'patriots', 'pats'] },
  { team: 'New Orleans Saints', league: 'nfl', terms: ['new orleans saints', 'saints'] },
  { team: 'New York Giants', league: 'nfl', terms: ['new york giants', 'ny giants', 'giants'] },
  { team: 'New York Jets', league: 'nfl', terms: ['new york jets', 'ny jets', 'jets'] },
  { team: 'Philadelphia Eagles', league: 'nfl', terms: ['philadelphia eagles', 'eagles'] },
  { team: 'Pittsburgh Steelers', league: 'nfl', terms: ['pittsburgh steelers', 'steelers'] },
  { team: 'San Francisco 49ers', league: 'nfl', terms: ['san francisco 49ers', '49ers', 'niners'] },
  { team: 'Seattle Seahawks', league: 'nfl', terms: ['seattle seahawks', 'seahawks'] },
  { team: 'Tampa Bay Buccaneers', league: 'nfl', terms: ['tampa bay buccaneers', 'buccaneers', 'bucs'] },
  { team: 'Tennessee Titans', league: 'nfl', terms: ['tennessee titans', 'titans'] },
  { team: 'Washington Commanders', league: 'nfl', terms: ['washington commanders', 'commanders'] },
  { team: 'Chicago Cubs', league: 'mlb', terms: ['chicago cubs', 'cubs'] },
  { team: 'Chicago White Sox', league: 'mlb', terms: ['chicago white sox', 'white sox', 'sox'] },
  { team: 'Chicago Bulls', league: 'nba', terms: ['chicago bulls', 'bulls'] },
  { team: 'Chicago Blackhawks', league: 'nhl', terms: ['chicago blackhawks', 'blackhawks', 'hawks'] },
  { team: 'Illinois Fighting Illini', league: 'college-football', terms: ['illinois fighting illini', 'fighting illini', 'illini'] },
];

function extractSportsReference(normalized: string): { league: string | null; team: string | null } {
  const alias = SPORTS_TEAM_ALIASES.find((entry) =>
    entry.terms.some((term) => normalized.includes(normalizeText(term)))
  );
  if (alias) return { league: alias.league, team: alias.team };
  if (/\bnfl|football\b/.test(normalized)) return { league: 'nfl', team: null };
  if (/\bnba|basketball\b/.test(normalized)) return { league: 'nba', team: null };
  if (/\bmlb|baseball\b/.test(normalized)) return { league: 'mlb', team: null };
  if (/\bnhl|hockey\b/.test(normalized)) return { league: 'nhl', team: null };
  if (/\bwnba\b/.test(normalized)) return { league: 'wnba', team: null };
  if (/\bcollege football|ncaa football|ncaaf\b/.test(normalized)) return { league: 'college-football', team: null };
  if (/\bcollege basketball|ncaa basketball|ncaam\b/.test(normalized)) return { league: 'mens-college-basketball', team: null };
  return { league: null, team: null };
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function nowIso(): string {
  return new Date().toISOString();
}

function round(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null;
}

function condition(code: number | null | undefined): string {
  if (typeof code !== 'number') return 'unknown conditions';
  return WEATHER_CONDITIONS[code] ?? `weather code ${code}`;
}

function detectWeatherPhenomenon(normalized: string): WeatherPhenomenon | null {
  if (/\b(severe thunderstorm|severe thunderstorms)\b/.test(normalized)) return 'severe_thunderstorm';
  if (/\b(winter storm|winter storms|blizzard|blizzards|ice storm|ice storms)\b/.test(normalized)) return 'winter_storm';
  if (/\b(flood|flooding|flash flood|river flood|coastal flood)\b/.test(normalized)) return 'flood';
  if (/\b(tornado|tornados|tornadoes|funnel cloud|funnel clouds)\b/.test(normalized)) return 'tornado';
  if (/\b(lightning)\b/.test(normalized)) return 'lightning';
  if (/\b(thunder|thunderstorm|thunderstorms|severe storm|severe storms)\b/.test(normalized)) return 'thunderstorm';
  if (/\b(hail|hailing)\b/.test(normalized)) return 'hail';
  if (/\b(snow|snowing|sleet|flurries|blizzard|winter storm)\b/.test(normalized)) return 'snow';
  if (/\b(rain|raining|drizzle|showers|umbrella)\b/.test(normalized)) return 'rain';
  if (/\b(wind|windy|gust|gusts|breezy|high wind)\b/.test(normalized)) return 'wind';
  if (/\b(precipitation|precip)\b/.test(normalized)) return 'precipitation';
  return null;
}

function detectWeatherAlertKind(normalized: string): WeatherAlertKind | null {
  if (/\b(warning|warnings)\b/.test(normalized)) return 'warning';
  if (/\b(watch|watches)\b/.test(normalized)) return 'watch';
  if (/\b(advisory|advisories)\b/.test(normalized)) return 'advisory';
  if (/\b(outlook|outlooks)\b/.test(normalized)) return 'outlook';
  return null;
}

function isWeatherAlertTaxonomyRequest(normalized: string, phenomenon: WeatherPhenomenon | null, alertKind: WeatherAlertKind | null): boolean {
  if (alertKind === 'outlook') {
    return /\b(severe weather outlook|convective outlook|storm outlook|weather alert|weather alerts|warnings?|watches?|advisories?)\b/.test(normalized);
  }
  if (alertKind && /\b(weather|storm|storms|severe|tornado|flood|winter|snow|ice|thunderstorm|hail|wind|alert|alerts|warning|warnings|watch|watches|advisory|advisories|outlook|outlooks)\b/.test(normalized)) {
    return true;
  }
  if (phenomenon && ['tornado', 'flood', 'winter_storm', 'severe_thunderstorm'].includes(phenomenon)) {
    return /\b(alert|alerts|warning|warnings|watch|watches|advisory|advisories|outlook|outlooks|nearby|active|current|local)\b/.test(normalized);
  }
  return /\b(severe weather outlook|convective outlook|storm outlook)\b/.test(normalized);
}

function weatherPhenomenonLabel(phenomenon: WeatherPhenomenon | null | undefined): string {
  switch (phenomenon) {
    case 'rain':
      return 'rain';
    case 'snow':
      return 'snow';
    case 'hail':
      return 'hail';
    case 'flood':
      return 'flooding';
    case 'wind':
      return 'wind';
    case 'tornado':
      return 'tornado risk';
    case 'lightning':
      return 'lightning or thunderstorms';
    case 'thunderstorm':
      return 'thunderstorms';
    case 'severe_thunderstorm':
      return 'severe thunderstorms';
    case 'winter_storm':
      return 'winter storm conditions';
    case 'precipitation':
      return 'precipitation';
    default:
      return 'precipitation';
  }
}

function weatherCodeMatchesPhenomenon(code: number | null | undefined, phenomenon: WeatherPhenomenon | null | undefined): boolean {
  if (typeof code !== 'number') return false;
  switch (phenomenon) {
    case 'rain':
      return RAIN_WEATHER_CODES.has(code);
    case 'snow':
    case 'winter_storm':
      return SNOW_WEATHER_CODES.has(code);
    case 'hail':
      return HAIL_WEATHER_CODES.has(code);
    case 'lightning':
    case 'thunderstorm':
    case 'severe_thunderstorm':
      return THUNDERSTORM_WEATHER_CODES.has(code);
    case 'precipitation':
      return RAIN_WEATHER_CODES.has(code) || SNOW_WEATHER_CODES.has(code) || HAIL_WEATHER_CODES.has(code) || THUNDERSTORM_WEATHER_CODES.has(code);
    default:
      return false;
  }
}

function formatTempShort(value: number | null | undefined): string {
  const rounded = round(value);
  return rounded === null ? 'unknown' : `${rounded}°`;
}

function formatMph(value: number | null | undefined): string {
  const rounded = round(value);
  return rounded === null ? 'unknown' : `${rounded} mph`;
}

function formatPercent(value: number | null | undefined): string {
  const rounded = round(value);
  return rounded === null ? 'unknown' : `${rounded}%`;
}

function formatInches(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
  if (value <= 0) return 'none expected';
  return `${value.toFixed(value < 0.1 ? 2 : 1)} inches`;
}

function formatTimeLabel(value: string | null | undefined): string {
  if (!value) return 'time unavailable';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatDateLabel(value: string): string {
  const date = new Date(`${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function freshnessPhrase(generatedAt: string, ttlMs: number, stale: boolean): string {
  const generated = new Date(generatedAt).getTime();
  if (Number.isNaN(generated)) return 'Freshness time unavailable.';
  const ageMinutes = Math.max(0, Math.round((Date.now() - generated) / 60_000));
  if (stale || ageMinutes > Math.ceil(ttlMs / 60_000)) {
    return `This may be stale; it was generated about ${ageMinutes} minutes ago.`;
  }
  return `Fresh from Open-Meteo, generated about ${ageMinutes} minutes ago.`;
}

function recentIntentList(
  recentIntent: CoeRecentLiveIntent | CoeRecentLiveIntent[] | null | undefined,
): CoeRecentLiveIntent[] {
  if (!recentIntent) return [];
  return Array.isArray(recentIntent) ? recentIntent : [recentIntent];
}

function latestRecentIntent(
  recentIntent: CoeRecentLiveIntent | CoeRecentLiveIntent[] | null | undefined,
  topic: CoeLiveContextTopic,
): CoeRecentLiveIntent | null {
  return recentIntentList(recentIntent).find((intent) => intent.topic === topic) ?? null;
}

function continuationDayOffset(normalized: string, recentWeatherIntent: CoeRecentLiveIntent | null): number {
  if (/\bday after tomorrow\b/.test(normalized)) return 2;
  if (/\b(day after|after that|and then)\b/.test(normalized)) {
    return Math.max(2, (recentWeatherIntent?.dayOffset ?? 1) + 1);
  }
  if (/\btomorrow\b/.test(normalized)) return 1;
  if (/\b(tonight|today|this afternoon|later)\b/.test(normalized)) return 0;
  return Math.max(0, recentWeatherIntent?.dayOffset ?? 0);
}

function asksForWeatherMetadata(normalized: string): boolean {
  return /\b(where did (that|this|it) come from|what(?:'s| is) (your|the) source|source|provider|api|debug|metadata|generated|observed|timestamp)\b/.test(normalized);
}

function asksForWeatherDetails(normalized: string): boolean {
  return /\b(details?|more detail|expanded|verbose|when was it updated|updated)\b/.test(normalized);
}

export function inferWeatherResponseMode(text: string, debugMode = false): WeatherResponseMode {
  if (debugMode) return 'debug';
  const normalized = normalizeText(text);
  if (asksForWeatherMetadata(normalized)) return 'debug';
  if (asksForWeatherDetails(normalized)) return 'verbose';
  return 'normal';
}

export function classifyLiveContextRequest(
  text: string,
  recentIntent: CoeRecentLiveIntent | CoeRecentLiveIntent[] | null = null,
): CoeLiveContextIntent | null {
  const query = text.trim();
  const normalized = normalizeText(query);
  if (!normalized) return null;

  const recentWeatherIntent = latestRecentIntent(recentIntent, 'weather');
  const recentNewsIntent = latestRecentIntent(recentIntent, 'news');
  const recentEventsIntent = latestRecentIntent(recentIntent, 'events');
  const recentSportsIntent = latestRecentIntent(recentIntent, 'sports');
  const sportsRef = extractSportsReference(normalized);
  const weatherPhenomenon = detectWeatherPhenomenon(normalized);
  const weatherAlertKind = detectWeatherAlertKind(normalized);
  const hasWeatherWord = Boolean(weatherPhenomenon)
    || Boolean(weatherAlertKind)
    || /\b(weather|temperature|forecast|outside|jacket|coat|hoodie|humidity|degrees|outlook|storm|storms|warning|watch|alert|advisory|flood|winter)\b/.test(normalized);
  const hasSportsScoreWord = /\b(score|scores|scoring|game|match|playing|play|played|final|won|win|winning|lost|losing|schedule|kickoff|tipoff|inning|quarter|period)\b/.test(normalized);
  const genericSportsScoreQuestion = /\b(score|scores)\b.*\b(game|match)\b|\b(game|match)\b.*\b(score|scores)\b|\b(are|is|did|do)\b.*\b(playing|play|played|win|won|lose|lost)\b/.test(normalized);
  const isContinuationOnly = /\b(what else|anything else|more|continue|keep going|same place|there)\b/.test(normalized);
  const weatherMetadataFollowup = Boolean(recentWeatherIntent)
    && (asksForWeatherMetadata(normalized) || asksForWeatherDetails(normalized));
  const sportsMetadataFollowup = Boolean(recentSportsIntent)
    && (asksForWeatherMetadata(normalized) || asksForWeatherDetails(normalized));
  const weatherCarryover = Boolean(recentWeatherIntent)
    && /\b(tomorrow|day after|after that|and then|later|tonight|this afternoon|10 day|ten day|outlook|what else|anything else|more)\b/.test(normalized);

  if (((sportsRef.team || sportsRef.league || /\b(nfl|nba|mlb|nhl|wnba|ncaa|football|baseball|basketball|hockey)\b/.test(normalized)) && hasSportsScoreWord) || genericSportsScoreQuestion) {
    return {
      topic: 'sports',
      tool: 'sports.scoreboard',
      query,
      dayOffset: /\byesterday\b/.test(normalized) ? -1 : /\btomorrow\b/.test(normalized) ? 1 : 0,
      forecastDays: 0,
      needsLocation: false,
      sportsLeague: sportsRef.league,
      sportsTeam: sportsRef.team,
    };
  }

  if (sportsMetadataFollowup && recentSportsIntent) {
    return {
      topic: 'sports',
      tool: 'sports.scoreboard',
      query,
      dayOffset: recentSportsIntent.dayOffset ?? 0,
      forecastDays: 0,
      needsLocation: false,
      sportsLeague: recentSportsIntent.sportsLeague,
      sportsTeam: recentSportsIntent.sportsTeam ?? recentSportsIntent.locationRef,
    };
  }

  if (/\b(news|headlines|important news topics|top stories|what happened today)\b/.test(normalized)) {
    const isPlaceSearch = /\b(in|near|about)\b/.test(normalized);
    return {
      topic: 'news',
      tool: isPlaceSearch ? 'news.location_search' : 'news.topics_today',
      query,
      dayOffset: 0,
      forecastDays: 0,
      needsLocation: isPlaceSearch,
    };
  }

  if (/\b(events|things to do|what is happening|what's happening|happening at|happening near|going on near)\b/.test(normalized)) {
    return {
      topic: 'events',
      tool: 'news.local_events',
      query,
      dayOffset: 0,
      forecastDays: 0,
      needsLocation: true,
    };
  }

  if (!hasWeatherWord && isContinuationOnly && recentNewsIntent) {
    return {
      topic: 'news',
      tool: recentNewsIntent.tool === 'news.location_search' ? 'news.location_search' : 'news.topics_today',
      query,
      dayOffset: 0,
      forecastDays: 0,
      needsLocation: recentNewsIntent.tool === 'news.location_search',
    };
  }

  if (!hasWeatherWord && isContinuationOnly && recentEventsIntent) {
    return {
      topic: 'events',
      tool: 'news.local_events',
      query,
      dayOffset: 0,
      forecastDays: 0,
      needsLocation: true,
    };
  }

  if (!hasWeatherWord && !weatherCarryover && !weatherMetadataFollowup) return null;

  if (weatherMetadataFollowup && recentWeatherIntent) {
    return {
      topic: 'weather',
      tool: recentWeatherIntent.tool,
      query,
      dayOffset: recentWeatherIntent.dayOffset ?? 0,
      forecastDays: recentWeatherIntent.forecastDays ?? 2,
      needsLocation: true,
      weatherPhenomenon: recentWeatherIntent.weatherPhenomenon,
    };
  }

  if (/\b(jacket|coat|hoodie|sweater)\b/.test(normalized)) {
    return { topic: 'weather', tool: 'weather.jacket_judgment', query, dayOffset: 0, forecastDays: 2, needsLocation: true };
  }
  if (isWeatherAlertTaxonomyRequest(normalized, weatherPhenomenon, weatherAlertKind)) {
    return {
      topic: 'weather',
      tool: 'weather.alerts',
      query,
      dayOffset: 0,
      forecastDays: 1,
      needsLocation: true,
      weatherPhenomenon,
      weatherAlertKind,
    };
  }
  if (weatherPhenomenon) {
    return {
      topic: 'weather',
      tool: 'weather.precipitation_risk',
      query,
      dayOffset: continuationDayOffset(normalized, recentWeatherIntent),
      forecastDays: 3,
      needsLocation: true,
      weatherPhenomenon,
    };
  }
  if (/\b(10 day|ten day|10 days|ten days)\b/.test(normalized)) {
    return { topic: 'weather', tool: 'weather.forecast', query, dayOffset: 0, forecastDays: 10, needsLocation: true };
  }
  if (/\b(tomorrow|day after|after that|and then|what else|anything else|more)\b/.test(normalized)) {
    const carryoverPhenomenon = !hasWeatherWord ? recentWeatherIntent?.weatherPhenomenon ?? null : null;
    return {
      topic: 'weather',
      tool: carryoverPhenomenon ? 'weather.precipitation_risk' : 'weather.forecast',
      query,
      dayOffset: continuationDayOffset(normalized, recentWeatherIntent),
      forecastDays: 3,
      needsLocation: true,
      weatherPhenomenon: carryoverPhenomenon,
    };
  }
  if (/\b(forecast|outlook|this week|next week)\b/.test(normalized)) {
    return { topic: 'weather', tool: 'weather.forecast', query, dayOffset: 0, forecastDays: 7, needsLocation: true };
  }

  return { topic: 'weather', tool: 'weather.current', query, dayOffset: 0, forecastDays: 2, needsLocation: true };
}

export function resolveLiveContextLocation(
  text: string,
  candidates: Array<LocationContext | null | undefined>,
): LocationContext {
  const manual = extractManualLocationOverride(text);
  return chooseBestLocationContext([...candidates, manual], { manualOverride: Boolean(manual) });
}

export function getLiveContextCacheTtlMs(tool: CoeLiveContextTool): number {
  return COE_LIVE_CONTEXT_CACHE_POLICY_MS[tool];
}

export function buildLiveContextCacheKey(intent: CoeLiveContextIntent, context: LocationContext | null | undefined): string {
  if (intent.topic === 'sports') {
    return [
      intent.tool,
      normalizeText(intent.sportsLeague ?? 'all'),
      normalizeText(intent.sportsTeam ?? intent.query),
      String(intent.dayOffset),
    ].join(':');
  }

  const locationKey = [
    context?.source ?? 'unknown',
    context?.label,
    context?.city,
    context?.state,
    context?.country,
    context?.zip,
    typeof context?.lat === 'number' ? context.lat.toFixed(2) : '',
    typeof context?.lon === 'number' ? context.lon.toFixed(2) : '',
  ].filter(Boolean).join('|');
  return `${intent.tool}:${intent.weatherPhenomenon ?? 'any'}:${intent.weatherAlertKind ?? 'none'}:${intent.dayOffset}:${intent.forecastDays}:${locationKey || 'no-location'}`;
}

export function buildWeatherLookupInput(
  intent: CoeLiveContextIntent,
  context: LocationContext | null | undefined,
): CoeWeatherLookupInput {
  return {
    tool: intent.tool,
    queryText: intent.query,
    dayOffset: intent.dayOffset,
    forecastDays: Math.max(1, Math.min(10, intent.forecastDays || 1)),
    locationLabel: context?.label,
    locationConfidence: context?.confidence,
    city: context?.city,
    state: context?.state,
    country: context?.country,
    zip: context?.zip,
    timezone: context?.timezone,
    lat: context?.lat,
    lon: context?.lon,
  };
}

export function buildSportsLookupInput(intent: CoeLiveContextIntent): CoeSportsLookupInput {
  return {
    tool: intent.tool,
    queryText: intent.query,
    league: intent.sportsLeague ?? null,
    team: intent.sportsTeam ?? null,
    dayOffset: intent.dayOffset,
  };
}

export function buildNewsLookupInput(
  intent: CoeLiveContextIntent,
  context: LocationContext | null | undefined,
): CoeNewsLookupInput {
  return {
    tool: intent.tool,
    queryText: intent.query,
    locationLabel: context?.label,
    city: context?.city,
    state: context?.state,
    country: context?.country,
  };
}

function sourceLine(result: CoeWeatherToolResult): string {
  const freshness = freshnessPhrase(result.generatedAt, result.cacheTtlMs, result.stale);
  const observed = result.observedAt ? ` Observed ${formatTimeLabel(result.observedAt)}.` : '';
  return `${freshness}${observed} Provider: ${result.provider}.`;
}

function weatherPlaceLabel(result: CoeWeatherToolResult, context: LocationContext | null | undefined): string {
  return result.locationLabel || context?.label || [context?.city, context?.state].filter(Boolean).join(', ') || 'your selected location';
}

function weatherMetadataLine(result: CoeWeatherToolResult, mode: WeatherResponseMode): string {
  if (mode === 'normal') return '';
  const updated = result.observedAt || result.generatedAt;
  const updatedLine = updated ? ` Updated ${formatTimeLabel(updated)}.` : '';
  if (mode === 'verbose') return updatedLine;
  const observed = result.observedAt ? ` Observed: ${formatTimeLabel(result.observedAt)}.` : '';
  return `${updatedLine} Source: ${result.provider}. Generated: ${formatTimeLabel(result.generatedAt)}.${observed}`;
}

function dailyForIntent(intent: CoeLiveContextIntent, result: CoeWeatherToolResult): CoeWeatherDaily | null {
  return result.daily[intent.dayOffset] ?? result.daily[0] ?? null;
}

function dailyWindowForPhenomenonIntent(intent: CoeLiveContextIntent, result: CoeWeatherToolResult): CoeWeatherDaily[] {
  const normalized = normalizeText(intent.query);
  const specificDay = /\b(today|tonight|tomorrow|day after|after that|and then|this afternoon|later)\b/.test(normalized);
  const targetDay = dailyForIntent(intent, result);
  if (specificDay) return targetDay ? [targetDay] : [];
  const start = Math.max(0, intent.dayOffset || 0);
  const count = Math.max(1, Math.min(intent.forecastDays || 3, 3));
  const days = result.daily.slice(start, start + count);
  return days.length ? days : targetDay ? [targetDay] : [];
}

function hourlyWindowForPhenomenonIntent(
  intent: CoeLiveContextIntent,
  result: CoeWeatherToolResult,
  days: CoeWeatherDaily[],
): CoeWeatherHourly[] {
  const targetDates = new Set(days.map((day) => day.date).filter(Boolean));
  if (targetDates.size > 0) {
    const matchingHours = result.hourly.filter((hour) => {
      const date = typeof hour.time === 'string' ? hour.time.slice(0, 10) : '';
      return targetDates.has(date);
    });
    if (matchingHours.length) return matchingHours;
  }
  return result.hourly.slice(0, intent.dayOffset > 0 ? 48 : 24);
}

function highestPrecipitationRisk(days: CoeWeatherDaily[], hours: CoeWeatherHourly[]): number | null {
  const values = [
    ...days.map((day) => day.precipitationProbabilityMax),
    ...hours.map((hour) => hour.precipitationProbability),
  ].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return values.length ? Math.max(...values) : null;
}

function highestPrecipitationHour(hours: CoeWeatherHourly[]): CoeWeatherHourly | null {
  return hours.reduce<CoeWeatherHourly | null>((best, hour) => {
    const current = hour.precipitationProbability ?? -1;
    const previous = best?.precipitationProbability ?? -1;
    return current > previous ? hour : best;
  }, null);
}

function mostRelevantPrecipitationInches(days: CoeWeatherDaily[]): number | null {
  const values = days
    .map((day) => day.precipitationInches)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return values.length ? Math.max(...values) : null;
}

function weatherConditionSummary(days: CoeWeatherDaily[]): string {
  const labels = [...new Set(days.map((day) => condition(day.weatherCode)).filter((label) => label !== 'unknown conditions'))];
  if (!labels.length) return 'unknown conditions';
  return labels.slice(0, 3).join(', ');
}

function composeWindRisk(
  result: CoeWeatherToolResult,
  context: LocationContext | null | undefined,
  mode: WeatherResponseMode,
): string {
  const wind = result.current?.windMph;
  const place = weatherPlaceLabel(result, context);
  const metadata = weatherMetadataLine(result, mode);
  if (typeof wind !== 'number' || !Number.isFinite(wind)) {
    return `I could reach ${result.provider}, but it did not return current wind speed for ${place}. ${sourceLine(result)}`;
  }
  const windLabel = formatMph(wind);
  const verdict = wind >= 40
    ? `Yes, wind is high right now in ${place} at ${windLabel}.`
    : wind >= 25
      ? `Yes, it is windy right now in ${place} at ${windLabel}.`
      : wind >= 12
        ? `It looks breezy in ${place}; current wind is ${windLabel}.`
        : `Wind does not look high right now in ${place}; current wind is ${windLabel}.`;
  return `${verdict} For future high-wind watches or warnings, I should use weather alerts instead of guessing from current wind alone.${metadata}`;
}

function composeCurrent(
  intent: CoeLiveContextIntent,
  result: CoeWeatherToolResult,
  context: LocationContext | null | undefined,
  mode: WeatherResponseMode,
): string {
  const current = result.current;
  if (!current) return `I could reach ${result.provider}, but it did not return current conditions. ${sourceLine(result)}`;
  const place = weatherPlaceLabel(result, context);
  const pieces = [
    `Right now in ${place}, it's ${formatTempShort(current.temperatureF)} and ${condition(current.weatherCode)}.`,
    `Feels like ${formatTempShort(current.feelsLikeF)}.`,
    `Humidity is ${formatPercent(current.humidityPercent)}, wind is ${formatMph(current.windMph)}.`,
  ];
  if (intent.tool === 'weather.jacket_judgment') {
    const temp = current.feelsLikeF ?? current.temperatureF;
    const wind = current.windMph ?? 0;
    const advice = typeof temp === 'number' && (temp < 55 || wind >= 18)
      ? 'Yes, I would grab a jacket.'
      : typeof temp === 'number' && temp < 68
        ? 'A light layer would be comfortable.'
        : 'You probably do not need a jacket unless you run cold.';
    pieces.unshift(advice);
  }
  const metadata = weatherMetadataLine(result, mode);
  if (metadata) pieces.push(metadata.trim());
  return pieces.join(' ');
}

function composeForecast(
  intent: CoeLiveContextIntent,
  result: CoeWeatherToolResult,
  context: LocationContext | null | undefined,
  mode: WeatherResponseMode,
): string {
  const place = weatherPlaceLabel(result, context);
  const metadata = weatherMetadataLine(result, mode);
  if (intent.forecastDays >= 10) {
    const days = result.daily.slice(0, 10).map((day) =>
      `${formatDateLabel(day.date)}: ${condition(day.weatherCode)}, high ${formatTempShort(day.highF)}, low ${formatTempShort(day.lowF)}, precipitation chance ${formatPercent(day.precipitationProbabilityMax)}.`
    );
    return `Here is the 10 day outlook for ${place}. ${days.join(' ')}${metadata}`;
  }

  const day = dailyForIntent(intent, result);
  if (!day) return `I could reach ${result.provider}, but it did not return a daily forecast. ${sourceLine(result)}`;
  const label = intent.dayOffset === 1 ? 'Tomorrow' : intent.dayOffset === 2 ? 'The day after tomorrow' : formatDateLabel(day.date);
  return `${label} in ${place} looks ${condition(day.weatherCode)}, high ${formatTempShort(day.highF)}, low ${formatTempShort(day.lowF)}. Precipitation chance is ${formatPercent(day.precipitationProbabilityMax)}, with precipitation around ${formatInches(day.precipitationInches)}.${metadata}`;
}

function composePrecipitationRisk(
  intent: CoeLiveContextIntent,
  result: CoeWeatherToolResult,
  context: LocationContext | null | undefined,
  mode: WeatherResponseMode,
): string {
  const phenomenon = intent.weatherPhenomenon ?? 'rain';
  if (phenomenon === 'wind') return composeWindRisk(result, context, mode);
  if (phenomenon === 'tornado') {
    const place = weatherPlaceLabel(result, context);
    const metadata = weatherMetadataLine(result, mode);
    return `I should not answer yes or no to tornado risk from a normal forecast feed. Tornado risk for ${place} must be checked against National Weather Service watches and warnings. Ask me to check weather alerts or tornado warnings, and I will use the alert path instead of guessing.${metadata}`;
  }

  const days = dailyWindowForPhenomenonIntent(intent, result);
  const relevantHours = hourlyWindowForPhenomenonIntent(intent, result, days);
  const matchingDays = days.filter((day) => weatherCodeMatchesPhenomenon(day.weatherCode, phenomenon));
  const matchingHours = relevantHours.filter((hour) => weatherCodeMatchesPhenomenon(hour.weatherCode, phenomenon));
  const hasMatchingWeatherCode = matchingDays.length > 0 || matchingHours.length > 0;
  const riskHours = matchingHours.length ? matchingHours : relevantHours;
  const wettest = highestPrecipitationHour(riskHours);
  const dailyRisk = highestPrecipitationRisk(days, riskHours);
  const timing = wettest?.time ? ` The highest hourly risk I see is around ${formatTimeLabel(wettest.time)}.` : '';
  const expectedPrecipitation = mostRelevantPrecipitationInches(days);
  const place = weatherPlaceLabel(result, context);
  const label = weatherPhenomenonLabel(phenomenon);
  const conditionSummary = weatherConditionSummary(days);
  const metadata = weatherMetadataLine(result, mode);

  if (phenomenon === 'rain') {
    const verdict = hasMatchingWeatherCode
      ? 'Yes, rain is likely enough that I would plan for it.'
      : typeof dailyRisk === 'number' && dailyRisk >= 35
        ? `I see precipitation risk, but the forecast conditions point to ${conditionSummary} rather than rain.`
        : 'Rain risk looks fairly low.';
    return `${verdict} For ${place}, the peak chance is ${formatPercent(dailyRisk)} and expected precipitation is ${formatInches(expectedPrecipitation)}.${timing}${metadata}`;
  }

  if (phenomenon === 'precipitation') {
    const verdict = typeof dailyRisk === 'number' && dailyRisk >= 60
      ? 'Yes, precipitation is likely enough that I would plan for it.'
      : typeof dailyRisk === 'number' && dailyRisk >= 35
        ? 'There is a meaningful precipitation chance.'
        : 'Precipitation risk looks fairly low.';
    return `${verdict} For ${place}, the peak chance is ${formatPercent(dailyRisk)} and expected precipitation is ${formatInches(expectedPrecipitation)}.${timing}${metadata}`;
  }

  if (hasMatchingWeatherCode) {
    const verdict = phenomenon === 'snow'
      ? 'Yes, snow shows up in the forecast.'
      : phenomenon === 'hail'
        ? 'Hail shows up in the forecast codes, so treat that as a severe-weather signal.'
        : `${label} show up in the forecast codes.`;
    return `${verdict} For ${place}, the peak chance is ${formatPercent(dailyRisk)} and expected precipitation is ${formatInches(expectedPrecipitation)}.${timing}${metadata}`;
  }

  const contrast = typeof dailyRisk === 'number' && dailyRisk >= 35
    ? ` I do see precipitation risk, but the forecast conditions point to ${conditionSummary} rather than ${label}.`
    : ` The forecast conditions I see are ${conditionSummary}.`;
  return `I do not see ${label} in the forecast codes for ${place}.${contrast} Peak precipitation chance is ${formatPercent(dailyRisk)}.${metadata}`;
}

export function composeWeatherLiveContextAnswer(
  intent: CoeLiveContextIntent,
  result: CoeWeatherToolResult,
  context: LocationContext | null | undefined,
  mode: WeatherResponseMode = 'normal',
): CoeLiveContextAnswer {
  if (result.status === 'needs_location') {
    const response = "I need a location before I can check the weather. Add city, state, and ZIP in Settings > My Profile, or allow a one-time current-location lookup.";
    return { response, speechText: response, source: 'weather_open_meteo', status: 'needs_location', intent, cacheTtlMs: getLiveContextCacheTtlMs(intent.tool) };
  }
  if (result.status !== 'ok') {
    const response = mode === 'normal'
      ? `I could not get live weather just now. ${result.error ?? 'The weather service did not return usable data.'}`
      : `I could not get live weather from ${result.provider} just now. ${result.error ?? 'The provider did not return usable data.'}`;
    return { response, speechText: response, source: 'weather_open_meteo', status: 'error', intent, cacheTtlMs: getLiveContextCacheTtlMs(intent.tool) };
  }

  const response =
    intent.tool === 'weather.forecast'
      ? composeForecast(intent, result, context, mode)
      : intent.tool === 'weather.precipitation_risk'
        ? composePrecipitationRisk(intent, result, context, mode)
        : composeCurrent(intent, result, context, mode);

  return {
    response,
    speechText: response,
    source: 'weather_open_meteo',
    status: 'ok',
    intent,
    cacheTtlMs: result.cacheTtlMs || getLiveContextCacheTtlMs(intent.tool),
  };
}

function sportsMetadataLine(result: CoeSportsToolResult, mode: WeatherResponseMode): string {
  if (mode === 'normal') return '';
  const generated = formatTimeLabel(result.generatedAt);
  if (mode === 'verbose') return ` Checked ${generated}.`;
  return ` Checked ${generated}. Source: ${result.provider}.`;
}

function sportsStartLabel(value: string | null | undefined): string {
  if (!value) return 'time not listed';
  return formatTimeLabel(value);
}

function sportsTeamLabel(intent: CoeLiveContextIntent, result: CoeSportsToolResult): string {
  return result.queryTeam || intent.sportsTeam || 'that team';
}

function orderedSportsCompetitors(event: CoeSportsEventSummary): CoeSportsTeamScore[] {
  const away = event.competitors.find((team) => team.homeAway === 'away');
  const home = event.competitors.find((team) => team.homeAway === 'home');
  if (away && home) return [away, home];
  return event.competitors;
}

function sportsScoreLine(event: CoeSportsEventSummary): string {
  const teams = orderedSportsCompetitors(event);
  if (teams.length === 0) return event.shortName || event.name;
  return teams
    .map((team) => `${team.shortDisplayName || team.displayName} ${team.score || '0'}`)
    .join(', ');
}

export function composeSportsLiveContextAnswer(
  intent: CoeLiveContextIntent,
  result: CoeSportsToolResult,
  mode: WeatherResponseMode = 'normal',
): CoeLiveContextAnswer {
  const metadata = sportsMetadataLine(result, mode);
  if (result.status === 'needs_team') {
    const response = 'Which team or league did you want me to check? For example, "What is the score of the Bears game?"';
    return { response, speechText: response, source: 'sports_espn', status: 'error', intent, cacheTtlMs: getLiveContextCacheTtlMs(intent.tool) };
  }
  if (result.status === 'error') {
    const response = `I could not verify live sports data just now. ${result.error ?? 'The sports provider did not return usable data.'}`;
    return { response, speechText: response, source: 'sports_espn', status: 'error', intent, cacheTtlMs: getLiveContextCacheTtlMs(intent.tool) };
  }
  if (result.status === 'not_playing' || result.events.length === 0) {
    const target = result.queryTeam || intent.sportsTeam
      ? `${sportsTeamLabel(intent, result)} playing`
      : intent.sportsLeague || result.league
        ? `${intent.sportsLeague || result.league} games`
        : 'a matching game';
    const response = `I do not see ${target} in the live scoreboard right now, so I should not give a score.${metadata}`;
    return { response, speechText: response, source: 'sports_espn', status: 'ok', intent, cacheTtlMs: result.cacheTtlMs || getLiveContextCacheTtlMs(intent.tool) };
  }

  const event = result.events[0];
  const state = event.statusState;
  let response: string;
  if (state === 'in') {
    const clock = event.displayClock && event.displayClock !== '0:00' ? `, ${event.displayClock} left` : '';
    const period = event.period ? ` ${event.period}${event.league === 'mlb' ? ' inning' : ' period'}` : '';
    const detail = event.statusDetail || `${period}${clock}`.trim();
    response = `${sportsScoreLine(event)}. ${detail || 'Game is in progress'}.`;
  } else if (state === 'post') {
    response = `Final: ${sportsScoreLine(event)}.`;
  } else {
    response = `${sportsTeamLabel(intent, result)} are not playing right now. They are scheduled for ${event.shortName || event.name} at ${sportsStartLabel(event.startTime)}.`;
  }

  if (event.venue && mode !== 'normal') response += ` Venue: ${event.venue}.`;
  response += metadata;
  return {
    response,
    speechText: response,
    source: 'sports_espn',
    status: 'ok',
    intent,
    cacheTtlMs: result.cacheTtlMs || getLiveContextCacheTtlMs(intent.tool),
  };
}

function newsItemLine(item: CoeNewsItemSummary, index: number): string {
  const publisher = item.publisher ? ` - ${item.publisher}` : '';
  const published = item.publishedAt ? ` (${formatTimeLabel(item.publishedAt)})` : '';
  return `${index + 1}. ${item.title}${publisher}${published}.`;
}

export function composeNewsLiveContextAnswer(
  intent: CoeLiveContextIntent,
  result: CoeNewsToolResult,
): CoeLiveContextAnswer {
  if (result.status !== 'ok' || result.items.length === 0) {
    const target = result.queryLabel || (intent.tool === 'news.topics_today' ? "today's top stories" : intent.query);
    const response = result.status === 'no_results'
      ? `I did not find fresh ${target} headlines from yesterday or today in ${result.provider}. I will not read older articles as current news.`
      : `I could not verify live news from ${result.provider} just now. ${result.error ?? 'The provider did not return matching headlines.'}`;
    return {
      response,
      speechText: response,
      source: 'news_google_rss',
      status: 'error',
      intent,
      cacheTtlMs: getLiveContextCacheTtlMs(intent.tool),
    };
  }

  const target = result.queryLabel || (intent.tool === 'news.topics_today' ? "today's top stories" : intent.query);
  const lines = result.items.slice(0, 3).map(newsItemLine).join(' ');
  const source = `Source: ${result.provider}, checked ${formatTimeLabel(result.generatedAt)}.`;
  const response = `Here are live headlines for ${target}. ${lines} ${source}`;
  const speechText = `Here are fresh headlines for ${target}. ${lines} Source: ${result.provider}.`;
  return {
    response,
    speechText,
    source: 'news_google_rss',
    status: 'ok',
    intent,
    cacheTtlMs: result.cacheTtlMs || getLiveContextCacheTtlMs(intent.tool),
  };
}

export function composeNewsEventsProviderUnavailable(
  intent: CoeLiveContextIntent,
  context: LocationContext | null | undefined,
): CoeLiveContextAnswer {
  const target = intent.tool === 'news.local_events'
    ? `local events${context?.label ? ` near ${context.label}` : ''}`
    : intent.tool === 'news.location_search'
      ? 'location or topic news'
      : "today's top news";
  const response = `I could not reach the built-in live news source for ${target}. Choose an available API provider from TALK TO, and I will use the lowest-cost capable model from that provider once, then return to local DugBee.`;
  return {
    response,
    speechText: response,
    source: 'news_provider_unavailable',
    status: 'needs_provider',
    intent,
    cacheTtlMs: getLiveContextCacheTtlMs(intent.tool),
  };
}

export function buildRecentLiveIntent(intent: CoeLiveContextIntent, context: LocationContext | null | undefined): CoeRecentLiveIntent {
  const fallbackLocationRef = [context?.city, context?.state, context?.zip].filter(Boolean).join(', ');
  return {
    topic: intent.topic,
    tool: intent.tool,
    locationRef: (context?.label ?? fallbackLocationRef) || 'unknown',
    resolvedAt: nowIso(),
    dayOffset: intent.dayOffset,
    forecastDays: intent.forecastDays,
    weatherPhenomenon: intent.weatherPhenomenon,
    weatherAlertKind: intent.weatherAlertKind,
    sportsLeague: intent.sportsLeague,
    sportsTeam: intent.sportsTeam,
  };
}
