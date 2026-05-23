// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O7 — Prompt Cache Maximizer Panel
// ====================================
// Shows Anthropic prompt cache performance: hit rate, tokens saved, estimated
// USD saved, latency comparison. Cache is applied automatically by the adapter
// on every Anthropic request — this panel surfaces the results.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface CacheEfficiencySummary {
  total_runs: number;
  cache_hit_runs: number;
  hit_rate_pct: number;
  total_tokens_saved: number;
  estimated_usd_saved: number;
  avg_latency_cache_hit_ms: number;
  avg_latency_cold_ms: number;
  active_model_count: number;
  window_days: number;
}

interface CacheSessionStat {
  session_id: string;
  model_id: string;
  cache_hit: boolean;
  tokens_in: number;
  tokens_saved: number;
  latency_ms: number;
  created_at: string;
}

function fmt(n: number, decimals = 1): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(decimals)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(decimals)}K`;
  return n.toFixed(0);
}

function fmtMs(ms: number): string {
  if (ms <= 0) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

export default function PromptCachePanel() {
  const [summary, setSummary] = useState<CacheEfficiencySummary | null>(null);
  const [recentHits, setRecentHits] = useState<CacheSessionStat[]>([]);
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const [s, hits] = await Promise.all([
        invoke<CacheEfficiencySummary>('get_cache_efficiency_summary', { days }),
        invoke<CacheSessionStat[]>('get_prompt_cache_stats', { days }),
      ]);
      setSummary(s);
      setRecentHits(hits.slice(0, 50));
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }, [days]);

  useEffect(() => { load(); }, [load]);

  async function handleReset() {
    if (!confirm('Reset prompt cache stats? This clears all recorded cache hit data from execution_traces.')) return;
    setResetting(true);
    try {
      await invoke('reset_prompt_cache_stats');
      await load();
    } catch (e) { setErr(String(e)); }
    finally { setResetting(false); }
  }

  const latencySpeedup = summary && summary.avg_latency_cold_ms > 0 && summary.avg_latency_cache_hit_ms > 0
    ? (summary.avg_latency_cold_ms / summary.avg_latency_cache_hit_ms).toFixed(1)
    : null;

  return (
    <div style={{ padding: '16px', color: 'var(--color-text-primary)', fontSize: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>⚡ Prompt Cache Maximizer</h3>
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
            onClick={handleReset}
            disabled={resetting}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 10px', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 12 }}
            title="Reset all cache hit tracking data"
          >
            Reset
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
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 10, marginBottom: 20 }}>
            {[
              { label: 'Cache Hit Rate', value: `${summary.hit_rate_pct.toFixed(1)}%`, sub: `${summary.cache_hit_runs} / ${summary.total_runs} runs`, accent: summary.hit_rate_pct >= 50 },
              { label: 'Tokens Saved', value: fmt(summary.total_tokens_saved), sub: 'from Anthropic cache', accent: false },
              { label: 'Est. $ Saved', value: `$${summary.estimated_usd_saved.toFixed(2)}`, sub: `last ${summary.window_days} days`, accent: summary.estimated_usd_saved > 1 },
              { label: 'Active Models', value: String(summary.active_model_count), sub: 'with cache activity', accent: false },
              { label: 'Latency (cached)', value: fmtMs(summary.avg_latency_cache_hit_ms), sub: latencySpeedup ? `${latencySpeedup}× faster` : 'avg', accent: !!latencySpeedup },
              { label: 'Latency (cold)', value: fmtMs(summary.avg_latency_cold_ms), sub: 'avg uncached', accent: false },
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
              Every Anthropic (Claude) request is automatically structured for maximum cache hit rates:
              the system prompt and stable conversation history are marked with <code style={{ background: 'rgba(255,255,255,0.08)', borderRadius: 3, padding: '0 4px' }}>cache_control: ephemeral</code>,
              and variable content (your new message) is placed last. Anthropic returns cached prefix tokens
              at ~10% of the normal input price with ~5× lower latency.
              <br /><br />
              <strong>Cache TTL:</strong> 5 minutes per breakpoint.
              <strong style={{ marginLeft: 8 }}>Max breakpoints:</strong> 4 per request.
              <strong style={{ marginLeft: 8 }}>Minimum cacheable tokens:</strong> 1,024 for Claude Sonnet/Haiku.
              Caching is always-on for Anthropic — no configuration needed.
            </div>
          </div>

          {/* Recent cache hit runs */}
          {recentHits.length > 0 && (
            <div>
              <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 12, color: 'var(--color-text-secondary)' }}>
                RECENT CACHE HITS ({recentHits.length})
              </div>
              <div style={{ maxHeight: 280, overflowY: 'auto', borderRadius: 6, border: '1px solid var(--color-border)' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: 'var(--color-bg-elevated, #1a1b2e)', position: 'sticky', top: 0 }}>
                      {['Model', 'Tokens In', 'Tokens Saved', 'Latency', 'When'].map(h => (
                        <th key={h} style={{ padding: '6px 10px', textAlign: 'left', color: 'var(--color-text-secondary)', fontWeight: 500, borderBottom: '1px solid var(--color-border)' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {recentHits.map((hit, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                        <td style={{ padding: '5px 10px', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--color-text-secondary)' }} title={hit.model_id}>
                          {hit.model_id.split('/').pop() ?? hit.model_id}
                        </td>
                        <td style={{ padding: '5px 10px' }}>{fmt(hit.tokens_in)}</td>
                        <td style={{ padding: '5px 10px', color: '#4ade80' }}>{fmt(hit.tokens_saved)}</td>
                        <td style={{ padding: '5px 10px' }}>{fmtMs(hit.latency_ms)}</td>
                        <td style={{ padding: '5px 10px', color: 'var(--color-text-dim)' }}>
                          {new Date(hit.created_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {summary.cache_hit_runs === 0 && (
            <div style={{ textAlign: 'center', padding: '24px 16px', color: 'var(--color-text-secondary)', fontSize: 13 }}>
              <div style={{ fontSize: 24, marginBottom: 8 }}>📊</div>
              No cache hits recorded yet in the last {summary.window_days} days.
              <br />
              <span style={{ fontSize: 12, marginTop: 6, display: 'block' }}>
                Cache hits accumulate automatically once you run conversations with Claude (Anthropic) models.
                The first request in a session creates the cache; subsequent requests with the same system prompt hit it.
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
