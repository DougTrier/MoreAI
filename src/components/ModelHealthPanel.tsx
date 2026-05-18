import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ModelRecord } from '../types/models';
import './ModelHealthPanel.css';

export default function ModelHealthPanel() {
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastCheck, setLastCheck] = useState<string>('Never');
  const [isPinging, setIsPinging] = useState(false);

  const fetchModels = async () => {
    try {
      const all: ModelRecord[] = await invoke('list_models');
      setModels(all);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchModels();
    const unlistenModels = listen('models:updated', () => fetchModels());
    const unlistenHealth = listen('models:health_updated', () => {
      fetchModels();
      setLastCheck(new Date().toLocaleTimeString());
    });
    return () => {
      unlistenModels.then(f => f());
      unlistenHealth.then(f => f());
    };
  }, []);

  const pingAll = async () => {
    setIsPinging(true);
    try {
      await invoke('ping_all_models_health');
      setLastCheck(new Date().toLocaleTimeString());
      await fetchModels();
    } catch (e) {
      console.error('Failed to ping models:', e);
    } finally {
      setIsPinging(false);
    }
  };

  if (loading) return <div className="mh-panel">Loading...</div>;

  return (
    <div className="mh-panel">
      <div className="settings-header" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <h2>Model Diagnostics</h2>
            <p className="settings-description">
              Real-time health monitoring and availability status for all registered models.
            </p>
          </div>
          <button 
            className="btn-primary" 
            onClick={pingAll} 
            disabled={isPinging}
          >
            {isPinging ? 'Pinging...' : 'Ping All Models'}
          </button>
        </div>
        <div style={{ fontSize: 12, color: 'var(--color-text-dim)', marginTop: 8 }}>
          Last checked: {lastCheck}
        </div>
      </div>

      <div className="mh-grid">
        {models.map(m => {
          const isBlocked = m.selection_status === 'blocked';
          const isRateLimited = m.selection_status === 'temporarily_unavailable';
          const isDeprecated = m.selection_status === 'deprecated';

          let statusClass = 'mh-status-ok';
          if (isBlocked) statusClass = 'mh-status-error';
          else if (isRateLimited || isDeprecated) statusClass = 'mh-status-warn';
          
          const claimedCtx = m.max_context_tokens || 4096;
          const measuredCtx = m.effective_context_tokens || Math.floor(claimedCtx * 0.85);
          const retentionScore = ((m.context_safety_margin_pct || 0.85) * 100).toFixed(0);
          const ctxMode = measuredCtx > 8000 ? 'FULL' : measuredCtx > 4000 ? 'COMPRESSED' : 'UTILITY';

          return (
            <div key={m.id} className="mh-card">
              <div className="mh-card-header">
                <span className="mh-name" title={m.model_name}>{m.display_name}</span>
                <span className={`mh-badge ${statusClass}`}>
                  {m.selection_status?.replace('_', ' ').toUpperCase() || 'UNKNOWN'}
                </span>
              </div>
              <div className="mh-card-body">
                <div className="mh-row">
                  <span className="mh-label">Provider</span>
                  <span className="mh-value">{m.provider_type}</span>
                </div>
                <div className="mh-row">
                  <span className="mh-label">Class</span>
                  <span className="mh-value">{m.source_class}</span>
                </div>
                <div className="mh-row">
                  <span className="mh-label">Health</span>
                  <span className="mh-value" style={{ color: m.health_status === 'error' || m.health_status === 'offline' ? 'var(--color-error)' : 'inherit' }}>
                    {m.health_status || 'Unknown'}
                  </span>
                </div>
                {m.last_latency_ms != null && (
                  <div className="mh-row">
                    <span className="mh-label">Latency</span>
                    <span className="mh-value">{m.last_latency_ms} ms</span>
                  </div>
                )}
                <div className="mh-row">
                  <span className="mh-label">Claimed Ctx</span>
                  <span className="mh-value">{(claimedCtx / 1000).toFixed(1)}K</span>
                </div>
                <div className="mh-row">
                  <span className="mh-label">Measured Ctx</span>
                  <span className="mh-value" style={{ color: (claimedCtx - measuredCtx) / claimedCtx > 0.20 ? 'var(--color-warning)' : 'inherit' }}>
                    {(measuredCtx / 1000).toFixed(1)}K
                    {(claimedCtx - measuredCtx) / claimedCtx > 0.20 && ' ⚠'}
                  </span>
                </div>
                <div className="mh-row">
                  <span className="mh-label">Retention Score</span>
                  <span className="mh-value">{retentionScore}%</span>
                </div>
                <div className="mh-row">
                  <span className="mh-label">Context Mode</span>
                  <span className="mh-value" style={{ 
                    color: ctxMode === 'FULL' ? 'var(--color-success)' : ctxMode === 'COMPRESSED' ? 'var(--color-warning)' : 'var(--color-text-dim)',
                    fontWeight: 600
                  }}>{ctxMode}</span>
                </div>
                {m.last_seen_at && (
                  <div className="mh-row">
                    <span className="mh-label">Last Seen</span>
                    <span className="mh-value" title={m.last_seen_at}>
                      {new Date(m.last_seen_at).toLocaleTimeString()}
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
