// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O15 — Inference Result Micro-Cache Panel
// ==========================================
// Shows the persistent cross-session LRU cache for deterministic LLM sub-task results.
// Complementary to O10 (run-scoped in-memory dedup) — this cache survives across sessions.
// Populated whenever worker_dispatch completes a generate_text call that was a cache miss.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface MicroCacheStats {
  total_entries: number;
  total_hits: number;
  total_size_bytes: number;
  max_size_bytes: number;
  fill_pct: number;
  unique_models: number;
  hit_rate_pct: number;
  oldest_entry_at: string | null;
  newest_entry_at: string | null;
}

interface MicroCacheEntry {
  id: string;
  input_hash: string;
  model_id: string;
  task_type: string;
  hit_count: number;
  size_bytes: number;
  created_at: string;
  last_hit: string;
}

function fmtBytes(n: number): string {
  if (n >= 1_073_741_824) return `${(n / 1_073_741_824).toFixed(2)} GB`;
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  if (n >= 1_024) return `${(n / 1_024).toFixed(1)} KB`;
  return `${n} B`;
}

function fmtDate(s: string): string {
  return new Date(s).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export default function MicroCachePanel() {
  const [stats, setStats] = useState<MicroCacheStats | null>(null);
  const [entries, setEntries] = useState<MicroCacheEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const [s, e] = await Promise.all([
        invoke<MicroCacheStats>('get_micro_cache_stats'),
        invoke<MicroCacheEntry[]>('get_micro_cache_entries', { limit: 50 }),
      ]);
      setStats(s);
      setEntries(e);
    } catch (ex) {
      setErr(String(ex));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleClear() {
    if (!confirm('Clear all inference micro-cache entries? All persisted results will be deleted.')) return;
    setClearing(true);
    try {
      await invoke('clear_micro_cache');
      await load();
    } catch (ex) {
      setErr(String(ex));
    } finally {
      setClearing(false);
    }
  }

  // Fill bar color: green < 60%, yellow < 85%, red >= 85%
  function fillColor(pct: number): string {
    if (pct >= 85) return '#ef4444';
    if (pct >= 60) return '#f59e0b';
    return '#4ade80';
  }

  return (
    <div style={{ padding: '16px', color: 'var(--color-text-primary)', fontSize: 13 }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>💾 Inference Micro-Cache</h3>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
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
            title="Delete all cached inference results"
          >
            Clear All
          </button>
        </div>
      </div>

      {err && (
        <div style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid #ef4444', borderRadius: 6, padding: '8px 12px', marginBottom: 12, color: '#ef4444', fontSize: 12 }}>
          {err}
        </div>
      )}

      {stats && (
        <>
          {/* Summary cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(155px, 1fr))', gap: 10, marginBottom: 16 }}>
            {[
              {
                label: 'Hit Rate',
                value: `${stats.hit_rate_pct.toFixed(1)}%`,
                sub: `${stats.total_hits.toLocaleString()} hits`,
                accent: stats.hit_rate_pct >= 20,
              },
              {
                label: 'Cached Entries',
                value: stats.total_entries.toLocaleString(),
                sub: `${stats.unique_models} model${stats.unique_models !== 1 ? 's' : ''}`,
                accent: false,
              },
              {
                label: 'Cache Size',
                value: fmtBytes(stats.total_size_bytes),
                sub: `of ${fmtBytes(stats.max_size_bytes)} limit`,
                accent: stats.fill_pct >= 60,
              },
              {
                label: 'Total Hits',
                value: stats.total_hits.toLocaleString(),
                sub: 'API calls avoided',
                accent: stats.total_hits > 0,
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

          {/* Storage fill bar */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--color-text-secondary)', marginBottom: 4 }}>
              <span>Cache Storage</span>
              <span>{stats.fill_pct.toFixed(1)}% used — LRU eviction at 500 MB</span>
            </div>
            <div style={{ background: 'var(--color-bg-elevated, #1a1b2e)', borderRadius: 4, height: 8, overflow: 'hidden', border: '1px solid var(--color-border)' }}>
              <div style={{
                width: `${Math.min(stats.fill_pct, 100)}%`,
                height: '100%',
                background: fillColor(stats.fill_pct),
                borderRadius: 4,
                transition: 'width 0.4s ease',
              }} />
            </div>
            {stats.oldest_entry_at && stats.newest_entry_at && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--color-text-dim)', marginTop: 3 }}>
                <span>Oldest: {fmtDate(stats.oldest_entry_at)}</span>
                <span>Newest: {fmtDate(stats.newest_entry_at)}</span>
              </div>
            )}
          </div>

          {/* How it works */}
          <div style={{ background: 'rgba(91,110,245,0.05)', border: '1px solid rgba(91,110,245,0.2)', borderRadius: 8, padding: '12px 14px', marginBottom: 20, fontSize: 12 }}>
            <strong style={{ display: 'block', marginBottom: 4 }}>How it works</strong>
            <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
              Every{' '}
              <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 4px' }}>generate_text</code>{' '}
              worker call is content-addressed by SHA-256 of its full inputs (model, task type,
              prompt, system prompt, token limit). On a cache miss, the result is stored here
              and reused in any future session — even weeks later — as long as the inputs
              are identical.
              <br /><br />
              <strong>Lookup order:</strong> O10 in-memory (this run) → O15 persistent (any session) → model API.
              <br />
              <strong>Eviction:</strong> LRU — least-recently-hit entries are deleted when total size exceeds 500 MB.
              <br />
              <strong>Invalidation:</strong> use <em>Invalidate by Source</em> when a source file has changed and
              cached results derived from it are stale.
            </div>
          </div>

          {/* Recent entries table */}
          {entries.length > 0 ? (
            <div>
              <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 12, color: 'var(--color-text-secondary)' }}>
                RECENT ENTRIES ({entries.length})
              </div>
              <div style={{ maxHeight: 260, overflowY: 'auto', borderRadius: 6, border: '1px solid var(--color-border)' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: 'var(--color-bg-elevated, #1a1b2e)', position: 'sticky', top: 0 }}>
                      {['Hash', 'Model', 'Task', 'Hits', 'Size', 'Last Hit'].map(h => (
                        <th key={h} style={{ padding: '6px 10px', textAlign: 'left', color: 'var(--color-text-secondary)', fontWeight: 500, borderBottom: '1px solid var(--color-border)' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((e, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                        <td style={{ padding: '5px 10px', fontFamily: 'monospace', fontSize: 11, color: 'var(--color-text-dim)' }}>
                          {e.input_hash}
                        </td>
                        <td style={{ padding: '5px 10px', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--color-text-secondary)' }} title={e.model_id}>
                          {e.model_id.split('/').pop() ?? e.model_id}
                        </td>
                        <td style={{ padding: '5px 10px', color: 'var(--color-text-secondary)' }}>{e.task_type}</td>
                        <td style={{ padding: '5px 10px', color: e.hit_count > 0 ? '#4ade80' : 'var(--color-text-secondary)' }}>
                          {e.hit_count}
                        </td>
                        <td style={{ padding: '5px 10px' }}>{fmtBytes(e.size_bytes)}</td>
                        <td style={{ padding: '5px 10px', color: 'var(--color-text-dim)' }}>{fmtDate(e.last_hit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: '24px 16px', color: 'var(--color-text-secondary)', fontSize: 13 }}>
              <div style={{ fontSize: 24, marginBottom: 8 }}>💾</div>
              No cached entries yet.
              <br />
              <span style={{ fontSize: 12, marginTop: 6, display: 'block' }}>
                The micro-cache fills automatically as workflow runs complete{' '}
                <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 3px' }}>generate_text</code>{' '}
                steps. Identical sub-tasks in future runs will be served instantly from here.
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
