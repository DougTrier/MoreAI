const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const sourcePath = path.join(libRoot, 'coeSessionMemoryContract.ts');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const appCssSource = fs.readFileSync(path.join(root, 'src', 'App.css'), 'utf8');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const beeStripCssSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.css'), 'utf8');
const rustSessionSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'coe_session.rs'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const moduleSources = new Map([
  [sourcePath, fs.readFileSync(sourcePath, 'utf8')],
  [path.join(libRoot, 'coeLocationContext.ts'), fs.readFileSync(path.join(libRoot, 'coeLocationContext.ts'), 'utf8')],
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
  return candidates.find(candidate => moduleSources.has(candidate)) ?? null;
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
  }, { filename: filePath });
  return mod.exports;
}

function loadMemoryContract() {
  return loadModule(sourcePath);
}

const {
  COE_PROJECT_MEMORY_APPROVAL_KEY,
  buildCoeSessionContinuitySummary,
  buildCoeSessionRecallResponse,
  isCoeRecallRequest,
  redactCoeSessionText,
  sanitizeCoeSessionTurns,
} = loadMemoryContract();

assert.equal(COE_PROJECT_MEMORY_APPROVAL_KEY, 'coe_project_memory_approved');
assert.equal(isCoeRecallRequest('What did we talk about?'), true);
assert.equal(isCoeRecallRequest('Can you recap our conversation from earlier?'), true);
assert.equal(isCoeRecallRequest('Take me to Music'), false);

const sensitive = [
  'password=hunter2',
  'api_key=sk-proj-abcdefghijklmnopqrstuvwxyz1234567890',
  'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123',
  'card 4111 1111 1111 1111',
  'private field: social security',
].join(' ');
const redacted = redactCoeSessionText(sensitive);
assert.ok(!redacted.includes('hunter2'), 'Password values must be redacted');
assert.ok(!redacted.includes('sk-proj-abcdefghijklmnopqrstuvwxyz1234567890'), 'OpenAI-style API keys must be redacted');
assert.ok(!redacted.includes('abcdefghijklmnopqrstuvwxyz123'), 'Bearer tokens must be redacted');
assert.ok(!redacted.includes('4111 1111 1111 1111'), 'Payment-card-like values must be redacted');
assert.ok(!redacted.includes('social security'), 'Private field values must be redacted');
assert.ok(redacted.includes('[redacted-secret]'));
assert.ok(redacted.includes('[redacted-api-key]'));
assert.ok(redacted.includes('[redacted-payment-data]'));
assert.ok(redacted.includes('[redacted-private-field]'));

const locationRedacted = redactCoeSessionText('my home zip is 14454, lat: 42.12345 lon: -77.12345, 123 Main Street');
assert.ok(!locationRedacted.includes('14454'), 'Home ZIP phrases must be redacted');
assert.ok(!locationRedacted.includes('42.12345'), 'Latitude values must be redacted');
assert.ok(!locationRedacted.includes('123 Main Street'), 'Street addresses must be redacted');
assert.ok(locationRedacted.includes('[redacted-zip]'));
assert.ok(locationRedacted.includes('[redacted-location]'));
assert.ok(locationRedacted.includes('[redacted-address]'));

const turns = sanitizeCoeSessionTurns([
  {
    id: 1,
    session_id: 'coe-test',
    role: 'user',
    content: 'Help me in Music with password=hunter2',
    tab_context: 'music',
    timestamp: '2026-06-06T01:00:00.000Z',
  },
  {
    id: 2,
    session_id: 'coe-test',
    role: 'assistant',
    content: 'We drafted lyrics and a style prompt.',
    tab_context: 'music',
    timestamp: '2026-06-06T01:01:00.000Z',
  },
  {
    id: 3,
    session_id: 'coe-test',
    role: 'user',
    content: 'Now take me to IDE',
    tab_context: 'ide',
    timestamp: '2026-06-06T01:02:00.000Z',
  },
]);
assert.ok(!turns[0].content.includes('hunter2'));
const recall = buildCoeSessionRecallResponse(turns);
assert.ok(recall.includes('Here is what we have covered'));
assert.ok(recall.includes('Music') || recall.includes('music'));
assert.ok(recall.includes('IDE') || recall.includes('ide'));

const summary = buildCoeSessionContinuitySummary(turns);
assert.equal(summary.turnCount, 3);
assert.ok(summary.surfaces.includes('music'));
assert.ok(summary.surfaces.includes('ide'));
assert.ok(summary.lastUserRequest.includes('Now take me to IDE'));
assert.ok(summary.continuityBlock.includes('COE SESSION CONTINUITY'));

assert.ok(appSource.includes('data-testid="coe-session-history-panel"'), 'App must render compact COE history panel');
assert.ok(appSource.includes('coe_get_session_history'), 'App must load COE session history');
assert.ok(appSource.includes('coe_clear_session'), 'App must expose forget-session action');
assert.ok(appSource.includes('COE_PROJECT_MEMORY_APPROVAL_KEY'), 'App must gate project memory behind explicit approval state');
assert.ok(appSource.includes('sanitizeCoeSessionTurns'), 'App must sanitize COE session rows before display');
assert.ok(appSource.includes('data-testid="coe-project-memory-toggle"'), 'App must expose project-memory approval control');
assert.match(appCssSource, /\.app-header\s*\{[\s\S]*position:\s*relative[\s\S]*z-index:\s*2147482000/, 'App header must keep COE history above workspaces');
assert.match(appCssSource, /\.coe-session-panel\s*\{[\s\S]*z-index:\s*2147483000/, 'COE session history panel must not render behind workspaces');

assert.ok(beeStripSource.includes('isCoeRecallRequest'), 'BeeStrip must detect COE recall requests');
assert.ok(beeStripSource.includes('buildCoeSessionRecallResponse'), 'BeeStrip must build deterministic recall responses');
assert.ok(beeStripSource.includes('coe_get_session_history'), 'BeeStrip must read the same COE session store for typed/voice recall');
assert.ok(beeStripSource.includes('capabilityDecision.permissionBlocked'), 'BeeStrip must report permission-blocked handoffs directly');
assert.match(beeStripCssSource, /\.bee-history-drawer\s*\{[\s\S]*z-index:\s*2147483000/, 'DugBee history drawer must not render behind workspace panels');

assert.ok(rustSessionSource.includes('pub fn redact_coe_memory_text'), 'Rust COE session store must expose redaction');
assert.ok(rustSessionSource.includes('let safe_content = redact_coe_memory_text(content)'), 'Rust log_turn must redact before insert');
assert.ok(rustSessionSource.includes('let safe_content = redact_coe_memory_text(&content)'), 'Rust command log must redact before insert');
assert.ok(rustSessionSource.includes('content: redact_coe_memory_text'), 'Rust history reads must redact legacy rows');
assert.ok(rustSessionSource.includes('"assistant" | "bee" => "assistant"'), 'Rust session roles must normalize bee to assistant');
assert.ok(rustSessionSource.includes('[redacted-location]'), 'Rust redaction must scrub coordinates');
assert.ok(rustSessionSource.includes('[redacted-zip]'), 'Rust redaction must scrub home ZIP phrases');
assert.ok(rustSessionSource.includes('[redacted-address]'), 'Rust redaction must scrub street addresses');

assert.equal(packageJson.scripts['test:coe-memory'], 'node scripts/test_coe_session_memory_contract.cjs');

console.log('COE session memory OK (history panel, recall, forget, approval, redaction, continuity)');
