const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const sourcePath = path.join(libRoot, 'coeLiveContextContract.ts');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const beeCssSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.css'), 'utf8');
const beeSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'bee.rs'), 'utf8');
const dugBeeBrainSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'dugbee_brain.rs'), 'utf8');
const rustSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'live_context.rs'), 'utf8');
const rustGeocodeSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'location_geocode.rs'), 'utf8');
const rustModSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'mod.rs'), 'utf8');
const rustLibSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const moduleSources = new Map([
  [sourcePath, fs.readFileSync(sourcePath, 'utf8')],
  [path.join(libRoot, 'coeLocationContext.ts'), fs.readFileSync(path.join(libRoot, 'coeLocationContext.ts'), 'utf8')],
  [path.join(libRoot, 'coeSpeechPolicy.ts'), fs.readFileSync(path.join(libRoot, 'coeSpeechPolicy.ts'), 'utf8')],
]);
const moduleCache = new Map();

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function resolveLocalModule(specifier, fromFile) {
  if (!specifier.startsWith('.')) return null;
  const fromDir = path.dirname(fromFile);
  const candidates = [
    path.resolve(fromDir, specifier),
    path.resolve(fromDir, `${specifier}.ts`),
    path.resolve(fromDir, `${specifier}.tsx`),
  ];
  return candidates.find((candidate) => moduleSources.has(candidate)) ?? null;
}

function loadModule(filePath) {
  if (moduleCache.has(filePath)) return moduleCache.get(filePath).exports;
  const source = moduleSources.get(filePath);
  assert.ok(source, `Missing fixture module source: ${filePath}`);
  const mod = { exports: {} };
  moduleCache.set(filePath, mod);
  const localRequire = (specifier) => {
    const localPath = resolveLocalModule(specifier, filePath);
    return localPath ? loadModule(localPath) : require(specifier);
  };
  vm.runInNewContext(transpile(source), {
    module: mod,
    exports: mod.exports,
    require: localRequire,
    console,
    Date,
    Intl,
    Math,
    Number,
  }, { filename: filePath });
  return mod.exports;
}

const live = loadModule(sourcePath);
const speech = loadModule(path.join(libRoot, 'coeSpeechPolicy.ts'));
const location = loadModule(path.join(libRoot, 'coeLocationContext.ts'));

const {
  buildLiveContextCacheKey,
  buildRecentLiveIntent,
  buildSportsLookupInput,
  buildWeatherLookupInput,
  classifyLiveContextRequest,
  composeNewsEventsProviderUnavailable,
  composeSportsLiveContextAnswer,
  composeWeatherLiveContextAnswer,
  getLiveContextCacheTtlMs,
  inferWeatherResponseMode,
  resolveLiveContextLocation,
} = live;
const { applyCoeSpeechPolicy } = speech;
const { buildLocationContextFromSavedProfile } = location;

