const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const beeStrip = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');

const requiredNavAliases = [
  'sounds',
  'take me to video',
  'take me to picture',
  'take me to images',
  'take me to image editor',
  'take me to build',
  'build a skill',
  'open create',
  'open platform',
  'flat form',
  'agents llm api',
  'agents and models',
  'connect ai',
  'model registry',
  'browse models',
  'bridge agent',
  'mcp servers',
  'm c p',
  'external apps',
  'ext apps',
  'usage and cost',
  'email rep',
  'e mail reputation',
  'd mark monitor',
  'ai web',
  'collaboration',
  'take me to content',
  'grow content',
  'take me to creator',
  'document creator',
  'go to documents',
  'take me to extractor',
  'document extractor',
  'take me to ai colosseum',
  'ai coliseum',
  'collosseum',
  'ai column cs',
  'ai column c s',
  'ai columns',
  'ai game arena',
];

const requiredWebAliases = [
  'youtub',
  'you tube',
  'google',
  'craigslist',
  'craigs list',
  'e bay',
  'bing',
  'git hub',
  'reddit',
  'amazon',
  'walmart',
  'facebook',
  'linked in',
  'wikipedia',
  'more ai repo',
  'trier os repo',
];

const requiredWeatherRadarSnippets = [
  'isWeatherRadarRequest',
  'extractWeatherRadarManualLocation',
  'buildWeatherRadarWebViewTarget',
  'weatherMapAction',
  'weather radar',
  'local radar',
  'show weather radar',
  'weather map',
  'radar map',
  'weather.radar',
  'dugbee-weather-radar',
  'https://www.windy.com/',
  'Opening local weather radar',
];

for (const alias of requiredNavAliases) {
  assert.ok(
    beeStrip.includes(alias),
    `DugBee quick-nav should include conversational alias: ${alias}`,
  );
}

for (const alias of requiredWebAliases) {
  assert.ok(
    beeStrip.includes(alias),
    `DugBee web shortcut should include conversational alias: ${alias}`,
  );
}

for (const snippet of requiredWeatherRadarSnippets) {
  assert.ok(
    beeStrip.includes(snippet),
    `DugBee weather radar WebView action should include: ${snippet}`,
  );
}

assert.match(beeStrip, /function normalizeQuickNav\(input: string\): string/);
assert.match(beeStrip, /const WEB_SHORTCUTS/);
assert.match(beeStrip, /function resolveWebShortcut\(input: string\): WebShortcut \| null/);
assert.match(beeStrip, /function isWeatherRadarRequest\(input: string\): boolean/);
assert.match(beeStrip, /buildWeatherRadarWebViewTarget\(radarLocationContext\)/);
assert.doesNotMatch(beeStrip, /I need coordinates to center the local weather radar/);
assert.match(beeStrip, /Opening the weather map in AI WebView/);
assert.match(beeStrip, /\?radar,\$\{lat\},\$\{lon\},8/);
assert.match(beeStrip, /resolveLiveContextLocation\(cleanedTrimmed, \[manualLocationContext, savedLocationContext\]\)/);
assert.match(beeStrip, /resolveWebShortcut\(cleanedTrimmed\)/);
assert.match(beeStrip, /resolveQuickNav\(cleanedTrimmed\)/);
assert.match(beeStrip, /resolveHumanUiNavigationTarget/);
assert.match(beeStrip, /queueAiWebViewOpen/);
assert.match(beeStrip, /want\|wanna\|need/);
assert.match(beeStrip, /can you\|could you\|would you\|please/);
assert.match(beeStrip, /pull up/);
assert.match(beeStrip, /let's\|lets/);
assert.match(beeStrip, /oi\|oh\|o\|uh\|um/);
assert.match(beeStrip, /collosseum\|colliseum\|coliseum\|kolosseum/);
assert.ok(beeStrip.includes('column\\s+(?:c\\s*s|cs)'));
assert.match(beeStrip, /plat\\s\+form\|flat\\s\+form\|plant\\s\+form/);
assert.match(beeStrip, /'platform':\s+'agents'/);
assert.match(beeStrip, /'ai':\s+'ai'/);
assert.match(beeStrip, /'bridge':\s+'bridge'/);
assert.match(beeStrip, /'mcp':\s+'mcp'/);
assert.match(beeStrip, /'apps':\s+'apps'/);
assert.match(beeStrip, /'build':\s+'ide'/);
assert.match(beeStrip, /'create':\s+'music'/);
assert.match(beeStrip, /game\\s\+arena/);
assert.match(beeStrip, /DUGBEE_SESSION_INTRO_KEY/);
assert.match(beeStrip, /DUGBEE_SESSION_UNKNOWN_KEY/);
assert.match(beeStrip, /DUGBEE_UNKNOWN_CLARIFICATIONS/);
assert.match(beeStrip, /function isLikelyMisheardWorkspaceNav\(input: string\): boolean/);
assert.match(beeStrip, /quick_nav_unknown/);
assert.match(beeStrip, /quick_nav_ui_map/);
assert.match(beeStrip, /applyDugBeeSessionResponseRules\(res, rawDisplayResponse\)/);
assert.match(beeStrip, /await speakWithRequest\(response, \{ allowBargeIn: false \}\)/);
assert.match(beeStrip, /await speakWithRequest\(`Taking you to \$\{label\} now\.`, \{ allowBargeIn: false \}\)/);
assert.match(beeStrip, /await speakWithRequest\(navDoneResponse, \{ allowBargeIn: false \}\)/);
assert.doesNotMatch(beeStrip, /if \(!isMuted && coeSpeakReplies\) speak\(/);
assert.doesNotMatch(beeStrip, /setTimeout\(\(\) => setBeeState\(isMuted \? 'muted' : 'idle'\), 2000\)/);

console.log('DugBee navigation and fallback contract passed');
