const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(root, relPath), 'utf8'));
}

function unique(values) {
  return Array.from(new Set(values));
}

function cspDirective(csp, name) {
  const prefix = `${name} `;
  return csp
    .split(';')
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(prefix)) ?? '';
}

function permissionStrings(permissions) {
  return permissions.filter((permission) => typeof permission === 'string');
}

function fsScopePaths(capability) {
  const scope = capability.permissions.find(
    (permission) => permission && typeof permission === 'object' && permission.identifier === 'fs:scope',
  );
  assert.ok(scope, 'default capability must declare an fs:scope');
  return (scope.allow ?? []).map((entry) => entry.path);
}

const capability = readJson('src-tauri/capabilities/default.json');
const tauriConfig = readJson('src-tauri/tauri.conf.json');

const permissions = permissionStrings(capability.permissions);
const fsPaths = fsScopePaths(capability);

const allowedFsPermissions = new Set([
  'fs:allow-read-file',
  'fs:allow-write-file',
  'fs:allow-write-text-file',
  'fs:allow-copy-file',
]);

const forbiddenFsPermissions = [
  'fs:allow-read-dir',
  'fs:allow-mkdir',
  'fs:allow-exists',
  'fs:allow-stat',
  'fs:allow-remove',
  'fs:allow-remove-file',
  'fs:allow-remove-dir',
  'fs:allow-rename',
];

for (const permission of forbiddenFsPermissions) {
  assert.ok(!permissions.includes(permission), `renderer should not retain unused ${permission}`);
}

for (const permission of permissions.filter((permission) => permission.startsWith('fs:'))) {
  assert.ok(
    allowedFsPermissions.has(permission) || permission === 'fs:scope',
    `unexpected renderer filesystem permission: ${permission}`,
  );
}

const fsScopeReasons = {
  '$HOME/.more_ai/**': 'local-first generated outputs and sidecar artifacts',
  '$HOME/.cache/more_ai/**': 'local cache artifacts created by More AI sidecars',
  '$APPDATA/more-ai-by-trier-os/**': 'legacy packaged app data',
  '$APPDATA/More AI by Trier OS/**': 'legacy title-case app data',
  '$APPDATA/com.trieross.more-ai/**': 'current Tauri app data identifier',
  '$DOWNLOAD/**': 'user-selected exports through the save dialog',
  '$DOCUMENT/**': 'user-selected document imports and exports',
  '$DESKTOP/**': 'user-selected quick exports through the save dialog',
  '$VIDEO/**': 'user-selected video imports and exports',
  '$PICTURE/**': 'user-selected image imports and exports',
};

assert.ok(!fsPaths.includes('$HOME/**'), 'renderer must not have blanket $HOME filesystem scope');
assert.deepEqual(unique(fsPaths).sort(), Object.keys(fsScopeReasons).sort(), 'filesystem scope must stay reviewed');

const assetProtocol = tauriConfig.app?.security?.assetProtocol;
assert.equal(assetProtocol?.enable, true, 'asset protocol must be explicitly enabled for reviewed previews');
const assetPaths = assetProtocol.scope ?? [];

const assetScopeReasons = {
  '$APPDATA/more-ai-by-trier-os/**': 'legacy packaged preview artifacts',
  '$APPDATA/More AI by Trier OS/**': 'legacy title-case preview artifacts',
  '$APPDATA/com.trieross.more-ai/**': 'current app-data preview artifacts',
  '$HOME/.more_ai/**': 'sidecar output previews',
  '$HOME/.cache/more_ai/**': 'cached sidecar media previews',
  '$AUDIO/**': 'user-selected audio preview through convertFileSrc',
  '$VIDEO/**': 'user-selected video preview through convertFileSrc',
  '$PICTURE/**': 'user-selected image preview through convertFileSrc',
};

assert.ok(!assetPaths.includes('$HOME/**'), 'asset protocol must not expose blanket $HOME');
assert.deepEqual(unique(assetPaths).sort(), Object.keys(assetScopeReasons).sort(), 'asset scope must stay reviewed');

const csp = tauriConfig.app?.security?.csp ?? '';
assert.ok(csp, 'CSP must be configured');
// Monaco requires unsafe-eval until it is replaced with an eval-free editor.
assert.ok(csp.includes("'unsafe-eval'"), "CSP must retain 'unsafe-eval' for Monaco");

const scriptSrc = cspDirective(csp, 'script-src');
assert.ok(scriptSrc.includes("'self'"), 'script-src must allow bundled application scripts');
assert.ok(!scriptSrc.includes('blob:'), 'script-src must not allow blob script execution');
assert.ok(!scriptSrc.includes("'unsafe-inline'"), 'script-src must not allow inline script execution');

const styleSrc = cspDirective(csp, 'style-src');
assert.ok(styleSrc.includes("'unsafe-inline'"), 'style-src inline allowance is retained for reviewed React inline styles');
assert.ok(!styleSrc.includes('https://fonts.googleapis.com'), 'style-src must not depend on remote Google Fonts CSS');

const connectSrc = cspDirective(csp, 'connect-src');
assert.ok(connectSrc.includes('http://127.0.0.1:*'), 'connect-src must retain reviewed local sidecar wildcard');
assert.ok(!connectSrc.includes('http://localhost:*'), 'connect-src should prefer numeric loopback over localhost wildcard');

const mediaSrc = cspDirective(csp, 'media-src');
assert.ok(mediaSrc.includes('blob:'), 'media-src blob allowance is retained for in-memory audio playback');
assert.ok(mediaSrc.includes('asset:'), 'media-src asset allowance is retained for local media previews');

