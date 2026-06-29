// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useMemo, useRef, useEffect } from 'react';
import DOMPurify from 'dompurify';
import logo from '../assets/logo.png';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import ManualAgentPanel from './ManualAgentPanel';
import './ManualWorkspace.css';

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

// Language-specific manual body files are loaded through one async path so Vite can split them consistently.
const MANUAL_BODIES: Record<string, Record<string, string>> = {};
async function loadManualBody(lang: string): Promise<Record<string, string>> {
  if (MANUAL_BODIES[lang]) return MANUAL_BODIES[lang];
  try {
    const mod = await import(`../i18n/manual_body_${lang}.json`);
    const body = mod.default ?? mod;
    MANUAL_BODIES[lang] = lang === 'en' ? body : { ...(await loadManualBody('en')), ...body };
  } catch {
    MANUAL_BODIES[lang] = lang === 'en' ? {} : await loadManualBody('en');
  }
  return MANUAL_BODIES[lang];
}

type TabId = 'chat' | 'ide' | 'ai' | 'music' | 'voice' | 'metrics' | 'settings' | 'emailrep' | 'docextractor' | 'briefing' | 'adversary' | 'playbooks' | 'agent' | 'p2p' | 'journal' | 'skills' | 'orchestra' | 'swarm' | 'execution' | 'scheduler' | 'multiapp' | 'folderwatchers' | 'growth' | 'knowledge' | 'translation' | 'apps' | 'bridge' | 'mcp' | 'openrouter' | 'colosseum' | 'manual' | 'webview' | 'editor' | 'piceditor' | 'doccreator' | 'agents' | 'catalog' | 'webagent';
type SettingsSection = 'governance' | 'models' | 'performance' | 'services' | 'terminal' | 'hardwarebridge' | 'firmwarerevival';

interface ManualWorkspaceProps {
  onNavigate: (tab: TabId, section?: SettingsSection) => void;
  activeTabContext?: string;
  isActive?: boolean;
}

interface ChapterDef {
  id: string;
  title: string;
  nav?: { tab: TabId; section?: SettingsSection; label: string };
  keywords: string[];
}

// CHAPTERS is built inside ManualWorkspace via useMemo so titles react to language changes

