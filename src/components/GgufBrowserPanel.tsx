// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * GgufBrowserPanel — GGUF Model Discovery and Import
 *
 * Two tabs:
 *  1. "Local Files" — scans LM Studio, HuggingFace cache, and ~/.more_ai/models/gguf
 *     for already-downloaded .gguf files and imports them into Ollama with one click.
 *
 *  2. "Browse" — searches HuggingFace for GGUF models (same catalog as LM Studio),
 *     lets the user pick a quantization, download, and auto-import into Ollama.
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import './GgufBrowserPanel.css';

// ── Types ──────────────────────────────────────────────────────────────────────

interface LocalGgufFile {
  path: string;
  filename: string;
  display_name: string;
  size_bytes: number;
  size_mb: number;
  source: 'lmstudio' | 'huggingface_cache' | 'more_ai' | 'manual';
  already_in_ollama: boolean;
}

interface HfGgufModel {
  id: string;
  author: string;
  name: string;
  downloads: number;
  likes: number;
  description: string;
  tags: string[];
  updated_at: string;
  base_model: string | null;
}

interface HfGgufFile {
  filename: string;
  size_bytes: number | null;
  size_mb: number | null;
  quant_label: string;
  recommended: boolean;
}

interface ImportProgress {
  stage: string;
  model_name: string;
  percent: number;
  done: boolean;
  error: string | null;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function fmtSize(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb.toFixed(0)} MB`;
}

function fmtDownloads(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return String(n);
}

function sourceLabel(s: LocalGgufFile['source']): string {
  switch (s) {
    case 'lmstudio': return 'LM Studio';
    case 'huggingface_cache': return 'HuggingFace';
    case 'more_ai': return 'More AI';
    default: return 'Local';
  }
}

function toOllamaName(filename: string): string {
  return filename
    .replace(/\.gguf$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

// ── Local Files Tab ────────────────────────────────────────────────────────────

function LocalFilesTab() {
  const [files, setFiles] = useState<LocalGgufFile[]>([]);
  const [scanPaths, setScanPaths] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState<Record<string, ImportProgress>>({});
  const [editNames, setEditNames] = useState<Record<string, string>>({});

  const scan = useCallback(async () => {
    setLoading(true);
    try {
      const [results, paths] = await Promise.all([
        invoke<LocalGgufFile[]>('scan_local_gguf_files'),
        invoke<string[]>('get_lmstudio_scan_paths'),
      ]);
      setFiles(results);
      setScanPaths(paths);
    } catch (e) {
      console.error('[GgufBrowser] scan failed:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    scan();
  }, [scan]);

  useEffect(() => {
    const unsub = listen<ImportProgress>('gguf:import_progress', e => {
      const p = e.payload;
      setImporting(prev => {
        if (p.done || p.error) {
          const next = { ...prev };
          delete next[p.model_name];
          return next;
        }
        return { ...prev, [p.model_name]: p };
      });
      if (p.done) {
        // Refresh the list so already_in_ollama updates
        setTimeout(scan, 500);
      }
    });
    return () => { unsub.then(f => f()); };
  }, [scan]);

  const handleImport = async (file: LocalGgufFile) => {
    const name = editNames[file.path] ?? toOllamaName(file.filename);
    setImporting(prev => ({
      ...prev,
      [name]: { stage: 'Starting...', model_name: name, percent: 0, done: false, error: null },
    }));
    try {
      await invoke('import_gguf_to_ollama', {
        ggufPath: file.path,
        modelName: name,
      });
    } catch (e) {
      setImporting(prev => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
      alert(`Import failed: ${e}`);
    }
  };

  if (loading) {
    return <div className="gguf-loading">Scanning for GGUF files...</div>;
  }

  return (
    <div className="gguf-local">
      <div className="gguf-scan-info">
        <span className="gguf-scan-label">Scanning:</span>
        <span className="gguf-scan-paths">{scanPaths.join(', ')}</span>
        <button className="gguf-btn-secondary" onClick={scan}>↻ Rescan</button>
      </div>

      {files.length === 0 ? (
        <div className="gguf-empty">
          <p>No .gguf files found in the scanned directories.</p>
          <p className="gguf-hint">
            Download models using LM Studio, then click Rescan — they'll appear here
            and you can import them into More AI's Ollama engine with one click.
          </p>
        </div>
      ) : (
        <div className="gguf-file-list">
          {files.map(f => {
            const modelName = editNames[f.path] ?? toOllamaName(f.filename);
            const prog = importing[modelName];
            return (
              <div key={f.path} className="gguf-file-row">
                <div className="gguf-file-info">
                  <span className="gguf-file-name">{f.display_name}</span>
                  <span className="gguf-file-meta">
                    <span className={`gguf-source gguf-source-${f.source}`}>{sourceLabel(f.source)}</span>
                    <span className="gguf-size">{fmtSize(f.size_mb)}</span>
                    <span className="gguf-quant">{f.filename.match(/\.(Q[0-9_KMS]+|IQ[0-9_A-Z]+|TQ[0-9_]+|f16|f32|bf16)\./i)?.[1]?.toUpperCase() ?? 'GGUF'}</span>
                  </span>
                  <span className="gguf-path" title={f.path}>{f.path.length > 60 ? '...' + f.path.slice(-57) : f.path}</span>
                </div>

                <div className="gguf-file-action">
                  {f.already_in_ollama ? (
                    <span className="gguf-already-imported">✓ In Ollama</span>
                  ) : prog ? (
                    <div className="gguf-progress-inline">
                      <div className="gguf-progress-bar">
                        <div className="gguf-progress-fill" style={{ width: `${prog.percent}%` }} />
                      </div>
                      <span className="gguf-progress-stage">{prog.stage}</span>
                    </div>
                  ) : (
                    <>
                      <input
                        className="gguf-name-input"
                        value={modelName}
                        onChange={e => setEditNames(prev => ({ ...prev, [f.path]: e.target.value }))}
                        placeholder="Ollama model name"
                      />
                      <button className="gguf-btn-import" onClick={() => handleImport(f)}>
                        Import → Ollama
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Browse Tab ─────────────────────────────────────────────────────────────────

function BrowseTab() {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'downloads' | 'likes' | 'trending'>('downloads');
  const [models, setModels] = useState<HfGgufModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [repoFiles, setRepoFiles] = useState<Record<string, HfGgufFile[]>>({});
  const [loadingFiles, setLoadingFiles] = useState<string | null>(null);
  const [importing, setImporting] = useState<Record<string, ImportProgress>>({});

  const search = useCallback(async (q: string, s: string, p: number, append = false) => {
    setLoading(true);
    try {
      const results = await invoke<HfGgufModel[]>('search_hf_gguf_catalog', {
        query: q,
        sort: s,
        page: p,
      });
      setModels(prev => append ? [...prev, ...results] : results);
      setHasMore(results.length === 30);
    } catch (e) {
      console.error('[GgufBrowser] search failed:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    search('', sort, 0);
  }, [search, sort]);

  useEffect(() => {
    const unsub = listen<ImportProgress>('gguf:import_progress', e => {
      const p = e.payload;
      setImporting(prev => {
        if (p.done || p.error) {
          const next = { ...prev };
          delete next[p.model_name];
          return next;
        }
        return { ...prev, [p.model_name]: p };
      });
    });
    return () => { unsub.then(f => f()); };
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(0);
    search(query, sort, 0);
  };

  const handleExpand = async (modelId: string) => {
    if (expanded === modelId) { setExpanded(null); return; }
    setExpanded(modelId);
    if (repoFiles[modelId]) return;
    setLoadingFiles(modelId);
    try {
      const files = await invoke<HfGgufFile[]>('list_gguf_files_for_repo', { repoId: modelId });
      setRepoFiles(prev => ({ ...prev, [modelId]: files }));
    } catch (_e) {
      // Keep catalog browsing usable when a repo blocks or fails file listing.
      setRepoFiles(prev => ({ ...prev, [modelId]: [] }));
    } finally {
      setLoadingFiles(null);
    }
  };

  const handleDownload = async (modelId: string, filename: string) => {
    const modelName = toOllamaName(filename);
    setImporting(prev => ({
      ...prev,
      [modelName]: { stage: 'Starting download...', model_name: modelName, percent: 0, done: false, error: null },
    }));
    try {
      await invoke('download_and_import_gguf', {
        repoId: modelId,
        filename,
        modelName,
      });
    } catch (e) {
      setImporting(prev => { const n = { ...prev }; delete n[modelName]; return n; });
      alert(`Download failed: ${e}`);
    }
  };

  const handleLoadMore = () => {
    const next = page + 1;
    setPage(next);
    search(query, sort, next, true);
  };

  return (
    <div className="gguf-browse">
      <form className="gguf-search-bar" onSubmit={handleSearch}>
        <input
          className="gguf-search-input"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search GGUF models on HuggingFace (e.g. Llama, Mistral, Gemma)..."
        />
        <select className="gguf-sort-select" value={sort} onChange={e => setSort(e.target.value as typeof sort)}>
          <option value="downloads">Most Downloaded</option>
          <option value="likes">Most Liked</option>
          <option value="trending">Trending</option>
        </select>
        <button type="submit" className="gguf-btn-search" disabled={loading}>
          {loading ? 'Searching...' : 'Search'}
        </button>
      </form>

      <p className="gguf-browse-hint">
        Browsing HuggingFace GGUF models — the same library LM Studio uses, built into More AI.
        Models are downloaded and imported directly into Ollama.
      </p>

      <div className="gguf-model-list">
        {models.map(m => {
          const files = repoFiles[m.id];
          const isExpanded = expanded === m.id;
          return (
            <div key={m.id} className={`gguf-model-card ${isExpanded ? 'gguf-model-card--open' : ''}`}>
              <div className="gguf-model-header" onClick={() => handleExpand(m.id)}>
                <div className="gguf-model-title">
                  <span className="gguf-model-name">{m.name}</span>
                  <span className="gguf-model-author">{m.author}</span>
                  {m.base_model && <span className="gguf-base-model">{m.base_model}</span>}
                </div>
                <div className="gguf-model-stats">
                  <span title="Downloads">↓ {fmtDownloads(m.downloads)}</span>
                  <span title="Likes">♥ {m.likes}</span>
                </div>
                <span className="gguf-expand-icon">{isExpanded ? '▲' : '▼'}</span>
              </div>

              {isExpanded && (
                <div className="gguf-model-files">
                  {loadingFiles === m.id ? (
                    <div className="gguf-loading-files">Loading file list...</div>
                  ) : !files || files.length === 0 ? (
                    <div className="gguf-no-files">No GGUF files found in this repo.</div>
                  ) : (
                    <>
                      <p className="gguf-files-hint">
                        Pick a quantization. <strong>Q4_K_M</strong> is recommended for most machines — best quality/size balance.
                      </p>
                      {files.map(f => {
                        const modelName = toOllamaName(f.filename);
                        const prog = importing[modelName];
                        return (
                          <div key={f.filename} className={`gguf-file-entry ${f.recommended ? 'gguf-file-entry--recommended' : ''}`}>
                            <div className="gguf-file-entry-info">
                              {f.recommended && <span className="gguf-recommended-badge">★ Recommended</span>}
                              <span className="gguf-quant-tag">{f.quant_label}</span>
                              <span className="gguf-file-fname">{f.filename}</span>
                              {f.size_mb != null && <span className="gguf-file-size">{fmtSize(f.size_mb)}</span>}
                            </div>
                            {prog ? (
                              <div className="gguf-progress-inline">
                                <div className="gguf-progress-bar">
                                  <div className="gguf-progress-fill" style={{ width: `${prog.percent}%` }} />
                                </div>
                                <span className="gguf-progress-stage">{prog.stage}</span>
                              </div>
                            ) : (
                              <button
                                className="gguf-btn-download"
                                onClick={() => handleDownload(m.id, f.filename)}
                              >
                                Download + Import
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!loading && hasMore && models.length > 0 && (
        <button className="gguf-btn-loadmore" onClick={handleLoadMore}>
          Load More
        </button>
      )}
      {loading && models.length > 0 && <div className="gguf-loading-more">Loading...</div>}
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────────

export default function GgufBrowserPanel() {
  const [tab, setTab] = useState<'local' | 'browse'>('local');

  return (
    <div className="gguf-panel">
      <div className="gguf-tabs">
        <button
          className={`gguf-tab ${tab === 'local' ? 'gguf-tab--active' : ''}`}
          onClick={() => setTab('local')}
        >
          Local GGUF Files
        </button>
        <button
          className={`gguf-tab ${tab === 'browse' ? 'gguf-tab--active' : ''}`}
          onClick={() => setTab('browse')}
        >
          Browse HuggingFace
        </button>
      </div>

      <div className="gguf-tab-content">
        {tab === 'local' ? <LocalFilesTab /> : <BrowseTab />}
      </div>
    </div>
  );
}
