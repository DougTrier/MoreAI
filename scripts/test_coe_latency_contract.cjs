const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const sourcePath = path.join(libRoot, 'coeLatencyContract.ts');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const chatWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'ChatWorkspace.tsx'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const moduleSources = new Map([
  [sourcePath, fs.readFileSync(sourcePath, 'utf8')],
  [path.join(libRoot, 'coeSessionMemoryContract.ts'), fs.readFileSync(path.join(libRoot, 'coeSessionMemoryContract.ts'), 'utf8')],
  [path.join(libRoot, 'coeLocationContext.ts'), fs.readFileSync(path.join(libRoot, 'coeLocationContext.ts'), 'utf8')],
  [path.join(libRoot, 'coeVoiceDocumentContract.ts'), fs.readFileSync(path.join(libRoot, 'coeVoiceDocumentContract.ts'), 'utf8')],
  [path.join(libRoot, 'talkToModelIdentity.ts'), fs.readFileSync(path.join(libRoot, 'talkToModelIdentity.ts'), 'utf8')],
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
    performance: { now: () => 100 },
    Date,
    Math,
  }, { filename: filePath });
  return mod.exports;
}

const {
  COE_FIRST_TEXT_EVENT,
  COE_LATENCY_METRIC_EVENT,
  COE_LOCAL_MODEL_STARTING_EVENT,
  COE_PREWARM_EVENT,
  COE_TTS_FIRST_SENTENCE_EVENT,
  buildCoeLatencyMetric,
  classifyCoeFastPath,
  createCoeLatencyTracker,
  firstCompleteSentence,
  isLocalCoeBrain,
  shouldUseDeterministicCoeRouter,
} = loadModule(sourcePath);

assert.equal(COE_LATENCY_METRIC_EVENT, 'coe:latency-metric');
assert.equal(COE_PREWARM_EVENT, 'coe:prewarm-brain');
assert.equal(COE_LOCAL_MODEL_STARTING_EVENT, 'coe:local-model-starting');
assert.equal(COE_TTS_FIRST_SENTENCE_EVENT, 'coe:tts-first-sentence');
assert.equal(COE_FIRST_TEXT_EVENT, 'coe:first-text');

assert.equal(classifyCoeFastPath('Take me to Music').route, 'navigation');
assert.equal(classifyCoeFastPath('OI want to go to Image Editor').route, 'navigation');
assert.equal(classifyCoeFastPath('What did we talk about?').route, 'session_recall');
assert.equal(classifyCoeFastPath('how do you spell Albuquerque').route, 'voice_document');
assert.equal(classifyCoeFastPath('What can I do here?').route, 'surface_awareness');
assert.equal(classifyCoeFastPath('Generate a cinematic video of the app'), null);
assert.equal(shouldUseDeterministicCoeRouter('Take me to Voice'), true);
assert.equal(shouldUseDeterministicCoeRouter('Write a detailed plan for COE'), false);

assert.equal(firstCompleteSentence('Hello there. This is next.'), 'Hello there.');
assert.equal(firstCompleteSentence('Short answer'), 'Short answer');
assert.equal(firstCompleteSentence(''), null);
assert.equal(isLocalCoeBrain('bitnet'), true);
assert.equal(isLocalCoeBrain('ollama_qwen2'), true);
assert.equal(isLocalCoeBrain('ollama:my_model%3Alatest'), true);
assert.equal(isLocalCoeBrain('openai_api'), false);

const tracker = createCoeLatencyTracker('coe-test', 10);
const metric = buildCoeLatencyMetric(tracker, 'time_to_first_text', 42, { brainId: 'openai_api', status: 'ok' });
assert.equal(metric.turnId, 'coe-test');
assert.equal(metric.valueMs, 32);
assert.equal(metric.brainId, 'openai_api');

assert.ok(appSource.includes('classifyCoeFastPath'), 'App command bar must use deterministic COE fast-path classification');
assert.ok(appSource.includes('COE_PREWARM_EVENT'), 'App must dispatch COE prewarm when COE turns on');
assert.ok(appSource.includes('COE_LATENCY_METRIC_EVENT'), 'App must collect COE latency metrics');
assert.ok(appSource.includes('data-testid="coe-latency-metrics"'), 'App must render visible latency metrics');
assert.ok(appSource.includes('data-testid="coe-local-model-starting"'), 'App must show local model startup state');
assert.ok(appSource.includes('latencyTurnId'), 'App must attach latency turn metadata to COE submits');

assert.ok(beeStripSource.includes('COE_PREWARM_EVENT'), 'BeeStrip must listen for COE prewarm requests');
assert.ok(beeStripSource.includes('dugbee_ping_brain'), 'BeeStrip prewarm must ping local brains');
assert.ok(beeStripSource.includes('dugbee_start_local_brain'), 'BeeStrip prewarm must start local brains when needed');
assert.ok(beeStripSource.includes('markCoeFirstText'), 'BeeStrip must mark time to first text');
assert.ok(beeStripSource.includes('markCoeFirstAudio'), 'BeeStrip must mark time to first audio');
assert.ok(beeStripSource.includes('finishCoeLatencyTurn'), 'BeeStrip must emit total latency and clear the active turn');
assert.ok(beeStripSource.includes('COE_LOCAL_MODEL_STARTING_EVENT'), 'BeeStrip must emit local-model-starting state');
assert.ok(beeStripSource.includes('COE_PANIC_STOP_EVENT'), 'BeeStrip must cancel active COE turns on panic stop');

assert.ok(chatWorkspaceSource.includes('voiceSentencesStreamed'), 'ChatWorkspace must keep early sentence streaming');
assert.ok(chatWorkspaceSource.includes("bee:chat-sentence"), 'ChatWorkspace must stream first complete sentence to DugBee');
assert.ok(chatWorkspaceSource.includes('coe: beeTurnMeta?.coe ?? null'), 'ChatWorkspace must pass COE latency metadata into voice events');

assert.equal(packageJson.scripts['test:coe-latency'], 'node scripts/test_coe_latency_contract.cjs');

console.log('COE latency contract OK (fast path, prewarm, startup state, first text/audio, cancellation metrics)');
