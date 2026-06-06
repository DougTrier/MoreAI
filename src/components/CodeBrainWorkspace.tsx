// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import { useBrain } from '../lib/brainContext';
import './CodeBrainWorkspace.css';

type SearchMode = 'plain_language' | 'error_log' | 'code_shape';

interface PatternResult {
  id: string;
  title: string;
  language: string;
  framework: string | null;
  error_signature: string | null;
  description: string;
  quick_fix_available: boolean;
  durable_fix_available: boolean;
  rank: number;
}

interface SolutionEntry {
  id: string;
  solution_type: string;
  code_patch: string | null;
  explanation: string;
  usage_count: number;
  success_count: number;
  failure_count: number;
  risk_level: string;
}

interface PatternDetail {
  id: string;
  title: string;
  language: string;
  framework: string | null;
  error_signature: string | null;
  code_fingerprint: string | null;
  tags: string | null;
  description: string;
  solutions: SolutionEntry[];
}

export default function CodeBrainWorkspace() {
  const { t } = useTranslation();
  const { dispatchAction } = useBrain();

  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<SearchMode>('plain_language');
  const [results, setResults] = useState<PatternResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<PatternDetail | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const modes: { id: SearchMode; label: string }[] = [
    { id: 'plain_language', label: t('codeBrain.search.mode.plainLanguage', 'Plain Language') },
    { id: 'error_log',      label: t('codeBrain.search.mode.errorLog',      'Error Log') },
    { id: 'code_shape',     label: t('codeBrain.search.mode.codeShape',     'Code Shape') },
  ];

  async function handleSearch() {
    const q = query.trim();
    if (!q) return;
    setLoading(true);
    setDetail(null);
    try {
      const res = await invoke<PatternResult[]>('code_brain_search', { query: q, mode });
      setResults(res);
    } catch {
      setResults([]);
    } finally {
      setLoading(false);
    }
  }

  async function handleSelectPattern(id: string) {
    try {
      const d = await invoke<PatternDetail>('code_brain_get_pattern', { id });
      setDetail(d);
    } catch {
      // ignore
    }
  }

  function handleCopy(text: string, id: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    });
  }

  function riskLabel(risk: string) {
    if (risk === 'low')    return t('codeBrain.result.riskLow',    'Low risk');
    if (risk === 'medium') return t('codeBrain.result.riskMedium', 'Medium risk');
    return t('codeBrain.result.riskHigh', 'High risk');
  }

  function successPct(sol: SolutionEntry) {
    const total = sol.success_count + sol.failure_count;
    if (total === 0) return null;
    return Math.round((sol.success_count / total) * 100);
  }

  return (
    <div className="cbw-root">
      <header className="cbw-header">
        <h2 className="cbw-title">{t('codeBrain.title', 'Code Brain')}</h2>

        <div className="cbw-mode-toggle">
          {modes.map(m => (
            <button
              key={m.id}
              className={`cbw-mode-btn${mode === m.id ? ' active' : ''}`}
              onClick={() => setMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="cbw-search-row">
          <textarea
            className="cbw-search-input"
            rows={3}
            placeholder={t('codeBrain.search.placeholder', 'Describe the error, paste a log, or type code…')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleSearch(); }}
          />
          <button className="cbw-search-btn" onClick={handleSearch} disabled={loading}>
            {loading
              ? t('codeBrain.search.loading', 'Searching…')
              : t('codeBrain.search.button', 'Search')}
          </button>
        </div>
      </header>

      <div className="cbw-body">
        <div className="cbw-results-col">
          {results.length === 0 && !loading && query && (
            <p className="cbw-empty">{t('codeBrain.search.empty', 'No patterns matched. Try rewording or switching mode.')}</p>
          )}
          {results.map(r => (
            <button
              key={r.id}
              className={`cbw-result-card${detail?.id === r.id ? ' selected' : ''}`}
              onClick={() => handleSelectPattern(r.id)}
            >
              <span className="cbw-result-title">{r.title}</span>
              <span className="cbw-result-meta">
                {r.language}{r.framework ? ` · ${r.framework}` : ''}
              </span>
              <span className="cbw-result-desc">{r.description}</span>
              <span className="cbw-result-badges">
                {r.quick_fix_available   && <span className="cbw-badge qf">{t('codeBrain.result.quickFix',   'Quick Fix')}</span>}
                {r.durable_fix_available && <span className="cbw-badge df">{t('codeBrain.result.durableFix', 'Durable Fix')}</span>}
              </span>
            </button>
          ))}
        </div>

        {detail && (
          <div className="cbw-detail-col">
            <h3 className="cbw-detail-title">{detail.title}</h3>
            <p className="cbw-detail-lang">
              {detail.language}{detail.framework ? ` · ${detail.framework}` : ''}
              {detail.error_signature && <em> — {detail.error_signature}</em>}
            </p>
            <p className="cbw-detail-desc">{detail.description}</p>

            {detail.solutions.map(sol => (
              <div key={sol.id} className={`cbw-solution cbw-solution-${sol.solution_type}`}>
                <div className="cbw-sol-header">
                  <span className="cbw-sol-type">
                    {sol.solution_type === 'quick_fix'
                      ? t('codeBrain.result.quickFix',   'Quick Fix')
                      : t('codeBrain.result.durableFix', 'Durable Fix')}
                  </span>
                  <span className={`cbw-sol-risk cbw-risk-${sol.risk_level}`}>{riskLabel(sol.risk_level)}</span>
                  {sol.usage_count > 0 && (
                    <span className="cbw-sol-usage">
                      {t('codeBrain.result.usageCount', '{{n}} uses').replace('{{n}}', String(sol.usage_count))}
                      {successPct(sol) !== null && (
                        <> · {t('codeBrain.result.successRate', '{{pct}}% success').replace('{{pct}}', String(successPct(sol)))}</>
                      )}
                    </span>
                  )}
                </div>

                <p className="cbw-sol-explanation">{sol.explanation}</p>

                {sol.code_patch && (
                  <pre className="cbw-sol-code"><code>{sol.code_patch}</code></pre>
                )}

                <div className="cbw-sol-actions">
                  {sol.code_patch && (
                    <button
                      className="cbw-action-btn"
                      onClick={() => handleCopy(sol.code_patch!, sol.id)}
                    >
                      {copiedId === sol.id
                        ? t('codeBrain.action.copied',  'Copied!')
                        : t('codeBrain.action.copyFix', 'Copy Fix')}
                    </button>
                  )}
                  <button
                    className="cbw-action-btn secondary"
                    onClick={() => {
                      const prompt = `Code Brain pattern: ${detail.title}\n\n${sol.explanation}${sol.code_patch ? '\n\n```\n' + sol.code_patch + '\n```' : ''}`;
                      dispatchAction({ type: 'navigate', tab: 'chat' });
                      dispatchAction({ type: 'chat:send', prompt });
                    }}
                  >
                    {t('codeBrain.action.askAgent', 'Ask Agent')}
                  </button>
                  {sol.code_patch && (
                    <button
                      className="cbw-action-btn secondary"
                      onClick={() => {
                        dispatchAction({ type: 'navigate', tab: 'ide' });
                        dispatchAction({ type: 'ide:insert' as any, code: sol.code_patch! } as any);
                      }}
                    >
                      {t('codeBrain.action.applyInIde', 'Apply in IDE')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
