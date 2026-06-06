const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const contract = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'lib', 'beeVoiceContract.json'), 'utf8'),
);
const beeStrip = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const voiceControlCenter = fs.readFileSync(
  path.join(root, 'src', 'components', 'VoiceControlCenter.tsx'),
  'utf8',
);

assert.equal(contract.asr.mode, 'browser_speech_recognition');
assert.equal(contract.asr.offlineSupported, false);
assert.equal(contract.asr.offlineSupport, 'not_guaranteed');
assert.match(contract.asr.shortHint, /does not package an offline ASR engine/i);
assert.match(contract.asr.unavailableMessage, /SpeechRecognition/i);

assert.equal(contract.wakeWord.mode, 'phrase_routing_only');
assert.equal(contract.wakeWord.persistentLocalWakeWord, false);
assert.match(contract.wakeWord.shortHint, /after you type them or push-to-talk transcribes them/i);

assert.equal(contract.conversation.mode, 'browser_asr_reopen');
assert.match(contract.conversation.shortHint, /browser SpeechRecognition/i);

assert.match(beeStrip, /beeVoiceContract\.asr\.unavailableMessage/);
assert.match(beeStrip, /beeVoiceContract\.asr\.degradedMessage/);
assert.match(beeStrip, /beeVoiceContract\.conversation\.shortHint/);
assert.match(voiceControlCenter, /beeVoiceContract\.asr\.shortHint/);
assert.match(voiceControlCenter, /beeVoiceContract\.wakeWord\.shortHint/);

console.log('Bee voice contract fixture passed');
