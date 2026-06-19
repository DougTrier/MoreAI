// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// KnowledgeWorkspace.tsx — Phase 15: Personal Knowledge Base

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { type ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import ModelSelect from './ModelSelect';
import './KnowledgeWorkspace.css';
import { useTranslation } from '../i18n';

interface KnowledgeFile {
  file_id: string;
  file_path: string;
  title: string;
  size_bytes: number;
  word_count: number;
  indexed_at: string;
  file_hash: string;
}

interface IndexStats {
  file_count: number;
  word_count: number;
  last_indexed_at: string | null;
}

interface SearchResult {
  file_id: string;
  file_path: string;
  title: string;
  snippet: string;
  rank: number;
}

interface RagCitation {
  file_path: string;
  title: string;
  snippet: string;
}

interface RagAnswer {
  answer: string;
  citations: RagCitation[];
  chunk_count: number;
}

interface ResearchReport {
  summary: string;
  key_findings: string[];
  sources_used: string[];
  gaps_identified: string[];
  markdown_report: string;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  citations?: RagCitation[];
}

type KBTab = 'chat' | 'search' | 'library' | 'research';

// ─── Component ────────────────────────────────────────────────────────────────

export default function KnowledgeWorkspace() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<KBTab>('chat');
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [modelId, setModelId] = useState('');
  const [stats, setStats] = useState<IndexStats>({ file_count: 0, word_count: 0, last_indexed_at: null });

  useEffect(() => {
    invoke<ModelRecord[]>('list_models').catch(() => []).then(all => {
      // Knowledge chat/research uses LLM text generation; the shared selector
      // keeps stale local/API rows out of the default RAG model picker.
      const f = filterSelectableModels(all, { purpose: 'chat' });
      setModels(f);
      if (f.length > 0) setModelId(f[0].id);
    });
    refreshStats();
  }, []);

  const refreshStats = useCallback(async () => {
    const s = await invoke<IndexStats>('get_knowledge_stats').catch(() => ({ file_count: 0, word_count: 0, last_indexed_at: null }));
    setStats(s);
  }, []);

  return (
    <div className="kb-workspace">
      <div className="kb-header">
        <div className="kb-header__text">
          <h2>{t('kb.title', 'Knowledge Base')}</h2>
          <p>{t('kb.subtitle', 'Index documents · Chat with your files · Semantic search · Research reports')}</p>
        </div>
        <div className="kb-header__right">
          <div className="kb-stats">
            <span>{stats.file_count.toLocaleString()} {t('kb.files', 'files')}</span>
            <span>·</span>
            <span>{(stats.word_count / 1000).toFixed(1)}k {t('kb.words', 'words')}</span>
          </div>
          <ModelSelect
            className="kb-model-select"
            models={models}
            value={modelId}
            onChange={setModelId}
            filterKinds={['chat', 'reasoning']}
          />
        </div>
        <nav className="kb-tabs">
          {([
            ['chat',     '💬', t('kb.tabChat', 'Chat')],
            ['search',   '⌕',  t('kb.tabSearch', 'Search')],
            ['library',  '📂', t('kb.tabLibrary', 'Library')],
            ['research', '🔬', t('kb.tabResearch', 'Research')],
          ] as [KBTab, string, string][]).map(([id, icon, label]) => (
            <button key={id} className={`kb-tab ${tab === id ? 'kb-tab--active' : ''}`} onClick={() => setTab(id)}>
              {icon} {label}
            </button>
          ))}
        </nav>
      </div>

      <div className="kb-body">
        {tab === 'chat'     && <ChatTab     modelId={modelId} onIngest={refreshStats} />}
        {tab === 'search'   && <SearchTab   />}
        {tab === 'library'  && <LibraryTab  onIngest={refreshStats} />}
        {tab === 'research' && <ResearchTab modelId={modelId} />}
      </div>
    </div>
  );
}

// ─── Chat Tab (15B RAG) ───────────────────────────────────────────────────────

