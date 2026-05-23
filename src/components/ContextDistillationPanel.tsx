// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O3 — Semantic Context Distillation Panel
// ==========================================
// Displays distillation statistics, model availability, and a log of recent
// distillation runs with compression ratios.  Includes a live "Try Distill"
// playground where you can paste context and see the compressed output.

import React, { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ────────────────────────────────────────────────────────────────────

interface DistillationStats {
  total_runs:         number;
  avg_compression:    number;  // ratio — 0.4 means 60% reduction
  total_tokens_saved: number;
  ollama_runs:        number;
  fallback_runs:      number;
}

interface DistillationSummary {
  id:               string;
  session_id:       string;
  intent_type:      string;
  original_tokens:  number;
  distilled_tokens: number;
  tokens_saved:     number;
  compression_ratio: number;
  model_used:       string;
  fallback_used:    number;
  created_at:       string;
}

interface DistillationModelStatus {
  available:   boolean;
  model_name:  string;
  ollama_up:   boolean;
}

interface DistillationResult {
  id:               string;
  session_id:       string;
  intent_type:      string;
  original_tokens:  number;
  distilled_tokens: number;
  tokens_saved:     number;
  compression_ratio: number;
  model_used:       string;
  fallback_used:    boolean;
  distilled_text:   string;
  skipped:          boolean;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function compressionColor(ratio: number): string {
  if (ratio <= 0.35) return '#22c55e';  // excellent — >65% reduction
  if (ratio <= 0.60) return '#3b82f6';  // good — 40-65% reduction
  if (ratio <= 0.80) return '#eab308';  // modest — 20-40%
  return '#94a3b8';                     // minimal
}

function compressionLabel(ratio: number): string {
  const pct = Math.round((1 - ratio) * 100);
  if (pct <= 0) return 'no change';
  return `−${pct}% tokens`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000)     return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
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
  } catch { return iso; }
}

