#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

const chat = read('src/components/ChatWorkspace.tsx');
const swarm = read('src/components/SwarmModeWorkspace.tsx');
const ide = read('src/components/IdeWorkspace.tsx');
const uiMap = read('src/lib/uiMap.ts');
const talkToIdentitySource = read('src/lib/talkToModelIdentity.ts');
const talkToSelector = read('src/components/TalkToSelector.tsx');
const beeStrip = read('src/components/BeeStrip.tsx');
const voiceControlCenter = read('src/components/VoiceControlCenter.tsx');
const coeLatencyContract = read('src/lib/coeLatencyContract.ts');
const dugbeeBrain = read('src-tauri/src/commands/dugbee_brain.rs');

function loadTsModule(rel) {
  const filename = path.join(ROOT, rel);
  const source = read(rel);
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  new Function('exports', 'module', output)(module.exports, module);
  return module.exports;
}

assert.match(chat, /not More AI itself/, 'Chat system prompt must say models are not More AI itself');
assert.match(chat, /selected AI model speaking inside More AI/, 'Chat prompt must identify models as selected AI models inside More AI');
assert.match(swarm, /model participant or role running inside More AI/, 'Swarm prompt must identify agents as model participants or roles');
assert.match(ide, /selected coding model or IDE agent running inside More AI/, 'IDE prompt must identify coding agents separately from the host app');
assert.match(uiMap, /selected AI model or agent running inside the app, not the app itself/, 'Shared UI awareness prompt must carry identity boundary');

for (const [label, source] of Object.entries({ chat, swarm, ide, uiMap })) {
  assert.doesNotMatch(source, /Hello!\s*I['’]m More AI/i, `${label} must not hardcode a bad "I'm More AI" introduction`);
}

const talkToIdentity = loadTsModule('src/lib/talkToModelIdentity.ts');
const exactOllamaName = 'my_model:latest';
const encodedOllamaId = talkToIdentity.encodeOllamaTalkToId(exactOllamaName);
assert.equal(encodedOllamaId, 'ollama:my_model%3Alatest');
assert.equal(talkToIdentity.isOllamaTalkToId(encodedOllamaId), true);
assert.equal(talkToIdentity.decodeOllamaTalkToId(encodedOllamaId), exactOllamaName);
assert.equal(talkToIdentity.isOllamaTalkToId('ollama_llama3_8b'), true);
assert.equal(talkToIdentity.decodeOllamaTalkToId('ollama_llama3_8b'), 'llama3:8b');

assert.match(talkToIdentitySource, /LEGACY_OLLAMA_TALK_TO_ID_PREFIX/, 'frontend helper must document legacy Talk To IDs');
assert.match(talkToSelector, /decodeOllamaTalkToId/, 'TalkToSelector must decode Ollama IDs through the shared helper');
assert.match(beeStrip, /decodeOllamaTalkToId/, 'BeeStrip must decode Ollama IDs through the shared helper');
assert.match(voiceControlCenter, /decodeOllamaTalkToId/, 'VoiceControlCenter must decode Ollama IDs through the shared helper');
assert.match(coeLatencyContract, /isOllamaTalkToId/, 'COE latency local-brain checks must include reversible Ollama IDs');
assert.match(dugbeeBrain, /encode_ollama_brain_id/, 'backend Talk To list must emit reversible Ollama IDs');
assert.match(dugbeeBrain, /decode_ollama_brain_id/, 'backend local brain controls must decode reversible and legacy Ollama IDs');
assert.doesNotMatch(talkToSelector, /replace\(\/_\/g, ':'\)/, 'TalkToSelector must not use lossy underscore decoding');
assert.doesNotMatch(beeStrip, /replace\(\/_\/g, ':'\)/, 'BeeStrip must not use lossy underscore decoding');
assert.doesNotMatch(voiceControlCenter, /replace\(\/_\/g, ':'\)/, 'VoiceControlCenter must not use lossy underscore decoding');
assert.doesNotMatch(dugbeeBrain, /format!\("ollama_/, 'backend must not emit lossy ollama_ IDs for new entries');

console.log('Model identity guard contract passed.');
