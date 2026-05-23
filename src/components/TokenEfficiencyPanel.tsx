// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O11 — Token Efficiency Analyzer Panel
// ========================================
// Surfaces prompt waste from historical execution data.
// All analysis is local — no prompt content leaves the device.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface TokenEfficiencyStats {
  window_days: number;
  total_runs: number;
  avg_tokens_in: number;
  median_tokens_in: number;
  p75_tokens_in: number;
  p95_tokens_in: number;
  estimated_optimal_avg: number;
  waste_pct: number;
  estimated_monthly_saving_usd: number;
  total_tokens_analyzed: number;
}

interface TokenEfficiencyRule {
  id: string;
  title: string;
  description: string;
  rule_type: string;
  rule_data: string;
  tokens_saved_estimate: number;
  run_count: number;
  applied: boolean;
  dismissed: boolean;
  created_at: string;
}

interface AnalysisReport {
  stats: TokenEfficiencyStats;
  rules_found: number;
  rules_new: number;
}

const RULE_TYPE_LABELS: Record<string, string> = {
  distribution:    '📊 Distribution',
  context_file:    '📎 Context File',
  low_yield:       '⚠️ Low Yield',
  redundancy:      '🔄 Redundancy',
  model_mismatch:  '🤖 Model Mismatch',
};

