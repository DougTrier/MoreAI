#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

const chat = read('src/components/ChatWorkspace.tsx');
const swarm = read('src/components/SwarmModeWorkspace.tsx');
const ide = read('src/components/IdeWorkspace.tsx');
const uiMap = read('src/lib/uiMap.ts');

assert.match(chat, /not More AI itself/, 'Chat system prompt must say models are not More AI itself');
assert.match(chat, /selected AI model speaking inside More AI/, 'Chat prompt must identify models as selected AI models inside More AI');
assert.match(swarm, /model participant or role running inside More AI/, 'Swarm prompt must identify agents as model participants or roles');
assert.match(ide, /selected coding model or IDE agent running inside More AI/, 'IDE prompt must identify coding agents separately from the host app');
assert.match(uiMap, /selected AI model or agent running inside the app, not the app itself/, 'Shared UI awareness prompt must carry identity boundary');

for (const [label, source] of Object.entries({ chat, swarm, ide, uiMap })) {
  assert.doesNotMatch(source, /Hello!\s*I['’]m More AI/i, `${label} must not hardcode a bad "I'm More AI" introduction`);
}

console.log('Model identity guard contract passed.');
