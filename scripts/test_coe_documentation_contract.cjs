const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const manualPath = path.join(root, 'src', 'i18n', 'manual_body_en.json');
const manualWorkspacePath = path.join(root, 'src', 'components', 'ManualWorkspace.tsx');
const rootRoadmapPath = path.join(root, 'COE Roadmap Tasklist.MD');
const archivedRoadmapPath = path.join(root, '_archive', 'COE Roadmap Tasklist.MD');
const roadmapPath = fs.existsSync(rootRoadmapPath) ? rootRoadmapPath : archivedRoadmapPath;
const packageJsonPath = path.join(root, 'package.json');

const manual = JSON.parse(fs.readFileSync(manualPath, 'utf8'));
const manualWorkspaceSource = fs.readFileSync(manualWorkspacePath, 'utf8');
const roadmapSource = fs.readFileSync(roadmapPath, 'utf8');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

assert.ok(manual.coe, 'English manual must include a dedicated COE chapter');
assert.ok(manualWorkspaceSource.includes("id: 'coe'"), 'Manual navigation must include the COE chapter');
assert.ok(
  manualWorkspaceSource.includes("{ ...(await loadManualBody('en')), ...body }"),
  'Manual must fall back to English for untranslated COE sections',
);

const coe = manual.coe;
const requiredPhrases = [
  'Cognitive Operating Environment',
  'COE vs DugBee',
  'DugBee</strong> is the voice',
  'COE</strong> is the persistent operating environment',
  'selected model</strong> is the brain',
  'How to use COE without a microphone',
  'How to choose who COE is',
  'How COE works in the IDE',
  'How COE works in WebView and pop-outs',
  'How COE permissions protect you',
  'Location, weather, news, and freshness labels',
  'Speech summaries vs work output',
  'Voice barge-in and stopping',
  'Stop / Change Direction',
  '<kbd>Escape</kbd>',
  '<kbd>Ctrl+.</kbd>',
  'COE command bar',
  'Model selector',
  'Live-context tools',
  'Interrupt controls',
];

for (const phrase of requiredPhrases) {
  assert.ok(coe.includes(phrase), `COE manual chapter must include: ${phrase}`);
}

const humanFacingTerms = [
  'Ask',
  'Guide',
  'Draft',
  'Do',
  'Play',
  'Talk To',
  'COE Brain',
  'DugBee Voice',
  'Speak replies',
];
for (const phrase of humanFacingTerms) {
  assert.ok(coe.includes(phrase), `COE docs must use human-facing term: ${phrase}`);
}

assert.ok(roadmapSource.includes('## Phase 14F: Documentation And User Education'), 'Roadmap must include Phase 14F');
assert.equal(packageJson.scripts['test:coe-docs'], 'node scripts/test_coe_documentation_contract.cjs');

console.log('COE documentation contract OK (manual chapter, DugBee/COE education, controls, permissions, live context, interrupts)');
