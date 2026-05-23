// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O2 — Failure Pattern Memory Panel
// ====================================
// Surfaces learned failure patterns from historical execution data.
// All analysis is local — no prompt content leaves the device.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface FailurePattern {
  id: string;
  pattern_hash: string;
  intent_type: string;
  failure_type: string;
  correction: string;       // JSON string
  confidence: number;
  hit_count: number;
  success_count: number;
  last_seen: string;
  dismissed: boolean;
  created_at: string;
}

interface FailurePatternReport {
  patterns_found: number;
  patterns_new: number;
  window_days: number;
  rejections_analyzed: number;
  model_changes_analyzed: number;
  approval_denials_analyzed: number;
}

interface CorrectionJson {
  action: string;
  detail: string;
  model_suggestion?: string;
  depth_multiplier?: number;
}

const FAILURE_TYPE_LABELS: Record<string, string> = {
  format:    '📐 Format',
  depth:     '📏 Depth',
  context:   '📎 Context',
  model:     '🤖 Model',
  ambiguity: '❓ Ambiguity',
};

const ACTION_LABELS: Record<string, string> = {
  prepend_instruction:    'Add instruction',
  adjust_depth:           'Adjust depth',
  add_context:            'Add context',
  swap_model:             'Suggest model',
  request_clarification:  'Request clarification',
};

function confidenceColor(c: number): string {
  if (c >= 0.75) return '#4ade80';
  if (c >= 0.5) return '#fbbf24';
  return '#f87171';
}

function parseCorrection(raw: string): CorrectionJson {
  try { return JSON.parse(raw); } catch { return { action: '', detail: raw }; }
}

function fmtDate(iso: string): string {
  try { return new Date(iso).toLocaleDateString(); } catch { return iso; }
}

