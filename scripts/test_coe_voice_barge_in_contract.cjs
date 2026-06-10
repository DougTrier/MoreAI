const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const contractPath = path.join(root, 'src', 'lib', 'coeVoiceBargeInContract.ts');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const chatWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'ChatWorkspace.tsx'), 'utf8');
const ideWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'IdeWorkspace.tsx'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadContract() {
  const mod = { exports: {} };
  vm.runInNewContext(transpile(fs.readFileSync(contractPath, 'utf8')), {
    module: mod,
    exports: mod.exports,
    console,
    Date,
  }, { filename: contractPath });
  return mod.exports;
}

const contract = loadContract();

assert.equal(contract.COE_VOICE_BARGE_IN_EVENT, 'coe:voice-barge-in');
assert.equal(contract.COE_VOICE_BARGE_IN_UNAVAILABLE_EVENT, 'coe:voice-barge-in-unavailable');
assert.equal(contract.DEFAULT_COE_VOICE_BARGE_IN_MONITOR.targetLatencyMs, 200);
assert.ok(contract.DEFAULT_COE_VOICE_BARGE_IN_MONITOR.sampleMs <= 100);
assert.ok(contract.DEFAULT_COE_VOICE_BARGE_IN_MONITOR.minSpeechFrames >= 2);

assert.equal(contract.nextVoiceBargeInState('idle', 'mic_started'), 'listening');
assert.equal(contract.nextVoiceBargeInState('listening', 'speech_final'), 'thinking');
assert.equal(contract.nextVoiceBargeInState('thinking', 'first_text'), 'responding');
assert.equal(contract.nextVoiceBargeInState('responding', 'tts_started'), 'speaking');
assert.equal(contract.nextVoiceBargeInState('speaking', 'user_speech_detected'), 'listening');
assert.equal(contract.nextVoiceBargeInState('coding', 'user_interrupt'), 'listening');
assert.equal(contract.nextVoiceBargeInState('speaking', 'stop_all'), 'idle');

assert.equal(contract.shouldStartVoiceBargeInMonitor({
  conversationMode: true,
  isMuted: false,
  isSpeaking: true,
  vadUnavailable: false,
  hasMediaDevices: true,
}), true);
assert.equal(contract.shouldStartVoiceBargeInMonitor({
  conversationMode: false,
  isMuted: false,
  isSpeaking: true,
  vadUnavailable: false,
  hasMediaDevices: true,
}), false);

const prompt = contract.buildVoiceBargeInCorrectionPrompt(
  'Actually use the smaller adapter path.',
  'I was about to rewrite the large subsystem and then continue.',
);
assert.ok(prompt.includes('VOICE BARGE-IN CORRECTION'));
assert.ok(prompt.includes('User interrupted: I was about to rewrite'));
assert.ok(prompt.includes('Correction: Actually use the smaller adapter path.'));
assert.ok(contract.isVoiceBargeInPrompt(prompt));

const detail = contract.createVoiceBargeInDetail({
  stateBefore: 'speaking',
  interruptedText: 'The current spoken reply',
  sessionId: 'voice-session-1',
  detectedAt: '2026-06-07T12:00:00.000Z',
});
assert.equal(detail.source, 'vad');
assert.equal(detail.stateBefore, 'speaking');
assert.equal(detail.sessionId, 'voice-session-1');
assert.equal(detail.targetLatencyMs, 200);
assert.ok(detail.correctionPrompt.includes('User interrupted: The current spoken reply'));

assert.ok(beeStripSource.includes('COE_VOICE_BARGE_IN_EVENT'), 'BeeStrip must emit voice barge-in events');
assert.ok(beeStripSource.includes('COE_VOICE_BARGE_IN_UNAVAILABLE_EVENT'), 'BeeStrip must report graceful VAD fallback');
assert.ok(beeStripSource.includes('DEFAULT_COE_VOICE_BARGE_IN_MONITOR'), 'BeeStrip must use the shared VAD timing contract');
assert.ok(beeStripSource.includes('buildVoiceBargeInCorrectionPrompt'), 'BeeStrip must wrap the next utterance as a correction');
assert.ok(beeStripSource.includes('createVoiceBargeInDetail'), 'BeeStrip must publish deterministic barge-in detail');
assert.ok(beeStripSource.includes('nextVoiceBargeInState'), 'BeeStrip must use the conversation state machine');
assert.ok(beeStripSource.includes('shouldStartVoiceBargeInMonitor'), 'BeeStrip must gate VAD start safely');
assert.ok(beeStripSource.includes('navigator.mediaDevices.getUserMedia'), 'BeeStrip must use microphone VAD while speaking');
assert.ok(beeStripSource.includes('echoCancellation: true'), 'VAD stream must request echo cancellation');
assert.ok(beeStripSource.includes('noiseSuppression: true'), 'VAD stream must request noise suppression');
assert.ok(beeStripSource.includes('createAnalyser'), 'VAD must use an analyser or equivalent audio activity detector');
assert.ok(beeStripSource.includes('requestCoeAgentInterrupt'), 'Barge-in must reuse Phase 14D.5 cancellation');
assert.ok(beeStripSource.includes("target: 'all'"), 'Voice barge-in must cancel chat/COE/IDE/tool chains where active');
assert.ok(beeStripSource.includes('ttsStopRef.current'), 'Barge-in must stop TTS immediately');
assert.ok(beeStripSource.includes('window.speechSynthesis?.cancel'), 'Barge-in must cancel Web Speech fallback');
assert.ok(beeStripSource.includes('sentenceQueueRef.current = []'), 'Barge-in must clear queued streaming speech');
assert.ok(beeStripSource.includes('startPTTRef.current?.()'), 'Barge-in must reopen speech recognition for correction');
assert.ok(beeStripSource.includes('bargeInAwaitingCorrectionRef'), 'Barge-in must preserve interrupted text until correction arrives');

assert.ok(chatWorkspaceSource.includes('COE_AGENT_INTERRUPT_EVENT'), 'Chat must still honor interrupt events from barge-in');
assert.ok(ideWorkspaceSource.includes('COE_AGENT_INTERRUPT_EVENT'), 'IDE must still honor interrupt events from barge-in');
assert.equal(packageJson.scripts['test:coe-barge-in'], 'node scripts/test_coe_voice_barge_in_contract.cjs');

console.log('COE voice barge-in contract OK (VAD monitor, TTS stop, correction, fallback, interrupt propagation)');
