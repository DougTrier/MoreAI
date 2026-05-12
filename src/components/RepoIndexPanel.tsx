// Copyright © 2026 Doug Trier / Trier OS. MIT License.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';

export interface RepoSymbol {
  id: string;
  file_path: string;
  symbol_type: string;
  symbol_name: string;
  line_number: number;
  last_indexed: string;
}

export interface IndexStatus {
  is_indexing: boolean;
  files_indexed: number;
  total_symbols: number;
}

export default function RepoIndexPanel() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<IndexStatus>({ is_indexing: false, files_indexed: 0, total_symbols: 0 });
  const [query, setQuery] = useState('');
  const [symbolType, setSymbolType] = useState<string | null>(null);
  const [results, setResults] = useState<RepoSymbol[]>([]);
  const [rootPath, setRootPath] = useState('..'); // default relative to src-tauri in dev usually, or absolute path

  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const data = await invoke<IndexStatus>('get_index_status');
        setStatus(data);
      } catch (e) {
        console.error(e);
      }
    }, 2000);
    return () => clearInterval(interval);
  }, []);

  const startIndexing = async () => {
    try {
      await invoke('index_repo', { rootPath });
    } catch (e) {
      alert(`Failed to start indexing: ${e}`);
    }
  };

  const handleSearch = async () => {
    if (!query) return;
    try {
      const data = await invoke<RepoSymbol[]>('query_repo_symbols', { query, symbolType });
      setResults(data);
    } catch (e) {
      alert(`Failed to search: ${e}`);
    }
  };

  return (
    <div style={{ padding: '20px', color: 'var(--color-text-primary)' }}>
      <h2>{t('repoIndex.title', 'Live Repo Index')}</h2>
      <p style={{ color: 'var(--color-text-secondary)', marginBottom: '20px' }}>
        {t('repoIndex.description', 'Background SQLite index of the live project state. (Zero network, zero LLM)')}
      </p>

      <div style={{ display: 'flex', gap: '10px', marginBottom: '20px', alignItems: 'center' }}>
        <input 
          type="text" 
          value={rootPath} 
          onChange={e => setRootPath(e.target.value)} 
          placeholder="Root Path (e.g. . or G:\...)"
          style={{ padding: '8px', background: 'var(--color-bg-input)', border: '1px solid var(--color-border)', color: 'white' }}
        />
        <button 
          onClick={startIndexing} 
          disabled={status.is_indexing}
          style={{ padding: '8px 16px', background: 'var(--color-accent)', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
        >
          {status.is_indexing ? t('repoIndex.indexing', 'Indexing...') : t('repoIndex.startIndexer', 'Start Indexer')}
        </button>
        <span style={{ fontSize: '0.9rem', color: 'var(--color-text-dim)' }}>
          {t('repoIndex.indexed', 'Indexed {{files}} files ({{symbols}} symbols)').replace('{{files}}', String(status.files_indexed)).replace('{{symbols}}', String(status.total_symbols))}
        </span>
      </div>

      <div style={{ display: 'flex', gap: '10px', marginBottom: '20px' }}>
        <input 
          type="text" 
          value={query} 
          onChange={e => setQuery(e.target.value)} 
          placeholder={t('repoIndex.searchPlaceholder', 'Search symbols...')}
          style={{ flex: 1, padding: '8px', background: 'var(--color-bg-input)', border: '1px solid var(--color-border)', color: 'white' }}
          onKeyDown={e => e.key === 'Enter' && handleSearch()}
        />
        <select 
          value={symbolType || ''} 
          onChange={e => setSymbolType(e.target.value || null)}
          style={{ padding: '8px', background: 'var(--color-bg-input)', border: '1px solid var(--color-border)', color: 'white' }}
        >
          <option value="">{t('repoIndex.allTypes', 'All Types')}</option>
          <option value="function">{t('repoIndex.functions', 'Functions')}</option>
          <option value="jsx_component">{t('repoIndex.jsxComponents', 'JSX Components')}</option>
          <option value="tauri_command">{t('repoIndex.tauriCommands', 'Tauri Commands')}</option>
          <option value="import">{t('repoIndex.imports', 'Imports')}</option>
          <option value="migration">{t('repoIndex.migrations', 'Migrations')}</option>
        </select>
        <button 
          onClick={handleSearch}
          style={{ padding: '8px 16px', background: 'var(--color-bg-elevated)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', cursor: 'pointer' }}
        >
          Search
        </button>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: 'var(--color-bg-elevated)', borderBottom: '1px solid var(--color-border)' }}>
              <th style={{ padding: '10px', textAlign: 'left' }}>{t('repoIndex.colType', 'Type')}</th>
              <th style={{ padding: '10px', textAlign: 'left' }}>{t('repoIndex.colName', 'Name')}</th>
              <th style={{ padding: '10px', textAlign: 'left' }}>{t('repoIndex.colFile', 'File')}</th>
              <th style={{ padding: '10px', textAlign: 'left' }}>{t('repoIndex.colLine', 'Line')}</th>
            </tr>
          </thead>
          <tbody>
            {results.map(r => (
              <tr key={r.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                <td style={{ padding: '10px' }}>
                  <span style={{ padding: '2px 6px', background: 'rgba(255,255,255,0.1)', borderRadius: '4px', fontSize: '0.8rem' }}>
                    {r.symbol_type}
                  </span>
                </td>
                <td style={{ padding: '10px', fontWeight: 'bold' }}>{r.symbol_name}</td>
                <td style={{ padding: '10px', color: 'var(--color-text-secondary)', fontSize: '0.9rem', wordBreak: 'break-all' }}>{r.file_path}</td>
                <td style={{ padding: '10px', color: 'var(--color-text-dim)' }}>{r.line_number}</td>
              </tr>
            ))}
            {results.length === 0 && (
              <tr>
                <td colSpan={4} style={{ padding: '20px', textAlign: 'center', color: 'var(--color-text-dim)', fontStyle: 'italic' }}>
                  {t('repoIndex.noSymbols', 'No symbols found.')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

