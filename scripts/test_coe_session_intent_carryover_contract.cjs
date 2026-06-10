const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const carryoverPath = path.join(libRoot, 'coeSessionIntentCarryoverContract.ts');
const livePath = path.join(libRoot, 'coeLiveContextContract.ts');
const locationPath = path.join(libRoot, 'coeLocationContext.ts');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const chatSource = fs.readFileSync(path.join(root, 'src', 'components', 'ChatWorkspace.tsx'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const moduleSources = new Map([
  [carryoverPath, fs.readFileSync(carryoverPath, 'utf8')],
  [livePath, fs.readFileSync(livePath, 'utf8')],
  [locationPath, fs.readFileSync(locationPath, 'utf8')],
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

const carryover = loadModule(carryoverPath);
const live = loadModule(livePath);
const location = loadModule(locationPath);

const {
  buildRecentIntentPromptBlock,
  buildSessionIntentSummary,
  classifyCarryoverRequest,
  clearSessionIntentsForNewSession,
  inferSessionIntentFromText,
  pushSessionIntent,
  shouldClearCarryoverForExplicitTopic,
  toRecentLiveIntents,
} = carryover;
const { classifyLiveContextRequest } = live;
const { buildLocationContextFromSavedProfile } = location;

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

let history = [];
const firstWeather = classifyLiveContextRequest("What's the weather?");
assert.equal(firstWeather.tool, 'weather.current');
history = pushSessionIntent(history, buildSessionIntentSummary({
  topic: firstWeather.topic,
  tool: firstWeather.tool,
  source: 'live_context',
  locationContext: savedLocation,
  label: firstWeather.query,
  dayOffset: firstWeather.dayOffset,
  forecastDays: firstWeather.forecastDays,
  resolvedAt: '2026-06-07T12:00:00.000Z',
}));

const tomorrow = classifyLiveContextRequest('What about tomorrow?', toRecentLiveIntents(history));
assert.equal(tomorrow.tool, 'weather.forecast');
assert.equal(tomorrow.dayOffset, 1, 'Tomorrow should inherit the weather topic');
history = pushSessionIntent(history, buildSessionIntentSummary({
  topic: tomorrow.topic,
  tool: tomorrow.tool,
  source: 'live_context',
  locationContext: savedLocation,
  label: tomorrow.query,
  dayOffset: tomorrow.dayOffset,
  forecastDays: tomorrow.forecastDays,
  resolvedAt: '2026-06-07T12:01:00.000Z',
}));

const dayAfter = classifyLiveContextRequest('And the day after?', toRecentLiveIntents(history));
assert.equal(dayAfter.tool, 'weather.forecast');
assert.equal(dayAfter.dayOffset, 2, 'The day after should continue the weather sequence');

history = pushSessionIntent(history, buildSessionIntentSummary({
  topic: dayAfter.topic,
  tool: dayAfter.tool,
  source: 'live_context',
  locationContext: savedLocation,
  label: dayAfter.query,
  dayOffset: dayAfter.dayOffset,
  forecastDays: dayAfter.forecastDays,
  resolvedAt: '2026-06-07T12:02:00.000Z',
}));
history = pushSessionIntent(history, buildSessionIntentSummary({
  topic: 'location',
  tool: 'location.current',
  source: 'location_context',
  locationContext: savedLocation,
  label: 'location:current',
  resolvedAt: '2026-06-07T12:03:00.000Z',
}));
assert.equal(history.length, 3, 'Only the last three resolved intents should be retained');

const explicitNews = classifyLiveContextRequest('What news is happening in Buffalo?', toRecentLiveIntents(history));
assert.equal(explicitNews.tool, 'news.location_search');
assert.equal(shouldClearCarryoverForExplicitTopic('What news is happening in Buffalo?', history), true);
const cleared = classifyCarryoverRequest('What news is happening in Buffalo?', history);
assert.equal(cleared.kind, 'clear', 'Explicit new topics should clear carryover instead of inheriting weather');

const afterSessionSwitch = clearSessionIntentsForNewSession('session-a', 'session-b', history);
assert.equal(afterSessionSwitch.length, 0, 'New COE session should clear recent intent carryover');

const promptBlock = buildRecentIntentPromptBlock(history);
assert.ok(promptBlock.includes('Recent resolved user intents'), 'Prompt block should summarize recent intents');
assert.ok(promptBlock.includes('locationRef=Geneseo, NY'), 'Prompt block should keep useful city/state context');
assert.equal(promptBlock.includes('14454'), false, 'Prompt block must not leak an unapproved ZIP');
assert.equal(promptBlock.includes('latitude'), false, 'Prompt block must not include precise coordinates');

const newsHistory = [buildSessionIntentSummary({
  topic: 'news',
  tool: 'news.topics_today',
  source: 'live_context',
  locationContext: savedLocation,
  label: 'important news topics',
})];
const newsFollowup = classifyCarryoverRequest('What else?', newsHistory);
assert.equal(newsFollowup.kind, 'news_followup');
assert.equal(newsFollowup.inheritsFrom.tool, 'news.topics_today');

const codingIntent = inferSessionIntentFromText('Audit the IDE code for broken runtime paths', 'ide');
assert.equal(codingIntent.topic, 'coding');
assert.equal(codingIntent.tool, 'coding.audit');
const codingFollowup = classifyCarryoverRequest('continue with the next file', [codingIntent]);
assert.equal(codingFollowup.kind, 'coding_followup');

const locationIntent = inferSessionIntentFromText('what is my zip code');
assert.equal(locationIntent.topic, 'location');
assert.equal(locationIntent.tool, 'location.zip');

assert.ok(beeStripSource.includes('recentIntentsRef'), 'BeeStrip must keep a rolling intent history');
assert.ok(beeStripSource.includes('clearSessionIntentsForNewSession'), 'BeeStrip must clear carryover on new sessions');
assert.ok(beeStripSource.includes('recentIntents: recentIntentsRef.current.slice(0, 3)'), 'BeeStrip must pass the last three intents to Chat turns');
assert.ok(beeStripSource.includes('toRecentLiveIntents(recentIntentsRef.current)'), 'BeeStrip live-context routing must consume the session intent trail');
assert.ok(chatSource.includes('buildRecentIntentPromptBlock'), 'ChatWorkspace must inject the recent intent block into COE model turns');
assert.ok(chatSource.includes('recentIntents?: CoeSessionIntentSummary[]'), 'ChatWorkspace turn metadata must carry recent intents');
assert.equal(packageJson.scripts['test:coe-intent-carryover'], 'node scripts/test_coe_session_intent_carryover_contract.cjs');

console.log('COE session intent carryover contract OK (last-3 history, weather follow-ups, explicit clears, privacy-safe prompts)');
