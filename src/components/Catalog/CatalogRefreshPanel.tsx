// Intentionally retained: dormant component pending future phase.
// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * CatalogRefreshPanel.tsx - Phase 19D
 * =====================================
 * Per-provider catalog refresh state with manual "Refresh now" button.
 * Drops into Settings > Services. Reads via get_catalog_refresh_state.
 */

import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './CatalogRefreshPanel.css';
import { useTranslation } from '../../i18n';

interface ProviderRefreshState {
  provider: string;
  last_refreshed_at: string | null;
  last_check_failed_at: string | null;
  last_error_message: string | null;
  models_count: number;
  duration_ms: number | null;
}

function ago(iso: string | null): string {
  if (!iso) return 'never';
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000) return 'just now';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`;
  return `${Math.floor(ms / 86_400_000)}d ago`;
}

export default function CatalogRefreshPanel() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<ProviderRefreshState[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await invoke<ProviderRefreshState[]>('get_catalog_refresh_state');
      setRows(r);
    } catch (e) {
      console.error('[CatalogRefreshPanel]', e);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const refreshOne = async (provider: string) => {
    setBusy(provider);
    try {
      await invoke('refresh_model_catalog', { provider, force: true });
    } catch (e) {
      console.error('[CatalogRefreshPanel] refresh failed:', e);
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const refreshAll = async () => {
    setBusy('__all__');
    try {
      await invoke('refresh_model_catalog', { provider: null, force: false });
    } catch (e) {
      console.error('[CatalogRefreshPanel] refresh all failed:', e);
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  return (
    <div className="crp" data-testid="catalog-refresh-panel">
      <div className="crp__header">
        <h4 className="crp__title">{t('catref.title', 'Model catalog')}</h4>
        <button
          className="crp__refresh-all"
          onClick={refreshAll}
          disabled={busy !== null}
          data-testid="crp-refresh-all"
        >
          {busy === '__all__' ? t('catref.refreshing', 'Refreshing') : t('catref.check_all', 'Check all providers')}
        </button>
      </div>
      {rows.length === 0 ? (
        <div className="crp__empty">
          {t('catref.empty', 'No catalog data yet. Configure a provider key and the catalog will refresh on next boot.')}
        </div>
      ) : (
        <table className="crp__table">
          <thead>
            <tr>
              <th>{t('catref.col_provider', 'Provider')}</th>
              <th>{t('catref.col_models', 'Models')}</th>
              <th>{t('catref.col_last_check', 'Last check')}</th>
              <th>{t('catref.col_status', 'Status')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.provider} data-testid={`crp-row-${r.provider}`}>
                <td className="crp__provider">{r.provider}</td>
                <td>{r.models_count}</td>
                <td>{ago(r.last_refreshed_at)}</td>
                <td>
                  {r.last_check_failed_at ? (
                    <span className="crp__failed" title={r.last_error_message ?? ''}>
                      ? {t('catref.status_failed', 'Failed')} ({ago(r.last_check_failed_at)})
                    </span>
                  ) : r.last_refreshed_at ? (
                    <span className="crp__ok">? {t('catref.status_ok', 'OK')}</span>
                  ) : (
                    <span className="crp__pending">{t('catref.status_pending', 'pending')}</span>
                  )}
                </td>
                <td className="crp__action">
                  <button
                    onClick={() => refreshOne(r.provider)}
                    disabled={busy !== null}
                    data-testid={`crp-refresh-${r.provider}`}
                  >
                    {busy === r.provider ? '' : t('catref.refresh', 'Refresh')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
