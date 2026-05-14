// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useMemo, useRef } from 'react';
import logo from '../assets/logo.png';
import { useTranslation } from '../i18n';
import manualEn from '../i18n/manual_body_en.json';
import ManualAgentPanel from './ManualAgentPanel';
import './ManualWorkspace.css';

// Language-specific manual body files — loaded statically so no async needed
const MANUAL_BODIES: Record<string, Record<string, string>> = { en: manualEn };
async function loadManualBody(lang: string): Promise<Record<string, string>> {
  if (MANUAL_BODIES[lang]) return MANUAL_BODIES[lang];
  try {
    const mod = await import(`../i18n/manual_body_${lang}.json`);
    MANUAL_BODIES[lang] = mod.default ?? mod;
  } catch {
    MANUAL_BODIES[lang] = manualEn; // fallback to English
  }
  return MANUAL_BODIES[lang];
}

type TabId = 'chat' | 'ide' | 'ai' | 'music' | 'voice' | 'metrics' | 'settings' | 'emailrep' | 'docextractor' | 'briefing' | 'adversary' | 'playbooks' | 'agent' | 'p2p' | 'journal' | 'skills' | 'orchestra' | 'swarm' | 'execution' | 'scheduler' | 'multiapp' | 'folderwatchers' | 'growth' | 'knowledge' | 'translation' | 'apps' | 'bridge' | 'mcp' | 'openrouter';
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
  const [manualBody, setManualBody] = useState<Record<string, string>>(manualEn);

  useMemo(() => {
    loadManualBody(lang).then(setManualBody);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  const CHAPTERS: ChapterDef[] = useMemo(() => [
    { id: 'welcome',          title: t('manual.welcome', 'Welcome to More AI'),             keywords: ['overview', 'introduction', 'getting started', 'what is', 'features', 'quick start'] },
    { id: 'chat',             title: t('manual.chat', 'Multi-Model Chat'),                  nav: { tab: 'chat',     label: t('manual.openSection', 'Open') },                              keywords: ['prompt', 'multi-model', 'compare', 'conversation', 'stream', 'send', 'message'] },
    { id: 'local-models',     title: t('manual.localModels', 'Local Models (Ollama)'),      nav: { tab: 'settings', section: 'models', label: t('manual.openSection', 'Open') },           keywords: ['ollama', 'local', 'offline', 'llama', 'install', 'free', 'private', 'download'] },
    { id: 'online-models',    title: t('manual.onlineModels', 'Online Models & AI Registry'), nav: { tab: 'ai',     label: t('manual.openSection', 'Open') },                              keywords: ['openrouter', 'groq', 'openai', 'anthropic', 'google', 'api key', 'cloud'] },
    { id: 'downloader',       title: t('manual.downloader', 'Model Downloader'),            nav: { tab: 'settings', section: 'models', label: t('manual.openSection', 'Open') },           keywords: ['download', 'huggingface', 'hf', 'flux', 'stable diffusion', 'image', 'video'] },
    { id: 'hf-token',         title: t('manual.hfToken', 'HuggingFace Access Token'),       nav: { tab: 'settings', section: 'services', label: t('manual.openSection', 'Open') },         keywords: ['hf_', 'token', 'gated', 'license', 'access token', 'hugging face'] },
    { id: 'music',            title: t('manual.music', 'Music Generation'),                 nav: { tab: 'music',    label: t('manual.openSection', 'Open') },                              keywords: ['musicgen', 'song', 'lyrics', 'audio', 'generate music', 'bpm', 'genre'] },
    { id: 'voice-extract',    title: t('manual.voiceExtract', 'Vocal Extraction & Separation'), nav: { tab: 'voice', label: t('manual.openSection', 'Open') },                            keywords: ['voice', 'extract', 'vocals', 'stem', 'separate', 'instrument', 'demucs'] },
    { id: 'voice-clone',      title: t('manual.voiceClone', 'Voice Cloning (RVC v2)'),      nav: { tab: 'voice',    label: t('manual.openSection', 'Open') },                              keywords: ['rvc', 'voice clone', 'training', 'voice model', 'profile', 'f0', 'pitch'] },
    { id: 'voice-sfx',        title: t('manual.voiceSfx', 'Voice Changer & Sound FX'),      nav: { tab: 'voice',    label: t('manual.openSection', 'Open') },                              keywords: ['voice changer', 'sfx', 'sound effect', 'tts', 'speech', 'real-time'] },
    { id: 'ide',              title: t('manual.ide', 'AI Code Editor (IDE)'),               nav: { tab: 'ide',      label: t('manual.openSection', 'Open') },                              keywords: ['code', 'editor', 'file', 'coding', 'workspace', 'terminal', 'programming'] },
    { id: 'central-brain',    title: t('manual.centralBrain', 'Central Brain & IDE Awareness'), nav: { tab: 'ide',  label: t('manual.openSection', 'Open') },                            keywords: ['central brain', 'context', 'awareness', 'smart', 'auto', 'intelligence'] },
    { id: 'dev-context',      title: t('manual.devContext', 'Developer Context Profile'),    nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['github', 'developer context', 'project scan', 'system prompt', 'inject'] },
    { id: 'workflow',         title: t('manual.workflow', 'AI Workflow Builder'),            nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['workflow', 'dag', 'pipeline', 'chain', 'node', 'builder', 'automate'] },
    { id: 'resource-mgr',     title: t('manual.resourceMgr', 'Resource Manager'),           nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['vram', 'gpu', 'cpu', 'resource', 'memory', 'queue', 'schedule'] },
    { id: 'governance',       title: t('manual.governance', 'Governance & Data Policies'),  nav: { tab: 'settings', section: 'governance', label: t('manual.openSection', 'Open') },      keywords: ['governance', 'policy', 'data boundary', 'pii', 'trust', 'rules'] },
    { id: 'enterprise-trust', title: t('manual.enterpriseTrust', 'Enterprise Trust Core'),  nav: { tab: 'settings', section: 'governance', label: t('manual.openSection', 'Open') },      keywords: ['enterprise', 'soc2', 'hipaa', 'iso27001', 'compliance', 'audit'] },
    { id: 'verification',     title: t('manual.verification', 'Verification Engine'),       nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['verify', 'fact-check', 'accuracy', 'hallucination', 'check', 'validation'] },
    { id: 'adv-swarm',        title: t('manual.advSwarm', 'Adversarial Security Swarm'),    nav: { tab: 'adversary', label: t('manual.openSection', 'Open') },                             keywords: ['adversarial', 'security', 'swarm', 'red team', 'pentest', 'attack'] },
    { id: 'audit-chain',      title: t('manual.auditChain', 'Cryptographic Audit Chain'),   nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['audit', 'sha-256', 'hash chain', 'tamper-proof', 'log', 'eu ai act'] },
    { id: 'neg-autonomy',     title: t('manual.negAutonomy', 'Negotiated Autonomy Protocol'), nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                          keywords: ['autonomy', 'negotiated', 'deal', 'bidirectional', 'approve', 'modify'] },
    { id: 'lsp-integration',  title: t('manual.lspIntegration', 'Predictive LSP Integration'),  nav: { tab: 'ide',      label: t('manual.openSection', 'Open') },                              keywords: ['lsp', 'rust-analyzer', 'tsserver', 'diagnostic', 'language server', 'predictive', 'prewarmer'] },
    { id: 'playbooks',        title: t('manual.playbooks', 'Playbooks (YAML Smart Contracts)'), nav: { tab: 'playbooks', label: t('manual.openSection', 'Open') },                             keywords: ['playbook', 'yaml', 'smart contract', 'dag', 'compile', 'optimize', 'parallel', 'wave'] },
    { id: 'token-negotiation',title: t('manual.tokenNegotiation', 'Token Budget Negotiation'),  nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['token', 'budget', 'negotiation', 'soft limit', 'overage', 'rollback', 'approve'] },
    { id: 'red-team-swarm',   title: t('manual.redTeamSwarm', 'Autonomous Red Team Swarm'),     nav: { tab: 'adversary', label: t('manual.openSection', 'Open') },                             keywords: ['red team', 'swarm', 'adversarial', 'vulnerability', 'injection', 'loop bomb', 'vaccination'] },
    { id: 'unified-agent',    title: t('manual.unifiedAgent', 'Unified Agent Interface'),   nav: { tab: 'agent', label: t('manual.openSection', 'Open') },                             keywords: ['unified agent', 'command bar', 'tell it', 'orchestrate', 'worker', 'task'] },
    { id: 'digital-twin',     title: t('manual.digitalTwin', 'Industrial Digital Twin'),    nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['digital twin', 'industrial', 'plant', 'aas', 'iec 63278', 'opc-ua'] },
    { id: 'hw-vision',        title: t('manual.hwVision', 'Hardware Vision (Photo Scan)'),  nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['hardware vision', 'photo', 'ocr', 'part number', 'chip', 'scan', 'identify'] },
    { id: 'schema-extractor', title: t('manual.schemaExtractor', 'Technical Schema Extractor'), nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                       keywords: ['schema', 'pdf', 'datasheet', 'register map', 'protocol spec', 'extract'] },
    { id: 'protocol-bridge',  title: t('manual.protocolBridge', 'Legacy Protocol Bridge'),  nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['rs-232', 'modbus', 'profibus', 'serial', 'legacy', 'protocol', 'driver'] },
    { id: 'hw-bridge',        title: t('manual.hwBridge', 'Universal Hardware Bridge'),     nav: { tab: 'settings', section: 'hardwarebridge', label: t('manual.openSection', 'Open') }, keywords: ['usb', 'pnp', 'device', 'detect', 'capability', 'synthesize', 'driver'] },
    { id: 'firmware-revival', title: t('manual.firmwareRevival', 'AI Firmware & Hardware Revival'), nav: { tab: 'settings', section: 'firmwarerevival', label: t('manual.openSection', 'Open') }, keywords: ['firmware', 'flash', 'legacy hardware', 'chipset', 'bootloader', 'openwrt'] },
    { id: 'p2p-bridge',       title: t('manual.p2pBridge', 'P2P Bridge'),                   nav: { tab: 'p2p', label: t('manual.openSection', 'Open') },                             keywords: ['p2p', 'peer', 'bridge', 'share', 'collaborate', 'offline sync', 'network'] },
    { id: 'metrics',          title: t('manual.metrics', 'Metrics & Usage'),                nav: { tab: 'metrics',  label: t('manual.openSection', 'Open') },                              keywords: ['tokens', 'cost', 'latency', 'usage', 'statistics', 'spending', 'budget'] },
    { id: 'settings',         title: t('manual.settingsRef', 'Settings Reference'),         nav: { tab: 'settings', label: t('manual.openSection', 'Open') },                             keywords: ['settings', 'preferences', 'performance', 'gpu', 'service', 'port'] },
    { id: 'email-rep',        title: t('manual.emailRep', 'Email Reputation Monitor'),      nav: { tab: 'emailrep',     label: t('manual.openSection', 'Open') },                          keywords: ['dmarc', 'email', 'reputation', 'spf', 'dkim', 'deliverability', 'rua', 'spoofing'] },
    { id: 'doc-extractor',    title: t('manual.docExtractor', 'Document Extractor'),        nav: { tab: 'docextractor', label: t('manual.openSection', 'Open') },                          keywords: ['document', 'extract', 'excel', 'pdf', 'word', 'field', 'schema', 'invoice', 'contract'] },
    { id: 'morning-briefing', title: t('manual.morningBriefing', 'Morning Briefing'),       nav: { tab: 'briefing',     label: t('manual.openSection', 'Open') },                          keywords: ['briefing', 'morning', 'digest', 'daily', 'summary', 'workflows', 'attention', 'automation'] },
    { id: 'resizable-panels', title: t('manual.resizablePanels', 'Resizable Panels'),       keywords: ['resize', 'panel', 'drag', 'width', 'layout', 'sidebar'] },
    { id: 'nav-wrapping',     title: t('manual.navWrapping', 'Adaptive Navigation'),        keywords: ['navigation', 'tabs', 'wrap', 'narrow', 'responsive', 'header', 'categories'] },
    { id: 'provider-matrix',  title: t('manual.providerMatrix', 'Provider Matrix'),         nav: { tab: 'ai', label: t('manual.openSection', 'Open') }, keywords: ['provider', 'matrix', 'model picker', 'api', 'health', 'verify', 'image generation'] },
    { id: 'debug-context',    title: t('manual.debugContext', 'Debug Context Panel'),       keywords: ['debug', 'context', 'error', 'warning', 'attach', 'popover', 'diagnostics'] },
    { id: 'journal',         title: t('manual.journal',        'Decision Journal'),           nav: { tab: 'journal',        label: t('manual.openSection', 'Open') }, keywords: ['journal', 'decision', 'archaeology', 'timeline', 'annotation', 'export', 'training'] },
    { id: 'skills',          title: t('manual.skills',         'AI Skill Builder'),           nav: { tab: 'skills',         label: t('manual.openSection', 'Open') }, keywords: ['skill', 'builder', 'compile', 'register', 'sandbox', 'template', 'validate', 'artifact'] },
    { id: 'orchestra',       title: t('manual.orchestra',      'Orchestra Mode'),             nav: { tab: 'orchestra',      label: t('manual.openSection', 'Open') }, keywords: ['orchestra', 'researcher', 'writer', 'critic', 'publisher', 'sequential', 'roles'] },
    { id: 'swarm',           title: t('manual.swarm',          'Swarm Mode'),                 nav: { tab: 'swarm',          label: t('manual.openSection', 'Open') }, keywords: ['swarm', 'parallel', 'branches', 'conductor', 'verifier', 'quality score', 'optimize'] },
    { id: 'execution-intel', title: t('manual.executionIntel', 'Execution Intelligence'),     nav: { tab: 'execution',      label: t('manual.openSection', 'Open') }, keywords: ['execution', 'diff', 'simulate', 'provenance', 'confidence', 'knowledge graph', 'contracts'] },
    { id: 'scheduler',       title: t('manual.scheduler',      'Workflow Scheduler'),         nav: { tab: 'scheduler',      label: t('manual.openSection', 'Open') }, keywords: ['scheduler', 'cron', 'schedule', 'calendar', 'approval', 'budget', 'model policy'] },
    { id: 'multiapp',        title: t('manual.multiApp',       'Multi-App Pipeline'),         nav: { tab: 'multiapp',       label: t('manual.openSection', 'Open') }, keywords: ['multiapp', 'pipeline', 'chain', 'external', 'worker', 'template', 'sha-256'] },
    { id: 'folder-watchers', title: t('manual.folderWatchers', 'Folder Watchers'),            nav: { tab: 'folderwatchers', label: t('manual.openSection', 'Open') }, keywords: ['folder', 'watch', 'monitor', 'inbox', 'trigger', 'pipeline', 'automatic', 'drop'] },
    { id: 'growth',          title: t('manual.growth',         'Growth & Content Pipelines'), nav: { tab: 'growth',         label: t('manual.openSection', 'Open') }, keywords: ['seo', 'content', 'repurpose', 'newsletter', 'linkedin', 'twitter', 'growth'] },
    { id: 'knowledge',       title: t('manual.knowledge',      'Knowledge Base'),             nav: { tab: 'knowledge',      label: t('manual.openSection', 'Open') }, keywords: ['knowledge', 'rag', 'search', 'document', 'index', 'chat', 'research', 'citation'] },
    { id: 'translation',     title: t('manual.translation',    'Offline Translation'),        nav: { tab: 'translation',    label: t('manual.openSection', 'Open') }, keywords: ['translation', 'translate', 'offline', 'language', 'argostranslate', 'detect'] },
    { id: 'external-apps',   title: t('manual.externalApps',   'External Apps Registry'),     nav: { tab: 'apps',           label: t('manual.openSection', 'Open') }, keywords: ['apps', 'external', 'ffmpeg', 'blender', 'cli', 'capability', 'contract', 'registry'] },
    { id: 'bridge',          title: t('manual.bridge',         'Bridge Agent'),               nav: { tab: 'bridge',         label: t('manual.openSection', 'Open') }, keywords: ['bridge', 'relay', 'openai', 'remote', 'node', 'distributed', 'compute'] },
    { id: 'mcp',             title: t('manual.mcp',            'MCP Server Integration'),     nav: { tab: 'mcp',            label: t('manual.openSection', 'Open') }, keywords: ['mcp', 'model context protocol', 'tools', 'postgres', 'github', 'slack', 'server'] },
    { id: 'openrouter',      title: t('manual.openRouter',     'OpenRouter Catalog'),         nav: { tab: 'openrouter',     label: t('manual.openSection', 'Open') }, keywords: ['openrouter', 'catalog', 'sync', 'models', 'pricing', 'context', 'browse'] },
    { id: 'troubleshooting',  title: t('manual.troubleshooting', 'Troubleshooting'),        keywords: ['error', 'fix', 'problem', 'stuck', 'broken', 'not working', 'failed', 'crash'] },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t]);
  const [search, setSearch] = useState('');
  const [activeId, setActiveId] = useState('welcome');
  const contentRef = useRef<HTMLDivElement>(null);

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
              <div className="manual-section-body" dangerouslySetInnerHTML={{ __html: manualBody[c.id] ?? '' }} />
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