assert.equal(classifyLiveContextRequest("What's it like outside?").tool, 'weather.current');
assert.equal(classifyLiveContextRequest("What's the weather tomorrow?").tool, 'weather.forecast');
assert.equal(classifyLiveContextRequest("What's the 10 day outlook?").forecastDays, 10);
assert.equal(classifyLiveContextRequest('Is it going to rain?').tool, 'weather.precipitation_risk');
assert.equal(classifyLiveContextRequest('Is it going to rain?').weatherPhenomenon, 'rain');
assert.equal(classifyLiveContextRequest('Will it rain tonight?').tool, 'weather.precipitation_risk');
assert.equal(classifyLiveContextRequest('Will it rain tonight?').dayOffset, 0);
assert.equal(classifyLiveContextRequest('Will it rain tonight?').weatherPhenomenon, 'rain');
assert.equal(classifyLiveContextRequest('Is it going to snow?').weatherPhenomenon, 'snow');
assert.equal(classifyLiveContextRequest('Any hail tonight?').weatherPhenomenon, 'hail');
assert.equal(classifyLiveContextRequest('Will there be lightning?').weatherPhenomenon, 'lightning');
assert.equal(classifyLiveContextRequest('Is it going to be windy?').weatherPhenomenon, 'wind');
assert.equal(classifyLiveContextRequest('Is there a tornado coming?').weatherPhenomenon, 'tornado');
assert.equal(classifyLiveContextRequest('Any flood advisories?').tool, 'weather.alerts');
assert.equal(classifyLiveContextRequest('Any flood advisories?').weatherPhenomenon, 'flood');
assert.equal(classifyLiveContextRequest('Any flood advisories?').weatherAlertKind, 'advisory');
assert.equal(classifyLiveContextRequest('Is there a winter storm warning?').tool, 'weather.alerts');
assert.equal(classifyLiveContextRequest('Is there a winter storm warning?').weatherPhenomenon, 'winter_storm');
assert.equal(classifyLiveContextRequest('Is there a winter storm warning?').weatherAlertKind, 'warning');
assert.equal(classifyLiveContextRequest('Severe thunderstorm watch near me').tool, 'weather.alerts');
assert.equal(classifyLiveContextRequest('Severe thunderstorm watch near me').weatherPhenomenon, 'severe_thunderstorm');
assert.equal(classifyLiveContextRequest('Severe thunderstorm watch near me').weatherAlertKind, 'watch');
assert.equal(classifyLiveContextRequest('Any severe weather outlook?').tool, 'weather.alerts');
assert.equal(classifyLiveContextRequest('Any severe weather outlook?').weatherAlertKind, 'outlook');
assert.equal(classifyLiveContextRequest('Do I need a jacket?').tool, 'weather.jacket_judgment');
assert.equal(classifyLiveContextRequest('What are some important news topics for today?').tool, 'news.topics_today');
assert.equal(classifyLiveContextRequest('What events are happening near me?').tool, 'news.local_events');
assert.equal(classifyLiveContextRequest('What news is happening in Buffalo?').tool, 'news.location_search');
assert.equal(classifyLiveContextRequest('What is the score to the Bears game?').tool, 'sports.scoreboard');
assert.equal(classifyLiveContextRequest('What is the score to the Bears game?').sportsTeam, 'Chicago Bears');
assert.equal(classifyLiveContextRequest('What is the score to the Bears game?').sportsLeague, 'nfl');
assert.equal(classifyLiveContextRequest('What is the score to the Yankees game?').tool, 'sports.scoreboard');
assert.equal(classifyLiveContextRequest('What is the score to the Yankees game?').sportsTeam, null);
assert.equal(classifyLiveContextRequest('Tomorrow?', {
  topic: 'weather',
  tool: 'weather.current',
  locationRef: 'Geneseo, NY',
  resolvedAt: '2026-06-07T12:00:00.000Z',
}).tool, 'weather.forecast');
assert.equal(classifyLiveContextRequest('Tomorrow?', {
  topic: 'weather',
  tool: 'weather.precipitation_risk',
  locationRef: 'Geneseo, NY',
  resolvedAt: '2026-06-07T12:00:00.000Z',
  weatherPhenomenon: 'snow',
}).weatherPhenomenon, 'snow', 'Weather phenomenon follow-up should stay specific');
assert.equal(classifyLiveContextRequest('Tomorrow?'), null, 'Standalone carryover should require a recent weather intent');
assert.equal(classifyLiveContextRequest('Where did that come from?', {
  topic: 'weather',
  tool: 'weather.current',
  locationRef: 'Geneseo, NY',
  resolvedAt: '2026-06-07T12:00:00.000Z',
}).tool, 'weather.current', 'Weather source follow-up should stay on the weather tool');
assert.equal(inferWeatherResponseMode("What's the weather?"), 'normal');
assert.equal(inferWeatherResponseMode('Can I get more details?'), 'verbose');
assert.equal(inferWeatherResponseMode('Where did that come from?'), 'debug');

const savedLocation = buildLocationContextFromSavedProfile({
  homeZip: '14454',
  city: 'Geneseo',
  state: 'NY',
  country: 'US',
  timezone: 'America/New_York',
  latitude: 42.7959,
  longitude: -77.8169,
  allowPreciseStorage: false,
  savedAt: '2026-06-07T12:00:00.000Z',
});
const manualLocation = resolveLiveContextLocation('weather in Chicago, IL', [savedLocation]);
assert.equal(manualLocation.source, 'manual_query', 'Manual place in the request should override saved profile for this request');

const intent = classifyLiveContextRequest('Do I need a jacket?');
const lookupInput = buildWeatherLookupInput(intent, savedLocation);
assert.equal(lookupInput.tool, 'weather.jacket_judgment');
assert.equal(lookupInput.city, 'Geneseo');
assert.equal(lookupInput.state, 'NY');
assert.equal(lookupInput.country, 'US');
assert.equal(lookupInput.zip, '14454');
assert.equal(lookupInput.lat, 42.7959);
assert.equal(lookupInput.lon, -77.8169);
assert.equal(lookupInput.forecastDays, 2);