function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export default function TokenEfficiencyPanel() {
  const [stats, setStats] = useState<TokenEfficiencyStats | null>(null);
  const [rules, setRules] = useState<TokenEfficiencyRule[]>([]);
  const [days, setDays] = useState(30);
  const [analysing, setAnalysing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastReport, setLastReport] = useState<AnalysisReport | null>(null);
  const [err, setErr] = useState('');

  const loadStats = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const [s, r] = await Promise.all([
        invoke<TokenEfficiencyStats>('get_token_efficiency_stats', { days }),
        invoke<TokenEfficiencyRule[]>('get_token_efficiency_rules'),
      ]);
      setStats(s);
      setRules(r);
    } catch (e) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { loadStats(); }, [loadStats]);

  async function handleAnalyse() {
    setAnalysing(true);
    setErr('');
    try {
      const report = await invoke<AnalysisReport>('run_token_efficiency_analysis', { days });
      setLastReport(report);
      setStats(report.stats);
      const r = await invoke<TokenEfficiencyRule[]>('get_token_efficiency_rules');
      setRules(r);
    } catch (e) {
      setErr(String(e));
    } finally {
      setAnalysing(false);
    }
  }

  async function handleApply(id: string) {
    try {
      await invoke('apply_efficiency_rule', { id });
      setRules(prev => prev.map(r => r.id === id ? { ...r, applied: true } : r));
    } catch (e) { setErr(String(e)); }
  }

  async function handleDismiss(id: string) {
    try {
      await invoke('dismiss_efficiency_rule', { id });
      setRules(prev => prev.map(r => r.id === id ? { ...r, dismissed: true } : r));
    } catch (e) { setErr(String(e)); }
  }

  async function handleDelete(id: string) {
    try {
      await invoke('delete_efficiency_rule', { id });
      setRules(prev => prev.filter(r => r.id !== id));
    } catch (e) { setErr(String(e)); }
  }

  const activeRules = rules.filter(r => !r.dismissed && !r.applied);
  const appliedRules = rules.filter(r => r.applied && !r.dismissed);
  const dismissedRules = rules.filter(r => r.dismissed);

  return (
    <div style={{ padding: '16px', color: 'var(--color-text-primary)', fontSize: 13 }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>📊 Token Efficiency Analyzer</h3>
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
            onClick={loadStats}
            disabled={loading}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 10px', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 12 }}
          >
            {loading ? 'Loading…' : '↺ Refresh'}
          </button>
          <button
            onClick={handleAnalyse}
            disabled={analysing}
            style={{ background: 'var(--color-accent)', border: 'none', borderRadius: 5, padding: '4px 14px', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600, opacity: analysing ? 0.7 : 1 }}
          >
            {analysing ? 'Analysing…' : '🔍 Run Analysis'}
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
          Analysis complete — {lastReport.rules_found} pattern{lastReport.rules_found !== 1 ? 's' : ''} found
          {lastReport.rules_new > 0 ? `, ${lastReport.rules_new} new` : ', all previously known'}.
        </div>
      )}

      {stats && stats.total_runs > 0 && (
        <>
          {/* Summary cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10, marginBottom: 20 }}>
            {[
              { label: 'Avg Prompt Size', value: fmtTok(stats.avg_tokens_in) + ' tok', sub: `${stats.total_runs} runs`, accent: false },
              { label: 'Est. Optimal', value: fmtTok(stats.estimated_optimal_avg) + ' tok', sub: 'p25 of distribution', accent: false },
              { label: 'Waste', value: `${stats.waste_pct.toFixed(0)}%`, sub: 'of avg prompt is excess', accent: stats.waste_pct > 20 },
              { label: 'Monthly Saving', value: `$${stats.estimated_monthly_saving_usd.toFixed(2)}`, sub: 'if waste eliminated', accent: stats.estimated_monthly_saving_usd > 1 },
              { label: 'p75 Size', value: fmtTok(stats.p75_tokens_in) + ' tok', sub: '75th percentile', accent: false },
              { label: 'p95 Size', value: fmtTok(stats.p95_tokens_in) + ' tok', sub: '95th percentile', accent: false },
            ].map(card => (
              <div key={card.label} style={{
                background: card.accent ? 'rgba(91,110,245,0.08)' : 'var(--color-bg-elevated, #1a1b2e)',
                border: `1px solid ${card.accent ? 'var(--color-accent)' : 'var(--color-border)'}`,
                borderRadius: 8, padding: '12px 14px',
              }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginBottom: 4 }}>{card.label}</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: card.accent ? 'var(--color-accent)' : 'var(--color-text-primary)' }}>{card.value}</div>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 2 }}>{card.sub}</div>
              </div>
            ))}
          </div>

          {/* How it works */}
          <div style={{ background: 'rgba(91,110,245,0.05)', border: '1px solid rgba(91,110,245,0.2)', borderRadius: 8, padding: '12px 14px', marginBottom: 20, fontSize: 12 }}>
            <strong style={{ display: 'block', marginBottom: 4 }}>How it works</strong>
            <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
              Analysis reads <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>execution_traces</code> and{' '}
              <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>sessions</code> locally.
              No prompt content is ever sent externally. Five detectors run:
              token distribution variance, over-included context files,
              high-token low-acceptance correlation, repeated prompt patterns,
              and model cost mismatch. Click <strong>Run Analysis</strong> to refresh findings.
              <br /><br />
              <strong>Estimated optimal size</strong> = p25 of token distribution — your leanest 25% of prompts.
              Eliminating waste means bringing average toward that level.
            </div>
          </div>
        </>
      )}

      {stats && stats.total_runs === 0 && (
        <div style={{ textAlign: 'center', padding: '24px 16px', color: 'var(--color-text-secondary)', fontSize: 13, marginBottom: 20 }}>
          <div style={{ fontSize: 24, marginBottom: 8 }}>📊</div>
          No execution data in the last {stats.window_days} days.
          <br />
          <span style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
            Run some AI prompts and come back to see token efficiency patterns.
          </span>
        </div>
      )}

      {/* Active findings */}
      {activeRules.length > 0 && (
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontWeight: 600, marginBottom: 10, fontSize: 12, color: 'var(--color-text-secondary)' }}>
            FINDINGS ({activeRules.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {activeRules.map(rule => (
              <div key={rule.id} style={{
                background: 'var(--color-bg-elevated, #1a1b2e)',
                border: '1px solid var(--color-border)',
                borderRadius: 8, padding: '12px 14px',
              }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <span style={{ fontSize: 11, background: 'rgba(91,110,245,0.15)', color: 'var(--color-accent)', borderRadius: 3, padding: '1px 6px' }}>
                        {RULE_TYPE_LABELS[rule.rule_type] ?? rule.rule_type}
                      </span>
                      <span style={{ fontSize: 11, color: '#4ade80' }}>
                        ~{fmtTok(rule.tokens_saved_estimate)} tok saved/run
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>
                        {rule.run_count} runs
                      </span>
                    </div>
                    <div style={{ fontWeight: 600, marginBottom: 4, fontSize: 13 }}>{rule.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>{rule.description}</div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                    <button
                      onClick={() => handleApply(rule.id)}
                      style={{ background: 'var(--color-accent)', border: 'none', borderRadius: 5, padding: '4px 12px', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 600 }}
                    >
                      ✓ Apply Fix
                    </button>
                    <button
                      onClick={() => handleDismiss(rule.id)}
                      style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 10px', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 11 }}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!analysing && rules.length === 0 && stats && stats.total_runs > 0 && (
        <div style={{ textAlign: 'center', padding: '16px', color: 'var(--color-text-secondary)', fontSize: 12 }}>
          No findings yet — click <strong>Run Analysis</strong> to scan your execution history.
        </div>
      )}

      {/* Applied rules */}
      {appliedRules.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 12, color: 'var(--color-text-secondary)' }}>
            APPLIED FIXES ({appliedRules.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {appliedRules.map(rule => (
              <div key={rule.id} style={{
                display: 'flex', alignItems: 'center', gap: 10,
                background: 'rgba(74,222,128,0.05)',
                border: '1px solid rgba(74,222,128,0.2)',
                borderRadius: 6, padding: '8px 12px',
              }}>
                <span style={{ color: '#4ade80', fontSize: 13 }}>✓</span>
                <div style={{ flex: 1, fontSize: 12 }}>{rule.title}</div>
                <button
                  onClick={() => handleDelete(rule.id)}
                  style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 11 }}
                  title="Remove"
                >✕</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Dismissed (collapsed) */}
      {dismissedRules.length > 0 && (
        <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textAlign: 'right' }}>
          {dismissedRules.length} finding{dismissedRules.length !== 1 ? 's' : ''} dismissed
        </div>
      )}
    </div>
  );
}
