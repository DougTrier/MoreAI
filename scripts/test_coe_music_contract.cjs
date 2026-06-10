const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const musicWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'MusicWorkspace.tsx'), 'utf8');
const musicCssSource = fs.readFileSync(path.join(root, 'src', 'components', 'MusicWorkspace.css'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const moduleSources = new Map([
  [path.join(libRoot, 'coeMusicContract.ts'), fs.readFileSync(path.join(libRoot, 'coeMusicContract.ts'), 'utf8')],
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
  COE_MUSIC_ACTIONS,
  buildCoeMusicBackendFailureExplanation,
  buildCoeMusicDraftPrompt,
  buildCoeMusicSafeSummary,
  canApplyMusicDraft,
  classifyCoeMusicRequest,
  coeMusicModeForAction,
} = loadModule(path.join(libRoot, 'coeMusicContract.ts'));

const actionIds = JSON.parse(JSON.stringify(COE_MUSIC_ACTIONS.map((action) => action.id)));
assert.deepEqual(actionIds, [
  'music.ask_state',
  'music.draft_lyrics',
  'music.revise_lyrics',
  'music.suggest_styles',
  'music.suggest_title',
  'music.explain_backend_failure',
  'music.start_generation',
], 'COE Music action IDs must stay deterministic');

for (const action of COE_MUSIC_ACTIONS) {
  assert.ok(action.label, `${action.id} needs a human-facing label`);
  assert.ok(action.description, `${action.id} needs a description`);
  assert.ok(action.mode, `${action.id} needs a permission mode`);
  assert.ok(action.safety, `${action.id} needs a safety level`);
}

assert.equal(classifyCoeMusicRequest('write lyrics about coming home'), 'draft_lyrics');
assert.equal(classifyCoeMusicRequest('revise the chorus but keep the idea'), 'revise_lyrics');
assert.equal(classifyCoeMusicRequest('suggest a genre and style prompt'), 'suggest_styles');
assert.equal(classifyCoeMusicRequest('name this song'), 'suggest_title');
assert.equal(classifyCoeMusicRequest('why did the music backend fail'), 'explain_backend_failure');
assert.equal(classifyCoeMusicRequest('create a track from this'), 'start_generation');
assert.equal(coeMusicModeForAction('draft_lyrics'), 'draft');
assert.equal(coeMusicModeForAction('start_generation'), 'do');

const snapshot = {
  lyrics: '[Verse 1]\nold lyric line',
  prompt: 'write a song about home',
  styles: 'country, acoustic guitar',
  genreChips: ['Pop', 'Country', 'Rock'],
  vocalStyle: 'vocals',
  quality: 'balanced',
  title: 'Porch Light',
  bpm: '95',
  songKey: 'G major',
  durationSeconds: 180,
  guidance: 5.5,
  modelId: 'ACE-Step/acestep-v15-sft',
  selectedSoundStyleName: 'Warm Country',
  selectedVoiceName: 'Doug Voice',
  engineStatus: 'error',
  engineMessage: 'connection refused',
  modelCached: false,
  isCreating: false,
  createPhase: null,
  createError: 'Could not start the music engine',
  audioStatus: null,
  libraryCount: 2,
  selectedSongTitle: 'Old Demo',
};

const summary = buildCoeMusicSafeSummary(snapshot);
assert.ok(summary.includes('Lyrics: 24 chars'), 'Summary must include lyrics length');
assert.ok(summary.includes('Genre chips: Pop, Country, Rock'), 'Summary must include genre chips');
assert.ok(summary.includes('Quality: balanced'), 'Summary must include quality');
assert.ok(summary.includes('Vocal setting: vocals'), 'Summary must include vocal settings');
assert.ok(summary.includes('Title: Porch Light'), 'Summary must include title');
assert.ok(summary.includes('Engine: error'), 'Summary must include engine state');
assert.ok(summary.includes('Library: 2 tracks'), 'Summary must include library state');

assert.deepEqual(JSON.parse(JSON.stringify(canApplyMusicDraft('lyrics', '', false))), {
  allowed: true,
  needsConfirmation: false,
  reason: 'lyrics field is empty; draft can be placed without replacing user text.',
});
assert.equal(canApplyMusicDraft('lyrics', 'existing text', false).needsConfirmation, true);
assert.equal(canApplyMusicDraft('lyrics', 'existing text', false).allowed, false);
assert.equal(canApplyMusicDraft('lyrics', 'existing text', true).allowed, true);

const failure = buildCoeMusicBackendFailureExplanation(snapshot);
assert.ok(failure.includes('engine error'), 'Backend explanation must explain engine errors');
assert.ok(failure.includes('restart the audio engine'), 'Backend explanation must include safe next checks');

const lyricPrompt = buildCoeMusicDraftPrompt('draft_lyrics', 'write lyrics about home', snapshot);
assert.ok(lyricPrompt.includes('Output only the lyrics'), 'Lyric prompt must request lyrics only');
assert.ok(lyricPrompt.includes('Do not start generation'), 'Lyric prompt must not start generation');
assert.ok(lyricPrompt.includes('Existing style prompt'), 'Lyric prompt must include current style context');

const revisePrompt = buildCoeMusicDraftPrompt('revise_lyrics', 'revise these lyrics', snapshot);
assert.ok(revisePrompt.includes('preserving the user'), 'Revise prompt must preserve user intent');
assert.ok(revisePrompt.includes('Existing lyrics'), 'Revise prompt must include current lyrics');

const stylePrompt = buildCoeMusicDraftPrompt('suggest_styles', 'suggest styles', snapshot);
assert.ok(stylePrompt.includes('genre tags'), 'Style prompt must ask for genre/style guidance');
assert.ok(stylePrompt.includes('Do not start generation'), 'Style prompt must be draft-only');

const createPrompt = buildCoeMusicDraftPrompt('start_generation', 'create track', snapshot);
assert.ok(createPrompt.includes('Create Track checklist'), 'Create flow must prepare a checklist');
assert.ok(createPrompt.includes('Do not start generation until the user presses Create Track'), 'Create flow must require user action');

assert.ok(musicWorkspaceSource.includes('registerCoeSurfaceAdapter'), 'MusicWorkspace must register a COE surface adapter');
assert.ok(musicWorkspaceSource.includes('COE_MUSIC_ACTIONS'), 'MusicWorkspace must advertise Music COE actions');
assert.ok(musicWorkspaceSource.includes('buildCoeMusicSafeSummary'), 'MusicWorkspace must feed Music state into COE context');
assert.ok(musicWorkspaceSource.includes('coe:capability-handoff'), 'MusicWorkspace must accept COE capability handoffs');
assert.ok(musicWorkspaceSource.includes('music-coe-banner'), 'MusicWorkspace must show a visible COE banner');
assert.ok(musicWorkspaceSource.includes('pendingMusicDraft'), 'MusicWorkspace must stage overwrite confirmation');
assert.ok(musicWorkspaceSource.includes('canApplyMusicDraft'), 'MusicWorkspace must guard field overwrite');
assert.ok(musicWorkspaceSource.includes('handleCopyAiDraft'), 'Lyrics AI copy buttons must use guarded draft apply');
assert.ok(musicWorkspaceSource.includes('handleGenrePreset'), 'Genre preset overwrite must be guarded');
assert.ok(musicWorkspaceSource.includes('COE can start Create Track only after you confirm'), 'COE must not start generation without confirmation');
assert.ok(musicCssSource.includes('.ms-coe-banner'), 'Music COE banner must be styled');

assert.equal(packageJson.scripts['test:coe-music'], 'node scripts/test_coe_music_contract.cjs');

console.log('COE Music contract OK (state context, draft prompts, overwrite guardrails, backend failure guidance)');