assert.equal(getLiveContextCacheTtlMs('weather.current'), 5 * 60 * 1000);
assert.equal(getLiveContextCacheTtlMs('weather.forecast'), 30 * 60 * 1000);
assert.equal(getLiveContextCacheTtlMs('news.topics_today'), 5 * 60 * 1000);
assert.equal(getLiveContextCacheTtlMs('sports.scoreboard'), 30 * 1000);
assert.ok(buildLiveContextCacheKey(intent, savedLocation).includes('weather.jacket_judgment'));
assert.equal(buildRecentLiveIntent(intent, savedLocation).topic, 'weather');

const sportsIntent = classifyLiveContextRequest('What is the score to the Bears game?');
const sportsLookupInput = buildSportsLookupInput(sportsIntent);
assert.equal(sportsLookupInput.tool, 'sports.scoreboard');
assert.equal(sportsLookupInput.team, 'Chicago Bears');
assert.equal(sportsLookupInput.league, 'nfl');
assert.ok(buildLiveContextCacheKey(sportsIntent, null).includes('sports.scoreboard:nfl:chicago bears'));

const generatedAt = new Date().toISOString();
const weatherResult = {
  tool: 'weather.current',
  status: 'ok',
  provider: 'Open-Meteo',
  sourceUrl: 'https://open-meteo.com/',
  generatedAt,
  observedAt: '2026-06-07T12:00',
  locationLabel: 'Geneseo, NY',
  locationConfidence: 'high',
  stale: false,
  cacheTtlMs: 5 * 60 * 1000,
  current: {
    temperatureF: 61,
    feelsLikeF: 58,
    humidityPercent: 70,
    windMph: 14,
    windDirectionDegrees: 250,
    weatherCode: 3,
    observedAt: '2026-06-07T12:00',
  },
  daily: [
    { date: '2026-06-07', highF: 68, lowF: 51, weatherCode: 3, precipitationProbabilityMax: 20, precipitationInches: 0 },
    { date: '2026-06-08', highF: 72, lowF: 55, weatherCode: 61, precipitationProbabilityMax: 65, precipitationInches: 0.25 },
    { date: '2026-06-09', highF: 75, lowF: 56, weatherCode: 2, precipitationProbabilityMax: 15, precipitationInches: 0 },
  ],
  hourly: [
    { time: '2026-06-07T13:00', precipitationProbability: 10, precipitationInches: 0, weatherCode: 3 },
    { time: '2026-06-07T18:00', precipitationProbability: 55, precipitationInches: 0.05, weatherCode: 61 },
  ],
  error: null,
};

const currentAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest("What's the temperature outside?"), weatherResult, savedLocation);
assert.equal(currentAnswer.status, 'ok');
assert.ok(currentAnswer.response.includes('Right now'));
assert.ok(currentAnswer.response.includes("it's 61° and overcast"));
assert.ok(currentAnswer.response.includes('Feels like 58°'));
assert.ok(currentAnswer.response.includes('wind is 14 mph'));
assert.ok(!currentAnswer.response.includes('Open-Meteo'));
assert.ok(!currentAnswer.response.includes('Provider:'));
assert.ok(!currentAnswer.response.includes('Fresh from'));
assert.ok(!currentAnswer.response.includes('saved location profile'));
assert.equal(applyCoeSpeechPolicy(currentAnswer.response).blocked, false, 'Weather answer must be speech-safe text, not raw JSON');

const verboseAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest("What's the temperature outside?"), weatherResult, savedLocation, 'verbose');
assert.ok(verboseAnswer.response.includes('Updated'));
assert.ok(!verboseAnswer.response.includes('Source: Open-Meteo'));

const debugAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest("What's the temperature outside?"), weatherResult, savedLocation, 'debug');
assert.ok(debugAnswer.response.includes('Source: Open-Meteo'));
assert.ok(debugAnswer.response.includes('Generated:'));

const tomorrowAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest("What's the weather tomorrow?"), weatherResult, savedLocation);
assert.ok(tomorrowAnswer.response.includes('Tomorrow'));
assert.ok(tomorrowAnswer.response.includes('Precipitation chance is 65%'));

const rainAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Is it going to rain?'), weatherResult, savedLocation);
assert.ok(rainAnswer.response.includes('peak chance'));
assert.ok(!rainAnswer.response.includes('Open-Meteo'));
const rainTonightAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Will it rain tonight?'), weatherResult, savedLocation);
assert.equal(rainTonightAnswer.speechText, rainTonightAnswer.response, 'Rain tonight should stay a speakable local weather answer');

const snowAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Is it going to snow?'), weatherResult, savedLocation);
assert.ok(snowAnswer.response.includes('I do not see snow'), 'Rainy forecast must not be answered as snow');
assert.ok(snowAnswer.response.includes('rather than snow'), 'Snow answer should distinguish rain from snow');

const snowyResult = {
  ...weatherResult,
  daily: [
    { date: '2026-06-07', highF: 30, lowF: 22, weatherCode: 71, precipitationProbabilityMax: 70, precipitationInches: 0.3 },
  ],
  hourly: [
    { time: '2026-06-07T13:00', precipitationProbability: 65, precipitationInches: 0.1, weatherCode: 71 },
  ],
};
const snowPositiveAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Is it going to snow?'), snowyResult, savedLocation);
assert.ok(snowPositiveAnswer.response.includes('Yes, snow shows up'), 'Snow codes should produce a snow-specific yes');
const rainAgainstSnowAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Is it going to rain?'), snowyResult, savedLocation);
assert.ok(rainAgainstSnowAnswer.response.includes('rather than rain'), 'Snowy precipitation must not be answered as rain');

const hailResult = {
  ...weatherResult,
  daily: [
    { date: '2026-06-07', highF: 78, lowF: 62, weatherCode: 96, precipitationProbabilityMax: 80, precipitationInches: 0.6 },
  ],
  hourly: [
    { time: '2026-06-07T19:00', precipitationProbability: 75, precipitationInches: 0.3, weatherCode: 96 },
  ],
};
const hailAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Any hail tonight?'), hailResult, savedLocation);
assert.ok(hailAnswer.response.includes('Hail shows up'), 'Hail codes should produce a hail-specific warning');

const lightningAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Will there be lightning?'), {
  ...hailResult,
  daily: [{ ...hailResult.daily[0], weatherCode: 95 }],
  hourly: [{ ...hailResult.hourly[0], weatherCode: 95 }],
}, savedLocation);
assert.ok(lightningAnswer.response.includes('lightning or thunderstorms'), 'Lightning should map to thunderstorm forecast codes');

const windAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Is it windy?'), weatherResult, savedLocation);
assert.ok(windAnswer.response.includes('breezy'), 'Wind questions should answer from wind speed, not precipitation');

const tornadoAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('Is there a tornado coming?'), weatherResult, savedLocation);
assert.ok(tornadoAnswer.response.includes('should not answer yes or no to tornado risk'), 'Tornado risk should not be guessed from a normal forecast feed');
assert.ok(tornadoAnswer.response.includes('National Weather Service'), 'Tornado risk should point at NWS alerts');

const tenDayResult = { ...weatherResult, daily: Array.from({ length: 10 }, (_, i) => ({
  date: `2026-06-${String(7 + i).padStart(2, '0')}`,
  highF: 70 + i,
  lowF: 50 + i,
  weatherCode: i % 2 === 0 ? 2 : 3,
  precipitationProbabilityMax: 10 + i,
  precipitationInches: 0,
})) };
const tenDayAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest('10 day outlook'), tenDayResult, savedLocation);
assert.ok(tenDayAnswer.response.includes('10 day outlook'));
assert.ok(!tenDayAnswer.response.includes('Provider: Open-Meteo'));

const noLocationAnswer = composeWeatherLiveContextAnswer(classifyLiveContextRequest("What's it like outside?"), {
  ...weatherResult,
  status: 'needs_location',
  current: null,
  daily: [],
  hourly: [],
}, null);
assert.equal(noLocationAnswer.status, 'needs_location');
assert.ok(noLocationAnswer.response.includes('location before I can check the weather'));

