// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O13 — Context Window Budget Manager Panel
// ==========================================
// Displays per-session context window utilisation broken down into priority
// tiers (system, task, history, files, speculative). Highlights high-pressure
// sessions and shows which eviction action would be triggered.

import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ────────────────────────────────────────────────────────────────────

interface BudgetStats {
  total_snapshots:         number;
  avg_pressure_pct:        number;
  high_pressure_count:     number;
  event_distill_history:   number;
  event_evict_speculative: number;
  event_distill_files:     number;
}

interface HighPressureSession {
  session_id:     string;
  model_id:       string;
  pressure_pct:   number;
  tokens_used:    number;
  window_limit:   number;
  pressure_event: string | null;
  created_at:     string;
}

interface ContextBudgetReport {
  snapshots_created: number;
  sessions_scanned:  number;
  high_pressure:     number;
  avg_pressure_pct:  number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const EVENT_LABELS: Record<string, string> = {
  distill_history:   '⚡ Distill History',
  evict_speculative: '🗑️ Evict Speculative',
  distill_files:     '📄 Distill Files',
};

const EVENT_COLORS: Record<string, string> = {
  distill_history:   '#ef4444',  // red — most critical
  evict_speculative: '#f97316',  // orange
  distill_files:     '#eab308',  // yellow
};

function pressureColor(pct: number): string {
  if (pct >= 95) return '#ef4444';
  if (pct >= 85) return '#f97316';
  if (pct >= 70) return '#eab308';
  return '#22c55e';
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000)     return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function shortModel(modelId: string): string {
  const parts = modelId.split('/');
  return parts[parts.length - 1].replace(/-\d{8}$/, '');
}

function relativeTime(iso: string): string {
  try {
    const diff = Date.now() - new Date(iso + 'Z').getTime();
    const mins = Math.floor(diff / 60_000);
    if (mins < 1)   return 'just now';
    if (mins < 60)  return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24)   return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  } catch {
    return iso;
  }
}

// ─── Sub-components ───────────────────────────────────────────────────────────

interface GaugeBarProps {
  pct: number;
}
function GaugeBar({ pct }: GaugeBarProps) {
  const clamped = Math.min(100, Math.max(0, pct));
  const color   = pressureColor(clamped);
  return (
    <div style={{
      width: '100%', height: 8, background: '#334155',
      borderRadius: 4, overflow: 'hidden', marginTop: 4,
    }}>
      <div style={{
        width: `${clamped}%`,
        height: '100%',
        background: color,
        borderRadius: 4,
        transition: 'width 0.4s ease',
      }} />
    </div>
  );
}