const workerSrc = cspDirective(csp, 'worker-src');
assert.ok(workerSrc.includes("'self'"), 'worker-src self allowance is retained for bundled Monaco workers');
assert.ok(workerSrc.includes('blob:'), 'worker-src blob allowance is retained for worker-capable libraries');
assert.ok(!workerSrc.includes('data:'), 'worker-src must not retain the old data-worker allowance');

for (const directive of ['object-src', 'base-uri', 'frame-ancestors']) {
  assert.ok(cspDirective(csp, directive).includes("'none'"), `${directive} should be locked to 'none'`);
}

const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.ok(!/\son[a-z]+\s*=/i.test(indexHtml), 'index.html must not use inline event handlers');

const appCss = fs.readFileSync(path.join(root, 'src/App.css'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
const beeStripCss = fs.readFileSync(path.join(root, 'src/components/BeeStrip.css'), 'utf8');
const socialPanelSource = fs.readFileSync(path.join(root, 'src/components/SocialPanel.tsx'), 'utf8');
assert.ok(appCss.includes('--glass-blur:       none;'), 'default shell glass blur must stay disabled for Windows/WebView2 compositor stability over video');
assert.ok(/\.app-header\s*\{[\s\S]*background:\s*#0a0c14;[\s\S]*backdrop-filter:\s*none;[\s\S]*-webkit-backdrop-filter:\s*none;/.test(appCss), 'app header must be opaque and must not use backdrop blur by default');
assert.ok(/\.app-shell\s*\{[\s\S]*isolation:\s*isolate;[\s\S]*contain:\s*layout paint style;[\s\S]*background:\s*var\(--color-bg-primary\);/.test(appCss), 'app shell must isolate and paint an opaque root to avoid video-underlay flicker');
assert.ok(/\.bee-strip\s*\{[\s\S]*#120c03[\s\S]*#0e0a05[\s\S]*#0a0a12[\s\S]*contain:\s*paint;/.test(beeStripCss), 'Bee strip must paint an opaque contained surface over hardware-accelerated video windows');
assert.ok(/\.bee-avatar-img\s*\{[\s\S]*filter:\s*none;/.test(beeStripCss), 'DugBee avatar must not use always-on CSS image filters by default');
assert.ok(!socialPanelSource.includes("import { confirm } from '@tauri-apps/plugin-dialog'"), 'renderer confirmations must not import plugin-dialog confirm, which can throw dialog.confirm permission errors');
assert.ok(socialPanelSource.includes("window.confirm('Remove this account") && socialPanelSource.includes("window.confirm('Delete this style profile?')"), 'SocialPanel destructive confirmations must use the synchronous browser confirm fallback');
assert.ok(appSource.includes("const DEFAULT_POST_ONBOARDING_TAB: TabId = 'ide';"), 'post-onboarding fresh launches should default to the IDE workspace');
assert.ok(appSource.includes('?? DEFAULT_POST_ONBOARDING_TAB') && appSource.includes('return DEFAULT_POST_ONBOARDING_TAB;'), 'initial tab fallback must use the post-onboarding IDE default even when storage is unavailable');
assert.ok(appSource.includes('if (status.starter_required)') && appSource.includes("setActiveTab('settings')"), 'first-run setup must still redirect no-model machines to Settings');

const sourceContracts = [
  {
    relPath: 'src/App.tsx',
    patterns: [
      /invoke<string>\('capture_app_window'\)/,
      /copyFile\(path, savePath\)/,
    ],
    reason: 'screenshot capture copies an app-data file to a user-selected save path',
  },
  {
    relPath: 'src/components/SchematicCanvas.tsx',
    patterns: [
      /await writeTextFile\(savePath, full\)/,
      /await writeTextFile\(savePath, csv\)/,
      /await writeTextFile\(savePath, xml\)/,
      /await writeFile\(savePath, new Uint8Array\(ab\)\)/,
    ],
    reason: 'schematic exports write only to save-dialog paths',
  },
  {
    relPath: 'src/components/VideoEditorWorkspace.tsx',
    patterns: [
      /await open\(\{[\s\S]*Plugin Manifest/,
      /await readTextFile\(path\)/,
      /invoke<string>\('apply_video_edits'/,
      /invoke<string>\('export_highlight_clip'/,
    ],
    reason: 'video imports and exports are selected through dialogs or Rust commands',
  },
  {
    relPath: 'src/components/SiteSurveyPanel.tsx',
    patterns: [
      /import_site_photos/,
      /import_network_scan/,
      /setFloorplanUrl\(convertFileSrc\(path\)\)/,
    ],
    reason: 'site-survey imports are dialog-selected and previews use reviewed asset scopes',
  },
  {
    relPath: 'src/components/IdeEditor.tsx',
    patterns: [
      /monaco-editor\/esm\/vs\/language\/typescript\/ts\.worker\?worker/,
      /monaco-editor\/esm\/vs\/language\/json\/json\.worker\?worker/,
      /monaco-editor\/esm\/vs\/language\/css\/css\.worker\?worker/,
      /monaco-editor\/esm\/vs\/language\/html\/html\.worker\?worker/,
    ],
    reason: 'Monaco uses bundled full-feature workers, which require worker-src self/blob',
  },
  {
    relPath: 'src/components/BeeStrip.tsx',
    patterns: [
      /http:\/\/127\.0\.0\.1:\$\{port\}\/speak/,
      /http:\/\/127\.0\.0\.1:\$\{port\}\/diagnostics/,
    ],
    reason: 'dynamic Bee sidecar ports are why connect-src retains numeric loopback wildcard',
  },
];

for (const contract of sourceContracts) {
  const source = fs.readFileSync(path.join(root, contract.relPath), 'utf8');
  for (const pattern of contract.patterns) {
    assert.ok(pattern.test(source), `${contract.relPath} changed reviewed workflow: ${contract.reason}`);
  }
}

console.log('renderer boundary contract OK');
