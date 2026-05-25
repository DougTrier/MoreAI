// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// docExport.ts — Save AI responses as TXT, MD, PDF, or DOCX

import { save as dialogSave } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import {
  Document, Paragraph, TextRun, HeadingLevel, Packer,
  AlignmentType,
} from 'docx';

// ── Helpers ───────────────────────────────────────────────────────────────────

function sanitizeFilename(s: string): string {
  return s.replace(/[^a-z0-9_\-]/gi, '_').toLowerCase().substring(0, 40);
}

function defaultPath(modelName: string, ext: string): string {
  const date = new Date().toISOString().substring(0, 10);
  return `${sanitizeFilename(modelName)}-${date}.${ext}`;
}

// ── TXT ───────────────────────────────────────────────────────────────────────

export async function saveAsTxt(content: string, modelName: string): Promise<void> {
  const path = await dialogSave({
    title: 'Save as Text',
    defaultPath: defaultPath(modelName, 'txt'),
    filters: [{ name: 'Text File', extensions: ['txt'] }],
  });
  if (!path) return;
  await invoke('save_text_file', { path, content });
}

// ── Markdown ──────────────────────────────────────────────────────────────────

export async function saveAsMd(content: string, modelName: string): Promise<void> {
  const path = await dialogSave({
    title: 'Save as Markdown',
    defaultPath: defaultPath(modelName, 'md'),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  if (!path) return;
  await invoke('save_text_file', { path, content });
}

// ── PDF (iframe print) ────────────────────────────────────────────────────────

export function saveAsPdf(content: string, modelName: string): void {
  const esc = (s: string) => s
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // Convert markdown to simple HTML
  const bodyHtml = mdToHtml(content);

  const css = `
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    @page { size: letter portrait; margin: 20mm 22mm 24mm; }
    body { font-family: system-ui, -apple-system, sans-serif; color: #1a1a1a; background: #fff; font-size: 11pt; line-height: 1.65; }
    h1 { font-size: 20pt; font-weight: 800; color: #111; margin: 0 0 6px; }
    h2 { font-size: 15pt; font-weight: 700; color: #111; margin: 20px 0 6px; }
    h3 { font-size: 13pt; font-weight: 700; color: #111; margin: 16px 0 5px; }
    p  { margin: 0 0 10px; color: #222; }
    ul, ol { padding-left: 22px; margin-bottom: 12px; }
    li { margin-bottom: 4px; color: #333; }
    code { background: #f2f2f2; border: 1px solid #ccc; border-radius: 3px; padding: 1px 4px; font-size: 10pt; font-family: monospace; color: #333; }
    pre { background: #f6f6f6; border: 1px solid #ddd; border-radius: 4px; padding: 10px 12px; font-size: 10pt; font-family: monospace; color: #333; white-space: pre-wrap; word-break: break-word; margin: 0 0 12px; }
    pre code { background: none; border: none; padding: 0; }
    strong { font-weight: 700; color: #111; }
    em { font-style: italic; }
    hr { border: none; border-top: 1px solid #ddd; margin: 16px 0; }
    .meta { font-size: 9pt; color: #888; margin-bottom: 24px; }
  `;

  const date = new Date().toLocaleString();
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>${esc(modelName)}</title>
<style>${css}</style>
</head><body>
<h1>${esc(modelName)}</h1>
<p class="meta">Generated ${esc(date)}</p>
${bodyHtml}
</body></html>`;

  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;border:none;opacity:0;';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open(); doc.write(html); doc.close();

  // AUDIT-LOW-001: Use afterprint event for reliable iframe cleanup instead of a
  // nested setTimeout. The afterprint event fires once the print dialog closes
  // (whether the user prints or cancels), so the iframe is removed exactly when
  // printing is done. A 30-second fallback timeout handles the edge case where
  // afterprint never fires (e.g. some mobile browsers or iframe sandboxing).
  setTimeout(() => {
    const win = iframe.contentWindow!;
    let removed = false;
    const cleanup = () => {
      if (removed) return;
      removed = true;
      iframe.remove();
    };
    const fallback = setTimeout(cleanup, 30_000);
    win.addEventListener('afterprint', () => { clearTimeout(fallback); cleanup(); }, { once: true });
    win.focus();
    win.print();
  }, 150);
}

// ── DOCX ──────────────────────────────────────────────────────────────────────

export async function saveAsDocx(content: string, modelName: string): Promise<void> {
  const path = await dialogSave({
    title: 'Save as Word Document',
    defaultPath: defaultPath(modelName, 'docx'),
    filters: [{ name: 'Word Document', extensions: ['docx'] }],
  });
  if (!path) return;

  const doc = buildDocx(content, modelName);
  const buffer = await Packer.toBuffer(doc);

  // Convert ArrayBuffer to base64 for Tauri IPC
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const dataBase64 = btoa(binary);

  await invoke('save_binary_file', { path, dataBase64 });
}

// ── Markdown → HTML (for PDF) ─────────────────────────────────────────────────

function mdToHtml(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let inList = false;
  let listTag = '';

  const esc = (s: string) => s
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const closeList = () => {
    if (inList) { out.push(`</${listTag}>`); inList = false; listTag = ''; }
  };

  const inlineFormat = (s: string): string =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`(.+?)`/g, '<code>$1</code>');

  for (const raw of lines) {
    if (raw.trimStart().startsWith('```')) {
      if (inCode) {
        out.push(`<pre><code>${esc(codeLines.join('\n'))}</code></pre>`);
        codeLines = []; inCode = false;
      } else {
        closeList(); inCode = true;
      }
      continue;
    }
    if (inCode) { codeLines.push(raw); continue; }

    if (raw.startsWith('# '))  { closeList(); out.push(`<h1>${inlineFormat(raw.slice(2))}</h1>`); continue; }
    if (raw.startsWith('## ')) { closeList(); out.push(`<h2>${inlineFormat(raw.slice(3))}</h2>`); continue; }
    if (raw.startsWith('### ')){ closeList(); out.push(`<h3>${inlineFormat(raw.slice(4))}</h3>`); continue; }
    if (raw.startsWith('---') && raw.trim().match(/^-{3,}$/)) { closeList(); out.push('<hr>'); continue; }

    const ulMatch = raw.match(/^(\s*)[*\-+]\s+(.+)/);
    const olMatch = raw.match(/^(\s*)\d+\.\s+(.+)/);

    if (ulMatch) {
      if (!inList || listTag !== 'ul') { closeList(); out.push('<ul>'); inList = true; listTag = 'ul'; }
      out.push(`<li>${inlineFormat(ulMatch[2])}</li>`);
      continue;
    }
    if (olMatch) {
      if (!inList || listTag !== 'ol') { closeList(); out.push('<ol>'); inList = true; listTag = 'ol'; }
      out.push(`<li>${inlineFormat(olMatch[2])}</li>`);
      continue;
    }

    closeList();
    if (raw.trim() === '') { out.push('<p>&nbsp;</p>'); }
    else { out.push(`<p>${inlineFormat(raw)}</p>`); }
  }
  closeList();
  return out.join('\n');
}