const sportsLiveResult = {
  tool: 'sports.scoreboard',
  status: 'ok',
  provider: 'ESPN',
  sourceUrl: 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard',
  generatedAt,
  stale: false,
  cacheTtlMs: 15 * 1000,
  queryTeam: 'Chicago Bears',
  league: 'nfl',
  events: [{
    id: '401000001',
    league: 'nfl',
    leagueName: 'NFL',
    name: 'Green Bay Packers at Chicago Bears',
    shortName: 'GB @ CHI',
    startTime: '2026-09-13T17:00Z',
    statusState: 'in',
    statusDescription: 'In Progress',
    statusDetail: '3rd Quarter',
    period: 3,
    displayClock: '8:21',
    venue: 'Soldier Field',
    sourceUrl: 'https://www.espn.com/nfl/game/_/gameId/401000001',
    competitors: [
      { displayName: 'Green Bay Packers', shortDisplayName: 'Packers', abbreviation: 'GB', homeAway: 'away', score: '14', winner: null },
      { displayName: 'Chicago Bears', shortDisplayName: 'Bears', abbreviation: 'CHI', homeAway: 'home', score: '10', winner: null },
    ],
  }],
  error: null,
};
const sportsLiveAnswer = composeSportsLiveContextAnswer(sportsIntent, sportsLiveResult);
assert.equal(sportsLiveAnswer.status, 'ok');
assert.ok(sportsLiveAnswer.response.includes('Packers 14, Bears 10'));
assert.ok(!sportsLiveAnswer.response.includes('ESPN'));
assert.ok(!sportsLiveAnswer.response.includes('Source:'));
assert.equal(applyCoeSpeechPolicy(sportsLiveAnswer.response).blocked, false);

const sportsScheduledAnswer = composeSportsLiveContextAnswer(sportsIntent, {
  ...sportsLiveResult,
  cacheTtlMs: 60 * 1000,
  events: [{ ...sportsLiveResult.events[0], statusState: 'pre', statusDetail: 'Scheduled', displayClock: null }],
});
assert.ok(sportsScheduledAnswer.response.includes('are not playing right now'));
assert.ok(sportsScheduledAnswer.response.includes('scheduled'));

const sportsNotPlayingAnswer = composeSportsLiveContextAnswer(sportsIntent, {
  ...sportsLiveResult,
  status: 'not_playing',
  events: [],
});
assert.ok(sportsNotPlayingAnswer.response.includes('do not see Chicago Bears playing'));
assert.ok(sportsNotPlayingAnswer.response.includes('should not give a score'));

const sportsDebugAnswer = composeSportsLiveContextAnswer(sportsIntent, sportsLiveResult, 'debug');
assert.ok(sportsDebugAnswer.response.includes('Source: ESPN'));

const newsAnswer = composeNewsEventsProviderUnavailable(classifyLiveContextRequest('What are the important news topics for today?'), savedLocation);
assert.equal(newsAnswer.status, 'needs_provider');
assert.ok(newsAnswer.response.includes('could not reach the built-in live news source'));
assert.ok(newsAnswer.response.includes('lowest-cost capable model'));
assert.ok(newsAnswer.response.includes('return to local DugBee'));
assert.equal(applyCoeSpeechPolicy(newsAnswer.response).blocked, false);

