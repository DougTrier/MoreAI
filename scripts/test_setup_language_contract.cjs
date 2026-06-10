const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const setupLanguage = read('src', 'lib', 'setupLanguage.ts');
const pictureEditor = read('src', 'components', 'PictureEditorWorkspace.tsx');
const uiMap = read('src', 'lib', 'uiMap.ts');
const compilationExpectations = read('docs', 'COMPILATION_EXPECTATIONS.md');
const engineeringSpec = read('docs', 'ENGINEERING_SPEC.md');
const buildMetrics = read('docs', 'BUILD_METRICS.md');
const packageJson = JSON.parse(read('package.json'));

assert.match(setupLanguage, /export function buildPlainSetupAction/);
assert.match(setupLanguage, /export function explainModelRuntimeChoice/);
assert.match(setupLanguage, /export function setupGuidanceForFeature/);
assert.match(setupLanguage, /detailVisibleByDefault: false/);
assert.match(setupLanguage, /diagnostics: text/);
assert.match(setupLanguage, /Traceback/i);
assert.match(setupLanguage, /site-packages/i);
assert.match(setupLanguage, /localhost/i);
assert.match(setupLanguage, /port\\s\+\\d\+/);
assert.match(setupLanguage, /Use .* so More AI can start or repair it/);
assert.match(setupLanguage, /choose a hosted model if one is available/);

assert.match(pictureEditor, /buildPlainSetupAction/);
assert.match(pictureEditor, /explainModelRuntimeChoice/);
assert.doesNotMatch(pictureEditor, /Traceback \(most recent call last\).*setStatusMsg/s);

assert.match(uiMap, /Use human-facing names in replies/);
assert.match(compilationExpectations, /ordinary users should get guided buttons and plain-language status/i);
assert.match(engineeringSpec, /User-Facing Setup Language/);
assert.match(engineeringSpec, /advanced details.*Diagnostics or Details/i);
assert.match(buildMetrics, /plain-language setup action/i);
assert.match(buildMetrics, /no raw stack trace/i);

assert.equal(packageJson.scripts['test:setup-language'], 'node scripts/test_setup_language_contract.cjs');

console.log('Setup language contract passed');