// ── Markdown → DOCX ──────────────────────────────────────────────────────────

function parseInlineRuns(text: string): TextRun[] {
  const runs: TextRun[] = [];
  const pattern = /\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`|([^*`]+)/g;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(text)) !== null) {
    if (m[1] !== undefined) runs.push(new TextRun({ text: m[1], bold: true }));
    else if (m[2] !== undefined) runs.push(new TextRun({ text: m[2], italics: true }));
    else if (m[3] !== undefined) runs.push(new TextRun({ text: m[3], font: { name: 'Courier New' }, size: 20 }));
    else if (m[4] !== undefined) runs.push(new TextRun({ text: m[4] }));
  }
  return runs.length > 0 ? runs : [new TextRun({ text })];
}

function buildDocx(text: string, title: string): Document {
  const paragraphs: Paragraph[] = [];

  // Title paragraph
  paragraphs.push(new Paragraph({
    children: [new TextRun({ text: title, bold: true, size: 48, color: '111111' })],
    spacing: { after: 240 },
  }));

  // Date
  paragraphs.push(new Paragraph({
    children: [new TextRun({ text: `Generated ${new Date().toLocaleString()}`, size: 18, color: '888888' })],
    spacing: { after: 360 },
  }));

  const lines = text.split('\n');
  let inCode = false;
  let codeLines: string[] = [];

  const flushCode = () => {
    if (codeLines.length === 0) return;
    for (const line of codeLines) {
      paragraphs.push(new Paragraph({
        children: [new TextRun({ text: line, font: { name: 'Courier New' }, size: 18, color: '333333' })],
        spacing: { before: 0, after: 0 },
        shading: { fill: 'F6F6F6' } as any,
      }));
    }
    paragraphs.push(new Paragraph({ text: '', spacing: { after: 160 } }));
    codeLines = [];
  };

  for (const raw of lines) {
    if (raw.trimStart().startsWith('```')) {
      if (inCode) { flushCode(); inCode = false; }
      else inCode = true;
      continue;
    }
    if (inCode) { codeLines.push(raw); continue; }

    if (raw.startsWith('# ')) {
      paragraphs.push(new Paragraph({ text: raw.slice(2), heading: HeadingLevel.HEADING_1 }));
    } else if (raw.startsWith('## ')) {
      paragraphs.push(new Paragraph({ text: raw.slice(3), heading: HeadingLevel.HEADING_2 }));
    } else if (raw.startsWith('### ')) {
      paragraphs.push(new Paragraph({ text: raw.slice(4), heading: HeadingLevel.HEADING_3 }));
    } else if (raw.startsWith('#### ')) {
      paragraphs.push(new Paragraph({ text: raw.slice(5), heading: HeadingLevel.HEADING_4 }));
    } else if (raw.match(/^[*\-+]\s+/)) {
      paragraphs.push(new Paragraph({
        children: parseInlineRuns(raw.replace(/^[*\-+]\s+/, '')),
        bullet: { level: 0 },
      }));
    } else if (raw.match(/^\d+\.\s+/)) {
      paragraphs.push(new Paragraph({
        children: parseInlineRuns(raw.replace(/^\d+\.\s+/, '')),
        numbering: { reference: 'default-numbering', level: 0 },
      }));
    } else if (raw.trim() === '') {
      paragraphs.push(new Paragraph({ text: '', spacing: { after: 120 } }));
    } else {
      paragraphs.push(new Paragraph({
        children: parseInlineRuns(raw),
        spacing: { after: 120 },
      }));
    }
  }
  flushCode();

  return new Document({
    numbering: {
      config: [{
        reference: 'default-numbering',
        levels: [{ level: 0, format: 'decimal', text: '%1.', alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 720, hanging: 260 } } } }],
      }],
    },
    sections: [{ children: paragraphs }],
  });
}

