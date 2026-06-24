#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const STRICT = process.argv.includes('--strict');
const SUMMARY = process.argv.includes('--summary');
const MAX = Number(process.argv.find(arg => arg.startsWith('--max='))?.split('=')[1] ?? 250);

const FILE_ALLOWLIST = new Set([
  'src/components/ColosseumWorkspace.tsx',
]);

const VALUE_ALLOW_RE = /^(?:[A-Z0-9_.:/\\-]+|[+\-xX]|\d+|[()[\]{}.,:%$#]+)$/;
const BRAND_RE = /\b(?:More AI|Trier OS|DugBee|COE|OpenAI|OpenRouter|Ollama|Gemini|DeepSeek|GitHub|MCP|API|AI|IDE)\b/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'target') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function cleanText(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function shouldIgnore(value) {
  const text = cleanText(value);
  if (!text || text.length < 3) return true;
  if (VALUE_ALLOW_RE.test(text)) return true;
  if (BRAND_RE.test(text) && text.split(/\s+/).length <= 4) return true;
  if (/^[{}()[\]<>/\\|.,:;!?'"`~@#$%^&*_+=\-\s]+$/.test(text)) return true;
  return false;
}

const findings = [];

for (const file of walk(SRC)) {
  const relative = rel(file);
  if (FILE_ALLOWLIST.has(relative)) continue;
  const source = fs.readFileSync(file, 'utf8');
  const lines = source.split(/\r?\n/);

  lines.forEach((line, index) => {
    const lineNo = index + 1;
    if (line.includes('t(') || line.includes('data-testid') || line.includes('import ')) return;

    const attrMatches = [...line.matchAll(/\b(title|aria-label|placeholder)=["']([^"']*[A-Za-z][^"']*)["']/g)];
    for (const match of attrMatches) {
      if (!shouldIgnore(match[2])) findings.push({ file: relative, line: lineNo, kind: match[1], text: cleanText(match[2]) });
    }

    const textMatches = [...line.matchAll(/>([^<{]*[A-Za-z][^<{]*)</g)];
    for (const match of textMatches) {
      if (!shouldIgnore(match[1])) findings.push({ file: relative, line: lineNo, kind: 'text', text: cleanText(match[1]) });
    }
  });
}

console.log(`Potential unwrapped JSX literals: ${findings.length}`);

if (SUMMARY) {
  const byKind = new Map();
  const byFile = new Map();
  for (const finding of findings) {
    byKind.set(finding.kind, (byKind.get(finding.kind) ?? 0) + 1);
    byFile.set(finding.file, (byFile.get(finding.file) ?? 0) + 1);
  }

  console.log('By kind:');
  for (const [kind, count] of [...byKind.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${kind}: ${count}`);
  }

  console.log('Top files:');
  for (const [file, count] of [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)) {
    console.log(`  ${file}: ${count}`);
  }
}

for (const finding of findings.slice(0, MAX)) {
  console.log(`${finding.file}:${finding.line} [${finding.kind}] ${finding.text}`);
}
if (findings.length > MAX) {
  console.log(`... ${findings.length - MAX} more finding(s). Re-run with --max=${findings.length} to show all.`);
}

if (STRICT && findings.length > 0) {
  console.error('JSX i18n literal audit found potential unwrapped strings.');
  process.exit(1);
}
