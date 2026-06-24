#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const beeStrip = read('src/components/BeeStrip.tsx');
const pkg = JSON.parse(read('package.json'));

function indexOfRequired(source, needle, label = needle) {
  const index = source.indexOf(needle);
  assert.notEqual(index, -1, `${label} is missing`);
  return index;
}

const modelHandoffIndex = indexOfRequired(
  beeStrip,
  "logBeeEvent('model.handoff', 'dugbee_chat_bridge'",
  'generic DugBee model handoff',
);

const timeIndex = indexOfRequired(beeStrip, 'const timeDateResponse = getDugBeeTimeDateResponse');
assert.ok(timeIndex < modelHandoffIndex, 'time/date must be answered before generic model handoff');
assert.match(
  beeStrip,
  /answerLocalDugBeeSkill\(timeDateResponse\.response,\s*timeDateResponse\.intent,\s*'dugbee_time_date'\)/,
  'time/date must use the local DugBee skill answer path',
);

const mathIndex = indexOfRequired(beeStrip, 'const mathAnswer = getDugBeeMathResponse');
assert.ok(mathIndex < modelHandoffIndex, 'math must be answered before generic model handoff');
assert.match(
  beeStrip,
  /answerLocalDugBeeSkill\(mathAnswer\.response,\s*'dugbee:math',\s*'dugbee_math'\)/,
  'math must use the local DugBee skill answer path',
);

const weatherAlertIndex = indexOfRequired(beeStrip, 'const weatherAlertRequest = isWeatherAlertRequest');
const liveContextIndex = indexOfRequired(beeStrip, 'const liveContextIntent = classifyLiveContextRequest');
assert.ok(weatherAlertIndex < modelHandoffIndex, 'weather alerts must be handled before generic model handoff');
assert.ok(liveContextIndex < modelHandoffIndex, 'weather/news live context must be handled before generic model handoff');

for (const required of [
  'lookup_weather_alerts_live_context',
  'weather_alerts_nws',
  'lookup_weather_live_context',
  'weather_open_meteo',
  'lookupWeatherViaBrowserFetch',
  'weather_browser_fetch',
  'lookup_news_live_context',
  'news_google_rss',
]) {
  assert.ok(beeStrip.includes(required), `DugBee built-in live-context path must include ${required}`);
}

assert.ok(
  beeStrip.includes('composeNewsEventsProviderUnavailable'),
  'news/events failures must use provider-unavailable copy before any one-shot handoff',
);
assert.ok(
  beeStrip.includes('If the selected provider cannot browse live web sources, say that directly and do not invent current headlines.'),
  'news/events fallback must forbid invented current headlines',
);
assert.ok(
  beeStrip.includes('External DugBee network requests are disabled, but local questions, math, timers, local diagnostics, and local-only skills still work.'),
  'Safe Mode copy must preserve local-only DugBee built-ins',
);

assert.equal(
  pkg.scripts['test:dugbee-builtins'],
  'node scripts/test_dugbee_builtin_skill_routing_contract.cjs',
  'package.json must expose test:dugbee-builtins',
);

console.log('DugBee built-in skill routing OK (local time/math first, live weather/news before model handoff, safe fallback copy)');