export default function ManualWorkspace({ onNavigate, activeTabContext, isActive }: ManualWorkspaceProps) {
  const { t, lang } = useTranslation();
  const [manualBody, setManualBody] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    loadManualBody(lang).then(body => {
      if (!cancelled) setManualBody(body);
    });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  const CHAPTERS: ChapterDef[] = useMemo(() => {
    const open = t('manual.openSection', 'Open');
    return [
      { id: 'welcome',          title: t('manual.welcome', 'Welcome to More AI'),                         keywords: ['overview', 'introduction', 'getting started', 'what is', 'features', 'quick start'] },
      { id: 'dugbee',           title: t('manual.dugbee', 'DugBee - Your AI Assistant'),                  keywords: ['dugbee', 'bee', 'assistant', 'voice', 'navigate', 'tts', 'jenny', 'strip', 'mute', 'history', 'ask'] },
      { id: 'coe',              title: t('manual.coe', 'COE - Cognitive Operating Environment'),          keywords: ['coe', 'cognitive operating environment', 'dugbee', 'voice', 'typing', 'brain', 'screen aware', 'permission mode', 'barge-in', 'interrupt', 'weather', 'location', 'news', 'ide', 'webview'] },
      { id: 'manual',           title: t('manual.usingManual', 'Using the Manual'),                       nav: { tab: 'manual', label: open }, keywords: ['manual', 'documentation', 'search', 'print', 'help'] },
      { id: 'chat',             title: t('manual.chat', 'Multi-Model Chat'),                              nav: { tab: 'chat', label: open }, keywords: ['prompt', 'multi-model', 'compare', 'conversation', 'stream', 'send', 'message'] },
      { id: 'ai',               title: t('manual.ai', 'AI Registry & Model Setup'),                       nav: { tab: 'ai', label: open }, keywords: ['ai', 'registry', 'models', 'provider', 'api key', 'connections'] },
      { id: 'local-models',     title: t('manual.localModels', 'Local Models (Ollama)'),                  nav: { tab: 'settings', section: 'models', label: open }, keywords: ['ollama', 'local', 'offline', 'llama', 'install', 'free', 'private', 'download'] },
      { id: 'online-models',    title: t('manual.onlineModels', 'Online Models & AI Registry'),           nav: { tab: 'ai', label: open }, keywords: ['openrouter', 'groq', 'openai', 'anthropic', 'google', 'api key', 'cloud'] },
      { id: 'catalog',          title: t('manual.catalog', 'Model Catalog'),                              nav: { tab: 'catalog', label: open }, keywords: ['catalog', 'pricing', 'capabilities', 'models', 'context'] },
      { id: 'openrouter',       title: t('manual.openRouter', 'OpenRouter Catalog'),                      nav: { tab: 'openrouter', label: open }, keywords: ['openrouter', 'catalog', 'free models', 'pricing', 'api'] },
      { id: 'downloader',       title: t('manual.downloader', 'Model Downloader'),                        nav: { tab: 'settings', section: 'models', label: open }, keywords: ['download', 'huggingface', 'hf', 'flux', 'stable diffusion', 'image', 'video'] },
      { id: 'hf-token',         title: t('manual.hfToken', 'HuggingFace Access Token'),                   nav: { tab: 'settings', section: 'services', label: open }, keywords: ['hf_', 'token', 'gated', 'license', 'access token', 'hugging face'] },
      { id: 'music',            title: t('manual.music', 'Music Generation'),                             nav: { tab: 'music', label: open }, keywords: ['musicgen', 'song', 'lyrics', 'audio', 'generate music', 'bpm', 'genre'] },
      { id: 'voice',            title: t('manual.voiceStudio', 'Voice Studio'),                           nav: { tab: 'voice', label: open }, keywords: ['voice', 'tts', 'speech', 'clone', 'stem', 'sound fx'] },
      { id: 'voice-extract',    title: t('manual.voiceExtract', 'Vocal Extraction & Separation'),         nav: { tab: 'voice', label: open }, keywords: ['voice', 'extract', 'vocals', 'stem', 'separate', 'instrument', 'demucs'] },
      { id: 'voice-clone',      title: t('manual.voiceClone', 'Voice Cloning (RVC v2)'),                  nav: { tab: 'voice', label: open }, keywords: ['rvc', 'voice clone', 'training', 'voice model', 'profile', 'f0', 'pitch'] },
      { id: 'voice-sfx',        title: t('manual.voiceSfx', 'Voice Changer & Sound FX'),                  nav: { tab: 'voice', label: open }, keywords: ['voice changer', 'sfx', 'sound effect', 'tts', 'speech', 'real-time'] },
      { id: 'editor',           title: t('manual.videoEditor', 'Video Editor'),                           nav: { tab: 'editor', label: open }, keywords: ['video', 'editor', 'recording', 'publish', 'session'] },
      { id: 'piceditor',        title: t('manual.pictureEditor', 'Picture Editor'),                       nav: { tab: 'piceditor', label: open }, keywords: ['picture', 'image', 'crop', 'resize', 'preset', 'paint'] },
      { id: 'doccreator',       title: t('manual.docCreator', 'Doc Creator'),                             nav: { tab: 'doccreator', label: open }, keywords: ['document', 'diagram', 'schematic', 'creator', 'pin'] },
      { id: 'doc-extractor',    title: t('manual.docExtractor', 'Document Extractor'),                    nav: { tab: 'docextractor', label: open }, keywords: ['document', 'extract', 'excel', 'pdf', 'word', 'field', 'schema', 'invoice', 'contract'] },
      { id: 'ide',              title: t('manual.ide', 'AI Code Editor (IDE)'),                           nav: { tab: 'ide', label: open }, keywords: ['code', 'editor', 'file', 'coding', 'workspace', 'terminal', 'programming'] },
      { id: 'agent-loop',       title: t('manual.agentLoop', 'Agent Loop & Conductor Mode'),              nav: { tab: 'ide', label: open }, keywords: ['agent loop', 'conductor', 'autonomous', 'tool call', 'agentic', 'manual mode', 'streaming', 'budget', 'orchestra slots', 'conductor files'] },
      { id: 'central-brain',    title: t('manual.centralBrain', 'Central Brain & IDE Awareness'),         nav: { tab: 'ide', label: open }, keywords: ['central brain', 'context', 'awareness', 'smart', 'auto', 'intelligence'] },
      { id: 'skills',           title: t('manual.skills', 'AI Skill Builder'),                            nav: { tab: 'skills', label: open }, keywords: ['skill', 'builder', 'compile', 'register', 'sandbox', 'template', 'validate', 'artifact'] },
      { id: 'orchestra',        title: t('manual.orchestra', 'Orchestra Mode'),                           nav: { tab: 'orchestra', label: open }, keywords: ['orchestra', 'researcher', 'writer', 'critic', 'publisher', 'sequential', 'roles'] },
      { id: 'swarm',            title: t('manual.swarm', 'Swarm Mode'),                                   nav: { tab: 'swarm', label: open }, keywords: ['swarm', 'parallel', 'branches', 'conductor', 'verifier', 'quality score', 'optimize'] },
      { id: 'execution-intel',  title: t('manual.executionIntel', 'Execution Intelligence'),              nav: { tab: 'execution', label: open }, keywords: ['execution', 'diagnostics', 'confidence', 'trace', 'optimizer', 'contracts'] },
      { id: 'scheduler',        title: t('manual.scheduler', 'Workflow Scheduler'),                       nav: { tab: 'scheduler', label: open }, keywords: ['scheduler', 'cron', 'schedule', 'calendar', 'approval', 'budget', 'model policy'] },
      { id: 'multiapp',         title: t('manual.multiApp', 'Multi-App Pipeline'),                        nav: { tab: 'multiapp', label: open }, keywords: ['multiapp', 'pipeline', 'chain', 'external', 'worker', 'template', 'sha-256'] },
      { id: 'folder-watchers',  title: t('manual.folderWatchers', 'Folder Watchers'),                     nav: { tab: 'folderwatchers', label: open }, keywords: ['folder', 'watch', 'monitor', 'inbox', 'trigger', 'pipeline', 'automatic', 'drop'] },
      { id: 'playbooks',        title: t('manual.playbooks', 'Playbooks (YAML Smart Contracts)'),         nav: { tab: 'playbooks', label: open }, keywords: ['playbook', 'yaml', 'smart contract', 'dag', 'compile', 'optimize', 'parallel', 'wave'] },
      { id: 'unified-agent',    title: t('manual.unifiedAgent', 'Unified Agent Interface'),               nav: { tab: 'agent', label: open }, keywords: ['agent', 'unified', 'actions', 'assistant', 'workspace'] },
      { id: 'webagent',         title: t('manual.webAgent', 'Web Agent'),                                 nav: { tab: 'webagent', label: open }, keywords: ['browser', 'web', 'agent', 'evidence', 'proof', 'research'] },
      { id: 'growth',           title: t('manual.growth', 'Growth & Content Pipelines'),                  nav: { tab: 'growth', label: open }, keywords: ['seo', 'content', 'repurpose', 'newsletter', 'linkedin', 'twitter', 'growth'] },
      { id: 'knowledge',        title: t('manual.knowledge', 'Knowledge Base'),                           nav: { tab: 'knowledge', label: open }, keywords: ['knowledge', 'rag', 'documents', 'search', 'citations'] },
      { id: 'translation',      title: t('manual.translation', 'Offline Translation'),                    nav: { tab: 'translation', label: open }, keywords: ['translation', 'language', 'offline', 'document', 'argostranslate'] },
      { id: 'webview',          title: t('manual.aiWebView', 'AI WebView'),                               nav: { tab: 'webview', label: open }, keywords: ['webview', 'browser', 'shared', 'coe', 'screen aware'] },
      { id: 'p2p',              title: t('manual.p2pCollaborate', 'P2P Collaboration'),                   nav: { tab: 'p2p', label: open }, keywords: ['p2p', 'peer', 'collaborate', 'share', 'friend', 'workspace', 'agents', 'resources'] },
      { id: 'p2p-bridge',       title: t('manual.p2pBridge', 'P2P Bridge'),                               nav: { tab: 'p2p', label: open }, keywords: ['p2p', 'webrtc', 'nostr', 'audio', 'video', 'relay'] },
      { id: 'colosseum',        title: t('manual.colosseum', 'AI Colosseum'),                             nav: { tab: 'colosseum', label: open }, keywords: ['colosseum', 'arena', 'games', 'blackjack', 'wordle', 'battleship', 'uno', 'monopoly', 'chess', 'match', 'compete', 'tournament', 'quick play'] },
      { id: 'role-badges',      title: t('manual.roleBadges', 'Role Badge Certification'),                nav: { tab: 'colosseum', label: open }, keywords: ['role badge', 'badge', 'certification', 'conductor', 'reviewer', 'adversary', 'earn', 'trophy'] },
      { id: 'adversary',        title: t('manual.redTeamSwarm', 'Autonomous Red Team Swarm'),             nav: { tab: 'adversary', label: open }, keywords: ['adversary', 'red team', 'security', 'attack', 'defense'] },
      { id: 'red-team-swarm',   title: t('manual.redTeamSwarm', 'Autonomous Red Team Swarm'),             nav: { tab: 'adversary', label: open }, keywords: ['red team', 'security', 'autonomous', 'audit'] },
      { id: 'briefing',         title: t('manual.morningBriefing', 'Morning Briefing'),                    nav: { tab: 'briefing', label: open }, keywords: ['briefing', 'daily', 'news', 'morning'] },
      { id: 'morning-briefing', title: t('manual.morningBriefing', 'Morning Briefing'),                    nav: { tab: 'briefing', label: open }, keywords: ['briefing', 'daily', 'news', 'morning'] },
      { id: 'journal',          title: t('manual.journal', 'Decision Journal'),                           nav: { tab: 'journal', label: open }, keywords: ['journal', 'decisions', 'timeline', 'notes'] },
      { id: 'metrics',          title: t('manual.metrics', 'Metrics & Usage'),                            nav: { tab: 'metrics', label: open }, keywords: ['metrics', 'usage', 'tokens', 'cost', 'performance'] },
      { id: 'savings-meter',    title: t('manual.savingsMeter', 'Savings Meter & Work Ledger'),           keywords: ['savings', 'ledger', 'work ledger', 'proof', 'cost', 'money saved', 'savings meter', 'savings proof'] },
      { id: 'agents',           title: t('manual.agentsHub', 'Agents LLM/API Hub'),                       nav: { tab: 'agents', label: open }, keywords: ['agents', 'llm', 'api', 'connections', 'mcp', 'bridge'] },
      { id: 'external-apps',    title: t('manual.externalApps', 'External Apps Registry'),                 nav: { tab: 'apps', label: open }, keywords: ['apps', 'external', 'ffmpeg', 'blender', 'integration'] },
      { id: 'bridge',           title: t('manual.bridge', 'Bridge Agent'),                                nav: { tab: 'bridge', label: open }, keywords: ['bridge', 'relay', 'openai compatible', 'remote', 'node'] },
      { id: 'mcp',              title: t('manual.mcp', 'MCP Server Integration'),                         nav: { tab: 'mcp', label: open }, keywords: ['mcp', 'server', 'tools', 'integration', 'protocol'] },
      { id: 'settings',         title: t('manual.settingsRef', 'Settings Reference'),                     nav: { tab: 'settings', label: open }, keywords: ['settings', 'preferences', 'performance', 'gpu', 'service', 'port'] },
      { id: 'dev-context',      title: t('manual.devContext', 'Developer Context Profile'),               nav: { tab: 'settings', label: open }, keywords: ['github', 'developer context', 'project scan', 'system prompt', 'inject'] },
      { id: 'workflow',         title: t('manual.workflow', 'AI Workflow Builder'),                       nav: { tab: 'settings', label: open }, keywords: ['workflow', 'dag', 'pipeline', 'chain', 'node', 'builder', 'automate'] },
      { id: 'resource-mgr',     title: t('manual.resourceMgr', 'Resource Manager'),                       nav: { tab: 'settings', label: open }, keywords: ['vram', 'gpu', 'cpu', 'resource', 'memory', 'queue', 'schedule'] },
      { id: 'governance',       title: t('manual.governance', 'Governance & Data Policies'),              nav: { tab: 'settings', section: 'governance', label: open }, keywords: ['governance', 'policy', 'data boundary', 'pii', 'trust', 'rules'] },
      { id: 'enterprise-trust', title: t('manual.enterpriseTrust', 'Enterprise Trust Core'),              nav: { tab: 'settings', section: 'governance', label: open }, keywords: ['enterprise', 'soc2', 'hipaa', 'iso27001', 'compliance', 'audit'] },
      { id: 'verification',     title: t('manual.verification', 'Verification Engine'),                   nav: { tab: 'settings', label: open }, keywords: ['verify', 'fact-check', 'accuracy', 'hallucination', 'check', 'validation'] },
      { id: 'provider-matrix',  title: t('manual.providerMatrix', 'Provider Matrix'),                     nav: { tab: 'ai', label: open }, keywords: ['provider', 'matrix', 'model picker', 'api', 'health', 'verify', 'image generation'] },
      { id: 'email-rep',        title: t('manual.emailRep', 'Email Reputation Monitor'),                  nav: { tab: 'emailrep', label: open }, keywords: ['dmarc', 'email', 'reputation', 'spf', 'dkim', 'deliverability', 'rua', 'spoofing'] },
      { id: 'ollama-status',    title: t('manual.ollamaStatus', 'Global Ollama Status Bar'),              keywords: ['ollama', 'status', 'start ollama', 'kill ollama', 'restart ollama', 'local server', 'online', 'offline'] },
      { id: 'policy-engine',    title: t('manual.policyEngine', 'Agent Command Policy Engine'),           nav: { tab: 'settings', label: open }, keywords: ['policy', 'deny', 'allow', 'execution profile', 'governance', 'block', 'agent command', 'audit', 'arch-001'] },
      { id: 'token-negotiation',title: t('manual.tokenNegotiation', 'Token Budget Negotiation'),          nav: { tab: 'settings', label: open }, keywords: ['token', 'budget', 'negotiation', 'soft limit', 'overage', 'rollback', 'approve'] },
      { id: 'audit-chain',      title: t('manual.auditChain', 'Cryptographic Audit Chain'),               nav: { tab: 'settings', label: open }, keywords: ['audit', 'sha-256', 'hash chain', 'tamper-proof', 'log', 'eu ai act'] },
      { id: 'neg-autonomy',     title: t('manual.negAutonomy', 'Negotiated Autonomy Protocol'),           nav: { tab: 'settings', label: open }, keywords: ['autonomy', 'negotiated', 'deal', 'bidirectional', 'approve', 'modify'] },
      { id: 'resizable-panels', title: t('manual.resizablePanels', 'Resizable Panels'),                   keywords: ['resize', 'panel', 'drag', 'width', 'layout', 'sidebar'] },
      { id: 'nav-wrapping',     title: t('manual.navWrapping', 'Adaptive Navigation'),                    keywords: ['navigation', 'tabs', 'wrap', 'narrow', 'responsive', 'header', 'categories'] },
      { id: 'debug-context',    title: t('manual.debugContext', 'Debug Context Panel'),                   keywords: ['debug', 'context', 'error', 'warning', 'attach', 'popover', 'diagnostics'] },
      { id: 'troubleshooting',  title: t('manual.troubleshooting', 'Troubleshooting'),                    keywords: ['error', 'fix', 'problem', 'stuck', 'broken', 'not working', 'failed', 'crash'] },
    ];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);
  const [search, setSearch] = useState('');
  const [activeId, setActiveId] = useState('welcome');
  const contentRef = useRef<HTMLDivElement>(null);

  // Seed FTS whenever the manual body or chapter list changes
  useEffect(() => {
    const sections = CHAPTERS
      .map(c => ({ section_id: c.id, title: c.title, body: stripHtml(manualBody[c.id] ?? '') }))
      .filter(c => c.body);
    if (sections.length > 0) {
      invoke('seed_manual_fts', { sections }).catch(() => { /* non-fatal: FTS unavailable */ });
    }
  }, [manualBody, CHAPTERS]);

  const handlePrint = () => {
    const contentEl = contentRef.current;
    if (!contentEl) return;
    const clone = contentEl.cloneNode(true) as HTMLElement;
    const cover = clone.querySelector<HTMLElement>('.manual-cover');
    if (cover) cover.style.cssText = 'display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;text-align:center;page-break-after:always;';
    clone.querySelectorAll<HTMLElement>('.manual-section--hidden').forEach(s => { s.classList.remove('manual-section--hidden'); s.style.display = ''; });
    clone.querySelectorAll('.manual-go-btn').forEach(b => b.remove());
    const liveLogo = contentEl.querySelector<HTMLImageElement>('.manual-cover-logo');
    const cloneLogo = clone.querySelector<HTMLImageElement>('.manual-cover-logo');
    if (liveLogo && cloneLogo) cloneLogo.src = liveLogo.src;
    const css = `
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      @page { size: letter portrait; margin: 18mm 20mm 22mm; }
      body { font-family: system-ui, -apple-system, sans-serif; color: #222; background: #fff; font-size: 12pt; line-height: 1.65; }
      .manual-cover { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; text-align: center; page-break-after: always; }
      .manual-cover-logo { width: 330px; height: 330px; object-fit: contain; margin-bottom: 40px; }
      .manual-cover-title { font-size: 34px; font-weight: 800; color: #111; letter-spacing: -0.5px; margin-bottom: 10px; }
      .manual-cover-subtitle { font-size: 18px; color: #555; letter-spacing: 0.1em; text-transform: uppercase; margin-bottom: 40px; }
      .manual-cover-rule { width: 80px; height: 2px; background: #6366f1; margin: 0 auto 40px; }
      .manual-cover-copy { font-size: 11px; color: #999; }
      .manual-section { max-width: 100%; margin-bottom: 28px; padding-bottom: 24px; border-bottom: 1px solid #ddd; page-break-inside: avoid; }
      .manual-section:last-child { border-bottom: none; }
      .manual-section-header { display: flex; align-items: center; gap: 14px; margin-bottom: 10px; }
      .manual-section-title { font-size: 18pt; font-weight: 700; color: #111; flex: 1; }
      .manual-go-btn { display: none; }
      .manual-section-body { font-size: 11pt; line-height: 1.65; color: #222; }
      .manual-section-body h3 { font-size: 13pt; font-weight: 700; color: #111; margin: 16px 0 6px; }
      .manual-section-body h4 { font-size: 11pt; font-weight: 700; color: #111; margin: 12px 0 4px; }
      .manual-section-body p { margin: 0 0 10px; color: #333; }
      .manual-section-body ul, .manual-section-body ol { padding-left: 22px; margin-bottom: 12px; }
      .manual-section-body li { margin-bottom: 4px; color: #333; }
      .manual-section-body code { background: #f2f2f2; border: 1px solid #ccc; border-radius: 3px; padding: 1px 4px; font-size: 10pt; font-family: monospace; color: #333; }
      .manual-section-body kbd { background: #f2f2f2; border: 1px solid #ccc; border-radius: 3px; padding: 1px 5px; font-size: 10pt; font-family: monospace; color: #333; }
      .manual-section-body strong { color: #111; font-weight: 600; }
      .manual-scenario { background: #f8f6ff; border-left: 3px solid #6366f1; padding: 10px 14px; margin: 12px 0; border-radius: 0 6px 6px 0; }
      .manual-scenario-title { font-weight: 700; color: #4f46e5; margin-bottom: 6px; }
    `;
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>More AI by Trier OS — User Manual</title><style>${css}</style></head><body>${clone.innerHTML}</body></html>`;
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;border:none;opacity:0;';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument!;
    doc.open(); doc.write(html); doc.close();
    setTimeout(() => { iframe.contentWindow!.focus(); iframe.contentWindow!.print(); setTimeout(() => iframe.remove(), 1000); }, 200);
  };

  const matchingIds = useMemo<Set<string> | null>(() => {
    const q = search.toLowerCase().trim();
    if (!q) return null;
    return new Set(CHAPTERS.filter(c => c.title.toLowerCase().includes(q) || c.keywords.some(k => k.includes(q))).map(c => c.id));
  }, [search]);

  const scrollTo = (id: string) => {
    setActiveId(id);
    document.getElementById(`manual-ch-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const go = (tab: TabId, section?: SettingsSection) => onNavigate(tab, section);

  return (
    <div className="manual-workspace">
      <aside className="manual-sidebar">
        <div className="manual-sidebar-title">{t('app.manual', 'Manual')}</div>
        <input className="manual-search" type="search" placeholder={t('common.search', 'Search manual…')} value={search} onChange={e => setSearch(e.target.value)} />
        <nav className="manual-nav">
          {CHAPTERS.map(c => {
            if (matchingIds !== null && !matchingIds.has(c.id)) return null;
            return (
              <button key={c.id} className={`manual-nav-item${activeId === c.id ? ' active' : ''}`} onClick={() => scrollTo(c.id)}>
                {c.title}
              </button>
            );
          })}
        </nav>
        <div className="manual-sidebar-footer">
          <button className="manual-print-btn" onClick={handlePrint}>{t('common.print', 'Print Manual')}</button>
        </div>
      </aside>

      <main className="manual-content" ref={contentRef}>
        <div className="manual-cover">
          <img src={logo} className="manual-cover-logo" alt="More AI by Trier OS" />
          <h1 className="manual-cover-title">More AI by Trier OS</h1>
          <p className="manual-cover-subtitle">{t('manual.coverSubtitle', 'User Manual')}</p>
          <div className="manual-cover-rule" />
          <p className="manual-cover-copy">© {new Date().getFullYear()} Doug Trier / Trier OS. MIT License.</p>
        </div>

        {CHAPTERS.map(c => {
          const hidden = matchingIds !== null && !matchingIds.has(c.id);
          return (
            <section key={c.id} id={`manual-ch-${c.id}`} className={`manual-section${hidden ? ' manual-section--hidden' : ''}`}>
              <div className="manual-section-header">
                <h2 className="manual-section-title">{c.title}</h2>
                {c.nav && <button className="manual-go-btn" onClick={() => go(c.nav!.tab, c.nav!.section)}>→ {c.nav.label}</button>}
              </div>
              {/* Input source: bundled static JSON files (`src/i18n/manual_body_*.json`). Not user/AI input. No sanitizer needed. */}
              <div className="manual-section-body" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(manualBody[c.id] ?? '') }} />
            </section>
          );
        })}
      </main>

      <ManualAgentPanel
        onNavigate={onNavigate as any}
        activeTabContext={activeTabContext}
        isActive={isActive}
      />
    </div>
  );
}
