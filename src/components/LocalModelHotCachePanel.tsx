// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O9 — Local Model Hot Cache Panel
// ==================================
// Shows which Ollama models are currently loaded in VRAM, which DNA signals
// triggered their preload, and provides manual warm/evict controls.

import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ────────────────────────────────────────────────────────────────────

interface HotCacheModel {
  name:           string;
  size_bytes:     number;
  size_vram:      number;
  vram_fraction:  number;
  loaded_at:      string | null;
  dna_confidence: number | null;
  trigger_type:   string | null;
}

interface HotCacheStatus {
  models:       HotCacheModel[];
  total_vram:   number;
  max_models:   number;
  vram_ceiling: number;
}

interface HotCacheWarmResult {
  preloaded:       string[];
  already_hot:     string[];
  skipped_vram:    string[];
  skipped_conf:    string[];
  vram_used_bytes: number;
}

interface HotCacheStats {
  total_preloads:     number;
  total_evictions:    number;
  dna_triggered:      number;
  recency_triggered:  number;
  avg_dna_confidence: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatBytes(b: number): string {
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(0)} MB`;
  return `${b} B`;
}

function relativeTime(iso: string): string {
  try {
    const diff = Date.now() - new Date(iso + (iso.endsWith('Z') ? '' : 'Z')).getTime();
    const mins = Math.floor(diff / 60_000);
    if (mins < 1)   return 'just now';
    if (mins < 60)  return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24)   return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  } catch { return iso; }
}

function vramBarColor(fraction: number): string {
  if (fraction >= 0.95) return '#ef4444';
  if (fraction >= 0.75) return '#f97316';
  if (fraction >= 0.50) return '#eab308';
  return '#22c55e';
}

function triggerLabel(t: string | null): string {
  if (t === 'dna')     return '🧬 DNA';
  if (t === 'recency') return '🕒 Recency';
  if (t === 'manual')  return '👆 Manual';
  return '—';
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function LocalModelHotCachePanel() {
  const [status,      setStatus]      = useState<HotCacheStatus | null>(null);
  const [stats,       setStats]       = useState<HotCacheStats | null>(null);
  const [lastWarm,    setLastWarm]    = useState<HotCacheWarmResult | null>(null);
  const [loading,     setLoading]     = useState(false);
  const [warming,     setWarming]     = useState(false);
  const [evicting,    setEvicting]    = useState<string | null>(null);
  const [error,       setError]       = useState<string | null>(null);
  const [days,        setDays]        = useState(30);
  const [keepMins,    setKeepMins]    = useState(15);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, st] = await Promise.all([
        invoke<HotCacheStatus>('get_hot_cache_status'),
        invoke<HotCacheStats>('get_hot_cache_stats', { days }),
      ]);
      setStatus(s);
      setStats(st);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { load(); }, [load]);

  // Auto-refresh every 30s
  useEffect(() => {
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [load]);

  async function runWarm() {
    setWarming(true);
    setError(null);
    try {
      const r = await invoke<HotCacheWarmResult>('warm_hot_cache', { keepAliveMins: keepMins });
      setLastWarm(r);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setWarming(false);
    }
  }

  async function evict(modelName: string) {
    setEvicting(modelName);
    try {
      await invoke('evict_hot_cache_model', { modelName });
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setEvicting(null);
    }
  }

  const vramCeiling  = status?.vram_ceiling ?? 8_000_000_000;
  const vramUsed     = status?.total_vram   ?? 0;
  const ceilingPct   = Math.min(100, (vramUsed / vramCeiling) * 100);

  return (
    <div style={{ padding: '16px', color: '#e2e8f0', fontFamily: 'inherit' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>🔥 Local Model Hot Cache</h3>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
            Keep Ollama models pre-loaded in VRAM — zero cold-start latency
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
            {loading ? '⏳' : '↻'}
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

      {/* VRAM budget bar */}
      {status && (
        <div style={{
          background: '#1e293b', border: '1px solid #334155',
          borderRadius: 8, padding: '10px 14px', marginBottom: 16,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
            <span style={{ color: '#94a3b8', fontWeight: 600 }}>VRAM Committed to Ollama</span>
            <span style={{ color: '#e2e8f0' }}>
              {formatBytes(vramUsed)} / {formatBytes(vramCeiling)} ceiling
            </span>
          </div>
          <div style={{ height: 8, background: '#0f172a', borderRadius: 4, overflow: 'hidden' }}>
            <div style={{
              width: `${ceilingPct}%`,
              height: '100%',
              background: vramPctColor(ceilingPct),
              borderRadius: 4,
              transition: 'width 0.4s ease',
            }} />
          </div>
          <div style={{ fontSize: 10, color: '#64748b', marginTop: 4 }}>
            {status.models.length} / {status.max_models} model slots occupied
          </div>
        </div>
      )}

      {/* Stats cards */}
      {stats && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 16 }}>
          <StatCard label="Total Preloads"    value={String(stats.total_preloads)} />
          <StatCard label="🧬 DNA Triggered"  value={String(stats.dna_triggered)}   color="#8b5cf6" />
          <StatCard label="🕒 Recency"        value={String(stats.recency_triggered)} color="#3b82f6" />
          <StatCard label="Total Evictions"   value={String(stats.total_evictions)}  color="#f97316" />
          <StatCard
            label="Avg DNA Confidence"
            value={stats.total_preloads > 0 ? `${(stats.avg_dna_confidence * 100).toFixed(0)}%` : '—'}
            color="#22c55e"
          />
          <StatCard
            label="Currently Hot"
            value={String(status?.models.length ?? 0)}
            color={(status?.models.length ?? 0) > 0 ? '#f97316' : '#64748b'}
          />
        </div>
      )}

      {/* Warm controls */}
      <div style={{
        background: '#1e293b', border: '1px solid #334155',
        borderRadius: 8, padding: '10px 14px', marginBottom: 16,
        display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
      }}>
        <span style={{ fontSize: 12, color: '#94a3b8' }}>Keep-alive:</span>
        {[5, 15, 30, 60].map(m => (
          <button
            key={m}
            onClick={() => setKeepMins(m)}
            style={{
              background: keepMins === m ? '#334155' : 'transparent',
              color: keepMins === m ? '#e2e8f0' : '#64748b',
              border: `1px solid ${keepMins === m ? '#475569' : '#1e293b'}`,
              borderRadius: 5, padding: '3px 10px', fontSize: 11,
              cursor: 'pointer',
            }}
          >
            {m}m
          </button>
        ))}
        <button
          onClick={runWarm}
          disabled={warming}
          style={{
            marginLeft: 'auto',
            background: warming ? '#1e293b' : '#f97316',
            color: '#fff', border: 'none', borderRadius: 6,
            padding: '6px 16px', fontSize: 12, cursor: warming ? 'not-allowed' : 'pointer',
            fontWeight: 600,
          }}
        >
          {warming ? '⏳ Warming…' : '🔥 Warm Cache'}
        </button>
      </div>

      {/* Last warm result */}
      {lastWarm && (
        <div style={{
          background: '#0f2027', border: '1px solid #22c55e40',
          borderRadius: 8, padding: '8px 12px', marginBottom: 14,
          fontSize: 12, display: 'flex', gap: 16, flexWrap: 'wrap',
        }}>
          {lastWarm.preloaded.length > 0 && (
            <span style={{ color: '#86efac' }}>
              ✅ Preloaded: {lastWarm.preloaded.join(', ')}
            </span>
          )}
          {lastWarm.already_hot.length > 0 && (
            <span style={{ color: '#fbbf24' }}>
              🔥 Already hot: {lastWarm.already_hot.join(', ')}
            </span>
          )}
          {lastWarm.skipped_vram.length > 0 && (
            <span style={{ color: '#f97316' }}>
              🚫 VRAM full: {lastWarm.skipped_vram.join(', ')}
            </span>
          )}
          {lastWarm.skipped_conf.length > 0 && (
            <span style={{ color: '#64748b' }}>
              ⬇️ Low confidence: {lastWarm.skipped_conf.join(', ')}
            </span>
          )}
          <span style={{ color: '#64748b' }}>
            VRAM at scan: {formatBytes(lastWarm.vram_used_bytes)}
          </span>
        </div>
      )}

      {/* Currently loaded models */}
      <div style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8', marginBottom: 8 }}>
        Currently Loaded ({status?.models.length ?? 0})
      </div>

      {status?.models.length === 0 && !loading && (
        <div style={{
          background: '#1e293b', borderRadius: 8, padding: '24px 16px',
          textAlign: 'center', color: '#64748b', fontSize: 13, marginBottom: 16,
        }}>
          No Ollama models are currently loaded in VRAM.
          {status && ' Click "Warm Cache" to preload recently-used models.'}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20 }}>
        {status?.models.map(m => (
          <ModelCard
            key={m.name}
            model={m}
            evicting={evicting === m.name}
            onEvict={() => evict(m.name)}
          />
        ))}
      </div>

      {/* Info footer */}
      <div style={{
        padding: '10px 14px',
        background: '#0f172a', borderRadius: 8, border: '1px solid #1e293b',
        fontSize: 11, color: '#64748b', lineHeight: 1.7,
      }}>
        <strong style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>How it works</strong>
        <span>🧬 DNA-triggered: acceptance_rate ≥ 70% from dna_model_outcomes</span>{'  ·  '}
        <span>🕒 Recency: used in last 2 hours</span>{'  ·  '}
        <span>VRAM gate: stops if Ollama load {'>'} {formatBytes(8_000_000_000)}</span>{'  ·  '}
        <span>Evict sends keep_alive:0 to Ollama — instant VRAM release</span>
      </div>
    </div>
  );
}

function vramPctColor(pct: number): string {
  if (pct >= 90) return '#ef4444';
  if (pct >= 70) return '#f97316';
  if (pct >= 50) return '#eab308';
  return '#22c55e';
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

interface ModelCardProps {
  model:    HotCacheModel;
  evicting: boolean;
  onEvict:  () => void;
}
function ModelCard({ model: m, evicting, onEvict }: ModelCardProps) {
  const vramPct = m.vram_fraction * 100;
  const barColor = vramBarColor(m.vram_fraction);

  return (
    <div style={{
      background: '#1e293b', borderRadius: 8,
      border: '1px solid #334155', padding: '10px 14px',
      display: 'flex', alignItems: 'center', gap: 12,
    }}>
      {/* Flame icon */}
      <div style={{ fontSize: 22, flexShrink: 0 }}>🔥</div>

      {/* Model info */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <span style={{ fontWeight: 600, fontSize: 13, color: '#e2e8f0' }}>{m.name}</span>
          {m.trigger_type && (
            <span style={{
              background: '#0f172a', border: '1px solid #334155',
              borderRadius: 4, padding: '1px 6px', fontSize: 10, color: '#94a3b8',
            }}>
              {triggerLabel(m.trigger_type)}
            </span>
          )}
          {m.dna_confidence !== null && m.dna_confidence > 0 && (
            <span style={{
              background: '#3b0764', border: '1px solid #7c3aed60',
              borderRadius: 4, padding: '1px 6px', fontSize: 10, color: '#a78bfa',
            }}>
              {(m.dna_confidence * 100).toFixed(0)}% confidence
            </span>
          )}
        </div>

        {/* VRAM bar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ flex: 1, height: 6, background: '#0f172a', borderRadius: 3, overflow: 'hidden' }}>
            <div style={{
              width: `${vramPct}%`,
              height: '100%',
              background: barColor,
              borderRadius: 3,
            }} />
          </div>
          <span style={{ fontSize: 10, color: '#64748b', minWidth: 80, textAlign: 'right' }}>
            {formatBytes(m.size_vram)} VRAM ({vramPct.toFixed(0)}%)
          </span>
        </div>
        <div style={{ fontSize: 10, color: '#475569', marginTop: 2 }}>
          Total: {formatBytes(m.size_bytes)}
          {m.loaded_at && ` · Loaded ${relativeTime(m.loaded_at)}`}
        </div>
      </div>

      {/* Evict button */}
      <button
        onClick={onEvict}
        disabled={evicting}
        title="Evict from VRAM (keep_alive:0)"
        style={{
          background: 'transparent',
          color: evicting ? '#374151' : '#ef4444',
          border: `1px solid ${evicting ? '#374151' : '#ef444440'}`,
          borderRadius: 6, padding: '4px 10px', fontSize: 11,
          cursor: evicting ? 'not-allowed' : 'pointer',
          flexShrink: 0,
        }}
      >
        {evicting ? '⏳' : '⏏ Evict'}
      </button>
    </div>
  );
}
