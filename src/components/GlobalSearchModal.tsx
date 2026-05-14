// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useRef } from 'react';
import './GlobalSearchModal.css';
import { useTranslation } from '../i18n';

interface SearchResult {
  id: string;
  type: 'tab' | 'setting' | 'model' | 'chat' | 'file';
  title: string;
  subtitle?: string;
  action: () => void;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (tabId: string, payload?: Record<string, unknown>) => void;
}

export default function GlobalSearchModal({ isOpen, onClose, onNavigate }: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Hardcoded standard results
  const staticResults: SearchResult[] = [
    { id: 't_chat', type: 'tab', title: t('gsearch.tab_chat', 'Chat Workspace'), subtitle: t('gsearch.tab_chat_sub', 'Multi-model conversation'), action: () => onNavigate('chat') },
    { id: 't_ide', type: 'tab', title: t('gsearch.tab_ide', 'Code IDE'), subtitle: t('gsearch.tab_ide_sub', 'Write code with AI'), action: () => onNavigate('ide') },
    { id: 't_music', type: 'tab', title: t('gsearch.tab_music', 'Music Studio'), subtitle: t('gsearch.tab_music_sub', 'Generate audio'), action: () => onNavigate('music') },
    { id: 't_threed', type: 'tab', title: t('gsearch.tab_threed', '3D Studio'), subtitle: t('gsearch.tab_threed_sub', 'Generate 3D assets'), action: () => onNavigate('threed') },
    { id: 't_workflow', type: 'tab', title: t('gsearch.tab_workflow', 'Workflows'), subtitle: t('gsearch.tab_workflow_sub', 'Pipeline builder'), action: () => onNavigate('workflow') },
    { id: 't_settings', type: 'tab', title: t('gsearch.tab_settings', 'Settings'), subtitle: t('gsearch.tab_settings_sub', 'Application preferences'), action: () => onNavigate('settings') },
    { id: 's_models', type: 'setting', title: t('gsearch.setting_models', 'Model Registry'), subtitle: t('gsearch.setting_models_sub', 'Configure local & API models'), action: () => onNavigate('ai') },
  ];

  // In a real implementation, this would query local SQLite + FAISS
  const [results, setResults] = useState<SearchResult[]>([]);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 50);
      setQuery('');
      setSelectedIndex(0);
    }
  }, [isOpen]);

  useEffect(() => {
    const q = query.toLowerCase().trim();
    if (!q) {
      setResults(staticResults.slice(0, 5));
      return;
    }
    
    // Filter static results
    let filtered = staticResults.filter(r => 
      r.title.toLowerCase().includes(q) || (r.subtitle && r.subtitle.toLowerCase().includes(q))
    );
    
    // Mocking semantic search hits (e.g. searching for a conversation)
    if (q.includes('react') || q.includes('python')) {
      filtered.push({ id: 'c_1', type: 'chat', title: 'Help with React Context', subtitle: 'Chat from yesterday', action: () => { onNavigate('chat'); onClose(); } });
      filtered.push({ id: 'f_1', type: 'file', title: 'App.tsx', subtitle: 'Project: Trier OS', action: () => { onNavigate('ide'); onClose(); } });
    }

    setResults(filtered);
    setSelectedIndex(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex(prev => (prev + 1) % Math.max(1, results.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex(prev => (prev - 1 + results.length) % Math.max(1, results.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (results[selectedIndex]) {
        results[selectedIndex].action();
        onClose();
      }
    } else if (e.key === 'Escape') {
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="gsm-overlay" onClick={onClose}>
      <div
        className="gsm-modal"
        onClick={e => e.stopPropagation()}
      >
        <div className="gsm-search-bar">
          <span className="gsm-search-icon">🔍</span>
          <input
            ref={inputRef}
            type="text"
            placeholder={t('gsearch.placeholder', 'Search across chats, files, tools, and memory (Cmd+K)')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            className="gsm-input"
          />
        </div>
        <div className="gsm-results">
          {results.length === 0 ? (
            <div className="gsm-no-results">{t('gsearch.no_results', 'No results found')}</div>
          ) : (
            results.map((r, i) => (
              <div
                key={r.id}
                className={`gsm-result-item ${i === selectedIndex ? 'gsm-result-item--active' : 'gsm-result-item--inactive'}`}
                onMouseEnter={() => setSelectedIndex(i)}
                onClick={() => { r.action(); onClose(); }}
              >
                <div className="gsm-result-icon">
                  {r.type === 'tab' ? '🖥️' : r.type === 'setting' ? '⚙️' : r.type === 'chat' ? '💬' : r.type === 'file' ? '📄' : '📦'}
                </div>
                <div className="gsm-result-text">
                  <div className="gsm-result-title">{r.title}</div>
                  {r.subtitle && <div className="gsm-result-subtitle">{r.subtitle}</div>}
                </div>
                {i === selectedIndex && <div className="gsm-result-hint">{t('gsearch.hint_select', '↵ to select')}</div>}
              </div>
            ))
          )}
        </div>
        <div className="gsm-footer">
          <span><kbd className="gsm-kbd">↑</kbd> <kbd className="gsm-kbd">↓</kbd> {t('gsearch.footer_navigate', 'Navigate')}</span>
          <span><kbd className="gsm-kbd">↵</kbd> {t('gsearch.footer_select', 'Select')}</span>
          <span><kbd className="gsm-kbd">Esc</kbd> {t('gsearch.footer_close', 'Close')}</span>
        </div>
      </div>
    </div>
  );
}
