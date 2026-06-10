const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const uiMapSource = fs.readFileSync(path.join(root, 'src', 'lib', 'uiMap.ts'), 'utf8');

function between(source, start, end) {
  const startAt = source.indexOf(start);
  assert.notEqual(startAt, -1, `Missing marker: ${start}`);
  const endAt = source.indexOf(end, startAt);
  assert.notEqual(endAt, -1, `Missing marker after ${start}: ${end}`);
  return source.slice(startAt, endAt);
}

function loadUiMapModule() {
  const js = ts.transpileModule(uiMapSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(js, { module: mod, exports: mod.exports, require, console }, {
    filename: 'src/lib/uiMap.ts',
  });
  return mod.exports;
}

function tabIdsFromApp() {
  const tabLine = appSource.match(/type TabId = ([^;]+);/);
  assert.ok(tabLine, 'Could not find App.tsx TabId union');
  return [...tabLine[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
}

const {
  UI_MAP,
  answerCoeAppAwarenessQuestion,
  resolveHumanUiReference,
  resolveHumanUiNavigationTarget,
  buildFullNavGuide,
  buildUIAwarenessBlock,
} = loadUiMapModule();

const appTabIds = tabIdsFromApp();
const uiMapIds = Object.keys(UI_MAP);

for (const tabId of appTabIds) {
  assert.ok(UI_MAP[tabId], `COE UI_MAP is missing App TabId surface: ${tabId}`);
}

for (const [tabId, info] of Object.entries(UI_MAP)) {
  assert.ok(appTabIds.includes(tabId), `COE UI_MAP contains non-App TabId surface: ${tabId}`);
  assert.equal(info.id, tabId, `COE UI_MAP ${tabId} id must match object key`);
  assert.ok(info.label, `${tabId} must have a human-facing label`);
  assert.ok(info.subtitle, `${tabId} must have a human-facing subtitle`);
  assert.ok(info.description, `${tabId} must describe what the human sees`);
  assert.ok(info.category, `${tabId} must include a human-facing category/access group`);
  assert.ok(info.routeId, `${tabId} must include internal routeId metadata`);
  assert.ok(info.componentId, `${tabId} must include componentId metadata`);
  assert.ok(info.accessPath, `${tabId} must include a human-readable access path`);
  assert.ok(Array.isArray(info.aliases) && info.aliases.length >= 3, `${tabId} must include aliases/common phrases`);
  assert.ok(Array.isArray(info.visibleState) && info.visibleState.length >= 6, `${tabId} must include visible state signals`);
  assert.ok(Array.isArray(info.controls) && info.controls.length >= 4, `${tabId} must inventory controls and panels`);

  for (const control of info.controls) {
    assert.ok(control.element, `${tabId} control is missing element label`);
    assert.ok(control.action, `${tabId}:${control.element} is missing plain-English action text`);
    assert.ok(control.helpText, `${tabId}:${control.element} is missing help text`);
    assert.ok(control.kind, `${tabId}:${control.element} is missing element kind`);
    assert.ok(control.safety, `${tabId}:${control.element} is missing safety metadata`);
    assert.ok(control.pointTarget, `${tabId}:${control.element} is missing visual point target`);
    assert.ok(control.actionRef, `${tabId}:${control.element} is missing internal action reference`);
    assert.ok(control.componentId, `${tabId}:${control.element} is missing component mapping`);
    assert.ok(Array.isArray(control.aliases) && control.aliases.length >= 2, `${tabId}:${control.element} needs aliases/common phrases`);
    assert.ok(Array.isArray(control.stateSignals) && control.stateSignals.length >= 2, `${tabId}:${control.element} needs state signals`);
  }
}

const navBlock = between(appSource, 'const NAV_CATS', '// eslint-disable-next-line react-hooks/exhaustive-deps');
const dropdownIds = [...navBlock.matchAll(/\{\s*id:\s*'([^']+)'/g)]
  .map(m => m[1])
  .filter(id => !['create', 'build', 'platform'].includes(id));
const standaloneIds = ['chat', 'colosseum', 'webview', 'p2p'];
const visibleNavIds = [...new Set([...standaloneIds, ...dropdownIds])];
for (const tabId of visibleNavIds) {
  assert.ok(UI_MAP[tabId], `COE UI_MAP is missing visible navigation surface: ${tabId}`);
  assert.ok(UI_MAP[tabId].accessPath, `COE visible navigation surface needs an access path: ${tabId}`);
}

const requiredGlobalControls = [
  'Top navigation bar',
  'COE button',
  'DugBee Ask box',
  'Talk To selector',
  "Today's Brief button",
  'Tell it what you want bar',
  'Brain button',
  'Local Server button',
  'Manual button',
  'Savings meter',
];
for (const label of requiredGlobalControls) {
  assert.ok(
    Object.values(UI_MAP).every(info => info.controls.some(control => control.element === label)),
    `Persistent app chrome control missing from at least one surface: ${label}`,
  );
}

const commandExpectations = new Map([
  ['COE button', ['coe_set_enabled', 'coe_set_active_tab']],
  ['DugBee Ask box', ['bee_get_response', 'bee_log_turn']],
  ['Camera button', ['capture_app_window']],
  ['Local Server button', ['start_ollama_server', 'stop_ollama_server']],
  ['Local Server restart button', ['restart_ollama_service']],
]);
for (const [label, commands] of commandExpectations) {
  const sample = UI_MAP.chat.controls.find(control => control.element === label);
  assert.ok(sample, `Missing mapped global control: ${label}`);
  for (const command of commands) {
    assert.ok(
      sample.tauriCommands?.includes(command),
      `${label} must map to Tauri command ${command}`,
    );
  }
}

const allKinds = new Set(Object.values(UI_MAP).flatMap(info => info.controls.map(control => control.kind)));
for (const kind of ['button', 'input', 'dropdown', 'toggle', 'status', 'toolbar', 'panel', 'tab', 'list', 'editor', 'upload']) {
  assert.ok(allKinds.has(kind), `COE map inventory is missing element kind: ${kind}`);
}

const allVisibleState = Object.values(UI_MAP).flatMap(info => info.visibleState).join(' | ').toLowerCase();
for (const phrase of ['selected tab', 'disabled buttons', 'selected model', 'server status', 'connection status', 'active file', 'current mode', 'error banners']) {
  assert.ok(allVisibleState.includes(phrase), `COE visible-state map is missing: ${phrase}`);
}

for (const phrase of ['internet page', 'browser', 'web page', 'AI WebView']) {
  const match = resolveHumanUiReference(phrase, 'chat');
  assert.equal(match?.tabId, 'webview', `COE should resolve "${phrase}" to AI WebView`);
}

const skillNav = resolveHumanUiNavigationTarget('take me to Build a Skill', 'ide');
assert.equal(skillNav?.tabId, 'skills', 'COE/DugBee should navigate to the Build a Skill sub-tab through the UI map');
assert.equal(skillNav?.kind, 'surface', 'Build a Skill should resolve as a surface, not an unknown workspace');

const runAgentNav = resolveHumanUiNavigationTarget('show me the Run Agent button', 'ide');
assert.equal(runAgentNav?.tabId, 'ide', 'COE/DugBee should resolve IDE buttons on the current surface');
assert.equal(runAgentNav?.kind, 'control', 'Run Agent should resolve as a control');
assert.equal(runAgentNav?.pointTarget, 'Run Agent button', 'Run Agent should expose a visual point target');

for (const phrase of ['ChatGPT', 'Chat GTP', 'OpenAI model', 'GPT']) {
  const match = resolveHumanUiReference(phrase, 'chat');
  assert.ok(match, `COE should safely resolve common model/provider phrase: ${phrase}`);
  assert.ok(['chat', 'agents', 'ai', 'catalog'].includes(match.tabId), `COE resolved ${phrase} to an unsafe surface: ${match.tabId}`);
}

assert.ok(
  answerCoeAppAwarenessQuestion('what am I looking at?', 'p2p')?.response.includes('Collaborate'),
  'COE must answer current-surface awareness questions',
);
assert.ok(
  answerCoeAppAwarenessQuestion('what can I do here?', 'music')?.response.includes('Generate Music'),
  'COE must answer current-action awareness questions',
);
assert.ok(
  answerCoeAppAwarenessQuestion('where is agent chat?', 'p2p')?.response.includes('Agent Chat'),
  'COE must answer human-facing where-is questions',
);
assert.ok(
  answerCoeAppAwarenessQuestion('what is Workflow Prefs?', 'chat')?.response.includes('Workflow Prefs'),
  'COE must explain Workflow Prefs in plain language',
);
assert.ok(
  answerCoeAppAwarenessQuestion('what doe camera icon do?', 'chat')?.response.includes('PNG screenshot'),
  'COE must explain the camera icon despite common speech/typing mistakes',
);
assert.ok(
  answerCoeAppAwarenessQuestion('Who is the Developer?', 'chat')?.response.includes('Doug Trier'),
  'COE must answer app creator/developer identity questions',
);

const guide = buildFullNavGuide();
assert.ok(guide.includes('Use human-facing names in replies'), 'COE navigation guide must instruct agents to use human-facing names');
assert.ok(!guide.includes('tab id:'), 'COE user-facing navigation guide must not expose "tab id" language');
assert.ok(!guide.includes('activeTab'), 'COE user-facing navigation guide must not expose React state names');

const awareness = buildUIAwarenessBlock('ide');
assert.ok(awareness.includes('VISIBLE STATE TO WATCH'), 'COE prompt must include visible-state awareness');
assert.ok(awareness.includes('safety='), 'COE prompt must include per-action safety metadata');
assert.ok(awareness.includes('INTERNAL ROUTING METADATA'), 'COE prompt must include internal route/component metadata for agents');
assert.ok(
  awareness.includes('do not show these names to the user'),
  'COE prompt must prevent internal metadata from leaking to user-facing replies',
);

console.log(`COE UI map contract OK (${uiMapIds.length} App surfaces, ${visibleNavIds.length} visible nav surfaces)`);
