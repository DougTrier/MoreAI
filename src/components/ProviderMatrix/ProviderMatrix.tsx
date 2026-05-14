// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ProviderMatrix.tsx — Shared model picker across all four studios.
 * ===================================================================
 * See PLAN_PROVIDER_MATRIX.md. Drop into 3D / Game / Avatar / Music
 * studios via <ProviderMatrix studioId="threed" onModelSelect={…} />.
 *
 * Surfaces both local and hosted-API models, with verified health.
 * Click a row to select; click "Set up" to open the wizard.
 */

import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import ProviderSetupModal from './ProviderSetupModal';
import { useTranslation } from '../../i18n';
import './ProviderMatrix.css';

export type StudioId = 'threed' | 'game' | 'avatar' | 'music';

export interface MatrixRow {
  model_id: string;
  display_name: string;
  provider: string;
  backend: 'local' | 'hosted' | string;
  capability: string;
  status: HealthStatus;
  last_verified_at: string | null;
  pricing: PricingInfo | null;
  quality_strengths: string | null;
  setup_required: boolean;
}

export type HealthStatus =
  | 'verified'
  | 'untested'
  | 'access_denied'
  | 'tier_required'
  | 'region_blocked'
  | 'deprecated'
  | 'errored';

export interface PricingInfo {
  input: string | null;
  output: string | null;
  unit: string;
}

interface Props {
  studioId: StudioId;
  onModelSelect: (modelId: string, provider: string) => void;
  selectedModelId?: string;
  capabilities?: string[];
  /** Phase 19D — when set, filter rows to models in this vertical bucket only.
   *  Overrides the default capability lookup from studio_capabilities. */
  verticalBucket?: 'chat' | 'pictures' | 'audio' | 'video';
  intentPrompt?: string;
}

const HEALTH_BADGE: Record<HealthStatus, { icon: string; label: string; cls: string }> = {
  verified:       { icon: '✅', label: 'Verified',        cls: 'pm-h-ok' },
  untested:       { icon: '⚠️', label: 'Untested',        cls: 'pm-h-warn' },
  access_denied:  { icon: '🔒', label: 'Access denied',   cls: 'pm-h-bad' },
  tier_required:  { icon: '💰', label: 'Tier required',   cls: 'pm-h-warn' },
  region_blocked: { icon: '🌍', label: 'Region blocked',  cls: 'pm-h-bad' },
  deprecated:     { icon: '💀', label: 'Deprecated',      cls: 'pm-h-bad' },
  errored:        { icon: '❌', label: 'Errored',         cls: 'pm-h-bad' },
};

// Phase 19D — vertical bucket → capability list mapping (mirrors backend
// capability_map.json). Used to filter Provider Matrix rows when verticalBucket
// is set on the component.
const BUCKET_CAPS: Record<string, string[]> = {
  chat: ['chat', 'code', 'code_generation', 'code_explanation', 'debug', 'refactor',
         'general_chat', 'summarization', 'extraction', 'creative_writing', 'translation',
         'math_reasoning', 'planning', 'embedding'],
  pictures: ['image-gen', 'image-edit', 'vision', 'sprite-gen', 'texture-gen',
             'face-gen', 'face-swap', 'text-to-3d', 'image-to-3d', 'photo-to-3d'],
  audio: ['music-gen', 'tts', 'stt', 'voice-clone', 'sfx'],
  video: ['video-gen', 'talking-head', 'motion-gen'],
};

