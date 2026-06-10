const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const docCreatorSource = fs.readFileSync(path.join(root, 'src', 'components', 'DocCreatorWorkspace.tsx'), 'utf8');
const voiceWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'VoiceWorkspace.tsx'), 'utf8');
const capabilityRegistrySource = fs.readFileSync(path.join(libRoot, 'coeCapabilityRegistry.ts'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const moduleSources = new Map([
  [path.join(libRoot, 'coeVoiceDocumentContract.ts'), fs.readFileSync(path.join(libRoot, 'coeVoiceDocumentContract.ts'), 'utf8')],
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
  return candidates.find((candidate) => moduleSources.has(candidate)) ?? null;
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
  }, {
    filename: filePath,
  });
  return mod.exports;
}

const {
  COE_DOCUMENT_ACTIONS,
  COE_SPEECH_MODES,
  COE_VOICE_ACTIONS,
  buildCoeDocumentPrompt,
  buildCoeDocumentSafeSummary,
  buildCoeDocumentSaveRequest,
  buildCoeVoiceSafeSummary,
  chunkCoeSpeechText,
  classifyCoeVoiceDocumentRequest,
  classifyCoeVoiceDocumentRepeatRequest,
  coeDocumentModeForIntent,
  coeSpeechModeForText,
  coeSpeechPauseMs,
  coeSpeechRate,
  formatSpellingForSpeech,
  formatSpellingForTts,
  parseDocumentFormat,
  prepareCoeSpeechText,
} = loadModule(path.join(libRoot, 'coeVoiceDocumentContract.ts'));

assert.deepEqual([...COE_SPEECH_MODES], ['normal', 'slow', 'dictation'], 'Speech modes must stay deterministic');
assert.equal(coeSpeechRate('normal'), 1.0);
assert.equal(coeSpeechRate('slow'), 0.78);
assert.equal(coeSpeechRate('dictation'), 0.62);
assert.equal(coeSpeechRate('spelling'), 1.0);
assert.equal(coeSpeechPauseMs('dictation'), 550);
assert.equal(coeSpeechPauseMs('spelling'), 75);

assert.deepEqual(JSON.parse(JSON.stringify(COE_VOICE_ACTIONS.map((action) => action.id))), [
  'voice.ask_state',
  'voice.set_speech_mode',
  'voice.spell_text',
  'voice.transcribe_dictation',
], 'Voice action IDs must stay deterministic');
assert.deepEqual(JSON.parse(JSON.stringify(COE_DOCUMENT_ACTIONS.map((action) => action.id))), [
  'doccreator.ask_state',
  'doccreator.cleanup_dictation',
  'doccreator.prepare_transcript',
  'doccreator.prepare_save_document',
], 'Document action IDs must stay deterministic');

for (const action of [...COE_VOICE_ACTIONS, ...COE_DOCUMENT_ACTIONS]) {
  assert.ok(action.label, `${action.id} needs a label`);
  assert.ok(action.description, `${action.id} needs a description`);
  assert.ok(action.mode, `${action.id} needs a mode`);
  assert.ok(action.safety, `${action.id} needs a safety level`);
}

assert.equal(classifyCoeVoiceDocumentRequest('how do you spell Albuquerque').intent, 'spell_text');
assert.equal(classifyCoeVoiceDocumentRequest('how do you spell Albuquerque').targetText, 'Albuquerque');
assert.equal(classifyCoeVoiceDocumentRequest('spell that').speechMode, 'spelling');
assert.equal(classifyCoeVoiceDocumentRequest('Can you spell that again').targetText, null);
assert.equal(classifyCoeVoiceDocumentRequest('read that slowly').intent, 'read_slowly');
assert.equal(classifyCoeVoiceDocumentRequest('dictate this: 555-123-4567').intent, 'dictate_text');
assert.equal(classifyCoeVoiceDocumentRequest('clean this up into an email').cleanupTarget, 'email');
assert.equal(classifyCoeVoiceDocumentRequest('save as document named field notes markdown').intent, 'save_document');
assert.equal(classifyCoeVoiceDocumentRequest('set dictation speech mode').intent, 'set_speech_mode');
assert.equal(classifyCoeVoiceDocumentRequest('set dictation speech mode').speechMode, 'dictation');
assert.equal(classifyCoeVoiceDocumentRepeatRequest('Can you spell that again'), 'spell_last');
assert.equal(classifyCoeVoiceDocumentRepeatRequest('Can you do that one more time'), 'repeat_last');
assert.equal(classifyCoeVoiceDocumentRepeatRequest('Can you read that back to me again'), 'read_last');

const spelling = formatSpellingForSpeech('API');
assert.equal(spelling, 'A, P, I', 'Default spelling must be plain letters, not military phonetics');
assert.ok(!spelling.includes('Alpha'), 'Default spelling must not include NATO phonetic lingo');
assert.equal(formatSpellingForSpeech('CHOCOLATE.'), 'C, H, O, C, O, L, A, T, E', 'Default spelling must ignore trailing sentence punctuation');
assert.ok(!formatSpellingForSpeech('CHOCOLATE.').includes('dot'), 'Default spelling must not say dot for a period after a word');
assert.equal(formatSpellingForTts('CHOCOLATE.'), 'C. H. O. C. O. L. A. T. E.', 'Spoken spelling must use steady letter pauses');
assert.ok(!formatSpellingForTts('CHOCOLATE.').includes('dot'), 'Spoken spelling must not say dot for a period after a word');
const phoneticSpelling = formatSpellingForSpeech('API', true);
assert.ok(phoneticSpelling.includes('A as in Alpha'), 'Explicit phonetic spelling remains available');

const preparedUrl = prepareCoeSpeechText('https://example.com/a_b', 'dictation');
assert.ok(preparedUrl.includes('colon slash slash'), 'Dictation should expand URL punctuation');
assert.ok(preparedUrl.includes('underscore'), 'Dictation should expand underscores');

const chunks = chunkCoeSpeechText('one two three four five six seven eight nine ten eleven twelve', 'dictation');
assert.ok(chunks.length >= 2, 'Dictation mode must chunk long output');
assert.deepEqual(
  JSON.parse(JSON.stringify(chunkCoeSpeechText('C. H. O. C. O. L. A. T. E.', 'spelling'))),
  ['C. H. O. C. O. L. A. T. E.'],
  'Spelling mode must keep one steady TTS cadence',
);
assert.equal(coeSpeechModeForText('C:\\Users\\Doug\\file.txt', 'slow'), 'dictation');
assert.equal(coeSpeechModeForText('spell chocolate', 'normal'), 'spelling');

assert.equal(parseDocumentFormat('save this as markdown'), 'markdown');
assert.equal(parseDocumentFormat('make a pdf'), 'print');
const saveRequest = buildCoeDocumentSaveRequest('save as document named service notes markdown', { docTitle: 'Fallback' });
assert.equal(saveRequest.format, 'markdown');
assert.equal(saveRequest.requiresConfirmation, true);
assert.ok(saveRequest.filename.includes('service notes'), 'Save request should parse filename intent');
assert.equal(coeDocumentModeForIntent('save_document'), 'do');
assert.equal(coeDocumentModeForIntent('cleanup_text'), 'draft');

const docSnapshot = {
  docTitle: 'Service Notes',
  docType: 'SOP',
  activeDocId: 'doc-1',
  blockCount: 3,
  chatInput: 'pending dictated text',
  highlightedText: 'selected text',
  messageCount: 4,
  mode: 'refinement',
  hasUnsavedContent: true,
  exportFormats: ['docx', 'markdown', 'txt', 'html', 'print'],
};
const docSummary = buildCoeDocumentSafeSummary(docSnapshot);
assert.ok(docSummary.includes('Document title: Service Notes'), 'Doc summary must include title');
assert.ok(docSummary.includes('Blocks: 3'), 'Doc summary must include block count');

const cleanupPrompt = buildCoeDocumentPrompt('cleanup_text', 'clean this up into notes: hello world', docSnapshot);
assert.ok(cleanupPrompt.includes('Clean up the dictated text'), 'Cleanup prompt must be explicit');
assert.ok(cleanupPrompt.includes('Do not save'), 'Cleanup prompt must forbid writes');
const savePrompt = buildCoeDocumentPrompt('save_document', 'save as document named service notes docx', docSnapshot);
assert.ok(savePrompt.includes('Explicit confirmation is required'), 'Save prompt must require confirmation');

const voiceSummary = buildCoeVoiceSafeSummary({
  profileCount: 2,
  selectedProfileName: 'DugBee',
  selectedView: 'detail',
  voiceModelCount: 1,
  selectedVoiceModelName: 'Doug Voice',
  extractRunning: false,
  trainRunning: false,
  cloneRunning: false,
  sfxRunning: false,
  audioDeviceError: null,
  speechMode: 'slow',
});
assert.ok(voiceSummary.includes('DugBee speech mode: slow'), 'Voice summary must include speech mode');

assert.ok(beeStripSource.includes('coe_speech_mode'), 'BeeStrip must persist DugBee speech mode');
assert.ok(beeStripSource.includes('COE_SPEECH_MODES'), 'BeeStrip must render Normal/Slow/Dictation controls');
assert.ok(beeStripSource.includes('chunkCoeSpeechText'), 'BeeStrip must chunk slow/dictation output');
assert.ok(beeStripSource.includes('coeSpeechRate(activeSpeechMode)'), 'BeeStrip must slow Web Speech output');
assert.ok(beeStripSource.includes('formatSpellingForSpeech'), 'BeeStrip must handle spelling intents locally');
assert.ok(beeStripSource.includes('formatSpellingForTts'), 'BeeStrip must use a separate TTS spelling formatter');
assert.ok(beeStripSource.includes('lastVoiceDocumentTaskRef'), 'BeeStrip must remember the last voice document task for contextual repeats');
assert.ok(beeStripSource.includes('classifyCoeVoiceDocumentRepeatRequest'), 'BeeStrip must detect contextual repeat phrases');
assert.ok(!beeStripSource.includes('formatSpellingForSpeech(target, true)'), 'DugBee default spelling must not use NATO phonetics');
assert.ok(beeStripSource.includes('speechMode?: CoeSpeechMode'), 'DugBee TTS must allow one-response speech mode overrides');
assert.ok(beeStripSource.includes("speechMode: 'spelling'"), 'Spelling must use hidden spelling mode only for the spelling utterance');
assert.ok(beeStripSource.includes('splitSpellingTtsUnits'), 'Polished TTS must split spelling into per-letter units');
assert.ok(beeStripSource.includes('spellingPauseMs'), 'Polished TTS must pause between spelling units');
assert.ok(beeStripSource.includes('audioBufferPromises'), 'Spelling TTS must prefetch letter audio so playback starts quickly');
assert.ok(beeStripSource.includes('wait(spellingPauseMs)'), 'Polished TTS must use timed spelling pauses instead of slowing the voice');
assert.ok(!beeStripSource.includes("setCoeSpeechMode('dictation')"), 'Spelling must not permanently switch DugBee into dictation mode');
assert.ok(!beeStripSource.includes("coeSpeechModeRef.current = 'dictation'"), 'Spelling must not leave punctuation-reading mode active');
assert.ok(beeStripSource.includes('voice:dictation'), 'BeeStrip must label dictation turns');
assert.ok(beeStripSource.includes('coe:speak-text'), 'BeeStrip must expose one DugBee TTS event path');
assert.ok(voiceWorkspaceSource.includes('formatSpellingForTts'), 'Voice Studio spelling action must use TTS spelling cadence');
assert.ok(!voiceWorkspaceSource.includes("detail: { mode: 'dictation' }"), 'Voice Studio spelling action must not flip global dictation mode');

assert.ok(docCreatorSource.includes('registerCoeSurfaceAdapter'), 'Doc Creator must register a COE surface adapter');
assert.ok(docCreatorSource.includes('COE_DOCUMENT_ACTIONS'), 'Doc Creator must advertise document COE actions');
assert.ok(docCreatorSource.includes('doccreator-coe-banner'), 'Doc Creator must show a COE banner');
assert.ok(docCreatorSource.includes('pendingCoeSave'), 'Doc Creator must stage pending save/export approval');
assert.ok(docCreatorSource.includes('Confirm save/export'), 'Doc Creator must show explicit save confirmation');
assert.ok(docCreatorSource.includes('window.confirm'), 'Doc Creator must confirm before file writes');
assert.ok(docCreatorSource.includes('coe:capability-handoff'), 'Doc Creator must accept COE capability handoffs');

assert.ok(voiceWorkspaceSource.includes('registerCoeSurfaceAdapter'), 'Voice Studio must register a COE surface adapter');
assert.ok(voiceWorkspaceSource.includes('COE_VOICE_ACTIONS'), 'Voice Studio must advertise voice COE actions');
assert.ok(voiceWorkspaceSource.includes('voice-coe-banner'), 'Voice Studio must show a COE banner');
assert.ok(voiceWorkspaceSource.includes("navigate:tab', { detail: 'doccreator'"), 'Voice Studio must route governed transcription saves to Doc Creator');

assert.ok(capabilityRegistrySource.includes('Voice and Document Dictation'), 'Capability registry must name dictation/document routing clearly');
assert.ok(capabilityRegistrySource.includes("primarySurfaceId: 'doccreator'"), 'Dictation save requests must route to Doc Creator');
assert.equal(packageJson.scripts['test:coe-voice-doc'], 'node scripts/test_coe_voice_document_contract.cjs');

console.log('COE Voice/Document contract OK (dictation, spelling, document cleanup, save approval)');