function ChatTab({ modelId, onIngest }: { modelId: string; onIngest: () => void }) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ingesting, setIngesting] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function send() {
    if (!input.trim() || !modelId || loading) return;
    const question = input.trim();
    setInput('');
    setError(null);
    setMessages(prev => [...prev, { role: 'user', content: question }]);
    setLoading(true);
    try {
      const result = await invoke<RagAnswer>('rag_chat', { question, modelId, maxChunks: 5 });
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: result.answer,
        citations: result.citations,
      }]);
    } catch (e: any) {
      setError(typeof e === 'string' ? e : e?.message ?? 'Error');
    } finally {
      setLoading(false);
    }
  }

  async function addFiles() {
    try {
      const selected = await dialogOpen({
        multiple: true,
        filters: [{ name: 'Documents', extensions: ['txt','md','html','htm','docx','csv','json','ts','tsx','js','jsx','py','rs','go','java','c','cpp','cs'] }],
      });
      if (!selected) return;
      const files = Array.isArray(selected) ? selected : [selected];
      setIngesting(true);
      let indexed = 0;
      for (const f of files) {
        const result = await invoke<any>('ingest_document', { filePath: f }).catch(() => null);
        if (result && !result.skipped) indexed++;
      }
      onIngest();
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: `Indexed ${indexed} new file${indexed !== 1 ? 's' : ''}. You can now ask questions about your documents.`,
      }]);
    } catch {} finally {
      setIngesting(false);
    }
  }

  return (
    <div className="kb-chat">
      <div className="kb-chat__messages">
        {messages.length === 0 && (
          <div className="kb-chat__empty">
            <div className="kb-chat__empty-icon">📚</div>
            <p>{t('kb.chatEmptyPrompt', 'Ask a question about your indexed documents.')}</p>
            <p className="kb-chat__empty-hint">{t('kb.chatEmptyHint', 'Add files below or use the Library tab to index your documents first.')}</p>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={`kb-message kb-message--${msg.role}`}>
            <div className="kb-message__bubble">
              <pre className="kb-message__text">{msg.content}</pre>
            </div>
            {msg.citations && msg.citations.length > 0 && (
              <div className="kb-citations">
                {msg.citations.map((c, ci) => (
                  <div key={ci} className="kb-citation">
                    <span className="kb-citation__num">[{ci + 1}]</span>
                    <span className="kb-citation__title">{c.title}</span>
                    <span className="kb-citation__snip">{c.snippet.slice(0, 100)}…</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
        {loading && (
          <div className="kb-message kb-message--assistant">
            <div className="kb-message__bubble kb-message__bubble--loading">
              <span className="kb-loading-dot" /><span className="kb-loading-dot" /><span className="kb-loading-dot" />
            </div>
          </div>
        )}
        {error && <div className="kb-error">{error}</div>}
        <div ref={bottomRef} />
      </div>

      <div className="kb-chat__input-area">
        <button className="kb-btn kb-btn--ghost kb-btn--sm" onClick={addFiles} disabled={ingesting} title={t('kb.addFilesTitle', 'Add files to knowledge base')}>
          {ingesting ? '⟳' : '+'} {t('kb.addFiles', 'Add Files')}
        </button>
        <textarea
          className="kb-chat__input"
          rows={2}
          placeholder={t('kb.chatInputPlaceholder', 'Ask a question about your documents…')}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }}}
        />
        <button className="kb-btn kb-btn--send" disabled={!input.trim() || !modelId || loading} onClick={send}>{t('kb.send', 'Send')}</button>
      </div>
    </div>
  );
}

// ─── Search Tab (15C Semantic Search) ────────────────────────────────────────

function SearchTab() {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);

  async function search() {
    if (!query.trim()) return;
    setLoading(true); setSearched(true);
    try {
      const res = await invoke<SearchResult[]>('query_knowledge_index', { query, limit: 20 });
      setResults(res);
    } catch {} finally {
      setLoading(false);
    }
  }

  return (
    <div className="kb-search">
      <div className="kb-search__bar">
        <input
          className="kb-search__input"
          placeholder={t('kb.searchPlaceholder', 'Search your knowledge base…')}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && search()}
        />
        <button className="kb-btn kb-btn--primary" disabled={!query.trim() || loading} onClick={search}>
          {loading ? t('kb.searching', 'Searching…') : t('kb.search', 'Search')}
        </button>
      </div>

      {searched && results.length === 0 && !loading && (
        <div className="kb-empty">{t('kb.noResults', 'No results found for')} "{query}". {t('kb.noResultsHint', 'Try different keywords or index more files.')}</div>
      )}

      <div className="kb-results">
        {results.map(r => (
          <div key={r.file_id} className="kb-result-card">
            <div className="kb-result-card__title">{r.title}</div>
            <div className="kb-result-card__path">{r.file_path}</div>
            <div className="kb-result-card__snippet">{r.snippet}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Library Tab (15A Ingestion) ──────────────────────────────────────────────

function LibraryTab({ onIngest }: { onIngest: () => void }) {
  const { t } = useTranslation();
  const [files, setFiles] = useState<KnowledgeFile[]>([]);
  const [filter, setFilter] = useState('');
  const [ingesting, setIngesting] = useState(false);
  const [indexingDir, setIndexingDir] = useState(false);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const load = useCallback(async () => {
    const f = await invoke<KnowledgeFile[]>('list_indexed_files', { titleFilter: filter || null }).catch(() => []);
    setFiles(f);
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  async function addFiles() {
    try {
      const selected = await dialogOpen({
        multiple: true,
        filters: [{ name: 'Documents', extensions: ['txt','md','html','htm','docx','csv','json','ts','tsx','js','jsx','py','rs','go','java','c','cpp','cs','yaml','toml'] }],
      });
      if (!selected) return;
      const fileList = Array.isArray(selected) ? selected : [selected];
      setIngesting(true); setLastResult(null);
      let indexed = 0, skipped = 0;
      for (const f of fileList) {
        const r = await invoke<any>('ingest_document', { filePath: f }).catch(() => null);
        if (r) {
          if (r.skipped) skipped++;
          else indexed++;
        }
      }
      setLastResult(`${indexed} indexed, ${skipped} skipped`);
      await load(); onIngest();
    } catch {} finally { setIngesting(false); }
  }

  async function addFolder() {
    try {
      const selected = await dialogOpen({ directory: true, multiple: false });
      if (typeof selected !== 'string') return;
      setIndexingDir(true); setLastResult(null);
      const result = await invoke<any>('index_workspace_directory', { dirPath: selected });
      setLastResult(`${result.indexed} indexed, ${result.skipped} skipped (${result.duration_ms}ms)`);
      await load(); onIngest();
    } catch {} finally { setIndexingDir(false); }
  }

  async function removeFile(path: string) {
    await invoke('remove_indexed_file', { filePath: path }).catch(() => null);
    await load(); onIngest();
  }

  const fmt = (bytes: number) => bytes < 1024 ? `${bytes}B` : bytes < 1048576 ? `${(bytes/1024).toFixed(1)}KB` : `${(bytes/1048576).toFixed(1)}MB`;

  return (
    <div className="kb-library">
      <div className="kb-library__toolbar">
        <button className="kb-btn kb-btn--primary" onClick={addFiles} disabled={ingesting}>
          {ingesting ? t('kb.indexing', 'Indexing…') : t('kb.addFilesBtn', '+ Add Files')}
        </button>
        <button className="kb-btn" onClick={addFolder} disabled={indexingDir}>
          {indexingDir ? t('kb.indexing', 'Indexing…') : t('kb.addFolderBtn', '+ Add Folder')}
        </button>
        <input
          className="kb-filter"
          placeholder={t('kb.filterByTitle', 'Filter by title…')}
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
        {lastResult && <span className="kb-last-result">{lastResult}</span>}
      </div>

      {files.length === 0 ? (
        <div className="kb-empty">{t('kb.noFilesIndexed', 'No files indexed yet. Add files or a folder to get started.')}</div>
      ) : (
        <div className="kb-file-list">
          <div className="kb-file-list__header">
            <span>{t('kb.colFile', 'File')}</span>
            <span>{t('kb.colWords', 'Words')}</span>
            <span>{t('kb.colSize', 'Size')}</span>
            <span>{t('kb.colIndexed', 'Indexed')}</span>
            <span />
          </div>
          {files.map(f => (
            <div key={f.file_id} className="kb-file-row">
              <div className="kb-file-row__name" title={f.file_path}>{f.title}</div>
              <div className="kb-file-row__meta">{f.word_count.toLocaleString()}</div>
              <div className="kb-file-row__meta">{fmt(f.size_bytes)}</div>
              <div className="kb-file-row__meta">{f.indexed_at.slice(0, 10)}</div>
              <button className="kb-btn kb-btn--danger kb-btn--sm" onClick={() => removeFile(f.file_path)}>✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Research Tab (15D Research Agent) ───────────────────────────────────────

function ResearchTab({ modelId }: { modelId: string }) {
  const { t } = useTranslation();
  const [question, setQuestion] = useState('');
  const [kbOnly, setKbOnly] = useState(true);
  const [report, setReport] = useState<ResearchReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  async function run() {
    if (!question.trim() || !modelId) return;
    setLoading(true); setError(null); setReport(null);
    try {
      const r = await invoke<ResearchReport>('research_agent', { question, modelId, kbOnly });
      setReport(r);
    } catch (e: any) {
      setError(typeof e === 'string' ? e : e?.message ?? 'Research failed');
    } finally {
      setLoading(false);
    }
  }

  async function saveReport() {
    if (!report) return;
    try {
      const path = await invoke<string>('save_writing_document', {
        content: report.markdown_report,
        title: question.slice(0, 50),
        format: 'md',
      });
      alert(`Saved to: ${path}`);
    } catch (e: any) { setError(String(e)); }
  }

  return (
    <div className="kb-research">
      <div className="kb-research__setup">
        <div className="kb-field">
          <label>{t('kb.researchQuestion', 'Research Question')}</label>
          <textarea
            className="kb-textarea"
            rows={3}
            placeholder={t('kb.researchQuestionPlaceholder', 'e.g. What are the main security considerations when designing a multi-tenant SaaS architecture?')}
            value={question}
            onChange={e => setQuestion(e.target.value)}
          />
        </div>
        <div className="kb-research__options">
          <label className="kb-checkbox">
            <input type="checkbox" checked={kbOnly} onChange={e => setKbOnly(e.target.checked)} />
            {t('kb.localKbOnly', 'Local KB only (no web search)')}
          </label>
        </div>
        <button className="kb-btn kb-btn--primary" disabled={!question.trim() || !modelId || loading} onClick={run}>
          {loading ? t('kb.researching', 'Researching…') : t('kb.runResearchAgent', '🔬 Run Research Agent')}
        </button>
        {error && <div className="kb-error">{error}</div>}
      </div>

      {report && (
        <div className="kb-report">
          <div className="kb-report__toolbar">
            <span className="kb-report__title">{t('kb.researchReport', 'Research Report')}</span>
            <button className="kb-btn kb-btn--sm" onClick={() => setShowRaw(!showRaw)}>{showRaw ? t('kb.formatted', 'Formatted') : t('kb.rawMarkdown', 'Raw Markdown')}</button>
            <button className="kb-btn kb-btn--sm" onClick={saveReport}>{t('kb.saveMd', 'Save .md')}</button>
            <button className="kb-btn kb-btn--sm" onClick={() => navigator.clipboard.writeText(report.markdown_report)}>{t('kb.copy', 'Copy')}</button>
          </div>

          {showRaw ? (
            <pre className="kb-report__raw">{report.markdown_report}</pre>
          ) : (
            <div className="kb-report__formatted">
              {report.summary && (
                <section className="kb-report__section">
                  <h3>{t('kb.summary', 'Summary')}</h3>
                  <p>{report.summary}</p>
                </section>
              )}
              {report.key_findings.length > 0 && (
                <section className="kb-report__section">
                  <h3>{t('kb.keyFindings', 'Key Findings')}</h3>
                  <ul>{report.key_findings.map((f, i) => <li key={i}>{f}</li>)}</ul>
                </section>
              )}
              {report.gaps_identified.length > 0 && (
                <section className="kb-report__section">
                  <h3>{t('kb.knowledgeGaps', 'Knowledge Gaps')}</h3>
                  <ul>{report.gaps_identified.map((g, i) => <li key={i}>{g}</li>)}</ul>
                </section>
              )}
              {report.sources_used.length > 0 && (
                <section className="kb-report__section">
                  <h3>{t('kb.sourcesUsed', 'Sources Used')}</h3>
                  <ul>{report.sources_used.map((s, i) => <li key={i}>{s}</li>)}</ul>
                </section>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