export default function ProviderMatrix({
  studioId,
  onModelSelect,
  selectedModelId,
  capabilities,
  verticalBucket,
  intentPrompt,
}: Props) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<MatrixRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [setupProvider, setSetupProvider] = useState<string | null>(null);
  
  // T44: Auto-fallback chain config
  const [fallbackModelId, setFallbackModelId] = useState<string>(() => localStorage.getItem('trier_offline_fallback') || '');
  const handleFallbackChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    setFallbackModelId(val);
    localStorage.setItem('trier_offline_fallback', val);
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await invoke<MatrixRow[]>('list_provider_matrix', { studioId });
      setRows(result);
    } catch (e) {
      console.error('[ProviderMatrix] list failed:', e);
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [studioId]);

  useEffect(() => { void refresh(); }, [refresh]);

  // Phase 19D — listen for catalog updates to auto-refresh when new models appear or
  // existing ones are deprecated server-side.
  useEffect(() => {
    let off: undefined | (() => void);
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen<unknown>('catalog:updated', () => { void refresh(); }).then(unl => { off = unl; });
    });
    return () => { if (off) off(); };
  }, [refresh]);

  const [recommendation, setRecommendation] = useState<{model: string, provider: string, conf: number, reason: string} | null>(null);
  
  useEffect(() => {
    if (studioId === 'threed' && intentPrompt) {
      const lower = intentPrompt.toLowerCase();
      if (lower.includes('prop') || lower.includes('game')) {
        setRecommendation({ model: 'TRELLIS Local', provider: 'Local WASM', conf: 94, reason: 'Game prop intent detected' });
      } else if (lower.includes('cad') || lower.includes('hard surface')) {
        setRecommendation({ model: 'SPAR3D', provider: 'Local', conf: 88, reason: 'CAD intent detected' });
      } else if (lower.includes('photo') || lower.includes('realistic')) {
        setRecommendation({ model: 'Hunyuan3D', provider: 'Cloud / Local', conf: 92, reason: 'Photorealistic intent detected' });
      } else {
        setRecommendation(null);
      }
    } else {
      setRecommendation(null);
    }
  }, [intentPrompt, studioId]);

  const bucketCaps = verticalBucket ? BUCKET_CAPS[verticalBucket] : null;

  const filtered = rows.filter(r => {
    if (capabilities && capabilities.length > 0 && !capabilities.includes(r.capability)) return false;
    if (bucketCaps && !bucketCaps.includes(r.capability)) return false;
    if (showAll) return true;
    // Default: hide denied / deprecated / errored / region-blocked
    return r.status === 'verified' || r.status === 'untested' || r.status === 'tier_required';
  });

  const grouped = filtered.reduce<Record<string, MatrixRow[]>>((acc, r) => {
    (acc[r.capability] ||= []).push(r);
    return acc;
  }, {});

  return (
    <div className="provider-matrix" data-testid="provider-matrix">
      <div className="pm-header">
        <h3 className="pm-title">{t('pm.title', 'Model Picker')}</h3>
        <div className="pm-controls">
          <div className="pm-fallback-config" style={{ marginRight: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'rgba(255,255,255,0.05)', padding: '2px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.1)' }}>
            <span style={{ fontSize: '0.75rem', opacity: 0.8 }}>{t('pm.offlineFallback', 'Offline Fallback:')}</span>
            <select 
              value={fallbackModelId} 
              onChange={handleFallbackChange}
              style={{ background: 'transparent', color: '#fff', border: 'none', fontSize: '0.75rem', outline: 'none' }}
              title={t('pm.fallbackTitle', 'If a cloud model fails, automatically fallback to this local model')}
            >
              <option value="">{t('pm.noneFailImmediately', 'None (Fail immediately)')}</option>
              {rows.filter(r => r.backend === 'local' || r.backend.includes('local')).map(r => (
                <option key={r.model_id} value={r.model_id}>{r.display_name}</option>
              ))}
            </select>
          </div>
          <label className="pm-toggle">
            <input
              type="checkbox"
              checked={showAll}
              onChange={e => setShowAll(e.target.checked)}
            />
            {t('pm.showAll', 'Show all (incl. denied / deprecated)')}
          </label>
          <button className="pm-btn pm-btn-rescan" onClick={refresh} disabled={loading}>
            {loading ? t('common.loading', 'Loading…') : t('common.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      {recommendation && (
        <div style={{ background: 'rgba(0,255,0,0.05)', border: '1px solid var(--color-success)', padding: 12, borderRadius: 8, marginBottom: 16 }}>
          <div style={{ fontSize: 11, color: 'var(--color-success)', fontWeight: 'bold', textTransform: 'uppercase', marginBottom: 4 }}>
            {t('pm.intentRecommendation', '🎯 Intent Router Recommendation')}
          </div>
          <div style={{ fontSize: 13, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>
              Use <strong>{recommendation.model}</strong> via {recommendation.provider} 
              <span style={{ opacity: 0.7, marginLeft: 8 }}>({recommendation.reason})</span>
            </span>
            <span style={{ background: 'var(--color-success)', color: '#000', padding: '2px 6px', borderRadius: 12, fontSize: 11, fontWeight: 'bold' }}>
              {recommendation.conf}% Match
            </span>
          </div>
        </div>
      )}

      {loading && rows.length === 0 ? (
        <div className="pm-empty">{t('common.loading', 'Loading…')}</div>
      ) : Object.keys(grouped).length === 0 ? (
        <div className="pm-empty">
          <p>{t('pm.noProviders', 'No providers configured for this studio yet.')}</p>
          <p className="pm-empty-sub">{t('pm.noProvidersHint', 'Click')} <strong>{t('pm.setupProvider', 'Set up provider')}</strong> {t('pm.noProvidersSettings', 'in Settings → Services to add one.')}</p>
        </div>
      ) : (
        <div className="pm-groups">
          {Object.entries(grouped).map(([cap, capRows]) => (
            <div className="pm-group" key={cap}>
              <h4 className="pm-group-title">{prettyCapability(cap)}</h4>
              <table className="pm-table">
                <thead>
                  <tr>
                    <th></th>
                    <th>{t('pm.colModel', 'Model')}</th>
                    <th>{t('pm.colProvider', 'Provider')}</th>
                    <th>{t('pm.colBackend', 'Backend')}</th>
                    <th>{t('pm.colQuality', 'Quality')}</th>
                    <th>{t('pm.colCost', 'Cost')}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {capRows.map(r => {
                    const badge = HEALTH_BADGE[r.status] ?? HEALTH_BADGE.errored;
                    const isSelected = r.model_id === selectedModelId;
                    return (
                      <tr
                        key={`${r.provider}-${r.model_id}-${r.capability}`}
                        className={`pm-row ${isSelected ? 'pm-row-selected' : ''}`}
                        onClick={() => onModelSelect(r.model_id, r.provider)}
                        data-testid={`pm-row-${r.provider}-${r.model_id.replace(/[^a-z0-9]/gi, '-')}-${r.capability}`}
                      >
                        <td className={`pm-badge ${badge.cls}`} title={badge.label}>{badge.icon}</td>
                        <td className="pm-model-name">{r.display_name}</td>
                        <td className="pm-provider">{r.provider}</td>
                        <td className="pm-backend">{r.backend}</td>
                        <td className="pm-quality" title={r.quality_strengths ?? ''}>
                          {r.quality_strengths ?? '—'}
                        </td>
                        <td className="pm-cost">{formatPricing(r.pricing)}</td>
                        <td className="pm-actions">
                          {r.setup_required && (
                            <button
                              className="pm-btn pm-btn-setup"
                              onClick={(e) => { e.stopPropagation(); setSetupProvider(r.provider); }}
                              data-testid={`pm-setup-${r.provider}`}
                            >
                              Set up
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {setupProvider && (
        <ProviderSetupModal
          provider={setupProvider}
          onClose={() => setSetupProvider(null)}
          onComplete={() => { setSetupProvider(null); void refresh(); }}
        />
      )}
    </div>
  );
}

function prettyCapability(cap: string): string {
  const map: Record<string, string> = {
    'text-to-3d':   'Text → 3D',
    'image-to-3d':  'Image → 3D',
    'photo-to-3d':  'Photo → 3D',
    'image-gen':    'Image Generation',
    'image-edit':   'Image Editing',
    'sprite-gen':   'Sprite Generation',
    'texture-gen':  'Texture Generation',
    'face-gen':     'Face Generation',
    'talking-head': 'Talking Head',
    'face-swap':    'Face Swap',
    'motion-gen':   'Motion Generation',
    'music-gen':    'Music Generation',
    'tts':          'Text-to-Speech',
    'voice-clone':  'Voice Cloning',
    'sfx':          'Sound Effects',
    'chat':         'Chat',
    'vision':       'Vision',
    'embedding':    'Embeddings',
    'stt':          'Speech-to-Text',
  };
  return map[cap] ?? cap;
}

function formatPricing(p: PricingInfo | null): string {
  if (!p) return 'Free / local';
  if (p.input && p.output) return `$${p.input} / $${p.output} per ${p.unit}`;
  if (p.input) return `$${p.input} per ${p.unit}`;
  return p.unit;
}

