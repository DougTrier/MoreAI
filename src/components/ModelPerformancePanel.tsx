// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// ModelPerformancePanel — Model Health & Performance
// Shows all registered models as a list with individual Test buttons.
// Groups by source class. Per-model: health badge, last tested, Test button.
// "Test All Online" runs health_check_models for all enabled online_api models.

import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ModelRecord } from '../types/models';
import { PROVIDER_LABELS } from '../types/models';
import { useTranslation } from '../i18n';
import './ModelPerformancePanel.css';

interface HealthResult {
  model_id: string;
  healthy: boolean;
  error: string | null;
}

const SOURCE_ORDER = ['online_api', 'local_llm', 'local_api', 'bridge', 'p2p_friend_share'] as const;
const SOURCE_LABELS: Record<string, string> = {
  online_api:       'AI Web / Online APIs',
  local_llm:        'Local Models',
  local_api:        'Local API Servers',
  bridge:           'Bridge Nodes',
  p2p_friend_share: 'P2P Friend Share',
  other:            'Other',
};

export default function ModelPerformancePanel() {
  const { t } = useTranslation();
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [testingIds, setTestingIds] = useState<Set<string>>(new Set());
  const [testResults, setTestResults] = useState<Record<string, HealthResult>>({});
  const [filter, setFilter] = useState('');
  const [testingAll, setTestingAll] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const loadModels = useCallback(async () => {
    setLoading(true);
    try {
      const ms = await invoke<ModelRecord[]>('list_models');
      setModels(ms);
    } catch (e) {
      console.error('list_models failed', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadModels(); }, [loadModels]);

  const testOne = async (id: string) => {
    setTestingIds(prev => new Set([...prev, id]));
    try {
      const results = await invoke<HealthResult[]>('health_check_models', { modelIds: [id] });
      if (results[0]) {
        setTestResults(prev => ({ ...prev, [id]: results[0] }));
      }
      await loadModels();
    } catch (e) {
      setTestResults(prev => ({ ...prev, [id]: { model_id: id, healthy: false, error: String(e) } }));
    } finally {
      setTestingIds(prev => { const s = new Set(prev); s.delete(id); return s; });
    }
  };

  const testAll = async () => {
    const onlineIds = models
      .filter(m => m.source_class === 'online_api' && m.enabled)
      .map(m => m.id);
    if (onlineIds.length === 0) return;
    setTestingAll(true);
    setTestingIds(new Set(onlineIds));
    try {
      const results = await invoke<HealthResult[]>('health_check_models', { modelIds: onlineIds });
      const map: Record<string, HealthResult> = {};
      for (const r of results) map[r.model_id] = r;
      setTestResults(prev => ({ ...prev, ...map }));
      await loadModels();
    } finally {
      setTestingAll(false);
      setTestingIds(new Set());
    }
  };

  const toggleCollapse = (sc: string) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(sc)) next.delete(sc); else next.add(sc);
      return next;
    });
  };

  const filtered = models.filter(m =>
    !filter ||
    m.display_name.toLowerCase().includes(filter.toLowerCase()) ||
    m.model_name.toLowerCase().includes(filter.toLowerCase())
  );

  const knownScs = new Set(SOURCE_ORDER as readonly string[]);
  const grouped: { sc: string; ms: ModelRecord[] }[] = [];
  for (const sc of SOURCE_ORDER) {
    const ms = filtered.filter(m => m.source_class === sc);
    if (ms.length > 0) grouped.push({ sc, ms });
  }
  const otherMs = filtered.filter(m => !knownScs.has(m.source_class));
  if (otherMs.length > 0) grouped.push({ sc: 'other', ms: otherMs });

  const onlineCount = models.filter(m => m.source_class === 'online_api' && m.enabled).length;

  const healthBadge = (model: ModelRecord) => {
    const result = testResults[model.id];
    if (result) {
      return result.healthy
        ? <span className="mpp-health mpp-health--ok" title="Live test passed">✓ OK</span>
        : <span className="mpp-health mpp-health--err" title={result.error ?? 'Test failed'}>✗ Failed</span>;
    }
    if (model.health_status === 'offline') {
      return <span className="mpp-health mpp-health--err">Offline</span>;
    }
    if (model.last_verified_at) {
      return <span className="mpp-health mpp-health--ok" title={`Last verified ${new Date(model.last_verified_at).toLocaleString()}`}>Verified</span>;
    }
    return <span className="mpp-health mpp-health--unknown">Untested</span>;
  };

  return (
    <div className="mpp-root">
      <div className="mpp-toolbar">
        <input
          className="mpp-search"
          placeholder={t('modperf.filterPlaceholder', 'Filter models…')}
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
        <button
          className="mpp-btn mpp-btn--primary"
          onClick={testAll}
          disabled={testingAll || onlineCount === 0}
          title={`Send a live test request to all ${onlineCount} enabled online models`}
        >
          {testingAll
            ? `${t('modperf.testingAll', 'Testing')} ${testingIds.size}…`
            : `${t('modperf.testAllOnline', 'Test All Online')} (${onlineCount})`}
        </button>
        <button className="mpp-btn" onClick={loadModels} disabled={loading}>
          {loading ? '…' : '↻ ' + t('modperf.refresh', 'Refresh')}
        </button>
        <span className="mpp-count">{filtered.length} {t('modperf.models', 'models')}</span>
      </div>

      {loading ? (
        <div className="mpp-empty">{t('modperf.loading', 'Loading…')}</div>
      ) : filtered.length === 0 ? (
        <div className="mpp-empty">{t('modperf.noModels', 'No models found. Add models in Model Registry.')}</div>
      ) : (
        <div className="mpp-list-wrap">
          {grouped.map(({ sc, ms }) => {
            const isCollapsed = collapsed.has(sc);
            const okCount = ms.filter(m => {
              const r = testResults[m.id];
              return (r?.healthy) || (m.health_status !== 'offline' && m.last_verified_at);
            }).length;
            const errCount = ms.filter(m => {
              const r = testResults[m.id];
              return (r && !r.healthy) || m.health_status === 'offline';
            }).length;

            return (
              <div key={sc} className="mpp-group">
                <button className="mpp-group-header" onClick={() => toggleCollapse(sc)}>
                  <span className="mpp-group-arrow">{isCollapsed ? '▶' : '▼'}</span>
                  <span className="mpp-group-label">{SOURCE_LABELS[sc] ?? sc}</span>
                  <span className="mpp-group-count">{ms.length}</span>
                  {errCount > 0 && <span className="mpp-group-err">{errCount} failed</span>}
                  {okCount > 0 && errCount === 0 && <span className="mpp-group-ok">{okCount} OK</span>}
                </button>

                {!isCollapsed && ms.map(m => {
                  const testing = testingIds.has(m.id);
                  const result = testResults[m.id];
                  const isLocal = m.source_class === 'local_llm' || m.source_class === 'local_api';

                  return (
                    <div key={m.id} className={`mpp-model-row${!m.enabled ? ' mpp-model-row--disabled' : ''}`}>
                      <div className="mpp-model-info">
                        <span className={`mpp-src-dot mpp-src-${isLocal ? 'local' : 'cloud'}`} />
                        <div className="mpp-model-names">
                          <span className="mpp-model-display" title={m.display_name}>{m.display_name}</span>
                          <span className="mpp-model-id" title={m.model_name}>{m.model_name}</span>
                        </div>
                        <span className="mpp-provider-badge">
                          {PROVIDER_LABELS[m.provider_type] ?? m.provider_type}
                        </span>
                      </div>

                      <div className="mpp-model-actions">
                        {!m.enabled
                          ? <span className="mpp-health mpp-health--disabled">Disabled</span>
                          : healthBadge(m)
                        }
                        {result?.error && (
                          <span className="mpp-error-tip" title={result.error}>ⓘ</span>
                        )}
                        {m.last_verified_at && !testResults[m.id] && (
                          <span className="mpp-last-tested">
                            {new Date(m.last_verified_at).toLocaleDateString()}
                          </span>
                        )}
                        {m.source_class === 'online_api' && m.enabled && (
                          <button
                            className="mpp-test-btn"
                            onClick={() => testOne(m.id)}
                            disabled={testing || testingAll}
                          >
                            {testing ? '…' : t('modperf.testBtn', 'Test')}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
