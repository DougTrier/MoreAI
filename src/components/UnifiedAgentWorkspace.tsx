// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Layers } from 'lucide-react';
import { useTranslation } from '../i18n';

// ─── Types ────────────────────────────────────────────────────────────────────

interface IntentPlanSummary {
  id: string;
  goal: string;
  status: string;
  worker_count: number;
  est_cost_cents: number;
  est_secs: number;
  created_at: string;
  executed_at: string | null;
}

interface SharedAsset {
  id: string;
  source_tab: string;
  asset_type: string;
  label: string;
  data_ref: string;
  tags: string[];
  created_at: string;
}

interface QualityGateConfig {
  image_threshold: number;
  copy_threshold: number;
  video_threshold: number;
  audio_threshold: number;
  max_retries: number;
  log_retries: boolean;
  surface_failed: boolean;
}

type Tab = 'plans' | 'assets' | 'quality';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

function statusBadge(s: string) {
  const map: Record<string, string> = {
    draft: '#64748b', approved: '#4ade80', running: '#60a5fa',
    complete: '#34d399', cancelled: '#f87171',
  };
  return (
    <span style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: 4,
      fontSize: '0.7rem', fontWeight: 600,
      background: (map[s] ?? '#64748b') + '22',
      color: map[s] ?? '#64748b',
      border: `1px solid ${(map[s] ?? '#64748b')}44`,
    }}>
      {s}
    </span>
  );
}

// ─── Styles (inline — intentionally minimal) ─────────────────────────────────

const ws: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', height: '100%',
  background: '#0f1117', color: '#e2e8f0', fontFamily: 'Inter, sans-serif', overflow: 'hidden',
};
const header: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12,
  padding: '16px 20px 12px', borderBottom: '1px solid #1e293b', flexShrink: 0,
};
const tabBar: React.CSSProperties = {
  display: 'flex', gap: 4, padding: '10px 20px 0',
  borderBottom: '1px solid #1e293b', flexShrink: 0,
};
const body: React.CSSProperties = { flex: 1, overflowY: 'auto', padding: 20 };
const panel: React.CSSProperties = {
  background: '#161b27', border: '1px solid #1e293b',
  borderRadius: 8, padding: 16, marginBottom: 16,
};
const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' };
const th: React.CSSProperties = {
  textAlign: 'left', color: '#64748b', fontWeight: 500,
  padding: '6px 8px', borderBottom: '1px solid #1e293b',
};
const td: React.CSSProperties = {
  padding: '8px', borderBottom: '1px solid #1a2133', color: '#cbd5e1', verticalAlign: 'middle',
};

// ─── Plans Panel ─────────────────────────────────────────────────────────────

