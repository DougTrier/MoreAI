// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * TranslationWorkspace.tsx — Phase 16: Real-Time AI Translation
 * ==============================================================
 * Offline AI translation powered by argostranslate via a local Python server.
 * All translation happens on-device — no internet required after pack download.
 *
 * Tabs:
 *   Translate  — text-to-text with auto-detect and swap
 *   Document   — translate plain-text or Markdown files
 *   Language Packs — install new language pairs
 *   History    — past translation log
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { useTranslation } from '../i18n';
import './TranslationWorkspace.css';

type TabId = 'translate' | 'document' | 'packs' | 'history';
type ServerStatus = 'unknown' | 'starting' | 'ready' | 'error';

interface LangPair     { from_code: string; from_name: string; to_code: string; to_name: string; }
interface AvailablePack { from_code: string; from_name: string; to_code: string; to_name: string; size_mb: number; }
interface TranslationRecord {
  id: string; source_text: string; translated: string;
  from_lang: string; to_lang: string; char_count: number; created_at: string;
}

const COMMON_LANGS = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'ar', name: 'Arabic' },
  { code: 'ru', name: 'Russian' },
  { code: 'hi', name: 'Hindi' },
  { code: 'nl', name: 'Dutch' },
  { code: 'pl', name: 'Polish' },
  { code: 'sv', name: 'Swedish' },
  { code: 'tr', name: 'Turkish' },
];

export default function TranslationWorkspace() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<TabId>('translate');
  const [status, setStatus]   = useState<ServerStatus>('unknown');
  const [statusMsg, setStatusMsg] = useState('Not started');
  const [error, setError]     = useState<string | null>(null);

  // Server startup listener
  useEffect(() => {
    const unlisten = listen<{ msg: string }>('translation:progress', e => {
      setStatusMsg(e.payload.msg);
      if (e.payload.msg.includes('ready')) setStatus('ready');
    });
    return () => { unlisten.then(f => f()); };
  }, []);

  const startServer = useCallback(async () => {
    setStatus('starting');
    setError(null);
    try {
      await invoke('ensure_translation_server');
      setStatus('ready');
      setStatusMsg('Translation engine ready');
    } catch (e) {
      setStatus('error');
      setError(String(e));
    }
  }, []);

  return (
    <div className="tr-workspace">
      <div className="tr-header">
        <div className="tr-header__text">
          <h2>{t('tr.title', 'Translation')}</h2>
          <p>{t('tr.subtitle', 'Offline AI translation — 100+ language pairs, no internet required')}</p>
        </div>
        <div className="tr-tabs">
          {(['translate','document','packs','history'] as TabId[]).map(tabId => (
            <button key={tabId} className={`tr-tab${tab===tabId?' tr-tab--active':''}`} onClick={() => setTab(tabId)}>
              {tabId === 'translate' ? t('tr.tabTranslate', 'Translate') : tabId === 'document' ? t('tr.tabDocument', 'Document') : tabId === 'packs' ? t('tr.tabPacks', 'Language Packs') : t('tr.tabHistory', 'History')}
            </button>
          ))}
        </div>
      </div>

      <div className="tr-body">
        {tab === 'translate' && (
          <TranslateTab status={status} onStart={startServer} error={error} onError={setError} />
        )}
        {tab === 'document' && (
          <DocumentTab status={status} onStart={startServer} error={error} onError={setError} />
        )}
        {tab === 'packs' && (
          <PacksTab status={status} onStart={startServer} error={error} onError={setError} />
        )}
        {tab === 'history' && <HistoryTab />}
      </div>

      <div className="tr-status-bar">
        <span className={`tr-status-dot${status==='ready'?' tr-status-dot--ready':status==='starting'?' tr-status-dot--starting':status==='error'?' tr-status-dot--error':''}`} />
        <span>{statusMsg}</span>
        {status === 'unknown' && (
          <button className="tr-btn tr-btn--sm tr-btn--primary" onClick={startServer}>
            {t('tr.startEngine', 'Start Engine')}
          </button>
        )}
      </div>
    </div>
  );
}

// ── Translate Tab ─────────────────────────────────────────────────────────────

