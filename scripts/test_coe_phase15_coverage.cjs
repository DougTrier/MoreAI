const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const exists = (...parts) => fs.existsSync(path.join(root, ...parts));

const packageJson = JSON.parse(read('package.json'));
const appSource = read('src', 'App.tsx');
const beeStripSource = read('src', 'components', 'BeeStrip.tsx');
const talkToSource = read('src', 'components', 'TalkToSelector.tsx');
const e2eSource = read('e2e', 'coe-phase15.spec.ts');
const reportSource = read('scripts', 'generate_phase15_playwright_report.cjs');

const requiredContractScripts = {
  'test:coe-ui-map': 'global app awareness state transitions',
  'test:coe-surface-contract': 'surface adapter state transitions',
  'test:coe-capabilities': 'capability registry and delegation broker',
  'test:coe-permissions': 'permission modes, confirmation gates, and panic stop',
  'test:coe-startup': 'COE Brain default/restore startup behavior',
  'test:coe-location': 'location ranking, privacy redaction, and exact-location refusal',
  'test:coe-speech': 'speech policy filtering',
  'test:coe-live-context': 'weather, news, events, freshness labels, and provider fallbacks',
  'test:coe-intent-carryover': 'session intent carryover and stale-context clearing',
  'test:coe-onboarding': 'provider/model onboarding and key safety',
  'test:coe-interrupt': 'push-to-interrupt for coding agents',
  'test:coe-barge-in': 'full-duplex voice barge-in contract',
};

for (const [scriptName, purpose] of Object.entries(requiredContractScripts)) {
  assert.ok(packageJson.scripts[scriptName], `Missing package script ${scriptName} for ${purpose}`);
  const scriptPath = packageJson.scripts[scriptName].replace(/^node\s+/, '');
  assert.ok(exists(scriptPath), `Missing contract test file for ${scriptName}: ${scriptPath}`);
}

assert.equal(packageJson.scripts['e2e:coe-phase15'], 'playwright test e2e/coe-phase15.spec.ts');
assert.equal(packageJson.scripts['report:phase15'], 'node scripts/generate_phase15_playwright_report.cjs');
assert.equal(packageJson.scripts['test:coe-phase15'], 'node scripts/test_coe_phase15_coverage.cjs');

assert.ok(exists('e2e', 'coe-phase15.spec.ts'), 'Missing Phase 15 Playwright spec');
assert.ok(exists('scripts', 'generate_phase15_playwright_report.cjs'), 'Missing Phase 15 report generator');

const e2eNeedles = [
  'console-clean gate',
  'Chat, IDE, Music, WebView, Collaborate, Settings, and Manual',
  'typed COE command works without microphone',
  'IDE COE handoff prepares an audit-safe agent prompt',
  'Music lyric/style drafting stages replacements',
  'WebView COE inspect and action controls require explicit permission',
  'guided provider setup handles chat request',
  'stop/cancel behavior exposes safe checkpoint controls',
  'installConsoleCleanGate',
  "page.on('pageerror'",
  "msg.type() === 'error'",
  'React Hook',
  'UnhandledPromiseRejection',
];

for (const needle of e2eNeedles) {
  assert.ok(e2eSource.includes(needle), `Phase 15 E2E spec missing coverage marker: ${needle}`);
}

assert.ok(appSource.includes('data-testid="coe-command-bar"'), 'App must expose global COE command bar test hook');
assert.ok(appSource.includes('data-testid="coe-panic-stop"'), 'App must expose COE panic stop test hook');
assert.ok(beeStripSource.includes("window.addEventListener('coe:submit-text'"), 'BeeStrip must consume typed COE command bar turns');
assert.ok(beeStripSource.includes("window.addEventListener('coe:speak-text'"), 'BeeStrip must consume the single DugBee TTS path');
assert.ok(talkToSource.includes('dugbee_brain_set_default'), 'TalkToSelector must support COE Brain override behavior');
assert.ok(talkToSource.includes('dugbee_brain_release_session'), 'TalkToSelector must support COE Brain restore behavior');

assert.ok(e2eSource.includes('Phase 15'), 'Phase 15 Playwright spec must retain explicit Phase 15 coverage markers');
assert.ok(reportSource.includes('COE Phase 15 Playwright E2E Report'), 'Phase 15 report generator must retain the final report title');
assert.ok(reportSource.includes('e2e/coe-phase15.spec.ts'), 'Phase 15 report generator must report the focused Playwright artifact');

console.log('COE Phase 15 coverage OK (contract scripts, Playwright spec, console gate, report generator wiring)');
