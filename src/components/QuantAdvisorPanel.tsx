// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O12 — Adaptive Quantization Advisor Panel
// ===========================================
// Displays per-model quantization recommendations derived from real acceptance
// rates and VRAM projections. Lets users see what switching quants would gain
// or save, and generates the ollama pull command to act on the recommendation.

import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ────────────────────────────────────────────────────────────────────

interface QuantRecommendation {
  id:                    string;
  model_base:            string;
  current_quant:         string;
  recommended_quant:     string;
  current_size_bytes:    number | null;
  current_acceptance:    number;
  predicted_acceptance:  number;
  acceptance_delta:      number;
  vram_delta_bytes:      number;
  inference_speed_delta: number;
  recommendation_type:   string;
  reason:                string;
  dismissed:             number;
  created_at:            string;
}

interface QuantAdvisorStats {
  total_recommendations: number;
  upgrades:              number;
  downgrades:            number;
  dismissed:             number;
  total_vram_saveable:   number;
  avg_acceptance_gain:   number;
}

interface QuantAdvisorReport {
  models_scanned:            number;
  recommendations:           number;
  upgrades:                  number;
  downgrades:                number;
  total_vram_saveable_bytes: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatBytes(b: number): string {
  const abs = Math.abs(b);
  if (abs >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (abs >= 1e6) return `${(b / 1e6).toFixed(0)} MB`;
  return `${b} B`;
}

function acceptancePct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function deltaBadgeColor(type_: string): string {
  if (type_ === 'upgrade')   return '#8b5cf6';
  if (type_ === 'downgrade') return '#22c55e';
  return '#64748b';
}

function deltaLabel(type_: string): string {
  if (type_ === 'upgrade')   return '⬆️ Upgrade';
  if (type_ === 'downgrade') return '⬇️ Downgrade';
  return '✅ Optimal';
}

function pullCommand(modelBase: string, recommendedQuant: string): string {
  return `ollama pull ${modelBase}-${recommendedQuant}`;
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function QuantAdvisorPanel() {
  const [recs,      setRecs]      = useState<QuantRecommendation[]>([]);
  const [stats,     setStats]     = useState<QuantAdvisorStats | null>(null);
  const [report,    setReport]    = useState<QuantAdvisorReport | null>(null);
  const [loading,   setLoading]   = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [error,     setError]     = useState<string | null>(null);
  const [filter,    setFilter]    = useState<'all' | 'upgrade' | 'downgrade'>('all');
  const [copied,    setCopied]    = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, s] = await Promise.all([
        invoke<QuantRecommendation[]>('get_quant_recommendations'),
        invoke<QuantAdvisorStats>('get_quant_advisor_stats'),
      ]);
      setRecs(r);
      setStats(s);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function runAnalysis() {
    setAnalyzing(true);
    setError(null);
    try {
      const r = await invoke<QuantAdvisorReport>('analyze_quantization', { days: 30 });
      setReport(r);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setAnalyzing(false);
    }
  }

  async function dismiss(id: string) {
    try {
      await invoke('dismiss_quant_recommendation', { id });
      setRecs(prev => prev.filter(r => r.id !== id));
      await invoke<QuantAdvisorStats>('get_quant_advisor_stats').then(setStats);
    } catch (e) {
      setError(String(e));
    }
  }

  function copyCmd(cmd: string, id: string) {
    navigator.clipboard.writeText(cmd).catch(() => {});
    setCopied(id);
    setTimeout(() => setCopied(null), 2000);
  }

  const filtered = recs.filter(r =>
    filter === 'all' ? true : r.recommendation_type === filter
  );

  return (
    <div style={{ padding: '16px', color: '#e2e8f0', fontFamily: 'inherit' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>⚖️ Adaptive Quantization Advisor</h3>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
            Personalized quant recommendations based on your acceptance rates and hardware
          </p>
        </div>
        <button
          onClick={runAnalysis}
          disabled={analyzing}
          style={{
            background: analyzing ? '#1e293b' : '#8b5cf6',
            color: '#fff', border: 'none', borderRadius: 6,
            padding: '6px 14px', fontSize: 12, cursor: analyzing ? 'not-allowed' : 'pointer',
            fontWeight: 600,
          }}
        >
          {analyzing ? '⏳ Analyzing…' : '🔍 Analyze'}
        </button>
      </div>

      {error && (
        <div style={{
          background: '#450a0a', border: '1px solid #991b1b',
          borderRadius: 8, padding: '8px 12px', marginBottom: 14,
          fontSize: 12, color: '#fca5a5',
        }}>
          ❌ {error}
        </div>
      )}

      {/* Analysis report */}
      {report && (
        <div style={{
          background: '#0f2027', border: '1px solid #22c55e40',
          borderRadius: 8, padding: '8px 12px', marginBottom: 14,
          fontSize: 12, color: '#86efac', display: 'flex', gap: 16, flexWrap: 'wrap',
        }}>
          <span>✅ Scanned {report.models_scanned} models</span>
          <span>⬆️ {report.upgrades} upgrade(s)</span>
          <span>⬇️ {report.downgrades} downgrade(s)</span>
          {report.total_vram_saveable_bytes > 0 && (
            <span>💾 {formatBytes(report.total_vram_saveable_bytes)} VRAM saveable</span>
          )}
        </div>
      )}

      {/* Stats cards */}
      {stats && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 16 }}>
          <StatCard label="Total Recommendations" value={String(stats.total_recommendations)} />
          <StatCard label="⬆️ Upgrades"   value={String(stats.upgrades)}   color="#8b5cf6" />
          <StatCard label="⬇️ Downgrades" value={String(stats.downgrades)} color="#22c55e" />
          <StatCard
            label="💾 VRAM Saveable"
            value={stats.total_vram_saveable > 0 ? formatBytes(stats.total_vram_saveable) : '—'}
            color="#22c55e"
          />
          <StatCard
            label="Avg Acceptance Gain"
            value={stats.upgrades > 0 ? `+${(stats.avg_acceptance_gain * 100).toFixed(1)}%` : '—'}
            color="#8b5cf6"
          />
          <StatCard label="Dismissed" value={String(stats.dismissed)} color="#64748b" />
        </div>
      )}

      {/* Filter chips */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, alignItems: 'center' }}>
        {(['all', 'upgrade', 'downgrade'] as const).map(f => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            style={{
              background: filter === f ? '#334155' : 'transparent',
              color: filter === f ? '#e2e8f0' : '#64748b',
              border: `1px solid ${filter === f ? '#475569' : '#1e293b'}`,
              borderRadius: 5, padding: '3px 12px', fontSize: 11,
              cursor: 'pointer', textTransform: 'capitalize',
            }}
          >
            {f === 'all' ? `All (${recs.length})` : f === 'upgrade' ? `⬆️ Upgrades (${recs.filter(r => r.recommendation_type === 'upgrade').length})` : `⬇️ Downgrades (${recs.filter(r => r.recommendation_type === 'downgrade').length})`}
          </button>
        ))}
        <span style={{ fontSize: 12, color: '#64748b', marginLeft: 'auto' }}>
          {loading ? '⏳ Loading…' : `${filtered.length} shown`}
        </span>
      </div>

