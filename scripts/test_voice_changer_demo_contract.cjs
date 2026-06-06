const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const voiceWorkspace = fs.readFileSync(
  path.join(root, 'src', 'components', 'VoiceWorkspace.tsx'),
  'utf8',
);
const voiceChangerServer = fs.readFileSync(path.join(root, 'voice_changer_server.py'), 'utf8');
const voiceChangerRust = fs.readFileSync(
  path.join(root, 'src-tauri', 'src', 'commands', 'voice_changer.rs'),
  'utf8',
);

const viewStart = voiceWorkspace.indexOf("{rightView === 'voiceChanger'");
const viewEnd = voiceWorkspace.indexOf("{rightView === 'sfxGenerator'", viewStart);
assert.notEqual(viewStart, -1, 'Voice changer view must exist');
assert.notEqual(viewEnd, -1, 'Sound FX view marker must exist');
const view = voiceWorkspace.slice(viewStart, viewEnd);

assert.match(view, /Voice Changer Demo \(RVC unavailable\)/);
assert.match(view, /amplitude-only passthrough demo/);
assert.match(view, /Target Voice \(unavailable\)/);
assert.match(view, /Start Demo Passthrough/);
assert.match(view, /Demo passthrough active/);
assert.match(view, /Stop Demo/);
assert.doesNotMatch(view, /Real-Time Voice Changer/);
assert.doesNotMatch(view, /converted in real-time/);
assert.doesNotMatch(view, /Start Live Voice Conversion/);
assert.doesNotMatch(view, /Live conversion active/);
assert.doesNotMatch(view, /transformed in real time/);

assert.match(voiceWorkspace, /inputDeviceId:\s*changerInputId/);
assert.match(voiceWorkspace, /outputDeviceId:\s*changerOutputId/);
assert.doesNotMatch(voiceWorkspace, /inputId:\s*changerInputId/);
assert.doesNotMatch(voiceWorkspace, /outputId:\s*changerOutputId/);

assert.match(voiceChangerServer, /More AI - Voice Changer Demo Server/);
assert.match(voiceChangerServer, /demo_mode/);
assert.match(voiceChangerServer, /RVC inference is not implemented/);
assert.doesNotMatch(voiceChangerServer, /Default Microphone/);
assert.doesNotMatch(voiceChangerServer, /Default Speaker/);
assert.doesNotMatch(voiceChangerServer, /Real inference will be wired in Phase 6/);

assert.match(voiceChangerRust, /profile_free_demo_start_request_is_allowed/);
assert.match(voiceChangerRust, /profile_backed_start_request_is_rejected/);
assert.match(voiceChangerRust, /preset_start_request_is_rejected/);

console.log('Voice changer demo contract fixture passed');
