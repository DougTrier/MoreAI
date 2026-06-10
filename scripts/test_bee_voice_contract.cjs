const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const contract = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'lib', 'beeVoiceContract.json'), 'utf8'),
);
const app = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const beeServer = fs.readFileSync(path.join(root, 'bee_server.py'), 'utf8');
const beeStrip = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const talkToSelector = fs.readFileSync(path.join(root, 'src', 'components', 'TalkToSelector.tsx'), 'utf8');
const tauriLib = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
const beeTts = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'bee_tts.rs'), 'utf8');
const voiceControlCenter = fs.readFileSync(
  path.join(root, 'src', 'components', 'VoiceControlCenter.tsx'),
  'utf8',
);

assert.equal(contract.asr.mode, 'browser_speech_recognition');
assert.equal(contract.asr.offlineSupported, false);
assert.equal(contract.asr.offlineSupport, 'not_guaranteed');
assert.match(contract.asr.shortHint, /does not package an offline ASR engine/i);
assert.match(contract.asr.unavailableMessage, /SpeechRecognition/i);

assert.equal(contract.wakeWord.mode, 'browser_asr_wake_phrase');
assert.equal(contract.wakeWord.persistentLocalWakeWord, false);
assert.match(contract.wakeWord.shortHint, /enable the mic or conversation mode/i);
assert.match(contract.wakeWord.shortHint, /DugBee/i);
assert.match(contract.wakeWord.shortHint, /COE/i);

assert.equal(contract.conversation.mode, 'user_enabled_persistent_browser_asr');
assert.match(contract.conversation.shortHint, /until you turn it off/i);
assert.match(contract.conversation.shortHint, /Browser SpeechRecognition may restart after silence/i);