assert.ok(beeStripSource.includes('classifyLiveContextRequest'), 'BeeStrip must intercept weather/news/events/sports requests');
assert.ok(beeStripSource.includes('lookup_weather_live_context'), 'BeeStrip must call the Rust weather tool');
assert.ok(beeStripSource.includes('lookup_weather_alerts_live_context'), 'BeeStrip must call the Rust NWS weather alerts tool');
assert.ok(beeStripSource.includes('lookup_sports_live_context'), 'BeeStrip must call the Rust sports tool');
assert.ok(beeStripSource.includes('liveContextCacheRef'), 'BeeStrip must maintain a low-latency live-context cache');
assert.ok(beeStripSource.includes('inferWeatherResponseMode'), 'BeeStrip must keep source/debug metadata behind explicit response modes');
assert.ok(beeStripSource.includes("responseSource: 'live_context'"), 'BeeStrip must log live context responses deterministically');
assert.ok(beeStripSource.includes("responseSource: 'weather_alerts_nws'"), 'BeeStrip must log NWS alert responses deterministically');
assert.ok(beeStripSource.includes('DUGBEE_WEATHER_ALERT_CHECK_MS'), 'DugBee must monitor saved-location weather alerts on a bounded interval');
assert.ok(beeStripSource.includes('weatherAlertCheckInFlightRef'), 'Background weather alert checks must use an in-flight guard');
assert.ok(beeStripSource.includes('window.setTimeout(check, 4500)'), 'Background weather alert checks must start after shell/TTS startup has time to settle');
assert.ok(beeStripSource.includes('window.setInterval(check, DUGBEE_WEATHER_ALERT_CHECK_MS)'), 'Background weather alert checks must run on the bounded interval, not in a startup loop');
assert.ok(beeStripSource.includes('bee-weather-alert-overlay'), 'Weather alerts must render a native top-layer popup');
assert.ok(beeCssSource.includes('.bee-weather-alert-overlay'), 'Weather alert overlay styles missing');
assert.ok(beeCssSource.includes('z-index: 2147483647'), 'Weather alert overlay must sit in the top visual layer');
assert.ok(beeCssSource.includes('.bee-weather-alert-action--primary'), 'Weather alert popup must include a visible NWS details action');
assert.ok(beeCssSource.includes('@media (max-width: 560px)'), 'Weather alert popup must have a small-window layout');
assert.ok(beeCssSource.includes('pointer-events: auto'), 'Weather alert card/actions must remain clickable above the overlay');
assert.ok(beeStripSource.includes('get_location_profile'), 'Weather alerts must use the saved app location profile');
assert.ok(beeStripSource.includes('toRecentLiveIntents(recentIntentsRef.current)'), 'BeeStrip must route live context through the Phase 14D session intent trail');
assert.ok(beeStripSource.includes('pendingHandoff && !isPotentialHandoffReply'), 'Fresh local requests must not be swallowed by stale API handoff prompts');
assert.ok(beeStripSource.includes("await invoke('dugbee_brain_decline_handoff').catch(() => null);"), 'Fresh local requests must cancel stale pending handoffs before continuing');
assert.ok(beeStripSource.includes("if (answer.intent.topic === 'weather') clearPendingDugBeeReply();"), 'Weather answers must not leave DugBee waiting for an API provider choice');
assert.ok(beeStripSource.includes('speechText: response,'), 'Weather provider fallback failures must still be speakable locally');
assert.ok(beeSource.includes('lookup_weather_alerts_live_context'), 'Legacy DugBee weather alert branch must route through the live-context NWS alert source of truth');
assert.ok(!beeSource.includes('dugbee_skills::get_weather_alerts(ul.lat, ul.lon)'), 'Legacy DugBee weather alert branch must not call the old direct NWS helper');
assert.ok(dugBeeBrainSource.includes('Instant::now().duration_since(*started).as_secs() <= proposal.expires_in_secs'), 'Rust handoff proposals must honor their expiry window');
assert.ok(dugBeeBrainSource.includes('let _ = dugbee_brain_decline_handoff();\n    None'), 'Unrelated input must cancel a pending handoff and continue through normal local routing');

assert.ok(rustSource.includes('https://api.open-meteo.com/v1/forecast'), 'Rust weather command must use Open-Meteo forecast API');
assert.ok(rustSource.includes('https://api.weather.gov/alerts/active?point={lat},{lon}'), 'Rust weather alert command must use National Weather Service active alerts by point');
assert.ok(rustSource.includes('More AI by Trier OS weather-alerts'), 'NWS alert requests must send a More AI User-Agent');
assert.ok(rustSource.includes('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard'), 'Rust sports command must use ESPN scoreboard API');
assert.ok(rustSource.includes('lookup_sports_live_context'), 'Rust sports command must be implemented');
assert.ok(rustSource.includes('Duration::from_secs(8)'), 'Live context commands must use bounded timeouts');
assert.ok(rustGeocodeSource.includes('https://geocoding-api.open-meteo.com/v1/search'), 'Rust shared geocoder must use Open-Meteo geocoding');
assert.ok(rustGeocodeSource.includes('countryCode'), 'Rust shared geocoder must filter Open-Meteo results by country code');
assert.ok(rustSource.includes('GeocodeLookup'), 'Rust weather command must use the shared filtered geocoder fallback');
assert.ok(rustSource.includes('input.lat'), 'Rust weather command must prefer coordinate lookup before geocoding');
assert.ok(rustSource.includes('temperature_unit", "fahrenheit"'), 'Weather command must request Fahrenheit for US-friendly speech');
assert.ok(rustModSource.includes('pub mod live_context'), 'Live context command module must be registered');
assert.ok(rustLibSource.includes('commands::live_context::lookup_weather_live_context'), 'Live context command must be invokable');
assert.ok(rustLibSource.includes('commands::live_context::lookup_weather_alerts_live_context'), 'Weather alerts live context command must be invokable');
assert.ok(rustLibSource.includes('commands::live_context::lookup_sports_live_context'), 'Sports live context command must be invokable');
assert.equal(packageJson.scripts['test:coe-live-context'], 'node scripts/test_coe_live_context_contract.cjs');

console.log('COE live context contract OK (weather tools, sports scoreboard, news/events provider gate, cache policy, speech-safe composition)');
