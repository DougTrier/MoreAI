// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O10 — Sub-Query Deduplication Panel
// =====================================
// Shows per-run deduplication stats: cache hits, operations deduplicated, bytes saved.
// The sub-query cache is scoped to each workflow run — it never leaks between runs.
// Populated by executor.rs when each run finishes.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface SubQuerySummary {
  total_runs: number;
  runs_with_hits: number;
  total_hits: number;
  total_misses: number;
  total_ops_deduped: number;
  total_bytes_saved: number;
  hit_rate_pct: number;
  window_days: number;
}

interface SubQueryRunStat {
  run_id: string;
  hit_count: number;
  miss_count: number;
  ops_deduped: number;
  bytes_saved: number;
  created_at: string;
}

function fmtBytes(n: number): string {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  if (n >= 1_024) return `${(n / 1_024).toFixed(1)} KB`;
  return `${n} B`;
}

function fmtNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export default function SubQueryCachePanel() {
  const [summary, setSummary] = useState<SubQuerySummary | null>(null);
  const [runs, setRuns] = useState<SubQueryRunStat[]>([]);
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const [s, r] = await Promise.all([
        invoke<SubQuerySummary>('get_sub_query_stats', { days }),
        invoke<SubQueryRunStat[]>('get_sub_query_run_stats', { limit: 50 }),
      ]);
      setSummary(s);
      setRuns(r);
    } catch (e) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { load(); }, [load]);

  async function handleClear() {
    if (!confirm('Clear all sub-query deduplication history? This deletes all recorded run stats.')) return;
    setClearing(true);
    try {
      await invoke('clear_sub_query_history');
      await load();
    } catch (e) {
      setErr(String(e));
    } finally {
      setClearing(false);
    }
  }

  return (
    <div style={{ padding: '16px', color: 'var(--color-text-primary)', fontSize: 13 }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>🔁 Sub-Query Deduplication</h3>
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
            onClick={load}
            disabled={loading}
            style={{ background: 'var(--color-accent)', border: 'none', borderRadius: 5, padding: '4px 12px', color: '#fff', cursor: 'pointer', fontSize: 12, opacity: loading ? 0.6 : 1 }}
          >
            {loading ? 'Loading…' : '↺ Refresh'}
          </button>
          <button
            onClick={handleClear}
            disabled={clearing}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 10px', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 12 }}
            title="Clear all deduplication history"
          >
            Clear
          </button>
        </div>
      </div>

      {err && (
        <div style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid #ef4444', borderRadius: 6, padding: '8px 12px', marginBottom: 12, color: '#ef4444', fontSize: 12 }}>
          {err}
        </div>
      )}

      {summary && (
        <>
          {/* Summary cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(155px, 1fr))', gap: 10, marginBottom: 20 }}>
            {[
              {
                label: 'Dedup Hit Rate',
                value: `${summary.hit_rate_pct.toFixed(1)}%`,
                sub: `${summary.total_hits} hits / ${summary.total_hits + summary.total_misses} ops`,
                accent: summary.hit_rate_pct >= 30,
              },
              {
                label: 'Ops Deduplicated',
                value: fmtNum(summary.total_ops_deduped),
                sub: 'redundant I/O skipped',
                accent: summary.total_ops_deduped > 0,
              },
              {
                label: 'Bytes Saved',
                value: fmtBytes(summary.total_bytes_saved),
                sub: 'from cached reads',
                accent: summary.total_bytes_saved > 1024,
              },
              {
                label: 'Runs w/ Hits',
                value: `${summary.runs_with_hits}`,
                sub: `of ${summary.total_runs} total runs`,
                accent: false,
              },
            ].map(card => (
              <div key={card.label} style={{
                background: card.accent ? 'rgba(91,110,245,0.08)' : 'var(--color-bg-elevated, #1a1b2e)',
                border: `1px solid ${card.accent ? 'var(--color-accent)' : 'var(--color-border)'}`,
                borderRadius: 8, padding: '12px 14px',
              }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginBottom: 4 }}>{card.label}</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: card.accent ? 'var(--color-accent)' : 'var(--color-text-primary)' }}>{card.value}</div>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 2 }}>{card.sub}</div>
              </div>
            ))}
          </div>

          {/* How it works */}
          <div style={{ background: 'rgba(91,110,245,0.05)', border: '1px solid rgba(91,110,245,0.2)', borderRadius: 8, padding: '12px 14px', marginBottom: 20, fontSize: 12 }}>
            <strong style={{ display: 'block', marginBottom: 4 }}>How it works</strong>
            <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
              When a workflow run dispatches multiple steps, each step's I/O operation is keyed
              by a SHA-256 of its inputs. If two steps in the same run read the same file, generate
              the same text, or call the same local server endpoint with identical inputs, only the
              first call executes — the rest are served from the in-memory cache instantly.
              <br /><br />
              The cache is <strong>scoped to a single run</strong> and cleared when the run
              completes — no data leaks between runs. Cached operations include:{' '}
              <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 4px' }}>read_file</code>,{' '}
              <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 4px' }}>generate_text</code>,{' '}
              and all local media server workers (voice, music, image, video).
              <br /><br />
              <strong>Note:</strong> write_file is never cached — writes always execute for correctness.
            </div>
          </div>

          {/* Per-run table */}
          {runs.length > 0 ? (
            <div>
              <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 12, color: 'var(--color-text-secondary)' }}>
                RECENT RUNS ({runs.length})
              </div>
              <div style={{ maxHeight: 280, overflowY: 'auto', borderRadius: 6, border: '1px solid var(--color-border)' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: 'var(--color-bg-elevated, #1a1b2e)', position: 'sticky', top: 0 }}>
                      {['Run ID', 'Hits', 'Misses', 'Ops Deduped', 'Bytes Saved', 'When'].map(h => (
                        <th key={h} style={{ padding: '6px 10px', textAlign: 'left', color: 'var(--color-text-secondary)', fontWeight: 500, borderBottom: '1px solid var(--color-border)' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((r, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                        <td style={{ padding: '5px 10px', fontFamily: 'monospace', fontSize: 11, color: 'var(--color-text-dim)', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.run_id}>
                          {r.run_id.slice(0, 8)}…
                        </td>
                        <td style={{ padding: '5px 10px', color: r.hit_count > 0 ? '#4ade80' : 'var(--color-text-secondary)' }}>
                          {r.hit_count}
                        </td>
                        <td style={{ padding: '5px 10px' }}>{r.miss_count}</td>
                        <td style={{ padding: '5px 10px', color: r.ops_deduped > 0 ? 'var(--color-accent)' : 'var(--color-text-secondary)' }}>
                          {r.ops_deduped}
                        </td>
                        <td style={{ padding: '5px 10px' }}>{fmtBytes(r.bytes_saved)}</td>
                        <td style={{ padding: '5px 10px', color: 'var(--color-text-dim)' }}>
                          {new Date(r.created_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: '24px 16px', color: 'var(--color-text-secondary)', fontSize: 13 }}>
              <div style={{ fontSize: 24, marginBottom: 8 }}>🔁</div>
              No deduplication data recorded yet in the last {summary.window_days} days.
              <br />
              <span style={{ fontSize: 12, marginTop: 6, display: 'block' }}>
                Stats accumulate when workflow runs complete. Multi-step skills with repeated
                file reads or model calls will show deduplication savings here.
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