function PlansPanel({ onNavigate: _onNavigate }: { onNavigate: (tab: string) => void }) {
  const { t } = useTranslation();
  const [plans, setPlans] = useState<IntentPlanSummary[]>([]);

  useEffect(() => {
    invoke<IntentPlanSummary[]>('list_intent_plans', { limit: 50 })
      .then(setPlans).catch(() => {});
  }, []);

  async function handleCancel(id: string) {
    await invoke('cancel_intent_plan', { planId: id });
    setPlans(p => p.map(x => x.id === id ? { ...x, status: 'cancelled' } : x));
  }

  if (plans.length === 0) {
    return <div style={{ textAlign: 'center', color: '#475569', padding: '40px 20px', fontSize: '0.85rem' }}>
      {t('uaw.noPlansYet', 'No intent plans yet. Use the ✦ bar (Ctrl+Shift+G) to create one.')}
    </div>;
  }

  return (
    <div style={panel}>
      <h3 style={{ fontSize: '0.85rem', fontWeight: 600, color: '#c4b5fd', margin: '0 0 12px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {t('uaw.intentPlanHistory', 'Intent Plan History')}
      </h3>
      <table style={table}>
        <thead>
          <tr>
            {[t('uaw.goal', 'Goal'), t('uaw.workers', 'Workers'), t('uaw.status', 'Status'), t('uaw.estTime', 'Est. Time'), t('uaw.created', 'Created'), ''].map(h => (
              <th key={h} style={th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {plans.map(p => (
            <tr key={p.id}>
              <td style={{ ...td, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.goal}</td>
              <td style={td}>{p.worker_count}</td>
              <td style={td}>{statusBadge(p.status)}</td>
              <td style={td}>{Math.ceil(p.est_secs / 60)} min</td>
              <td style={{ ...td, fontSize: '0.72rem', color: '#475569' }}>{fmtDate(p.created_at)}</td>
              <td style={td}>
                {p.status === 'draft' && (
                  <button
                    style={{ background: 'transparent', border: '1px solid #7f1d1d', borderRadius: 4, color: '#f87171', padding: '2px 8px', cursor: 'pointer', fontSize: '0.72rem' }}
                    onClick={() => handleCancel(p.id)}
                  >
                    {t('uaw.cancel', 'Cancel')}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Shared Assets Panel ─────────────────────────────────────────────────────

function AssetsPanel() {
  const { t } = useTranslation();
  const [assets, setAssets] = useState<SharedAsset[]>([]);
  const [filter, setFilter] = useState('');

  const fetch = useCallback(async () => {
    try {
      const a = await invoke<SharedAsset[]>('list_shared_assets', { assetType: null });
      setAssets(a);
    } catch {}
  }, []);

  useEffect(() => { fetch(); }, [fetch]);

  async function handleDelete(id: string) {
    await invoke('delete_shared_asset', { assetId: id });
    setAssets(a => a.filter(x => x.id !== id));
  }

  const TYPE_ICONS: Record<string, string> = {
    image: '🖼️', audio: '🎵', video: '🎬', '3d': '🧊',
    text: '📝', voice_clone: '🎙️',
  };

  const filtered = filter
    ? assets.filter(a => a.asset_type === filter || a.label.toLowerCase().includes(filter.toLowerCase()))
    : assets;

  return (
    <div style={panel}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <h3 style={{ fontSize: '0.85rem', fontWeight: 600, color: '#c4b5fd', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', flex: 1 }}>
          {t('uaw.sharedAssetsRegistry', 'Shared Assets Registry')}
        </h3>
        <input
          style={{ background: '#0f1117', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '5px 10px', fontSize: '0.8rem', width: 180 }}
          placeholder={t('uaw.filterPlaceholder', 'Filter by type or label…')}
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
      </div>

      {filtered.length === 0 ? (
        <p style={{ color: '#475569', fontSize: '0.8rem', textAlign: 'center', padding: '20px 0' }}>
          {t('uaw.noAssetsYet', 'No shared assets yet. Assets registered from any tab appear here.')}
        </p>
      ) : (
        <table style={table}>
          <thead>
            <tr>{[t('uaw.type', 'Type'), t('uaw.label', 'Label'), t('uaw.sourceTab', 'Source Tab'), t('uaw.tags', 'Tags'), t('uaw.created', 'Created'), ''].map(h => <th key={h} style={th}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {filtered.map(a => (
              <tr key={a.id}>
                <td style={td}>{TYPE_ICONS[a.asset_type] ?? '📦'} {a.asset_type}</td>
                <td style={td}>{a.label}</td>
                <td style={{ ...td, color: '#64748b', fontSize: '0.72rem' }}>{a.source_tab}</td>
                <td style={td}>
                  {a.tags.map(tag => (
                    <span key={tag} style={{ marginRight: 4, padding: '1px 6px', background: '#1e293b', borderRadius: 3, fontSize: '0.68rem', color: '#94a3b8' }}>
                      {tag}
                    </span>
                  ))}
                </td>
                <td style={{ ...td, fontSize: '0.72rem', color: '#475569' }}>{fmtDate(a.created_at)}</td>
                <td style={td}>
                  <button
                    style={{ background: 'transparent', border: '1px solid #7f1d1d', borderRadius: 4, color: '#f87171', padding: '2px 8px', cursor: 'pointer', fontSize: '0.72rem' }}
                    onClick={() => handleDelete(a.id)}
                  >{t('uaw.delete', 'Delete')}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ─── Quality Gate Config Panel ────────────────────────────────────────────────

function QualityPanel() {
  const { t } = useTranslation();
  const [cfg, setCfg] = useState<QualityGateConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    invoke<QualityGateConfig>('get_quality_gate_config').then(setCfg).catch(() => {});
  }, []);

  async function handleSave() {
    if (!cfg) return;
    setSaving(true); setSaved(false);
    try {
      await invoke('update_quality_gate_config', {
        imageThreshold: cfg.image_threshold,
        copyThreshold: cfg.copy_threshold,
        videoThreshold: cfg.video_threshold,
        audioThreshold: cfg.audio_threshold,
        maxRetries: cfg.max_retries,
        logRetries: cfg.log_retries,
        surfaceFailed: cfg.surface_failed,
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch {}
    finally { setSaving(false); }
  }

  if (!cfg) return <div style={{ color: '#475569', padding: 20, textAlign: 'center', fontSize: '0.8rem' }}>{t('uaw.loadingConfig', 'Loading config…')}</div>;

  const SliderField = ({ label, field, value }: { label: string; field: keyof QualityGateConfig; value: number }) => (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
        <label style={{ fontSize: '0.78rem', color: '#94a3b8' }}>{label}</label>
        <span style={{ fontSize: '0.78rem', color: '#c4b5fd', fontWeight: 600 }}>{(value * 100).toFixed(0)}%</span>
      </div>
      <input
        type="range" min={0} max={1} step={0.05} value={value}
        style={{ width: '100%', accentColor: '#7c3aed' }}
        onChange={e => setCfg(c => c ? { ...c, [field]: parseFloat(e.target.value) } : c)}
      />
    </div>
  );

  return (
    <div style={panel}>
      <h3 style={{ fontSize: '0.85rem', fontWeight: 600, color: '#c4b5fd', margin: '0 0 16px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {t('uaw.qualityGateConfig', 'Quality Gate Configuration (29C)')}
      </h3>
      <p style={{ fontSize: '0.78rem', color: '#64748b', marginBottom: 16 }}>
        {t('uaw.qualityGateDesc', 'Before surfacing results, the AI runs quality checks and retries failed steps up to the configured limit. Every retry is logged. If retries are exhausted, the failed output is shown alongside the error — never silently dropped.')}
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 16 }}>
        <div>
          <SliderField label={t('uaw.imageThreshold', 'Image Quality Threshold')} field="image_threshold" value={cfg.image_threshold} />
          <SliderField label={t('uaw.copyThreshold', 'Copy Readability Threshold')} field="copy_threshold" value={cfg.copy_threshold} />
        </div>
        <div>
          <SliderField label={t('uaw.videoThreshold', 'Video Quality Threshold')} field="video_threshold" value={cfg.video_threshold} />
          <SliderField label={t('uaw.audioThreshold', 'Audio Quality Threshold')} field="audio_threshold" value={cfg.audio_threshold} />
        </div>
      </div>

      <div style={{ display: 'flex', gap: 24, marginBottom: 16, flexWrap: 'wrap' }}>
        <div>
          <label style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', marginBottom: 4 }}>{t('uaw.maxRetries', 'Max Retries per Step')}</label>
          <input
            type="number" min={0} max={5} value={cfg.max_retries}
            style={{ width: 80, background: '#0f1117', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '6px 8px', fontSize: '0.83rem' }}
            onChange={e => setCfg(c => c ? { ...c, max_retries: parseInt(e.target.value, 10) || 0 } : c)}
          />
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer', fontSize: '0.8rem', color: '#94a3b8' }}>
          <input type="checkbox" checked={cfg.log_retries} onChange={e => setCfg(c => c ? { ...c, log_retries: e.target.checked } : c)} />
          {t('uaw.logRetries', 'Log all retries to Intent Log')}
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer', fontSize: '0.8rem', color: '#94a3b8' }}>
          <input type="checkbox" checked={cfg.surface_failed} onChange={e => setCfg(c => c ? { ...c, surface_failed: e.target.checked } : c)} />
          {t('uaw.surfaceFailed', 'Surface original failed output alongside retry')}
        </label>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <button
          style={{ padding: '8px 20px', background: '#7c3aed', border: 'none', borderRadius: 6, color: '#fff', fontWeight: 600, fontSize: '0.83rem', cursor: 'pointer' }}
          onClick={handleSave}
          disabled={saving}
        >
          {saving ? t('uaw.saving', 'Saving…') : t('uaw.saveConfig', 'Save Config')}
        </button>
        {saved && <span style={{ fontSize: '0.78rem', color: '#34d399' }}>✓ {t('uaw.saved', 'Saved')}</span>}
      </div>
    </div>
  );
}

// ─── Root ─────────────────────────────────────────────────────────────────────

export default function UnifiedAgentWorkspace({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('plans');

  const TABS: { id: Tab; label: string }[] = [
    { id: 'plans',   label: t('uaw.tabPlans', 'Intent Plans') },
    { id: 'assets',  label: t('uaw.tabAssets', 'Shared Assets') },
    { id: 'quality', label: t('uaw.tabQuality', 'Quality Gates (29C)') },
  ];

  return (
    <div style={ws}>
      <div style={header}>
        <Layers style={{ width: 28, height: 28, color: '#c4b5fd' }} />
        <h2 style={{ fontSize: '1.1rem', fontWeight: 600, color: '#f1f5f9', margin: 0 }}>{t('uaw.title', 'Unified Agent')}</h2>
        <span style={{ fontSize: '0.75rem', color: '#475569', marginLeft: 'auto' }}>{t('uaw.phase', 'Phase 29')}</span>
      </div>
      <div style={tabBar}>
        {TABS.map(tabItem => (
          <button
            key={tabItem.id}
            onClick={() => setTab(tabItem.id)}
            style={{
              padding: '6px 16px', border: 'none', background: 'transparent',
              color: tab === tabItem.id ? '#c4b5fd' : '#94a3b8',
              fontSize: '0.82rem', fontWeight: 500, cursor: 'pointer',
              borderBottom: tab === tabItem.id ? '2px solid #c4b5fd' : '2px solid transparent',
              transition: 'color 0.15s, border-color 0.15s',
            }}
          >
            {tabItem.label}
          </button>
        ))}
      </div>
      <div style={body}>
        {tab === 'plans'   && <PlansPanel onNavigate={onNavigate} />}
        {tab === 'assets'  && <AssetsPanel />}
        {tab === 'quality' && <QualityPanel />}
      </div>
    </div>
  );
}

