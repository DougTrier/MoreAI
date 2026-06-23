// Intentionally retained: dormant component pending future phase.
// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * DeprecationBanner.tsx - Phase 19D
 * ====================================
 * Surfaces a sticky banner when a model the user is currently using becomes
 * deprecated. Listens to `catalog:updated` Tauri events and queries
 * `list_deprecation_impact` to decide whether to render. Banner sits at the
 * top of Settings > Services until dismissed or migrated.
 */

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '../../lib/tauriEvents';
import './DeprecationBanner.css';
import { useTranslation } from '../../i18n';

interface DeprecationImpact {
  model_id: string;
  affected_models_rows: number;
  affected_routing_decisions: number;
  affected_saved_agents: number;
  suggested_replacement: string | null;
}

interface CatalogChange {
  model_id: string;
  display_name: string;
  vertical_bucket: string;
  capability: string;
}

interface CatalogUpdatedPayload {
  provider: string;
  added: CatalogChange[];
  deprecated: CatalogChange[];
}

interface ActiveAlert {
  provider: string;
  change: CatalogChange;
  impact: DeprecationImpact;
}

export default function DeprecationBanner() {
  const { t } = useTranslation();
  const [alerts, setAlerts] = useState<ActiveAlert[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());

  useEffect(() => {
    let off: UnlistenFn | undefined;
    listen<CatalogUpdatedPayload>('catalog:updated', async (e) => {
      const newAlerts: ActiveAlert[] = [];
      for (const change of e.payload.deprecated) {
        try {
          const impact = await invoke<DeprecationImpact>('list_deprecation_impact', {
            modelId: change.model_id,
          });
          if (
            impact.affected_models_rows > 0 ||
            impact.affected_routing_decisions > 0 ||
            impact.affected_saved_agents > 0
          ) {
            newAlerts.push({ provider: e.payload.provider, change, impact });
          }
        } catch (err) {
          console.error('[DeprecationBanner] impact lookup failed:', err);
        }
      }
      if (newAlerts.length) {
        setAlerts((prev) => [...prev, ...newAlerts]);
      }
    }).then((unl) => { off = unl; });
    return () => { if (off) off(); };
  }, []);

  const visible = alerts.filter((a) => !dismissed.has(a.change.model_id));
  if (visible.length === 0) return null;

  const dismiss = (modelId: string) => {
    setDismissed((prev) => new Set(prev).add(modelId));
  };

  return (
    <div className="dep-banner-stack" data-testid="deprecation-banner">
      {visible.map((a) => (
        <div key={a.change.model_id} className="dep-banner">
          <div className="dep-banner__icon">?</div>
          <div className="dep-banner__body">
            <div className="dep-banner__title">
              <strong>{a.provider}</strong> {t('deprec.deprecated', 'deprecated')} <code>{a.change.model_id}</code>
            </div>
            <div className="dep-banner__detail">
              {a.impact.affected_models_rows > 0 && (
                <span>{a.impact.affected_models_rows} {t('deprec.configured_model_rows', 'configured model row(s)')}</span>
              )}
              {a.impact.affected_routing_decisions > 0 && (
                <span>{a.impact.affected_routing_decisions} {t('deprec.routing_decisions', 'recent routing decision(s)')}</span>
              )}
              {a.impact.affected_saved_agents > 0 && (
                <span>{a.impact.affected_saved_agents} {t('deprec.saved_agents', 'saved agent(s)')}</span>
              )}
            </div>
            {a.impact.suggested_replacement && (
              <div className="dep-banner__suggestion">
                {t('deprec.suggested_replacement', 'Suggested replacement')}: <code>{a.impact.suggested_replacement}</code>
              </div>
            )}
          </div>
          <button
            className="dep-banner__dismiss"
            data-testid={`dep-dismiss-${a.change.model_id}`}
            onClick={() => dismiss(a.change.model_id)}
            aria-label={t('deprec.dismiss', 'Dismiss')}
          >
            ?
          </button>
        </div>
      ))}
    </div>
  );
}