export default function FailurePatternPanel() {
  const [patterns, setPatterns] = useState<FailurePattern[]>([]);
  const [days, setDays] = useState(30);
  const [analyzing, setAnalyzing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastReport, setLastReport] = useState<FailurePatternReport | null>(null);
  const [err, setErr] = useState('');
  const [showDismissed, setShowDismissed] = useState(false);

  const loadPatterns = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const p = await invoke<FailurePattern[]>('get_failure_patterns');
      setPatterns(p);
    } catch (e) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadPatterns(); }, [loadPatterns]);

  async function handleAnalyze() {
    setAnalyzing(true);
    setErr('');
    try {
      const report = await invoke<FailurePatternReport>('analyze_failure_patterns', { days });
      setLastReport(report);
      await loadPatterns();
    } catch (e) {
      setErr(String(e));
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleDismiss(id: string) {
    try {
      await invoke('dismiss_failure_pattern', { id });
      setPatterns(prev => prev.map(p => p.id === id ? { ...p, dismissed: true } : p));
    } catch (e) { setErr(String(e)); }
  }

  async function handleDelete(id: string) {
    try {
      await invoke('delete_failure_pattern', { id });
      setPatterns(prev => prev.filter(p => p.id !== id));
    } catch (e) { setErr(String(e)); }
  }

  const activePatterns   = patterns.filter(p => !p.dismissed);
  const dismissedPatterns = patterns.filter(p => p.dismissed);

  return (
    <div style={{ padding: '16px', color: 'var(--color-text-primary)', fontSize: 13 }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>🧠 Failure Pattern Memory</h3>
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
            onClick={loadPatterns}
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
          Analysis complete — {lastReport.patterns_found} pattern{lastReport.patterns_found !== 1 ? 's' : ''} found
          {lastReport.patterns_new > 0 ? `, ${lastReport.patterns_new} new` : ', all previously known'}.
          {' '}Analyzed {lastReport.rejections_analyzed} rejections,{' '}
          {lastReport.model_changes_analyzed} model changes,{' '}
          {lastReport.approval_denials_analyzed} approval denials.
        </div>
      )}

      {/* How it works */}
      <div style={{ background: 'rgba(91,110,245,0.05)', border: '1px solid rgba(91,110,245,0.2)', borderRadius: 8, padding: '12px 14px', marginBottom: 20, fontSize: 12 }}>
        <strong style={{ display: 'block', marginBottom: 4 }}>How it works</strong>
        <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
          Analysis reads <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>execution_traces</code> and{' '}
          <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>alignment_mirror</code> locally.
          Five detectors run: output format edits, depth ratio anomalies, repeated error messages,
          model-switch patterns, and approval-denied / short-prompt ambiguity signals.
          Corrections are available via <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>get_corrections_for_context</code> before
          any run dispatches — the executor can pre-apply them automatically.
        </div>
      </div>

      {/* Summary cards when patterns exist */}
      {activePatterns.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 10, marginBottom: 20 }}>
          {[
            { label: 'Active Patterns', value: String(activePatterns.length) },
            { label: 'Corrections Applied', value: String(patterns.reduce((s, p) => s + p.success_count, 0)) },
            { label: 'Total Detections', value: String(patterns.reduce((s, p) => s + p.hit_count, 0)) },
            { label: 'Avg Confidence', value: activePatterns.length > 0
                ? `${(activePatterns.reduce((s, p) => s + p.confidence, 0) / activePatterns.length * 100).toFixed(0)}%`
                : '—' },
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

      {/* Active patterns */}
      {activePatterns.length > 0 && (
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, marginBottom: 10, fontSize: 12, color: 'var(--color-text-secondary)' }}>
            ACTIVE PATTERNS ({activePatterns.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {activePatterns.map(p => {
              const corr = parseCorrection(p.correction);
              const successRate = p.hit_count > 0
                ? Math.round((p.success_count / p.hit_count) * 100)
                : 0;
              return (
                <div key={p.id} style={{
                  background: 'var(--color-bg-elevated, #1a1b2e)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 8, padding: '12px 14px',
                }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                    <div style={{ flex: 1 }}>
                      {/* Meta row */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, background: 'rgba(91,110,245,0.15)', color: 'var(--color-accent)', borderRadius: 3, padding: '1px 6px' }}>
                          {FAILURE_TYPE_LABELS[p.failure_type] ?? p.failure_type}
                        </span>
                        <span style={{ fontSize: 11, background: 'rgba(255,255,255,0.06)', borderRadius: 3, padding: '1px 6px', color: 'var(--color-text-secondary)' }}>
                          {p.intent_type}
                        </span>
                        <span style={{ fontSize: 11, color: confidenceColor(p.confidence), fontWeight: 600 }}>
                          {(p.confidence * 100).toFixed(0)}% conf
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>
                          {p.hit_count} detections
                        </span>
                        {p.success_count > 0 && (
                          <span style={{ fontSize: 11, color: '#4ade80' }}>
                            {successRate}% correction success
                          </span>
                        )}
                      </div>

                      {/* Correction */}
                      <div style={{ fontWeight: 600, marginBottom: 4, fontSize: 12 }}>
                        {ACTION_LABELS[corr.action] ?? corr.action}
                        {corr.depth_multiplier !== undefined && (
                          <span style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginLeft: 6 }}>
                            (×{corr.depth_multiplier.toFixed(1)})
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                        {corr.detail}
                      </div>
                      {corr.model_suggestion && (
                        <div style={{ marginTop: 4, fontSize: 12, color: '#a78bfa' }}>
                          Suggested model: <strong>{corr.model_suggestion}</strong>
                        </div>
                      )}
                      <div style={{ marginTop: 4, fontSize: 11, color: 'var(--color-text-dim)' }}>
                        Last seen {fmtDate(p.last_seen)}
                      </div>
                    </div>

                    {/* Actions */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                      <button
                        onClick={() => handleDismiss(p.id)}
                        style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 10px', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 11 }}
                      >
                        Dismiss
                      </button>
                      <button
                        onClick={() => handleDelete(p.id)}
                        style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 11 }}
                        title="Delete permanently"
                      >
                        ✕ Delete
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!analyzing && patterns.length === 0 && (
        <div style={{ textAlign: 'center', padding: '24px 16px', color: 'var(--color-text-secondary)', fontSize: 13 }}>
          <div style={{ fontSize: 24, marginBottom: 8 }}>🧠</div>
          No failure patterns yet.
          <br />
          <span style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
            Click <strong>Run Analysis</strong> to scan your execution history for repeated failure signals.
          </span>
        </div>
      )}

      {!analyzing && activePatterns.length === 0 && patterns.length > 0 && (
        <div style={{ textAlign: 'center', padding: '16px', color: 'var(--color-text-secondary)', fontSize: 12 }}>
          No active patterns — click <strong>Run Analysis</strong> to refresh.
        </div>
      )}

      {/* Dismissed patterns toggle */}
      {dismissedPatterns.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <button
            onClick={() => setShowDismissed(v => !v)}
            style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 11 }}
          >
            {showDismissed ? '▾' : '▸'} {dismissedPatterns.length} dismissed pattern{dismissedPatterns.length !== 1 ? 's' : ''}
          </button>
          {showDismissed && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {dismissedPatterns.map(p => (
                <div key={p.id} style={{
                  display: 'flex', alignItems: 'center', gap: 10,
                  background: 'rgba(255,255,255,0.02)',
                  border: '1px solid rgba(255,255,255,0.06)',
                  borderRadius: 6, padding: '8px 12px', opacity: 0.6,
                }}>
                  <span style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>
                    {FAILURE_TYPE_LABELS[p.failure_type] ?? p.failure_type}
                  </span>
                  <span style={{ flex: 1, fontSize: 12, color: 'var(--color-text-secondary)' }}>
                    {p.intent_type}
                  </span>
                  <button
                    onClick={() => handleDelete(p.id)}
                    style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 11 }}
                    title="Delete permanently"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