assert.match(beeStrip, /beeVoiceContract\.asr\.unavailableMessage/);
assert.match(beeStrip, /beeVoiceContract\.asr\.degradedMessage/);
assert.match(beeStrip, /beeVoiceContract\.conversation\.shortHint/);
assert.match(beeStrip, /TTS_STARTUP_GRACE_MS\s*=\s*8000/);
assert.match(beeStrip, /TTS_ECHO_SUPPRESSION_MS\s*=\s*1400/);
assert.match(beeStrip, /TTS_ENGINE_RESPONSE_HEADER\s*=\s*'X-More-AI-TTS-Engine'/);
assert.match(beeStrip, /markTtsStartupStatus/);
assert.match(beeStrip, /dugbee:tts-ready/);
assert.match(beeStrip, /dugbee:tts-fallback/);
assert.match(beeStrip, /__moreAiDugBeeTtsStatus/);
assert.match(beeStrip, /ttsEngineLabel=\{ttsEngineLabel\}/);
assert.match(beeStrip, /startPremiumTtsWarmup/);
assert.match(beeStrip, /waitForPremiumTtsReady\(TTS_STARTUP_GRACE_MS\)/);
assert.match(beeStrip, /ttsFetchAbortRef/);
assert.match(beeStrip, /ttsSpeakSeqRef/);
assert.match(beeStrip, /speakSeq !== ttsSpeakSeqRef\.current/);
assert.match(beeStrip, /ttsFetchAbortRef\.current\.abort\(\)/);
assert.match(beeStrip, /allowBargeIn\?: boolean/);
assert.match(beeStrip, /if \(allowBargeIn\) startVoiceBargeInMonitor\(text\)/);
assert.match(beeStrip, /function isLikelyDugBeeEcho\(transcript: string, spokenText: string\): boolean/);
assert.match(beeStrip, /currentSpokenTextRef\.current/);
assert.match(beeStrip, /voiceOutputGuardUntilRef\.current\s*=\s*Math\.max/);
assert.match(beeStrip, /const guardActive = Date\.now\(\) < voiceOutputGuardUntilRef\.current/);
assert.match(beeStrip, /guardActive \|\| isLikelyDugBeeEcho\(text, currentSpokenTextRef\.current\)/);
assert.match(beeStrip, /Ignore DugBee's own speaker audio/);
assert.match(beeStrip, /noSpeechRestart = true/);
assert.match(beeStrip, /conversationModeRef\.current &&/);
assert.match(beeStrip, /startPTTRef\.current\?\.\(\)/);
assert.match(beeStrip, /outputGuardDelayMs/);
assert.match(beeStrip, /Date\.now\(\) >= voiceOutputGuardUntilRef\.current/);
assert.match(beeStrip, /applyTtsPronunciationHints/);
assert.match(beeStrip, /rih-kord/);
assert.match(beeStrip, /reckerd/);
assert.match(beeStrip, /dub\\s\*bee/);
assert.match(beeStrip, /isDugBeeWakeOnly/);
assert.match(beeStrip, /conversationModeRef\.current = true/);
assert.match(beeStrip, /TTS_PRONUNCIATION_LEXICON_KEY/);
assert.match(beeStrip, /Tree-er/);
assert.match(beeStrip, /parsePronunciationTeaching/);
assert.match(beeStrip, /conversationModeRef\.current\s*&&/);
assert.match(beeStrip, /!recognitionRef\.current/);
assert.match(beeStrip, /opts\?: \{ manual\?: boolean \}/);
assert.match(beeStrip, /const manual = opts\?\.manual === true/);
assert.match(beeStrip, /isListeningRef\.current \|\| recognitionRef\.current/);
assert.match(beeStrip, /isListeningRef\.current = true/);
assert.match(beeStrip, /isListeningRef\.current = false/);
assert.match(beeStrip, /onClick=\{\(\) => startPTT\(\{ manual: true \}\)\}/);
assert.match(beeStrip, /window\.clearTimeout\(t\)/);
assert.match(beeStrip, /setConversationMode\(false\)/);
assert.doesNotMatch(beeStrip, /PATIENCE_PHRASES/);
assert.doesNotMatch(beeStrip, /whenever you're ready to continue/);
assert.match(beeStrip, /Voice: warming/);
assert.match(beeStrip, /Voice: ready/);
assert.match(beeStrip, /Voice: fallback/);
assert.match(app, /DUGBEE_TTS_STARTUP_GRACE_MS\s*=\s*8000/);
assert.match(app, /waitForDugBeeTtsReady/);
assert.match(app, /dugbee:tts-ready/);
assert.match(app, /dugbee:tts-fallback/);
assert.match(beeServer, /expose_headers=\["X-More-AI-TTS-Engine"\]/);
assert.match(beeServer, /headers=\{"X-More-AI-TTS-Engine": _last_engine_used\}/);
assert.match(talkToSelector, /readDugBeeTtsStatus/);
assert.match(talkToSelector, /dugbee:tts-ready/);
assert.match(talkToSelector, /dugbee:tts-fallback/);
assert.match(talkToSelector, /dugBeeTtsEngineLabel/);
assert.match(talkToSelector, /DugBee Voice: \$\{dugBeeTtsStatus\}/);
assert.match(tauriLib, /start immediately so DugBee's polished voice is ready/);
assert.doesNotMatch(tauriLib, /from_secs\(6\).*start_bee_tts_server/s);
assert.match(beeTts, /SERVER_START_LOCK/);
assert.match(beeTts, /SERVER_START_LOCK\.lock\(\)\.await/);
assert.match(voiceControlCenter, /beeVoiceContract\.asr\.shortHint/);
assert.match(voiceControlCenter, /beeVoiceContract\.wakeWord\.shortHint/);
assert.match(voiceControlCenter, /ttsEngineLabel/);
assert.match(voiceControlCenter, /Current TTS engine/);
assert.doesNotMatch(voiceControlCenter, /Wake\s+.*reserved; no persistent/i);

console.log('Bee voice contract fixture passed');
