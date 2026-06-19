// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
/**
 * BrowserWorkspace.tsx — Web Agent Browser Workspace
 * ====================================================
 * Controlled browser execution for local and API AI models.
 * Phase 1: read-only operations (navigate, observe, extract, screenshot).
 * All browser execution is in Rust/Python. React renders events only.
 *
 * -- TAURI EVENTS CONSUMED --
 *   browser:step:{browserSessionId}  — new action completed (step payload)
 *   browser:started:{sessionId}      — new browser task started
 *   browser:done:{browserSessionId}  — task completed
 *   browser:error:{browserSessionId} — task error
 */

import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '../lib/tauriEvents';
import { save } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import { useTranslation } from '../i18n';
import './BrowserWorkspace.css';
import BrowserProofPanel, { BrowserProofReport, BrowserActionLog } from './BrowserProofPanel';
import BrowserApprovalModal from './BrowserApprovalModal';
import type { ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';

const LOCAL_OLLAMA = ['ollama', 'lm_studio', 'vllm'];
const LOCAL_BITNET = ['bitnet', 'llama_cpp', 'embedded'];
// API providers always support tool calling
const API_PROVIDERS = ['anthropic', 'openai', 'openrouter', 'groq', 'mistral', 'gemini', 'cohere'];

// Model name patterns known to support tool/function calling.
// gemma2 excluded: Ollama's gemma2 does not reliably emit tool_calls in practice.
const TOOL_CAPABLE_PATTERNS = [
  'llama3', 'llama-3',           // llama3.1, llama3.2, llama-3.1 etc.
  'qwen2', 'qwen-2',             // qwen2.5, qwen2 etc.
  'mistral', 'mixtral',
  'phi3', 'phi-3',
  'command-r',
  'groq-tool',
  'functionary',
  'nous-hermes',
  'openhermes',
  'firefunction',
];

function supportsToolCalling(m: ModelRecord): boolean {
  if (API_PROVIDERS.some(p => m.provider_type.toLowerCase().includes(p))) return true;
  const name = (m.display_name || '').toLowerCase();
  return TOOL_CAPABLE_PATTERNS.some(p => name.includes(p));
}

function modelSortKey(provider_type: string): number {
  if (LOCAL_OLLAMA.includes(provider_type)) return 0;
  if (LOCAL_BITNET.includes(provider_type)) return 1;
  return 2;
}

function modelLabel(m: ModelRecord): string {
  if (LOCAL_OLLAMA.includes(m.provider_type)) return `[Ollama] ${m.display_name}`;
  if (LOCAL_BITNET.includes(m.provider_type)) return `[BitNet] ${m.display_name}`;
  return `[${m.provider_type.toUpperCase()}] ${m.display_name}`;
}

interface InteractiveElement {
  index: number;
  tag: string;
  text: string;
}

interface SessionRow {
  id: string;
  session_id: string;
  model_id: string;
  task_prompt: string;
  status: string;
  total_steps: number;
  created_at: string;
  completed_at: string | null;
}

interface BrowserProfile {
  id: string;
  name: string;
  start_url: string | null;
  created_at: string;
}

function loadBlockedModels(): string[] {
  try { return JSON.parse(localStorage.getItem('browser_tool_unsupported_models') || '[]'); }
  catch { return []; }
}

function blockModel(modelId: string) {
  const list = loadBlockedModels();
  if (!list.includes(modelId)) {
    list.push(modelId);
    localStorage.setItem('browser_tool_unsupported_models', JSON.stringify(list));
  }
}

interface TaskPreset {
  id: string;
  label: string;
  template: string;
  reportTitle: string;
  resultsLabel: string;
  summaryFirst: boolean;
}

const TASK_PRESETS: TaskPreset[] = [
  {
    id: 'shopping',
    label: 'Shopping',
    template: 'Search eBay for [product name]. Find current listings sorted by Best Match and return the top results with title, price, condition, and a direct link to each item.',
    reportTitle: 'Shopping Research Report',
    resultsLabel: 'Products Found',
    summaryFirst: false,
  },
  {
    id: 'price_compare',
    label: 'Price Compare',
    template: 'Compare prices for [product name] on Google Shopping. Find the same item across multiple sellers and return the best deals with prices, seller names, and direct links.',
    reportTitle: 'Price Comparison Report',
    resultsLabel: 'Price Comparison',
    summaryFirst: false,
  },
  {
    id: 'research',
    label: 'Research',
    template: 'Research [topic]. Cover: what it is, key facts, recent developments, and notable examples or statistics. Use authoritative sources.',
    reportTitle: 'Research Report',
    resultsLabel: 'Results',
    summaryFirst: true,
  },
  {
    id: 'news',
    label: 'News Lookup',
    template: 'Find the latest news about [topic]. Summarize the 5 most recent and significant stories including publication date and source link for each.',
    reportTitle: 'News Summary Report',
    resultsLabel: 'Articles Found',
    summaryFirst: true,
  },
  {
    id: 'job_search',
    label: 'Job Search',
    template: 'Search for [job title] jobs in [location or "remote"]. List current openings with company name, salary range if shown, and a direct application link.',
    reportTitle: 'Job Search Report',
    resultsLabel: 'Positions Found',
    summaryFirst: false,
  },
  {
    id: 'custom',
    label: 'Custom',
    template: '',
    reportTitle: 'Web Research Report',
    resultsLabel: 'Results',
    summaryFirst: true,
  },
];

function mdToHtml(raw: string): string {
  const esc = (s: string) => String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const linkify = (s: string) => s.replace(/(https?:\/\/\S+)/g, url => {
    const clean = url.replace(/[.,;)>\]'"]+$/, '');
    return `<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>`;
  });
  const inlineFmt = (s: string) => linkify(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  const lines = raw.split('\n');
  const out: string[] = [];
  let listOpen = false;

  for (const line of lines) {
    const t = line.trim();
    if (/^-{3,}$/.test(t) || /^\*{3,}$/.test(t)) {
      if (listOpen) { out.push('</ul>'); listOpen = false; }
      out.push('<hr>');
    } else if (/^#{1,3} /.test(t)) {
      if (listOpen) { out.push('</ul>'); listOpen = false; }
      out.push(`<h4>${inlineFmt(esc(t.replace(/^#+\s*/, '')))}</h4>`);
    } else if (/^[-*•] /.test(t)) {
      if (!listOpen) { out.push('<ul>'); listOpen = true; }
      out.push(`<li>${inlineFmt(esc(t.replace(/^[-*•]\s*/, '')))}</li>`);
    } else if (t === '') {
      if (listOpen) { out.push('</ul>'); listOpen = false; }
      out.push('<br>');
    } else {
      if (listOpen) { out.push('</ul>'); listOpen = false; }
      out.push(`<p>${inlineFmt(esc(t))}</p>`);
    }
  }
  if (listOpen) out.push('</ul>');
  return out.join('');
}

function linkifyText(raw: string): string {
  const esc = (s: string) => String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const parts = raw.split(/(https?:\/\/\S+)/g);
  return parts.map((part, i) => {
    if (i % 2 === 1) {
      const url = part.replace(/[.,;)>\]'"]+$/, '');
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
    }
    return esc(part).replace(/\n/g, '<br>');
  }).join('');
}

function generateReportHtml(report: BrowserProofReport, taskPrompt: string, taskType: string = 'custom'): string {
  const preset = TASK_PRESETS.find(p => p.id === taskType) ?? TASK_PRESETS.find(p => p.id === 'custom')!;
  const date = new Date().toLocaleString();
  const task = taskPrompt || report.task_prompt;
  const esc = (s: string) => String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

  // Collect sources: unique URLs from steps that loaded real pages
  const sourceMap = new Map<string, string>();
  (report.steps as any[]).forEach((s: any) => {
    if (s.url && s.url !== 'about:blank' && (s.action_type === 'open_url' || s.action_type === 'extract_text')) {
      if (!sourceMap.has(s.url)) sourceMap.set(s.url, s.title || s.url);
    }
  });

  // Product listing cards from extract_listings steps
  const listingSteps = (report.steps as any[]).filter((s: any) => s.action_type === 'extract_listings' && s.result_text);
  const allItems: any[] = [];
  listingSteps.forEach((s: any) => {
    try { const parsed = JSON.parse(s.result_text); if (Array.isArray(parsed)) allItems.push(...parsed); } catch {}
  });
  const listingsHtml = allItems.map((item: any, i: number) => {
    const title = esc(item.title || 'Item');
    const price = item.price ? `<span class="item-price">${esc(item.price)}</span>` : '';
    const cond = item.condition ? `<span class="item-cond">${esc(item.condition)}</span>` : '';
    const ship = item.shipping ? `<span class="item-ship">${esc(item.shipping)}</span>` : '';
    const url: string = item.url || '';
    return `
    <div class="item-card">
      <div class="item-title-row">
        <span class="item-num">${i + 1}</span>
        <span class="item-title">${title}</span>
        ${price}
      </div>
      ${url ? `<div class="item-link"><a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a></div>` : ''}
      ${(cond || ship) ? `<div class="item-meta">${cond}${cond && ship ? ' &nbsp;·&nbsp; ' : ''}${ship}</div>` : ''}
    </div>
    ${i < allItems.length - 1 ? '<hr class="item-sep">' : ''}`;
  }).join('');

  // Findings: extract_text steps grouped by source (non-shopping pages)
  const findingSteps = (report.steps as any[]).filter((s: any) => s.action_type === 'extract_text' && s.result_text);
  const findingsHtml = findingSteps.map((s: any, i: number) => {
    const rawUrl: string = s.url || '';
    const pageTitle = s.title || rawUrl || `Source ${i + 1}`;
    const displayUrl = rawUrl ? (() => { try { const u = new URL(rawUrl); return u.hostname + (u.pathname !== '/' ? u.pathname : ''); } catch { return rawUrl; } })() : '';
    return `
    <div class="finding">
      <div class="finding-header">
        <span class="finding-num">${i + 1}</span>
        <div>
          <div class="finding-title">${esc(pageTitle)}</div>
          ${rawUrl ? `<div class="finding-url"><a href="${rawUrl}" target="_blank" rel="noopener noreferrer">${esc(displayUrl)}</a></div>` : ''}
        </div>
      </div>
      <div class="finding-body">${linkifyText(s.result_text)}</div>
    </div>`;
  }).join('');

  // Screenshots: only explicit screenshot actions with their labels
  const screenshotSteps = (report.steps as any[]).filter((s: any) => s.action_type === 'screenshot' && s.screenshot_path);
  const screenshotsHtml = screenshotSteps.map((s: any, i: number) => {
    let label = '';
    try { label = JSON.parse(s.params || '{}').label || `Screenshot ${i + 1}`; } catch { label = `Screenshot ${i + 1}`; }
    const src = `file:///${String(s.screenshot_path).replace(/\\/g, '/')}`;
    return `
    <figure>
      <img src="${src}" alt="${esc(label)}" />
      <figcaption>${esc(label)}</figcaption>
    </figure>`;
  }).join('');

  // Sources list — clean display URL, raw href
  const sourcesHtml = Array.from(sourceMap.entries()).map(([url, title]) => {
    let displayUrl = url;
    try { const u = new URL(url); displayUrl = u.hostname + (u.pathname !== '/' ? u.pathname : ''); } catch {}
    const label = (title && title !== url) ? `${esc(title)} — ${esc(displayUrl)}` : esc(displayUrl);
    return `<li><a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a></li>`;
  }).join('');

  const summary = report.finish_summary || '';

  const reportTitle = preset.reportTitle;
  const resultsLabel = preset.resultsLabel;
  const summaryFirst = preset.summaryFirst;

  const resultsSectionHtml = listingsHtml ? `
<section>
  <h3>${resultsLabel} (${allItems.length} item${allItems.length !== 1 ? 's' : ''})</h3>
  ${listingsHtml}
</section>` : '';

  const summarySectionHtml = `
<section>
  <h3>${taskType === 'news' ? 'Overview' : 'Summary'}</h3>
  ${summary
    ? `<div class="summary-box">${mdToHtml(summary)}</div>`
    : `<p class="no-content">No summary recorded.</p>`}
</section>`;

  const findingsSectionHtml = findingsHtml ? `
<section>
  <h3>${taskType === 'news' ? 'News Articles' : taskType === 'research' ? 'Findings' : 'Web Findings'}</h3>
  ${findingsHtml}
</section>` : '';

  const mainSections = summaryFirst
    ? [summarySectionHtml, resultsSectionHtml, findingsSectionHtml].filter(Boolean).join('\n')
    : [resultsSectionHtml, summarySectionHtml, findingsSectionHtml].filter(Boolean).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${reportTitle} — ${esc(task.substring(0, 80))}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0 }
  body { font-family: Georgia, 'Times New Roman', serif; color: #1a1a2e; background: #fff;
         max-width: 900px; margin: 0 auto; padding: 3rem 2.5rem; line-height: 1.7 }
  header { border-bottom: 3px solid #1a1a2e; padding-bottom: 1.5rem; margin-bottom: 2rem }
  header h1 { font-size: 1.05rem; font-weight: 700; text-transform: uppercase;
               letter-spacing: .12em; color: #6b7280; margin-bottom: .6rem }
  header h2 { font-size: 1.75rem; font-weight: 700; line-height: 1.3; color: #1a1a2e }
  .meta { display: flex; flex-wrap: wrap; gap: .4rem 1.5rem; font-size: .82rem;
          color: #6b7280; font-family: 'Segoe UI', sans-serif; margin-top: .75rem }
  section { margin-bottom: 2.5rem }
  section > h3 { font-size: 1rem; font-weight: 700; text-transform: uppercase;
                  letter-spacing: .1em; color: #374151; border-bottom: 1px solid #e5e7eb;
                  padding-bottom: .4rem; margin-bottom: 1.25rem;
                  font-family: 'Segoe UI', sans-serif }
  .summary-box { background: #f9fafb; border-left: 4px solid #3b82f6;
                  padding: 1.25rem 1.5rem; border-radius: 0 8px 8px 0;
                  font-size: 1rem; line-height: 1.75; white-space: pre-wrap;
                  word-break: break-word }
  .finding { border: 1px solid #e5e7eb; border-radius: 8px; margin-bottom: 1.5rem; overflow: hidden }
  .finding-header { display: flex; align-items: flex-start; gap: .75rem;
                    background: #f9fafb; padding: .85rem 1rem;
                    border-bottom: 1px solid #e5e7eb; font-family: 'Segoe UI', sans-serif }
  .finding-num { background: #1a1a2e; color: #fff; border-radius: 50%;
                  min-width: 1.6rem; height: 1.6rem; display: flex; align-items: center;
                  justify-content: center; font-size: .78rem; font-weight: 700; flex-shrink: 0 }
  .finding-title { font-weight: 600; font-size: .92rem; color: #111 }
  .finding-url { font-size: .78rem; margin-top: .2rem }
  .finding-url a { color: #2563eb; text-decoration: none }
  .finding-url a:hover { text-decoration: underline }
  .finding-body { padding: 1rem 1.25rem }
  .finding-body pre { font-family: 'Segoe UI', Consolas, monospace; font-size: .83rem;
                       white-space: pre-wrap; word-break: break-word; color: #374151;
                       line-height: 1.6 }
  figure { margin-bottom: 1.75rem; page-break-inside: avoid }
  figure img { width: 100%; border: 1px solid #e5e7eb; border-radius: 8px; display: block }
  figure figcaption { font-family: 'Segoe UI', sans-serif; font-size: .82rem;
                       font-weight: 600; color: #6b7280; margin-top: .5rem;
                       text-align: center; font-style: italic }
  .source-link { font-size: .8rem; color: #2563eb }
  ol.sources { padding-left: 1.25rem; font-family: 'Segoe UI', sans-serif; font-size: .875rem }
  ol.sources li { margin-bottom: .4rem }
  ol.sources a { color: #2563eb; text-decoration: none; word-break: break-all }
  ol.sources a:hover { text-decoration: underline }
  .item-card { padding: .9rem 0 }
  .item-title-row { display: flex; align-items: baseline; gap: .75rem; flex-wrap: wrap;
                    margin-bottom: .35rem }
  .item-num { background: #1a1a2e; color: #fff; border-radius: 50%; min-width: 1.5rem;
               height: 1.5rem; display: inline-flex; align-items: center; justify-content: center;
               font-size: .75rem; font-weight: 700; flex-shrink: 0;
               font-family: 'Segoe UI', sans-serif }
  .item-title { font-weight: 700; font-size: 1rem; color: #1a1a2e; flex: 1; line-height: 1.4 }
  .item-price { font-weight: 800; font-size: 1.05rem; color: #15803d; white-space: nowrap;
                font-family: 'Segoe UI', sans-serif }
  .item-link { font-size: .82rem; margin-bottom: .3rem; word-break: break-all;
               font-family: 'Segoe UI', sans-serif }
  .item-link a { color: #2563eb; text-decoration: none }
  .item-link a:hover { text-decoration: underline }
  .item-meta { font-size: .8rem; color: #6b7280; font-family: 'Segoe UI', sans-serif }
  hr.item-sep { border: none; border-top: 1px solid #e5e7eb; margin: 0 }
  .no-content { color: #9ca3af; font-style: italic; font-family: 'Segoe UI', sans-serif;
                 font-size: .9rem }
  footer { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid #e5e7eb;
            font-size: .78rem; color: #9ca3af; text-align: center;
            font-family: 'Segoe UI', sans-serif }
  @media print {
    body { max-width: 100%; padding: 1.5cm 2cm; font-size: 10pt }
    header h2 { font-size: 16pt }
    section > h3 { page-break-after: avoid }
    figure, .finding { page-break-inside: avoid }
    a { color: #000; text-decoration: none }
    footer { position: fixed; bottom: 0; width: 100% }
  }
</style>
</head>
<body>
<header>
  <h1>${esc(reportTitle)}</h1>
  <h2>${esc(task)}</h2>
  <div class="meta">
    <span>Generated: ${date}</span>
    <span>Sources visited: ${sourceMap.size}</span>
    ${report.final_url ? `<span>Final URL: <a href="${esc(report.final_url)}">${esc(report.final_url)}</a></span>` : ''}
  </div>
</header>

${mainSections}

${screenshotsHtml ? `
<section>
  <h3>Visual Evidence</h3>
  ${screenshotsHtml}
</section>` : ''}

${sourcesHtml ? `
<section>
  <h3>Sources</h3>
  <ol class="sources">${sourcesHtml}</ol>
</section>` : ''}

<footer>Generated by More AI by Trier OS &middot; Web Agent &middot; ${date}</footer>
</body>
</html>`;
}

const BrowserWorkspace: React.FC = () => {
  const { t } = useTranslation();

  const [taskPrompt, setTaskPrompt] = useState('');
  const [selectedTaskType, setSelectedTaskType] = useState('custom');
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [showInfo, setShowInfo] = useState(false);
  const [isScanningModels, setIsScanningModels] = useState(false);
  const [scanProgress, setScanProgress] = useState('');
  const [isInstallingPlaywright, setIsInstallingPlaywright] = useState(false);
  
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [selectedProfile, setSelectedProfile] = useState('');
  const [newProfileName, setNewProfileName] = useState('');
  
  const [isRunning, setIsRunning] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  
  const [actionLog, setActionLog] = useState<BrowserActionLog[]>([]);
  const [currentScreenshot, setCurrentScreenshot] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState('');
  const [currentTitle, setCurrentTitle] = useState('');
  const [elements, setElements] = useState<InteractiveElement[]>([]);
  const [extractedText, setExtractedText] = useState('');
  
  const [currentStatus, setCurrentStatus] = useState('');
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loadedReport, setLoadedReport] = useState<BrowserProofReport | null>(null);

  useEffect(() => {
    // Load enabled models — sorted: Ollama → BitNet → API
    invoke<ModelRecord[]>('list_models')
      .then((res: ModelRecord[]) => {
        const blocked = loadBlockedModels();
        const toolCapable = filterSelectableModels(res, { purpose: 'chat' })
          .filter((m: ModelRecord) => supportsToolCalling(m) && !blocked.includes(m.id))
          .sort((a, b) => modelSortKey(a.provider_type) - modelSortKey(b.provider_type) || a.display_name.localeCompare(b.display_name));
        setModels(toolCapable);
        if (toolCapable.length > 0) setSelectedModel(toolCapable[0].id);
      })
      .catch(console.error);
      
    // Load sessions
    loadSessions();
    loadProfiles();
  }, []);

  const loadProfiles = async () => {
    try {
      const res = await invoke<BrowserProfile[]>('get_browser_session_profiles');
      setProfiles(res);
    } catch (e) {
      console.error(e);
    }
  };

  const loadSessions = async () => {
    try {
      const res = await invoke<SessionRow[]>('get_browser_sessions');
      setSessions(res);
    } catch (e) {
      console.error(e);
    }
  };

  const currentModelRef = useRef<string>('');
  const listenersRef = useRef<UnlistenFn[]>([]);

  const cleanupListeners = () => {
    listenersRef.current.forEach(fn => fn());
    listenersRef.current = [];
  };

  const setupListeners = async (newSessionId: string) => {
    cleanupListeners();
    
    const unlistenStep = await listen<any>(`browser:step:${newSessionId}`, (e) => {
      const payload = e.payload;
      
      setActionLog(prev => [...prev, {
        step_number: payload.step ?? (prev.length + 1),
        action_type: payload.action || 'unknown',
        action_params: '{}',
        success: payload.success,
        error_message: payload.error,
        duration_ms: payload.duration_ms,
        result_text: payload.text
      }]);
      
      if (payload.screenshot_b64) {
        setCurrentScreenshot(`data:image/png;base64,${payload.screenshot_b64}`);
      }
      
      if (payload.url) setCurrentUrl(payload.url);
      if (payload.title) setCurrentTitle(payload.title);
      
      if (payload.action === 'observe_page' && payload.elements) {
        setElements(payload.elements);
      }
      
      if (payload.action === 'extract_text' && payload.text) {
        setExtractedText(payload.text);
      }
    });
    
    const unlistenStatus = await listen<any>(`browser:status:${newSessionId}`, (e) => {
      setCurrentStatus(e.payload.message || '');
    });

    const unlistenDone = await listen<any>(`browser:done:${newSessionId}`, (e) => {
      setIsRunning(false);
      setCurrentStatus(e.payload?.result ? 'Task complete' : 'Done');
      loadSessions();
    });

    const unlistenError = await listen<any>(`browser:error:${newSessionId}`, (e) => {
      const errMsg = e.payload?.error || 'Unknown error';
      setCurrentStatus(`Error: ${errMsg}`);
      setActionLog(prev => [...prev, {
        step_number: prev.length + 1,
        action_type: 'error',
        action_params: '{}',
        success: false,
        error_message: errMsg,
        duration_ms: null,
        result_text: errMsg
      }]);

      // Auto-blocklist models that fail the tool-calling check
      if (errMsg.includes("doesn't support tool use") && currentModelRef.current) {
        blockModel(currentModelRef.current);
        const blocked = loadBlockedModels();
        setModels(prev => prev.filter(m => !blocked.includes(m.id)));
      }

      setIsRunning(false);
      loadSessions();
    });

    listenersRef.current = [unlistenStep, unlistenStatus, unlistenDone, unlistenError];
  };

  const handleScanModels = async () => {
    setIsScanningModels(true);
    const blocked = loadBlockedModels();
    const toTest = [...models];
    for (let i = 0; i < toTest.length; i++) {
      const m = toTest[i];
      setScanProgress(`Testing ${i + 1}/${toTest.length}: ${m.display_name}...`);
      try {
        const ok = await invoke<boolean>('browser_scan_model', { modelId: m.id });
        if (!ok) {
          blockModel(m.id);
          blocked.push(m.id);
          setModels(prev => prev.filter(x => x.id !== m.id));
        }
      } catch {
        // unreachable model — block it
        blockModel(m.id);
        blocked.push(m.id);
        setModels(prev => prev.filter(x => x.id !== m.id));
      }
    }
    setScanProgress('');
    setIsScanningModels(false);
  };

  const handleInstallPlaywright = async () => {
    setIsInstallingPlaywright(true);
    setCurrentStatus('Checking browser engine assets...');
    try {
      await invoke('browser_install_playwright');
      setCurrentStatus('Browser engine is ready. More AI will use packaged Chromium when available, or installed Chrome/Edge as a fallback.');
    } catch (e: any) {
      setCurrentStatus(`Browser engine check failed: ${e}`);
    } finally {
      setIsInstallingPlaywright(false);
    }
  };

  const handlePresetSelect = (presetId: string) => {
    setSelectedTaskType(presetId);
    const preset = TASK_PRESETS.find(p => p.id === presetId);
    if (preset && preset.template) {
      setTaskPrompt(preset.template);
    } else if (presetId === 'custom') {
      setTaskPrompt('');
    }
  };

  const handleLaunch = async () => {
    if (!taskPrompt.trim() || !selectedModel) return;
    
    // Generate a unique session ID for the overall task (could be a standard UUID)
    const taskSessionId = crypto.randomUUID();
    setActionLog([]);
    setCurrentScreenshot(null);
    setCurrentUrl('');
    setCurrentTitle('');
    setElements([]);
    setExtractedText('');
    setLoadedReport(null);
    
    try {
      currentModelRef.current = selectedModel;
      setIsRunning(true);
      setCurrentStatus('Starting session...');

      const browserSessionId = await invoke<string>('browser_start_task', {
        sessionId: taskSessionId,
        taskPrompt,
        modelId: selectedModel
      });

      setSessionId(browserSessionId);

      if (selectedProfile) {
        await invoke('browser_load_session_profile', {
          profileId: selectedProfile,
          browserSessionId: browserSessionId
        });
      }

      await setupListeners(browserSessionId);

      // Start the actual agent loop
      setCurrentStatus('Connecting to browser server...');
      await invoke('browser_run_agent', {
        browserSessionId,
        taskPrompt,
        modelId: selectedModel
      });
      setCurrentStatus('Agent running — waiting for first action...');

    } catch (e: any) {
      setCurrentStatus(`Failed to start: ${e}`);
      setIsRunning(false);
    }
  };

  const handleStop = async () => {
    if (!sessionId) return;
    try {
      await invoke('browser_stop_agent', { browserSessionId: sessionId });
    } catch (_) {}
    try {
      await invoke('browser_close', { sessionId });
    } catch (_) {}
    setIsRunning(false);
    setCurrentStatus('Stopped');
    loadSessions();
  };

  const handleSaveProfile = async () => {
    if (!sessionId || !newProfileName.trim()) return;
    try {
      await invoke('browser_save_session_profile', {
        browserSessionId: sessionId,
        profileName: newProfileName
      });
      setNewProfileName('');
      loadProfiles();
    } catch (e) {
      console.error(e);
    }
  };

  const handleExportProof = async () => {
    if (!sessionId && !loadedReport) return;
    try {
      const report = loadedReport || await invoke<BrowserProofReport>('browser_get_proof_report', { browserSessionId: sessionId });
      const html = generateReportHtml(report, taskPrompt, selectedTaskType);
      const now = new Date();
      const dateStr = now.toISOString().split('T')[0];
      const timeStr = now.toTimeString().slice(0, 8).replace(/:/g, '-');
      const defaultName = `Web_Agent_Report_${dateStr}_${timeStr}.html`;
      const dlDir = await invoke<string>('get_download_dir').catch(() => '');
      const sep = dlDir.endsWith('\\') || dlDir.endsWith('/') ? '' : '\\';
      const filePath = await save({
        filters: [{ name: 'HTML Report (printable)', extensions: ['html'] }],
        defaultPath: dlDir ? `${dlDir}${sep}${defaultName}` : defaultName,
      });
      if (filePath) {
        await writeTextFile(filePath, html);
        setCurrentStatus(`Report saved to: ${filePath} — open in any browser to print.`);
      }
    } catch (e: any) {
      const msg = e?.message || String(e);
      setCurrentStatus(`Export failed: ${msg}`);
      console.error('Export error:', e);
    }
  };

  const handleLoadSession = async (bSessionId: string) => {
    try {
      const report = await invoke<BrowserProofReport>('browser_get_proof_report', { browserSessionId: bSessionId });
      setLoadedReport(report);
      setHistoryExpanded(false);
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="browser-workspace">
      {/* Left Panel: Task & Controls */}
      <div className="browser-panel-left">
        <div className="browser-section-title-row">
          <h2 className="browser-section-header">{t('browser.panel.task', 'Task')}</h2>
          <button className="browser-info-btn" onClick={() => setShowInfo(v => !v)} title="How does Web Agent work?">?</button>
        </div>

        {showInfo && (
          <div className="browser-info-panel">
            <strong>How Web Agent works</strong>
            <ol>
              <li>Type what you want the agent to find or research.</li>
              <li>Select a model that supports tool calling (see below).</li>
              <li>Click <em>Launch Agent</em>. The agent opens a real browser and works step by step.</li>
              <li>Watch actions appear in the Action Log. Screenshots and text update live on the right.</li>
              <li>When the task finishes, click <em>Export Proof Report</em> to save a full record.</li>
            </ol>
            <p style={{ marginTop: 8, marginBottom: 4, fontWeight: 600, fontSize: 12 }}>Recommended models (must support tool use):</p>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--color-text-muted)' }}>
              <strong>Ollama:</strong> llama3.1, qwen2.5, gemma2, mistral, llama3.2<br/>
              <strong>API:</strong> Claude (any), GPT-4o, GPT-4 Turbo<br/>
              <em>codellama, starcoder, deepseek-coder do NOT support tool use.</em>
            </p>
            <p style={{ marginTop: 6, color: 'var(--color-text-muted)', fontSize: 12 }}>
              Phase 1 is read-only (browse, observe, extract). Phase 2 adds click + form interactions.
            </p>
          </div>
        )}

        <div className="browser-task-form">
          {/* Task type picker */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginBottom: '8px' }}>
            {TASK_PRESETS.map(p => (
              <button
                key={p.id}
                onClick={() => handlePresetSelect(p.id)}
                disabled={isRunning}
                style={{
                  padding: '3px 10px',
                  borderRadius: '12px',
                  border: selectedTaskType === p.id ? '1.5px solid var(--color-accent)' : '1.5px solid var(--color-border)',
                  background: selectedTaskType === p.id ? 'var(--color-accent)' : 'transparent',
                  color: selectedTaskType === p.id ? '#fff' : 'var(--color-text-secondary)',
                  fontSize: '0.72rem',
                  fontWeight: selectedTaskType === p.id ? 600 : 400,
                  cursor: isRunning ? 'not-allowed' : 'pointer',
                  transition: 'all 0.15s',
                  whiteSpace: 'nowrap',
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <textarea
            className="browser-textarea"
            placeholder={t('browser.task.placeholder', 'Select a task type above, or type your own task here.')}
            value={taskPrompt}
            onChange={e => setTaskPrompt(e.target.value)}
            disabled={isRunning}
          />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label className="browser-field-label" style={{ margin: 0 }}>Model</label>
            <button
              className="browser-btn browser-btn-secondary"
              style={{ fontSize: '0.7rem', padding: '2px 8px', width: 'auto', marginBottom: 2 }}
              onClick={handleScanModels}
              disabled={isRunning || isScanningModels || models.length === 0}
              title="Test each model to verify it supports tool calling. Removes any that fail."
            >
              {isScanningModels ? (scanProgress || 'Scanning...') : 'Scan Models'}
            </button>
          </div>
          <select
            className="browser-model-selector"
            value={selectedModel}
            onChange={e => setSelectedModel(e.target.value)}
            disabled={isRunning || isScanningModels}
          >
            {models.length === 0 ? (
              <option value="">No tool-capable models found — add llama3.1, qwen2.5, or gemma2 in the AI tab</option>
            ) : (
              models.map((m: ModelRecord) => (
                <option key={m.id} value={m.id}>{modelLabel(m)}</option>
              ))
            )}
          </select>

          <label className="browser-field-label">Session Profile</label>
          <select
            className="browser-model-selector"
            value={selectedProfile}
            onChange={e => setSelectedProfile(e.target.value)}
            disabled={isRunning}
          >
            <option value="">{t('browser.profile.none', 'No Profile (Fresh Session)')}</option>
            {profiles.map((p: BrowserProfile) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          
          <div className="browser-buttons">
            {!isRunning ? (
              <button className="browser-btn browser-btn-primary" onClick={handleLaunch} disabled={!taskPrompt.trim() || !selectedModel}>
                {t('browser.btn.launch', 'Launch Agent')}
              </button>
            ) : (
              <button className="browser-btn browser-btn-danger" onClick={handleStop}>
                {t('browser.btn.stop', 'Stop')}
              </button>
            )}
          </div>

          {(isRunning || currentStatus) && (
            <div className="browser-live-status" style={currentStatus.startsWith('Error:') ? { borderColor: 'rgba(248,113,113,0.4)', background: 'rgba(248,113,113,0.05)' } : undefined}>
              {isRunning && <span className="browser-status-pulse" />}
              <span style={{ flex: 1 }}>{currentStatus || 'Running...'}</span>
              {(currentStatus.toLowerCase().includes('playwright') || currentStatus.toLowerCase().includes('browser server')) && !isRunning && (
                <button
                  className="browser-btn browser-btn-secondary"
                  style={{ fontSize: '0.7rem', padding: '2px 8px', width: 'auto', flexShrink: 0 }}
                  onClick={handleInstallPlaywright}
                  disabled={isInstallingPlaywright}
                >
                  {isInstallingPlaywright ? 'Checking...' : 'Check Browser Engine'}
                </button>
              )}
            </div>
          )}
          
          {sessionId && (
            <div style={{ display: 'flex', gap: '8px', marginTop: '12px' }}>
              <input 
                type="text" 
                className="browser-textarea" 
                style={{ height: '32px', minHeight: '32px', margin: 0 }} 
                placeholder={t('browser.profile.namePlaceholder', 'Profile name...')}
                value={newProfileName}
                onChange={e => setNewProfileName(e.target.value)}
              />
              <button 
                className="browser-btn browser-btn-secondary" 
                style={{ width: 'auto', whiteSpace: 'nowrap' }}
                onClick={handleSaveProfile}
                disabled={!newProfileName.trim()}
              >
                {t('browser.profile.save', 'Save Session')}
              </button>
            </div>
          )}
        </div>
        
        <h2 className="browser-section-header">{t('browser.panel.actionLog', 'Action Log')}</h2>
        <div className="browser-action-log">
          {actionLog.map((log, idx) => (
            <div key={idx} className={`browser-log-item${log.action_type === 'error' ? ' browser-log-item-error' : ''}`}>
              <div className="browser-log-item-header">
                <span className="browser-log-action">{log.step_number}. {log.action_type}</span>
                <span className={`browser-log-status ${log.success ? 'success' : 'error'}`}>
                  {log.success ? 'SUCCESS' : 'FAILED'}
                </span>
              </div>
              {log.result_text && (
                <div className="browser-log-result" style={log.action_type === 'error' ? { whiteSpace: 'normal', color: 'var(--color-error)' } : undefined}>
                  {log.result_text}
                </div>
              )}
              {log.duration_ms && <div className="browser-log-result" style={{ fontSize: '0.75rem' }}>{log.duration_ms}ms</div>}
            </div>
          ))}
          {isRunning && (
            <div className="browser-log-item">
              <div className="browser-log-item-header">
                <span className="browser-log-action">...</span>
                <span className="browser-log-status running">{t('browser.status.running', 'Agent Running')}</span>
              </div>
            </div>
          )}
        </div>
        
        {/* History Drawer */}
        <div className="browser-history-drawer" data-expanded={historyExpanded}>
          <div className="browser-history-header" onClick={() => setHistoryExpanded(!historyExpanded)}>
            <span className="browser-history-title">{t('browser.panel.history', 'Session History')}</span>
            <span>{historyExpanded ? '▼' : '▲'}</span>
          </div>
          {historyExpanded && (
            <div className="browser-history-content">
              <table className="browser-history-table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Status</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s: SessionRow) => (
                    <tr key={s.id} className="browser-history-row" onClick={() => handleLoadSession(s.id)}>
                      <td style={{ maxWidth: '150px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.task_prompt}</td>
                      <td>
                        <span className={`browser-badge ${s.status === 'running' ? 'browser-badge-local' : ''}`}>
                          {s.status}
                        </span>
                      </td>
                      <td>{new Date(s.created_at).toLocaleDateString()}</td>
                    </tr>
                  ))}
                  {sessions.length === 0 && (
                    <tr>
                      <td colSpan={3} style={{ textAlign: 'center', color: 'var(--color-text-secondary)' }}>No history available</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      
      {/* Right Panel: Evidence */}
      <div className="browser-panel-right">
        {loadedReport ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="browser-btn browser-btn-secondary" style={{ width: 'auto' }} onClick={handleExportProof}>
                {t('browser.btn.exportProof', 'Save Report (HTML / Print)')}
              </button>
            </div>
            <BrowserProofPanel report={loadedReport} />
          </>
        ) : (
          <>
            <div className="browser-evidence-section">
              <h2 className="browser-section-header">{t('browser.panel.evidence', 'Evidence')}</h2>
              <div className="browser-evidence-content">
                <div className="browser-url-bar">{currentUrl || 'about:blank'}</div>
                {currentTitle && <div className="browser-title-bar">{currentTitle}</div>}
                
                {currentScreenshot ? (
                  <img className="browser-screenshot" src={currentScreenshot} alt="Current Browser State" />
                ) : (
                  <div className="browser-screenshot" style={{ height: '300px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-secondary)' }}>
                    No screenshot available
                  </div>
                )}
              </div>
            </div>
            
            <div style={{ display: 'flex', gap: '1rem', flex: 1 }}>
              <div className="browser-evidence-section" style={{ flex: 1 }}>
                <h2 className="browser-section-header">{t('browser.panel.elements', 'Interactive Elements')}</h2>
                <div className="browser-evidence-content">
                  <div className="browser-element-list">
                    {elements.length > 0 ? (
                      elements.map((el, i) => (
                        <div key={i} className="browser-element-item">
                          <span className="browser-element-index">[{el.index}]</span>
                          <span className="browser-element-tag">{el.tag}</span>
                          <span className="browser-element-text">{el.text}</span>
                        </div>
                      ))
                    ) : (
                      <span style={{ color: 'var(--color-text-secondary)' }}>No elements extracted.</span>
                    )}
                  </div>
                </div>
              </div>
              
              {isRunning && elements.length > 0 && (
                <div className="browser-evidence-section" style={{ flex: 1 }}>
                  <h2 className="browser-section-header">{t('browser.panel.interactions', 'Interactions (Phase 2)')}</h2>
                  <div className="browser-evidence-content">
                    <div className="browser-element-list">
                      {elements.map((el, i) => (
                        <div key={i} className="browser-element-item" style={{ justifyContent: 'space-between' }}>
                          <div>
                            <span className="browser-element-index">[{el.index}]</span>
                            <span className="browser-element-tag" style={{ marginLeft: '8px' }}>{el.text || el.tag}</span>
                          </div>
                          <div style={{ display: 'flex', gap: '4px' }}>
                            <span className="browser-badge" style={{ opacity: 0.5 }}>{t('browser.action.click', 'Click')}</span>
                            {['input', 'textarea'].includes(el.tag.toLowerCase()) && (
                              <span className="browser-badge" style={{ opacity: 0.5 }}>{t('browser.action.type_text', 'Type...')}</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              
              <div className="browser-evidence-section" style={{ flex: 1 }}>
                <h2 className="browser-section-header">{t('browser.panel.extractedText', 'Extracted Text')}</h2>
                <div className="browser-evidence-content">
                  <div className="browser-extracted-text">
                    {extractedText || <span style={{ color: 'var(--color-text-secondary)' }}>No text extracted.</span>}
                  </div>
                </div>
              </div>
            </div>
            
            {(!isRunning && actionLog.length > 0) && (
              <div style={{ display: 'flex', justifyContent: 'center', marginTop: '1rem' }}>
                <button className="browser-btn browser-btn-secondary" style={{ width: 'auto' }} onClick={handleExportProof}>
                  {t('browser.btn.exportProof', 'Save Report (HTML / Print)')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
      
      {sessionId && (
        <BrowserApprovalModal 
          browserSessionId={sessionId} 
          latestScreenshotB64={currentScreenshot?.split(',')[1]} 
        />
      )}
    </div>
  );
};

export default BrowserWorkspace;
