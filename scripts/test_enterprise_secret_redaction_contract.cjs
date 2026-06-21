#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

const defaultRoots = [
  'src',
  'src-tauri/src',
  'scripts',
  'docs',
  'logs',
  'test-results',
].map(p => path.join(root, p));

const extraRoots = (process.env.MOREAI_SECRET_SCAN_ROOTS || '')
  .split(path.delimiter)
  .map(p => p.trim())
  .filter(Boolean)
  .map(p => path.resolve(root, p));

const scanRoots = [...defaultRoots, ...extraRoots].filter(p => fs.existsSync(p));

const ignoredDirs = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  'src-tauri/target',
  'vendor',
]);

const allowedExtensions = new Set([
  '.cjs', '.css', '.html', '.js', '.json', '.md', '.py', '.rs', '.toml', '.ts', '.tsx', '.txt', '.yaml', '.yml',
]);

const patterns = [
  ['AWS access key', /AKIA[0-9A-Z]{16}/g],
  ['OpenAI-style API key', /sk-[A-Za-z0-9_-]{20,}/g],
  ['Anthropic API key', /sk-ant-[A-Za-z0-9_-]{20,}/g],
  ['OpenRouter API key', /sk-or-[A-Za-z0-9_-]{20,}/g],
  ['Google API key', /AIza[0-9A-Za-z_-]{20,}/g],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9_]{20,}/g],
  ['Private key block', /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/g],
  ['Generic secret assignment', /(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"][A-Za-z0-9_./+=-]{24,}['"]/gi],
];

const findings = [];

function shouldIgnore(filePath) {
  const rel = path.relative(root, filePath).replaceAll(path.sep, '/');
  if (rel.includes('/fixtures/') || rel.includes('/__fixtures__/')) return true;
  if (rel.endsWith('test_enterprise_secret_redaction_contract.cjs')) return true;
  return false;
}

function isAllowedSecretFixture(rel, lineText) {
  const lowerRel = rel.toLowerCase();
  const lowerLine = lineText.toLowerCase();
  if (lowerRel.includes('_tests.') || lowerRel.includes('/tests/')) return true;
  if (lowerRel.endsWith('phase0_redaction_tests.rs')) return true;
  if (lowerRel.endsWith('phase2_windows_dpapi.rs') && lowerLine.includes('sk-test-')) return true;
  if (lowerRel.endsWith('key_store.rs') && lowerLine.includes('sk-test-')) return true;
  if (lowerRel.endsWith('test_coe_guided_onboarding_contract.cjs') && lowerLine.includes('redact')) return true;
  if (lowerRel.endsWith('test_coe_guided_onboarding_contract.cjs') && lowerLine.includes('credentialrequest')) return true;
  if (lowerRel.endsWith('test_coe_guided_onboarding_contract.cjs') && lowerLine.includes('const keylike')) return true;
  if (lowerRel.endsWith('test_coe_session_memory_contract.cjs') && lowerLine.includes('redact')) return true;
  if (lowerRel.endsWith('test_coe_session_memory_contract.cjs') && lowerLine.includes('api_key=sk-proj-')) return true;
  if (lowerRel.endsWith('test_coe_startup_welcome_contract.cjs') && lowerLine.includes('redact')) return true;
  if (lowerLine.includes('sample_') && lowerLine.includes('key')) return true;
  return false;
}

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const rel = path.relative(root, fullPath).replaceAll(path.sep, '/');
    if (entry.isDirectory()) {
      if ([...ignoredDirs].some(ignored => rel === ignored || rel.startsWith(`${ignored}/`))) continue;
      walk(fullPath);
      continue;
    }
    if (!entry.isFile() || shouldIgnore(fullPath)) continue;
    if (!allowedExtensions.has(path.extname(entry.name).toLowerCase())) continue;
    const stat = fs.statSync(fullPath);
    if (stat.size > 2 * 1024 * 1024) continue;
    const text = fs.readFileSync(fullPath, 'utf8');
    const lines = text.split(/\r?\n/);
    for (const [label, regex] of patterns) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(text)) !== null) {
        const line = text.slice(0, match.index).split(/\r?\n/).length;
        const sample = lines[line - 1]?.trim().slice(0, 160) || '';
        if (isAllowedSecretFixture(rel, sample)) continue;
        findings.push({ file: rel, line, label, sample });
      }
    }
  }
}

for (const scanRoot of scanRoots) {
  walk(scanRoot);
}

if (findings.length > 0) {
  console.error(`Enterprise secret redaction contract failed with ${findings.length} finding(s).`);
  for (const finding of findings.slice(0, 50)) {
    console.error(`${finding.file}:${finding.line} ${finding.label}: ${finding.sample}`);
  }
  if (findings.length > 50) {
    console.error(`...${findings.length - 50} more finding(s) omitted.`);
  }
  process.exit(1);
}

console.log(`Enterprise secret redaction contract passed across ${scanRoots.length} root(s).`);