      {/* Recommendation cards */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {filtered.length === 0 && !loading && (
          <div style={{
            background: '#1e293b', borderRadius: 8, padding: '24px 16px',
            textAlign: 'center', color: '#64748b', fontSize: 13,
          }}>
            {recs.length === 0
              ? 'No recommendations yet — click "Analyze" to scan your installed models.'
              : 'No recommendations match the current filter.'}
          </div>
        )}
        {filtered.map(rec => (
          <RecCard
            key={rec.id}
            rec={rec}
            copied={copied === rec.id}
            onCopy={() => copyCmd(pullCommand(rec.model_base, rec.recommended_quant), rec.id)}
            onDismiss={() => dismiss(rec.id)}
          />
        ))}
      </div>

      {/* How it works footer */}
      <div style={{
        marginTop: 20, padding: '10px 14px',
        background: '#0f172a', borderRadius: 8, border: '1px solid #1e293b',
        fontSize: 11, color: '#64748b', lineHeight: 1.7,
      }}>
        <strong style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>How recommendations are generated</strong>
        Acceptance rates from <code style={{ background: '#1e293b', padding: '0 3px' }}>dna_model_outcomes</code> (min 3 runs) ·
        VRAM projected from Ollama model size × quant ratio ·
        Quality model: Q4_K_M=90%, Q5_K_M=95%, Q6_K=98%, Q8_0=100% of full quality ·
        Upgrade threshold: ≥+3% acceptance · Downgrade threshold: ≤-5% acceptance + ≥10% VRAM saving
      </div>
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

interface StatCardProps { label: string; value: string; color?: string; }
function StatCard({ label, value, color = '#e2e8f0' }: StatCardProps) {
  return (
    <div style={{ background: '#1e293b', borderRadius: 8, padding: '10px 14px', border: '1px solid #334155' }}>
      <div style={{ fontSize: 11, color: '#64748b', marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color }}>{value}</div>
    </div>
  );
}

interface RecCardProps {
  rec:       QuantRecommendation;
  copied:    boolean;
  onCopy:    () => void;
  onDismiss: () => void;
}
function RecCard({ rec, copied, onCopy, onDismiss }: RecCardProps) {
  const badgeColor = deltaBadgeColor(rec.recommendation_type);
  const cmd        = pullCommand(rec.model_base, rec.recommended_quant);
  const isUpgrade  = rec.recommendation_type === 'upgrade';

  return (
    <div style={{
      background: '#1e293b', borderRadius: 8,
      border: `1px solid ${badgeColor}40`,
      padding: '12px 14px',
    }}>
      {/* Top row */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 8 }}>
        <span style={{
          background: badgeColor + '20', border: `1px solid ${badgeColor}60`,
          borderRadius: 4, padding: '2px 8px', fontSize: 11, color: badgeColor,
          fontWeight: 600, flexShrink: 0,
        }}>
          {deltaLabel(rec.recommendation_type)}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', marginBottom: 2 }}>
            {rec.model_base}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
            <span style={{ background: '#334155', borderRadius: 3, padding: '1px 5px', fontFamily: 'monospace' }}>
              {rec.current_quant}
            </span>
            <span style={{ color: '#475569' }}>→</span>
            <span style={{
              background: badgeColor + '20', borderRadius: 3, padding: '1px 5px',
              fontFamily: 'monospace', color: badgeColor,
            }}>
              {rec.recommended_quant}
            </span>
          </div>
        </div>
        {/* Metric pills */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flexShrink: 0, alignItems: 'flex-end' }}>
          <span style={{
            background: isUpgrade ? '#3b0764' : '#052e16',
            border: `1px solid ${isUpgrade ? '#7c3aed40' : '#16a34a40'}`,
            borderRadius: 4, padding: '1px 7px', fontSize: 10,
            color: isUpgrade ? '#a78bfa' : '#86efac',
          }}>
            {isUpgrade ? '+' : ''}{(rec.acceptance_delta * 100).toFixed(1)}% acceptance
          </span>
          <span style={{
            background: rec.vram_delta_bytes < 0 ? '#052e16' : '#1c1917',
            border: `1px solid ${rec.vram_delta_bytes < 0 ? '#16a34a40' : '#44403c40'}`,
            borderRadius: 4, padding: '1px 7px', fontSize: 10,
            color: rec.vram_delta_bytes < 0 ? '#86efac' : '#fca5a5',
          }}>
            {rec.vram_delta_bytes < 0 ? '−' : '+'}{formatBytes(Math.abs(rec.vram_delta_bytes))} VRAM
          </span>
        </div>
      </div>

      {/* Acceptance rate bar */}
      <div style={{ marginBottom: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#64748b', marginBottom: 3 }}>
          <span>Current: {acceptancePct(rec.current_acceptance)}</span>
          <span>Projected: {acceptancePct(rec.predicted_acceptance)}</span>
        </div>
        <div style={{ position: 'relative', height: 6, background: '#0f172a', borderRadius: 3, overflow: 'hidden' }}>
          <div style={{
            position: 'absolute', left: 0, height: '100%',
            width: `${rec.current_acceptance * 100}%`,
            background: '#334155', borderRadius: 3,
          }} />
          <div style={{
            position: 'absolute', left: 0, height: '100%',
            width: `${rec.predicted_acceptance * 100}%`,
            background: badgeColor + 'a0', borderRadius: 3,
          }} />
        </div>
      </div>

      {/* Reason */}
      <div style={{ fontSize: 11, color: '#64748b', marginBottom: 10 }}>{rec.reason}</div>

      {/* Pull command + actions */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <code style={{
          flex: 1, background: '#0f172a', border: '1px solid #334155',
          borderRadius: 5, padding: '5px 8px', fontSize: 11,
          color: '#94a3b8', fontFamily: 'monospace', overflow: 'hidden',
          textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {cmd}
        </code>
        <button
          onClick={onCopy}
          style={{
            background: copied ? '#052e16' : '#1e293b',
            color: copied ? '#86efac' : '#94a3b8',
            border: `1px solid ${copied ? '#16a34a40' : '#334155'}`,
            borderRadius: 5, padding: '4px 10px', fontSize: 11,
            cursor: 'pointer', flexShrink: 0, transition: 'all 0.2s',
          }}
        >
          {copied ? '✓ Copied' : '📋 Copy'}
        </button>
        <button
          onClick={onDismiss}
          title="Dismiss this recommendation"
          style={{
            background: 'transparent', color: '#475569',
            border: '1px solid #1e293b', borderRadius: 5,
            padding: '4px 8px', fontSize: 11, cursor: 'pointer',
          }}
        >
          ✕
        </button>
      </div>
    </div>
  );
}
