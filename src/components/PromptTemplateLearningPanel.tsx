// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O14 — Prompt Template Learning Panel
// =======================================
// Shows learned prompt phrase patterns that correlate with higher acceptance rates.
// All analysis is local — no prompt content leaves the device.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface PromptTemplate {
  id: string;
  model_bucket: string;
  task_type: string;
  template_phrase: string;
  acceptance_delta: number;
  run_count_with: number;
  run_count_without: number;
  enabled: boolean;
  dismissed: boolean;
  created_at: string;
}

interface PromptTemplateReport {
  templates_found: number;
  templates_new: number;
  window_days: number;
  groups_analyzed: number;
  sessions_scanned: number;
}

const BUCKET_COLORS: Record<string, string> = {
  anthropic: '#a78bfa',
  openai:    '#34d399',
  google:    '#fbbf24',
  qwen:      '#60a5fa',
  llama:     '#f87171',
  mistral:   '#fb923c',
  local:     '#94a3b8',
};

function deltaColor(d: number): string {
  if (d >= 0.5) return '#4ade80';
  if (d >= 0.3) return '#86efac';
  if (d >= 0.2) return '#fbbf24';
  return '#94a3b8';
}

function BucketBadge({ bucket }: { bucket: string }) {
  return (
    <span style={{
      fontSize: 11,
      background: `${BUCKET_COLORS[bucket] ?? '#94a3b8'}22`,
      color: BUCKET_COLORS[bucket] ?? '#94a3b8',
      border: `1px solid ${BUCKET_COLORS[bucket] ?? '#94a3b8'}44`,
      borderRadius: 3, padding: '1px 6px',
    }}>
      {bucket}
    </span>
  );
}