const INTENT_COLORS: Record<string, string> = {
  code_review:  '#6366f1',
  analysis:     '#3b82f6',
  security:     '#ef4444',
  architecture: '#8b5cf6',
  debug:        '#f97316',
  general:      '#64748b',
  translate:    '#94a3b8',
  format:       '#94a3b8',
};

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function ContextDistillationPanel() {
  const [stats,     setStats]     = useState<DistillationStats | null>(null);
  const [records,   setRecords]   = useState<DistillationSummary[]>([]);
  const [modelInfo, setModelInfo] = useState<DistillationModelStatus | null>(null);
  const [loading,   setLoading]   = useState(false);
  const [error,     setError]     = useState<string | null>(null);
  const [days,      setDays]      = useState(30);

  // Playground
  const [playText,    setPlayText]    = useState('');
  const [playIntent,  setPlayIntent]  = useState('general');
  const [playForce,   setPlayForce]   = useState(false);
  const [playRunning, setPlayRunning] = useState(false);
  const [playResult,  setPlayResult]  = useState<DistillationResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, r, m] = await Promise.all([
        invoke<DistillationStats>('get_distillation_stats', { days }),
        invoke<DistillationSummary[]>('list_distillations', { days, limit: 50 }),
        invoke<DistillationModelStatus>('check_distillation_model'),
      ]);
      setStats(s);
      setRecords(r);
      setModelInfo(m);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { load(); }, [load]);

  async function runPlayground() {
    if (!playText.trim()) return;
    setPlayRunning(true);
    setPlayResult(null);
    try {
      const r = await invoke<DistillationResult>('distill_context', {
        sessionId:   'playground-' + Date.now(),
        contextText: playText,
        intentType:  playIntent,
        force:       playForce,
      });
      setPlayResult(r);
      await load(); // refresh stats
    } catch (e) {
      setError(String(e));
    } finally {
      setPlayRunning(false);
    }
  }

  return (
    <div style={{ padding: '16px', color: '#e2e8f0', fontFamily: 'inherit' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>🗜️ Semantic Context Distillation</h3>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
            Local Qwen distills context before the main model sees it — fewer tokens, higher signal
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
            onClick={load}
            disabled={loading}
            style={{
              background: '#1e293b', color: '#94a3b8',
              border: '1px solid #334155', borderRadius: 6,
              padding: '5px 12px', fontSize: 12, cursor: 'pointer',
            }}
          >
            {loading ? '⏳' : '↻'} Refresh
          </button>
        </div>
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

      {/* Model status banner */}
      {modelInfo && (
        <div style={{
          background: modelInfo.available ? '#052e16' : '#1c1917',
          border: `1px solid ${modelInfo.available ? '#16a34a40' : '#44403c40'}`,
          borderRadius: 8, padding: '8px 14px', marginBottom: 16,
          display: 'flex', alignItems: 'center', gap: 10, fontSize: 12,
        }}>
          <span style={{ fontSize: 16 }}>{modelInfo.available ? '✅' : modelInfo.ollama_up ? '⚠️' : '🔴'}</span>
          <span style={{ color: '#e2e8f0' }}>
            {modelInfo.available
              ? <><strong style={{ color: '#86efac' }}>{modelInfo.model_name}</strong> is available — Ollama distillation active</>
              : modelInfo.ollama_up
              ? <>Ollama is running but <strong style={{ color: '#fbbf24' }}>no Qwen model found</strong>. Run <code style={{ background: '#0f172a', padding: '1px 5px', borderRadius: 3 }}>ollama pull qwen2.5:1.5b</code> to enable AI distillation.</>
              : <>Ollama is not running — rule-based fallback will be used for distillation</>}
          </span>
        </div>
      )}

      {/* Stats cards */}
      {stats && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 20 }}>
          <StatCard label="Total Runs"      value={String(stats.total_runs)} />
          <StatCard
            label="Avg Compression"
            value={stats.total_runs > 0 ? compressionLabel(stats.avg_compression) : '—'}
            color={stats.total_runs > 0 ? compressionColor(stats.avg_compression) : '#64748b'}
          />
          <StatCard label="Tokens Saved"    value={formatTokens(stats.total_tokens_saved)} color="#22c55e" />
          <StatCard label="🤖 Ollama Runs"  value={String(stats.ollama_runs)}   color="#6366f1" />
          <StatCard label="⚙️ Fallback Runs" value={String(stats.fallback_runs)} color="#64748b" />
          <StatCard label="Reduction Rate"
            value={stats.total_runs > 0
              ? `${((1 - stats.avg_compression) * 100).toFixed(0)}%`
              : '—'}
            color={stats.total_runs > 0 ? compressionColor(stats.avg_compression) : '#64748b'}
          />
        </div>
      )}

      {/* Playground */}
      <details style={{ marginBottom: 20 }}>
        <summary style={{
          cursor: 'pointer', fontSize: 13, fontWeight: 600,
          color: '#94a3b8', padding: '8px 0', userSelect: 'none',
        }}>
          🧪 Distillation Playground — paste context to test
        </summary>
        <div style={{
          background: '#1e293b', borderRadius: 8, border: '1px solid #334155',
          padding: 14, marginTop: 8,
        }}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
            <label style={{ fontSize: 12, color: '#94a3b8', minWidth: 80 }}>Intent type</label>
            <select
              value={playIntent}
              onChange={e => setPlayIntent(e.target.value)}
              style={{
                background: '#0f172a', color: '#e2e8f0', border: '1px solid #334155',
                borderRadius: 5, padding: '3px 8px', fontSize: 12,
              }}
            >
              {['general','code_review','analysis','security','architecture','debug','explain'].map(v => (
                <option key={v} value={v}>{v}</option>
              ))}
            </select>
            <label style={{ fontSize: 12, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={playForce}
                onChange={e => setPlayForce(e.target.checked)}
                style={{ accentColor: '#6366f1' }}
              />
              Force distill (ignore token threshold)
            </label>
          </div>
          <textarea
            value={playText}
            onChange={e => setPlayText(e.target.value)}
            placeholder="Paste your context here (file contents, conversation history, etc.)…"
            rows={6}
            style={{
              width: '100%', background: '#0f172a', color: '#e2e8f0',
              border: '1px solid #334155', borderRadius: 6, padding: '8px',
              fontSize: 12, fontFamily: 'monospace', resize: 'vertical',
              boxSizing: 'border-box',
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
            <span style={{ fontSize: 11, color: '#64748b' }}>
              ~{Math.round(playText.length / 4)} tokens
            </span>
            <button
              onClick={runPlayground}
              disabled={playRunning || !playText.trim()}
              style={{
                background: playRunning ? '#1e293b' : '#6366f1',
                color: '#fff', border: 'none', borderRadius: 6,
                padding: '6px 16px', fontSize: 12, cursor: playRunning ? 'not-allowed' : 'pointer',
                fontWeight: 600,
              }}
            >
              {playRunning ? '⏳ Distilling…' : '🗜️ Distil'}
            </button>
          </div>

          {playResult && (
            <div style={{ marginTop: 12 }}>
              {playResult.skipped ? (
                <div style={{ fontSize: 12, color: '#64748b', padding: '8px' }}>
                  ℹ️ Context below distillation threshold (~{playResult.original_tokens} tokens) — passed through unchanged.
                  Check "Force distill" to override.
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
                    <Badge color={compressionColor(playResult.compression_ratio)}>
                      {compressionLabel(playResult.compression_ratio)}
                    </Badge>
                    <Badge color="#94a3b8">
                      {formatTokens(playResult.original_tokens)} → {formatTokens(playResult.distilled_tokens)} tokens
                    </Badge>
                    <Badge color={playResult.fallback_used ? '#64748b' : '#6366f1'}>
                      {playResult.fallback_used ? '⚙️ rule-based' : `🤖 ${playResult.model_used}`}
                    </Badge>
                  </div>
                  <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 4 }}>Distilled output:</div>
                  <pre style={{
                    background: '#0f172a', border: '1px solid #334155',
                    borderRadius: 6, padding: '10px', fontSize: 11,
                    color: '#e2e8f0', overflowX: 'auto', whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word', maxHeight: 300, overflowY: 'auto',
                  }}>
                    {playResult.distilled_text}
                  </pre>
                </>
              )}
            </div>
          )}
        </div>
      </details>

      {/* Distillation log */}
      <div style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8', marginBottom: 8 }}>
        Recent distillations ({records.length})
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {records.length === 0 && !loading && (
          <div style={{
            background: '#1e293b', borderRadius: 8, padding: '24px 16px',
            textAlign: 'center', color: '#64748b', fontSize: 13,
          }}>
            No distillations yet — use the playground above or run a session that exceeds the 1 000-token threshold.
          </div>
        )}
        {records.map(r => (
          <DistillationRow key={r.id} row={r} />
        ))}
      </div>

      {/* Threshold info */}
      <div style={{
        marginTop: 20, padding: '10px 14px',
        background: '#0f172a', borderRadius: 8, border: '1px solid #1e293b',
        fontSize: 11, color: '#64748b',
      }}>
        <strong style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>Distillation thresholds</strong>
        <span>{'< 1 000 tokens — pass through'}</span>{'  ·  '}
        <span>{'1 000–4 000 — analytical tasks only'}</span>{'  ·  '}
        <span>{'> 4 000 — always distil'}</span>{'  ·  '}
        <span>Literal tasks (translate/format/diff) are never distilled</span>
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

interface BadgeProps { color: string; children: React.ReactNode; }
function Badge({ color, children }: BadgeProps) {
  return (
    <span style={{
      background: color + '20', border: `1px solid ${color}60`,
      borderRadius: 4, padding: '2px 8px', fontSize: 11,
      color: color, fontWeight: 600,
    }}>
      {children}
    </span>
  );
}

interface DistillationRowProps { row: DistillationSummary; }
function DistillationRow({ row: r }: DistillationRowProps) {
  const color = compressionColor(r.compression_ratio);
  const intentColor = INTENT_COLORS[r.intent_type] ?? '#64748b';

  return (
    <div style={{
      background: '#1e293b', borderRadius: 6,
      border: '1px solid #334155',
      padding: '8px 12px',
      display: 'flex', alignItems: 'center', gap: 12,
    }}>
      {/* Compression badge */}
      <div style={{ minWidth: 64, textAlign: 'center' }}>
        <div style={{ fontSize: 14, fontWeight: 700, color, lineHeight: 1 }}>
          {compressionLabel(r.compression_ratio)}
        </div>
        <div style={{ fontSize: 9, color: '#64748b', marginTop: 1 }}>
          {formatTokens(r.original_tokens)} → {formatTokens(r.distilled_tokens)}
        </div>
      </div>

      {/* Intent + model */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 2 }}>
          <span style={{
            background: intentColor + '20', border: `1px solid ${intentColor}60`,
            borderRadius: 4, padding: '1px 6px', fontSize: 10, color: intentColor,
          }}>
            {r.intent_type}
          </span>
          <span style={{ fontSize: 10, color: r.fallback_used ? '#64748b' : '#818cf8' }}>
            {r.fallback_used ? '⚙️ rule-based' : `🤖 ${r.model_used}`}
          </span>
        </div>
        <div style={{ fontSize: 10, color: '#64748b', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {r.session_id}
        </div>
      </div>

      {/* Tokens saved */}
      <div style={{ textAlign: 'right', flexShrink: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: '#22c55e' }}>
          −{formatTokens(r.tokens_saved)}
        </div>
        <div style={{ fontSize: 10, color: '#64748b' }}>saved</div>
      </div>

      {/* Time */}
      <div style={{ fontSize: 10, color: '#64748b', flexShrink: 0, minWidth: 52, textAlign: 'right' }}>
        {relativeTime(r.created_at)}
      </div>
    </div>
  );
}
