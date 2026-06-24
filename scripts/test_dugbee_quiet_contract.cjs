const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadTsModule(relativePath, cache = new Map()) {
  const absPath = path.join(root, relativePath);
  if (cache.has(absPath)) return cache.get(absPath).exports;

  const mod = { exports: {} };
  cache.set(absPath, mod);
  const localRequire = (request) => {
    if (request.startsWith('.')) {
      const resolved = path.join(path.dirname(absPath), `${request}.ts`);
      return loadTsModule(path.relative(root, resolved), cache);
    }
    return require(request);
  };

  vm.runInNewContext(transpile(fs.readFileSync(absPath, 'utf8')), {
    module: mod,
    exports: mod.exports,
    require: localRequire,
    console,
    Date: { now: () => 12345 },
    Math,
    Set,
    Map,
    RegExp,
    String,
    JSON,
  }, { filename: absPath });
  return mod.exports;
}

const quiet = loadTsModule(path.join('src', 'lib', 'dugbeeQuietContract.ts'));
const startup = loadTsModule(path.join('src', 'lib', 'coeStartupWelcomeContract.ts'));
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const settingsSource = fs.readFileSync(path.join(root, 'src', 'components', 'SettingsWorkspace.tsx'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

assert.equal(quiet.DUGBEE_QUIET_STORAGE_KEY, 'dugbee_quiet_until_wake');
assert.equal(quiet.DUGBEE_LEGACY_MUTE_STORAGE_KEY, 'bee_muted');
assert.equal(quiet.DUGBEE_STARTUP_QUIET_COMPAT_STORAGE_KEY, 'coe_startup_welcome_quiet');
assert.equal(quiet.DUGBEE_QUIET_CHANGED_EVENT, 'dugbee:quiet-state-changed');
assert.equal(quiet.DUGBEE_CANCEL_SPEECH_EVENT, 'dugbee:cancel-speech');

for (const phrase of [
  'DugBee be quiet',
  'be quiet',
  'stop talking',
  'DugBee stop narrating',
  'mute DugBee',
  'shush',
  'not now DugBee',
]) {
  assert.equal(quiet.isDugBeeQuietRequest(phrase), true, `${phrase} should enable quiet`);
}

for (const phrase of [
  'DugBee',
  'DugBee talk again',
  'DugBee wake up',
  'unmute DugBee',
  'DugBee you can talk',
  'DugBee play Battleship',
]) {
  assert.equal(quiet.isDugBeeWakeFromQuietRequest(phrase), true, `${phrase} should wake DugBee`);
}

assert.equal(quiet.isDugBeeQuietRequest('DugBee play Battleship'), false);
assert.equal(quiet.isDugBeeWakeFromQuietRequest('play Battleship'), false);

const store = new Map();
const read = (key) => store.has(key) ? store.get(key) : null;
const write = (key, value) => store.set(key, value);
assert.equal(quiet.readDugBeeQuietState(read), false);
quiet.writeDugBeeQuietState(true, 'test', write);
assert.equal(store.get('dugbee_quiet_until_wake'), 'true');
assert.equal(store.get('bee_muted'), 'true');
assert.equal(store.get('coe_startup_welcome_quiet'), 'true');
assert.equal(quiet.readDugBeeQuietState(read), true);
assert.equal(startup.readCoeStartupQuietMode(read), true);
quiet.writeDugBeeQuietState(false, 'test', write);
assert.equal(quiet.readDugBeeQuietState(read), false);
assert.equal(startup.readCoeStartupQuietMode(read), false);

assert.ok(beeStripSource.includes('isDugBeeQuietRequest(trimmed)'), 'BeeStrip must intercept quiet requests before model work');
assert.ok(beeStripSource.includes('isDugBeeWakeFromQuietRequest(trimmed)'), 'BeeStrip must allow explicit wake from quiet');
assert.ok(beeStripSource.includes('DUGBEE_CANCEL_SPEECH_EVENT'), 'BeeStrip must listen for global speech cancellation');
assert.ok(beeStripSource.includes('shouldSuppressDugBeeProactiveOutput()'), 'BeeStrip proactive output must check quiet state');
assert.ok(appSource.includes('shouldSuppressDugBeeProactiveOutput(readAppStorage)'), 'App startup speech must check quiet state');
assert.ok(settingsSource.includes('writeDugBeeQuietState(enabled'), 'Settings quiet toggle must write the shared quiet state');
assert.equal(packageJson.scripts['test:dugbee-quiet'], 'node scripts/test_dugbee_quiet_contract.cjs');

console.log('DugBee quiet contract OK (quiet until explicit wake, TTS cancellation, startup suppression)');