function TranslateTab({ status, onStart, error, onError }: {
  status: ServerStatus;
  onStart: () => void;
  error: string | null;
  onError: (e: string | null) => void;
}) {
  const { t } = useTranslation();
  const [fromLang, setFromLang] = useState('en');
  const [toLang,   setToLang]   = useState('es');
  const [source,   setSource]   = useState('');
  const [output,   setOutput]   = useState('');
  const [detected, setDetected] = useState<string | null>(null);
  const [busy,     setBusy]     = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const doTranslate = useCallback(async (text: string) => {
    if (!text.trim()) { setOutput(''); return; }
    if (status !== 'ready') { await onStart(); }
    setBusy(true);
    onError(null);
    try {
      const res = await invoke<{ translated_text: string; source_lang: string }>('translate_text', {
        text, fromLang, toLang,
      });
      setOutput(res.translated_text);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }, [fromLang, toLang, status, onStart, onError]);

  // Auto-detect on source change
  const handleSourceChange = (val: string) => {
    setSource(val);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (val.length > 20 && status === 'ready') {
      debounceRef.current = setTimeout(async () => {
        try {
          const r = await invoke<{ lang_code: string }>('detect_language', { text: val });
          if (r.lang_code !== 'unknown') setDetected(r.lang_code);
        } catch {}
      }, 600);
    }
  };

  const swap = () => {
    setFromLang(toLang);
    setToLang(fromLang);
    setSource(output);
    setOutput(source);
  };

  const copyOutput = () => { if (output) navigator.clipboard.writeText(output); };

  return (
    <div className="tr-translate">
      {error && <div className="tr-error">{error}</div>}

      <div className="tr-lang-bar">
        <span className="tr-lang-label">{t('tr.fromLabel', 'From')}</span>
        <select className="tr-select" value={fromLang} onChange={e => setFromLang(e.target.value)}>
          {COMMON_LANGS.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
        </select>
        <button className="tr-btn tr-btn--ghost" onClick={swap} title={t('tr.swapTitle', 'Swap languages')}>⇄</button>
        <span className="tr-lang-label">{t('tr.toLabel', 'To')}</span>
        <select className="tr-select" value={toLang} onChange={e => setToLang(e.target.value)}>
          {COMMON_LANGS.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
        </select>
        {detected && detected !== fromLang && (
          <span className="tr-detect-hint">
            {t('tr.detected', 'Detected:')} {COMMON_LANGS.find(l => l.code === detected)?.name ?? detected}
            {' '}
            <button className="tr-btn tr-btn--sm tr-btn--ghost"
              onClick={() => { setFromLang(detected); setDetected(null); }}>
              {t('tr.useDetected', 'Use')}
            </button>
          </span>
        )}
      </div>

      <div className="tr-panels">
        <div className="tr-panel">
          <span className="tr-panel__label">{t('tr.sourcePanelLabel', 'Source text')}</span>
          <textarea
            className="tr-panel__textarea"
            placeholder={t('tr.sourcePlaceholder', 'Type or paste text to translate…')}
            value={source}
            onChange={e => handleSourceChange(e.target.value)}
          />
        </div>
        <div className="tr-panel">
          <span className="tr-panel__label">{t('tr.outputPanelLabel', 'Translation')}{busy ? ' …' : ''}</span>
          <textarea
            className="tr-panel__textarea tr-panel__textarea--output"
            readOnly
            value={output}
            placeholder={t('tr.outputPlaceholder', 'Translation will appear here')}
          />
        </div>
      </div>

      <div className="tr-action-row">
        <button
          className="tr-btn tr-btn--primary"
          disabled={!source.trim() || busy}
          onClick={() => doTranslate(source)}
        >
          {t('tr.translateBtn', 'Translate')}
        </button>
        <button className="tr-btn tr-btn--ghost" disabled={!output} onClick={copyOutput}>
          {t('tr.copyBtn', 'Copy')}
        </button>
        <button className="tr-btn tr-btn--ghost" disabled={!source} onClick={() => { setSource(''); setOutput(''); setDetected(null); }}>
          {t('tr.clearBtn', 'Clear')}
        </button>
        <span className="tr-char-count">{source.length} {t('tr.charCount', 'chars')}</span>
      </div>
    </div>
  );
}

// ── Document Tab ──────────────────────────────────────────────────────────────

interface DocResult { out_path: string; source_preview: string; translated_content: string; }

function DocumentTab({ status, onStart, error, onError }: {
  status: ServerStatus;
  onStart: () => void;
  error: string | null;
  onError: (e: string | null) => void;
}) {
  const { t } = useTranslation();
  const [filePath, setFilePath] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState('');
  const [fromLang, setFromLang] = useState('en');
  const [toLang,   setToLang]   = useState('es');
  const [translated, setTranslated] = useState('');
  const [outPath, setOutPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const openFile = async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: 'Text Documents', extensions: ['txt', 'md', 'rst', 'csv'] }],
      });
      if (typeof selected === 'string') {
        setFilePath(selected);
        setFilePreview('');
        setTranslated('');
        setOutPath(null);
      }
    } catch (e) { onError(String(e)); }
  };

  const doTranslate = async () => {
    if (!filePath) return;
    if (status !== 'ready') await onStart();
    setBusy(true);
    onError(null);
    try {
      const res = await invoke<DocResult>('translate_document', { filePath, fromLang, toLang });
      setFilePreview(res.source_preview);
      setTranslated(res.translated_content);
      setOutPath(res.out_path);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tr-document">
      {error && <div className="tr-error">{error}</div>}

      <div className="tr-doc-toolbar">
        <button className="tr-btn tr-btn--ghost" onClick={openFile}>{t('tr.openFileBtn', 'Open File')}</button>
        <select className="tr-select" value={fromLang} onChange={e => setFromLang(e.target.value)}>
          {COMMON_LANGS.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
        </select>
        <span style={{ color: 'var(--tr-text-dim)' }}>→</span>
        <select className="tr-select" value={toLang} onChange={e => setToLang(e.target.value)}>
          {COMMON_LANGS.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
        </select>
        <button
          className="tr-btn tr-btn--primary"
          disabled={!filePath || busy}
          onClick={doTranslate}
        >
          {busy ? t('tr.translatingFile', 'Translating…') : t('tr.translateFileBtn', 'Translate File')}
        </button>
        {outPath && <span className="tr-file-path">{t('tr.savedFile', 'Saved:')} {outPath.split(/[/\\]/).pop()}</span>}
      </div>

      <div className="tr-doc-panels">
        <div className="tr-doc-panel">
          <span className="tr-doc-panel__label">
            {filePath ? filePath.split(/[/\\]/).pop() : t('tr.sourcePanel', 'Source')}
          </span>
          {filePath && !filePreview ? (
            <div className="tr-doc-panel__content" style={{ color: 'var(--tr-text-dim)', fontStyle: 'italic' }}>
              {filePath.split(/[/\\]/).pop()} {t('tr.clickToTranslate', 'selected — click Translate File to begin.')}
            </div>
          ) : filePreview ? (
            <div className="tr-doc-panel__content">{filePreview}</div>
          ) : (
            <div className="tr-drop-zone" onClick={openFile}>
              <span className="tr-drop-zone__icon">📄</span>
              <span className="tr-drop-zone__text">{t('tr.dropZoneText', 'Click to open a document')}</span>
              <span className="tr-drop-zone__hint">{t('tr.dropZoneHint', 'Supports .txt, .md, .rst, .csv')}</span>
            </div>
          )}
        </div>
        <div className="tr-doc-panel">
          <span className="tr-doc-panel__label">{t('tr.translationPanel', 'Translation')}</span>
          <div className="tr-doc-panel__content">
            {translated || (busy ? t('tr.translating', 'Translating…') : t('tr.translationWillAppear', 'Translation will appear here'))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Language Packs Tab ────────────────────────────────────────────────────────

function PacksTab({ status, onStart, error, onError }: {
  status: ServerStatus;
  onStart: () => void;
  error: string | null;
  onError: (e: string | null) => void;
}) {
  const { t } = useTranslation();
  const [installed, setInstalled] = useState<LangPair[]>([]);
  const [available, setAvailable] = useState<AvailablePack[]>([]);
  const [fromCode, setFromCode] = useState('en');
  const [toCode,   setToCode]   = useState('es');
  const [installing, setInstalling] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (status !== 'ready') return;
    setLoading(true);
    try {
      const [inst, avail] = await Promise.all([
        invoke<LangPair[]>('list_installed_packs'),
        invoke<AvailablePack[]>('list_available_packs'),
      ]);
      setInstalled(inst);
      setAvailable(avail);
    } catch (e) { onError(String(e)); }
    finally { setLoading(false); }
  }, [status, onError]);

  useEffect(() => { if (status === 'ready') load(); }, [status, load]);

  const handleInstall = async () => {
    if (status !== 'ready') await onStart();
    setInstalling(true);
    onError(null);
    try {
      await invoke('install_language_pack', { fromCode, toCode });
      await load();
    } catch (e) { onError(String(e)); }
    finally { setInstalling(false); }
  };

  const uniqueLangs = Array.from(new Set(available.map(p => p.from_code))).sort();

  return (
    <div className="tr-packs">
      {error && <div className="tr-error">{error}</div>}
      {status !== 'ready' && (
        <div className="tr-info">
          {t('tr.startEngineFirst', 'Start the translation engine first to manage language packs.')}
          <button className="tr-btn tr-btn--sm tr-btn--primary" style={{ marginLeft: 10 }} onClick={onStart}>
            {t('tr.startEngine', 'Start Engine')}
          </button>
        </div>
      )}

      <div>
        <div className="tr-packs__section-title">
          {t('tr.installedPacks', 'Installed Packs')} ({loading ? '…' : installed.length})
        </div>
        <div className="tr-packs__installed" style={{ maxHeight: 220 }}>
          {installed.length === 0 && !loading && (
            <div style={{ color: 'var(--tr-text-dim)', fontSize: '0.82rem', padding: '20px 0' }}>
              {t('tr.noPacksInstalled', 'No language packs installed. Install one below.')}
            </div>
          )}
          {installed.map((p, i) => (
            <div key={i} className="tr-pack-row">
              <span className="tr-pack-row__langs">{p.from_name} → {p.to_name}</span>
              <span className="tr-pack-row__codes">{p.from_code} → {p.to_code}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="tr-install-form">
        <span className="tr-install-form__label">{t('tr.installNewPack', 'Install new pack:')}</span>
        <select className="tr-select" value={fromCode} onChange={e => setFromCode(e.target.value)}>
          {(uniqueLangs.length > 0 ? uniqueLangs : COMMON_LANGS.map(l => l.code)).map(code => {
            const name = available.find(p => p.from_code === code)?.from_name
              ?? COMMON_LANGS.find(l => l.code === code)?.name ?? code;
            return <option key={code} value={code}>{name}</option>;
          })}
        </select>
        <span style={{ color: 'var(--tr-text-dim)' }}>→</span>
        <select className="tr-select" value={toCode} onChange={e => setToCode(e.target.value)}>
          {available.filter(p => p.from_code === fromCode).map(p => (
            <option key={p.to_code} value={p.to_code}>
              {p.to_name} ({p.size_mb > 0 ? `${p.size_mb} MB` : '~100 MB'})
            </option>
          ))}
        </select>
        <button
          className="tr-btn tr-btn--primary"
          disabled={installing || !toCode}
          onClick={handleInstall}
        >
          {installing ? t('tr.installing', 'Installing…') : t('tr.installPack', 'Install Pack')}
        </button>
      </div>

      <div style={{ fontSize: '0.75rem', color: 'var(--tr-text-dim)' }}>
        {t('tr.packsNote', 'Language packs download once and work fully offline. Each pack is ~100–200 MB. Stored in AppData — no re-download per session.')}
      </div>
    </div>
  );
}

// ── History Tab ───────────────────────────────────────────────────────────────

function HistoryTab() {
  const { t } = useTranslation();
  const [records, setRecords] = useState<TranslationRecord[]>([]);

  useEffect(() => {
    invoke<TranslationRecord[]>('get_translation_history')
      .then(setRecords)
      .catch(() => {});
  }, []);

  const fmt = (iso: string) => {
    try { return new Date(iso).toLocaleString(); } catch { return iso; }
  };

  return (
    <div className="tr-history">
      {records.length === 0 && (
        <div style={{ textAlign: 'center', color: 'var(--tr-text-dim)', paddingTop: 60, fontSize: '0.85rem' }}>
          {t('tr.noHistory', 'No translation history yet.')}
        </div>
      )}
      {records.map(r => (
        <div key={r.id} className="tr-history-row">
          <div className="tr-history-row__meta">
            <span className="tr-history-row__badge">{r.from_lang} → {r.to_lang}</span>
            <span>{r.char_count.toLocaleString()} chars</span>
            <span style={{ marginLeft: 'auto' }}>{fmt(r.created_at)}</span>
          </div>
          <div className="tr-history-row__source">{r.source_text}</div>
          <div className="tr-history-row__translated">{r.translated}</div>
        </div>
      ))}
    </div>
  );
}