export default function PromptTemplateLearningPanel() {
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [days, setDays] = useState(30);
  const [analyzing, setAnalyzing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastReport, setLastReport] = useState<PromptTemplateReport | null>(null);
  const [err, setErr] = useState('');
  const [showDismissed, setShowDismissed] = useState(false);
  const [filterTask, setFilterTask] = useState('');

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const t = await invoke<PromptTemplate[]>('get_prompt_templates');
      setTemplates(t);
    } catch (e) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadTemplates(); }, [loadTemplates]);

  async function handleAnalyze() {
    setAnalyzing(true);
    setErr('');
    try {
      const report = await invoke<PromptTemplateReport>('analyze_prompt_templates', { days });
      setLastReport(report);
      await loadTemplates();
    } catch (e) {
      setErr(String(e));
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleToggle(id: string, currentEnabled: boolean) {
    try {
      await invoke('toggle_prompt_template', { id, enabled: !currentEnabled });
      setTemplates(prev => prev.map(t =>
        t.id === id ? { ...t, enabled: !currentEnabled } : t
      ));
    } catch (e) { setErr(String(e)); }
  }

  async function handleDismiss(id: string) {
    try {
      await invoke('dismiss_prompt_template', { id });
      setTemplates(prev => prev.map(t =>
        t.id === id ? { ...t, dismissed: true, enabled: false } : t
      ));
    } catch (e) { setErr(String(e)); }
  }

  async function handleDelete(id: string) {
    try {
      await invoke('delete_prompt_template', { id });
      setTemplates(prev => prev.filter(t => t.id !== id));
    } catch (e) { setErr(String(e)); }
  }

  const allTaskTypes = [...new Set(templates.map(t => t.task_type))].sort();
  const activeTemplates = templates.filter(t =>
    !t.dismissed && (filterTask === '' || t.task_type === filterTask)
  );
  const dismissedTemplates = templates.filter(t => t.dismissed);

  const enabledCount  = activeTemplates.filter(t => t.enabled).length;
  const avgDelta      = activeTemplates.length > 0
    ? activeTemplates.reduce((s, t) => s + t.acceptance_delta, 0) / activeTemplates.length
    : 0;

  return (
    <div style={{ padding: '16px', color: 'var(--color-text-primary)', fontSize: 13 }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>📝 Prompt Template Learning</h3>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            value={days}
            onChange={e => setDays(Number(e.target.value))}
            style={{ background: 'var(--color-bg-input)', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 8px', color: 'var(--color-text-primary)', fontSize: 12 }}
          >
            <option value={7}>7 days</option>
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
          </select>
          <button
            onClick={loadTemplates}
            disabled={loading}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 10px', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 12 }}
          >
            {loading ? 'Loading…' : '↺ Refresh'}
          </button>
          <button
            onClick={handleAnalyze}
            disabled={analyzing}
            style={{ background: 'var(--color-accent)', border: 'none', borderRadius: 5, padding: '4px 14px', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600, opacity: analyzing ? 0.7 : 1 }}
          >
            {analyzing ? 'Analyzing…' : '🔍 Run Analysis'}
          </button>
        </div>
      </div>

      {err && (
        <div style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid #ef4444', borderRadius: 6, padding: '8px 12px', marginBottom: 12, color: '#ef4444', fontSize: 12 }}>
          {err}
        </div>
      )}

      {lastReport && (
        <div style={{ background: 'rgba(74,222,128,0.08)', border: '1px solid #4ade80', borderRadius: 6, padding: '8px 12px', marginBottom: 12, fontSize: 12, color: '#4ade80' }}>
          Analysis complete — {lastReport.templates_found} pattern{lastReport.templates_found !== 1 ? 's' : ''} found
          {lastReport.templates_new > 0 ? `, ${lastReport.templates_new} new` : ', all previously known'}.
          {' '}{lastReport.sessions_scanned} sessions scanned across {lastReport.groups_analyzed} model+task group{lastReport.groups_analyzed !== 1 ? 's' : ''}.
        </div>
      )}

      {/* How it works */}
      <div style={{ background: 'rgba(91,110,245,0.05)', border: '1px solid rgba(91,110,245,0.2)', borderRadius: 8, padding: '12px 14px', marginBottom: 20, fontSize: 12 }}>
        <strong style={{ display: 'block', marginBottom: 4 }}>How it works</strong>
        <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
          Analyzes <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>sessions.prompt</code> text joined to{' '}
          <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>execution_traces.output_accepted</code> locally.
          Extracts instruction phrases from the first 400 chars of each prompt, then scores each phrase
          by: <em>acceptance_rate_with_phrase − acceptance_rate_without_phrase</em>.
          Phrases scoring ≥ 20% delta with ≥ 3 supporting accepted runs become template rules.
          Enabled templates are returned by <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>get_templates_for_run</code> so executors
          can prepend them automatically.
        </div>
      </div>

      {/* Summary cards */}
      {activeTemplates.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 10, marginBottom: 20 }}>
          {[
            { label: 'Active Templates', value: String(activeTemplates.length) },
            { label: 'Enabled', value: String(enabledCount) },
            { label: 'Avg Delta', value: `+${(avgDelta * 100).toFixed(0)}%` },
            { label: 'Task Groups', value: String(allTaskTypes.length) },
          ].map(card => (
            <div key={card.label} style={{
              background: 'var(--color-bg-elevated, #1a1b2e)',
              border: '1px solid var(--color-border)',
              borderRadius: 8, padding: '12px 14px',
            }}>
              <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginBottom: 4 }}>{card.label}</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{card.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Task type filter */}
      {allTaskTypes.length > 1 && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap' }}>
          {['', ...allTaskTypes].map(tt => (
            <button
              key={tt || '_all'}
              onClick={() => setFilterTask(tt)}
              style={{
                background: filterTask === tt ? 'var(--color-accent)' : 'var(--color-bg-elevated, #1a1b2e)',
                border: '1px solid var(--color-border)', borderRadius: 4,
                padding: '3px 10px', color: filterTask === tt ? '#fff' : 'var(--color-text-secondary)',
                cursor: 'pointer', fontSize: 11,
              }}
            >
              {tt === '' ? 'All tasks' : tt}
            </button>
          ))}
        </div>
      )}

      {/* Template list */}
      {activeTemplates.length > 0 && (
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, marginBottom: 10, fontSize: 12, color: 'var(--color-text-secondary)' }}>
            LEARNED TEMPLATES ({activeTemplates.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {activeTemplates.map(t => (
              <div key={t.id} style={{
                background: 'var(--color-bg-elevated, #1a1b2e)',
                border: `1px solid ${t.enabled ? 'var(--color-border)' : 'rgba(255,255,255,0.06)'}`,
                borderRadius: 8, padding: '10px 14px',
                opacity: t.enabled ? 1 : 0.6,
              }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                  <div style={{ flex: 1 }}>
                    {/* Meta row */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                      <BucketBadge bucket={t.model_bucket} />
                      <span style={{ fontSize: 11, background: 'rgba(255,255,255,0.06)', borderRadius: 3, padding: '1px 6px', color: 'var(--color-text-secondary)' }}>
                        {t.task_type}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 700, color: deltaColor(t.acceptance_delta) }}>
                        +{(t.acceptance_delta * 100).toFixed(0)}% acceptance
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>
                        {t.run_count_with} sessions with phrase
                      </span>
                    </div>

                    {/* The phrase itself */}
                    <div style={{
                      fontFamily: 'monospace', fontSize: 12,
                      background: 'rgba(91,110,245,0.08)',
                      border: '1px solid rgba(91,110,245,0.2)',
                      borderRadius: 5, padding: '6px 10px',
                      color: 'var(--color-text-primary)',
                      lineHeight: 1.4,
                    }}>
                      "{t.template_phrase}"
                    </div>
                  </div>

                  {/* Actions */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                    <button
                      onClick={() => handleToggle(t.id, t.enabled)}
                      title={t.enabled ? 'Disable auto-prepend' : 'Enable auto-prepend'}
                      style={{
                        background: t.enabled ? 'rgba(74,222,128,0.15)' : 'none',
                        border: `1px solid ${t.enabled ? '#4ade80' : 'var(--color-border)'}`,
                        borderRadius: 5, padding: '4px 10px',
                        color: t.enabled ? '#4ade80' : 'var(--color-text-secondary)',
                        cursor: 'pointer', fontSize: 11, fontWeight: t.enabled ? 600 : 400,
                        minWidth: 64, textAlign: 'center',
                      }}
                    >
                      {t.enabled ? '✓ On' : 'Off'}
                    </button>
                    <button
                      onClick={() => handleDismiss(t.id)}
                      style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 10px', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 11 }}
                    >
                      Dismiss
                    </button>
                    <button
                      onClick={() => handleDelete(t.id)}
                      style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 11 }}
                      title="Delete permanently"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!analyzing && templates.length === 0 && (
        <div style={{ textAlign: 'center', padding: '24px 16px', color: 'var(--color-text-secondary)', fontSize: 13 }}>
          <div style={{ fontSize: 24, marginBottom: 8 }}>📝</div>
          No prompt templates learned yet.
          <br />
          <span style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
            Click <strong>Run Analysis</strong> to discover phrase patterns that correlate with accepted outputs.
            <br />Needs at least 3 accepted runs per model+task group.
          </span>
        </div>
      )}

      {!analyzing && activeTemplates.length === 0 && templates.length > 0 && (
        <div style={{ textAlign: 'center', padding: '16px', color: 'var(--color-text-secondary)', fontSize: 12 }}>
          No active templates — click <strong>Run Analysis</strong> to refresh.
        </div>
      )}

      {/* Dismissed */}
      {dismissedTemplates.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <button
            onClick={() => setShowDismissed(v => !v)}
            style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 11 }}
          >
            {showDismissed ? '▾' : '▸'} {dismissedTemplates.length} dismissed template{dismissedTemplates.length !== 1 ? 's' : ''}
          </button>
          {showDismissed && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {dismissedTemplates.map(t => (
                <div key={t.id} style={{
                  display: 'flex', alignItems: 'center', gap: 10,
                  background: 'rgba(255,255,255,0.02)',
                  border: '1px solid rgba(255,255,255,0.06)',
                  borderRadius: 6, padding: '6px 10px', opacity: 0.5,
                }}>
                  <BucketBadge bucket={t.model_bucket} />
                  <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>{t.task_type}</span>
                  <span style={{ flex: 1, fontSize: 11, color: 'var(--color-text-dim)', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    "{t.template_phrase}"
                  </span>
                  <button
                    onClick={() => handleDelete(t.id)}
                    style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 11 }}
                    title="Delete permanently"
                  >✕</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
