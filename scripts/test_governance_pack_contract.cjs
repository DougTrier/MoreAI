const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts));
const readText = (...parts) => read(...parts).toString('utf8');

const manifest = JSON.parse(readText('governance', 'HASHES.json'));
const packVersion = readText('governance', 'PACK_VERSION').trim();

assert.equal(manifest.pack_version, packVersion, 'PACK_VERSION must match HASHES.json pack_version');

const packFiles = {
  'MoreAI Governance.md': ['governance', 'MoreAI Governance.md'],
  'SECURITY.md': ['governance', 'SECURITY.md'],
  'STANDARDS.md': ['governance', 'STANDARDS.md'],
  'DETERMINISM.md': ['governance', 'DETERMINISM.md'],
  'GATES.md': ['governance', 'GATES.md'],
  'LICENSING.md': ['governance', 'LICENSING.md'],
  'PRIVACY.md': ['governance', 'PRIVACY.md'],
  'INCIDENT.md': ['governance', 'INCIDENT.md'],
  'CALIBRATION.md': ['governance', 'CALIBRATION.md'],
  'calibration/pack_v1.json': ['src-tauri', 'calibration', 'pack_v1.json'],
};

for (const [manifestName, filePath] of Object.entries(packFiles)) {
  const actual = 'sha256:' + crypto.createHash('sha256').update(read(...filePath)).digest('hex');
  assert.equal(
    actual,
    manifest.files[manifestName],
    `${manifestName} hash drifted from governance/HASHES.json`,
  );
}

const governancePack = readText('src-tauri', 'src', 'commands', 'governance_pack.rs');
assert.match(governancePack, /Canonical pack files must move together with HASHES\.json/);
assert.doesNotMatch(governancePack, /const ALWAYS_OVERWRITE/);

const governancePanel = readText('src', 'components', 'Governance', 'GovernancePanel.tsx');
assert.doesNotMatch(governancePanel, /all 8 pack files/);
assert.match(governancePanel, /all pack files verified/);

console.log('Governance pack contract passed');
