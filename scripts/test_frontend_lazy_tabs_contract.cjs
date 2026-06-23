#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');

const lazyWorkspaces = [
  'ChatWorkspace',
  'IdeWorkspace',
  'ColosseumWorkspace',
  'SettingsWorkspace',
  'MusicWorkspace',
  'VoiceWorkspace',
  'DocCreatorWorkspace',
  'PictureEditorWorkspace',
  'ManualWorkspace',
  'BrainPanel',
  'WorkLedgerPanel',
];

for (const component of lazyWorkspaces) {
  assert.match(
    appSource,
    new RegExp(`const ${component} = lazy\\(`),
    `${component} must stay behind React.lazy() instead of a root static import`,
  );
}

const forbiddenStaticImports = [
  "import ChatWorkspace from './components/ChatWorkspace'",
  "import IdeWorkspace from './components/IdeWorkspace'",
  "import ColosseumWorkspace from './components/ColosseumWorkspace'",
  "import SettingsWorkspace from './components/SettingsWorkspace'",
  "import WorkLedgerPanel from './components/WorkLedgerPanel'",
];

for (const marker of forbiddenStaticImports) {
  assert.ok(!appSource.includes(marker), `root App must not statically import ${marker}`);
}

assert.ok(
  appSource.includes("const isTabMounted = (tab: TabId) => activeTab === tab || mountedTabs.has(tab);"),
  'App must gate hidden lazy workspaces with isTabMounted()',
);
assert.ok(
  appSource.includes("localStorage.removeItem('app_mounted_tabs')"),
  'App must clear legacy persisted mounted tabs so old sessions do not preload every workspace',
);
assert.match(
  appSource,
  /<Suspense fallback=\{<div className="workspace-loading">\{t\('app\.loadingWorkspace', 'Loading workspace\.\.\.'\)\}<\/div>\}>/,
  'App body must keep a translated Suspense fallback for lazy workspace navigation',
);

console.log('frontend lazy tab contract OK');