interface TierBarProps {
  system:      number;
  task:        number;
  history:     number;
  files:       number;
  speculative: number;
  limit:       number;
}
function TierBar({ system, task, history, files, speculative, limit }: TierBarProps) {
  if (limit <= 0) return null;
  const pct  = (v: number) => Math.min(100, (v / limit) * 100);
  const tiers = [
    { label: 'System',      value: system,      color: '#6366f1' },
    { label: 'Task',        value: task,        color: '#8b5cf6' },
    { label: 'History',     value: history,     color: '#3b82f6' },
    { label: 'Files',       value: files,       color: '#06b6d4' },
    { label: 'Speculative', value: speculative, color: '#64748b' },
  ];
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', height: 12, borderRadius: 4, overflow: 'hidden', gap: 1 }}>
        {tiers.map(t => t.value > 0 && (
          <div
            key={t.label}
            title={`${t.label}: ${formatTokens(t.value)} (${pct(t.value).toFixed(1)}%)`}
            style={{
              width: `${pct(t.value)}%`,
              background: t.color,
              flexShrink: 0,
            }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', gap: 12, marginTop: 4, flexWrap: 'wrap' }}>
        {tiers.map(t => (
          <span key={t.label} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, color: '#94a3b8' }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: t.color, display: 'inline-block' }} />
            {t.label}: {formatTokens(t.value)}
          </span>
        ))}
      </div>
    </div>
  );
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function ContextBudgetPanel() {
  const [stats,    setStats]    = useState<BudgetStats | null>(null);
  const [sessions, setSessions] = useState<HighPressureSession[]>([]);
  const [loading,  setLoading]  = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [lastReport, setLastReport] = useState<ContextBudgetReport | null>(null);
  const [error,    setError]    = useState<string | null>(null);
  const [days,     setDays]     = useState(30);
  const [threshold, setThreshold] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, sess] = await Promise.all([
        invoke<BudgetStats>('get_budget_stats', { days }),
        invoke<HighPressureSession[]>('list_high_pressure_sessions', { days, threshold }),
      ]);
      setStats(s);
      setSessions(sess);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [days, threshold]);

  useEffect(() => { load(); }, [load]);

  async function runAnalysis() {
    setAnalyzing(true);
    setError(null);
    try {
      const report = await invoke<ContextBudgetReport>('analyze_context_budgets', { days });
      setLastReport(report);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setAnalyzing(false);
    }
  }

  return (
    <div style={{ padding: '16px', color: '#e2e8f0', fontFamily: 'inherit' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>📐 Context Window Budget</h3>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
            Track context pressure and tier breakdown across sessions
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            value={days}
            onChange={e => setDays(Number(e.target.value))}
            style={{
              background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155',
              borderRadius: 6, padding: '4px 8px', fontSize: 12,
            }}
          >
            <option value={7}>7 days</option>
            <option value={14}>14 days</option>
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
          </select>
          <button
            onClick={runAnalysis}
            disabled={analyzing}
            style={{
              background: analyzing ? '#1e293b' : '#3b82f6',
              color: '#fff', border: 'none', borderRadius: 6,
              padding: '6px 14px', fontSize: 12, cursor: analyzing ? 'not-allowed' : 'pointer',
              fontWeight: 600,
            }}
          >
            {analyzing ? '⏳ Scanning…' : '🔍 Scan Now'}
          </button>
        </div>
      </div>

      {/* Last report summary */}
      {lastReport && (
        <div style={{
          background: '#0f2027', border: '1px solid #22c55e40',
          borderRadius: 8, padding: '8px 12px', marginBottom: 14,
          fontSize: 12, color: '#86efac', display: 'flex', gap: 16, flexWrap: 'wrap',
        }}>
          <span>✅ Scanned {lastReport.sessions_scanned} session(s)</span>
          <span>📸 {lastReport.snapshots_created} snapshot(s) created/updated</span>
          <span>🔴 {lastReport.high_pressure} high-pressure (≥70%)</span>
          <span>📊 Avg pressure: {lastReport.avg_pressure_pct.toFixed(1)}%</span>
        </div>
      )}

      {error && (
        <div style={{
          background: '#450a0a', border: '1px solid #991b1b',
          borderRadius: 8, padding: '8px 12px', marginBottom: 14,
          fontSize: 12, color: '#fca5a5',
        }}>
          ❌ {error}
        </div>
      )}

      {/* Stats cards */}
      {stats && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 20 }}>
          <StatCard label="Total Snapshots"  value={String(stats.total_snapshots)} />
          <StatCard label="Avg Pressure"     value={`${stats.avg_pressure_pct.toFixed(1)}%`} color={pressureColor(stats.avg_pressure_pct)} />
          <StatCard label="High Pressure (≥70%)" value={String(stats.high_pressure_count)} color={stats.high_pressure_count > 0 ? '#ef4444' : '#22c55e'} />
          <StatCard label="⚡ Distill History"   value={String(stats.event_distill_history)}   color={stats.event_distill_history > 0 ? '#ef4444' : '#64748b'} />
          <StatCard label="🗑️ Evict Speculative" value={String(stats.event_evict_speculative)} color={stats.event_evict_speculative > 0 ? '#f97316' : '#64748b'} />
          <StatCard label="📄 Distill Files"     value={String(stats.event_distill_files)}     color={stats.event_distill_files > 0 ? '#eab308' : '#64748b'} />
        </div>
      )}

      {/* Threshold filter */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <span style={{ fontSize: 12, color: '#94a3b8' }}>Show pressure ≥</span>
        {[0, 50, 70, 85, 95].map(v => (
          <button
            key={v}
            onClick={() => setThreshold(v)}
            style={{
              background: threshold === v ? '#334155' : 'transparent',
              color: threshold === v ? '#e2e8f0' : '#64748b',
              border: `1px solid ${threshold === v ? '#475569' : '#1e293b'}`,
              borderRadius: 5, padding: '3px 10px', fontSize: 11,
              cursor: 'pointer',
            }}
          >
            {v === 0 ? 'All' : `${v}%`}
          </button>
        ))}
        <span style={{ fontSize: 12, color: '#64748b', marginLeft: 'auto' }}>
          {loading ? '⏳ Loading…' : `${sessions.length} session(s)`}
        </span>
      </div>

      {/* Session list */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {sessions.length === 0 && !loading && (
          <div style={{
            background: '#1e293b', borderRadius: 8, padding: '24px 16px',
            textAlign: 'center', color: '#64748b', fontSize: 13,
          }}>
            {stats?.total_snapshots === 0
              ? 'No snapshots yet — click "Scan Now" to analyse recent sessions.'
              : 'No sessions match the current pressure filter.'}
          </div>
        )}
        {sessions.map(s => (
          <SessionCard key={`${s.session_id}:${s.model_id}`} session={s} />
        ))}
      </div>

      {/* Tier legend */}
      <div style={{
        marginTop: 24, padding: '10px 14px',
        background: '#0f172a', borderRadius: 8, border: '1px solid #1e293b',
        fontSize: 11, color: '#64748b', lineHeight: 1.7,
      }}>
        <strong style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>Tier Priority (eviction order — lowest first)</strong>
        <span style={{ color: '#64748b' }}>🗑️ Speculative</span>
        {'  →  '}
        <span style={{ color: '#06b6d4' }}>📄 Files</span>
        {'  →  '}
        <span style={{ color: '#3b82f6' }}>🕒 History</span>
        {'  →  '}
        <span style={{ color: '#8b5cf6' }}>📋 Task</span>
        {'  →  '}
        <span style={{ color: '#6366f1' }}>⚙️ System</span>
        {'  (never evicted)'}
      </div>
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

interface StatCardProps {
  label: string;
  value: string;
  color?: string;
}
function StatCard({ label, value, color = '#e2e8f0' }: StatCardProps) {
  return (
    <div style={{
      background: '#1e293b', borderRadius: 8, padding: '10px 14px',
      border: '1px solid #334155',
    }}>
      <div style={{ fontSize: 11, color: '#64748b', marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color }}>{value}</div>
    </div>
  );
}

interface TierDetail {
  tier_system:      number;
  tier_task:        number;
  tier_history:     number;
  tier_files:       number;
  tier_speculative: number;
  window_limit:     number;
}

interface SessionCardProps {
  session: HighPressureSession;
}
function SessionCard({ session: s }: SessionCardProps) {
  const [detail, setDetail] = useState<TierDetail | null>(null);
  const [expanded, setExpanded] = useState(false);

  async function expand() {
    if (expanded) { setExpanded(false); return; }
    try {
      const snap = await invoke<TierDetail | null>('get_context_budget', { sessionId: s.session_id });
      if (snap) setDetail(snap);
    } catch { /* ignore */ }
    setExpanded(true);
  }

  const pctColor = pressureColor(s.pressure_pct);
  const eventLabel = s.pressure_event ? EVENT_LABELS[s.pressure_event] : null;
  const eventColor = s.pressure_event ? EVENT_COLORS[s.pressure_event] : '#64748b';

  return (
    <div style={{
      background: '#1e293b', borderRadius: 8,
      border: `1px solid ${s.pressure_pct >= 70 ? pctColor + '60' : '#334155'}`,
      overflow: 'hidden',
    }}>
      <div
        onClick={expand}
        style={{
          padding: '10px 14px', cursor: 'pointer',
          display: 'flex', alignItems: 'center', gap: 12,
        }}
      >
        {/* Pressure gauge */}
        <div style={{ minWidth: 54, textAlign: 'center' }}>
          <div style={{ fontSize: 18, fontWeight: 700, color: pctColor, lineHeight: 1 }}>
            {s.pressure_pct.toFixed(0)}%
          </div>
          <div style={{ fontSize: 9, color: '#64748b', marginTop: 1 }}>pressure</div>
        </div>

        {/* Session info */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 2 }}>
            <span style={{
              background: '#0f172a', border: '1px solid #334155',
              borderRadius: 4, padding: '1px 6px', fontSize: 10, color: '#94a3b8',
              fontFamily: 'monospace',
            }}>
              {shortModel(s.model_id)}
            </span>
            {eventLabel && (
              <span style={{
                background: eventColor + '20', border: `1px solid ${eventColor}60`,
                borderRadius: 4, padding: '1px 6px', fontSize: 10,
                color: eventColor, fontWeight: 600,
              }}>
                {eventLabel}
              </span>
            )}
          </div>
          <div style={{ fontSize: 10, color: '#64748b', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {s.session_id}
          </div>
        </div>

        {/* Tokens used / limit */}
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>
            {formatTokens(s.tokens_used)}
          </div>
          <div style={{ fontSize: 10, color: '#64748b' }}>
            / {formatTokens(s.window_limit)}
          </div>
        </div>

        {/* Time */}
        <div style={{ fontSize: 10, color: '#64748b', flexShrink: 0, minWidth: 48, textAlign: 'right' }}>
          {relativeTime(s.created_at)}
        </div>

        <div style={{ color: '#475569', fontSize: 12 }}>{expanded ? '▲' : '▼'}</div>
      </div>

      {/* Expanded tier breakdown */}
      {expanded && (
        <div style={{ padding: '0 14px 14px', borderTop: '1px solid #334155' }}>
          <GaugeBar pct={s.pressure_pct} />
          {detail && (
            <TierBar
              system={detail.tier_system}
              task={detail.tier_task}
              history={detail.tier_history}
              files={detail.tier_files}
              speculative={detail.tier_speculative}
              limit={s.window_limit}
            />
          )}
          <div style={{ marginTop: 8, fontSize: 11, color: '#64748b' }}>
            <span style={{ color: '#94a3b8', fontWeight: 600 }}>Eviction policy: </span>
            {s.pressure_pct >= 95
              ? 'Critical — distill conversation history immediately'
              : s.pressure_pct >= 85
              ? 'High — evict speculative context blocks'
              : s.pressure_pct >= 70
              ? 'Moderate — distill or truncate file context'
              : 'Normal — no eviction needed'}
          </div>
        </div>
      )}
    </div>
  );
}
