// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ModelRegistry.tsx — Model Registry Panel
 * ==========================================
 * Models grouped by provider type with collapsible sections.
 * Each provider header shows enabled/total count and a per-provider + Add button.
 *
 * API KEY RULE (AI-1, AI-6, SEC-2):
 * - key_hint is the only key-related field ever rendered
 * - Raw keys are never present in this component's state or props
 *
 * -- TAURI COMMANDS USED --
 *   list_models            — fetch all models on mount + after mutations
 *   create_model           — called by AddEditModelModal on add
 *   update_model           — called by AddEditModelModal on edit
 *   delete_model           — called from delete confirmation
 *   toggle_model_enabled   — called from enable/disable toggle
 *   test_model_connection  — called from Test button
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ModelRecord, ConnectionTestResult, ProviderType } from '../types/models';
import { PROVIDER_LABELS } from '../types/models';
import type { ModelTrustConfig } from '../types/governance';
import { evaluateTrustPolicy } from '../types/governance';
import { getModelRouteInfo } from '../lib/modelUtils';
import AddEditModelModal from './AddEditModelModal';
import GenerateInviteModal from './GenerateInviteModal';
import ImportInviteModal from './ImportInviteModal';
import ModelRouteBadge from './ModelRouteBadge';
import ModelPerformancePanel from './ModelPerformancePanel';
import { useTranslation } from '../i18n';
import './ModelRegistry.css';

export default function ModelRegistry() {
  const { t } = useTranslation();
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [generateModalOpen, setGenerateModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<ModelRecord | null>(null);
  const [defaultProviderType, setDefaultProviderType] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [revokeConfirmId, setRevokeConfirmId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ConnectionTestResult | 'testing'>>({});
  const [error, setError] = useState<string | null>(null);
  const [trustConfig, setTrustConfig] = useState<ModelTrustConfig | null>(null);
  const [trustError, setTrustError] = useState<string | null>(null);
  const [clearAllConfirm, setClearAllConfirm] = useState(false);
  const [clearAllResult, setClearAllResult] = useState<string | null>(null);
  const [collapsedProviders, setCollapsedProviders] = useState<Set<string>>(new Set());
  const [activeTab, setActiveTab] = useState<'registry' | 'performance'>('registry');
  const [refreshingPricing, setRefreshingPricing] = useState<Record<string, boolean>>({});
  const [deleteProviderConfirmPt, setDeleteProviderConfirmPt] = useState<string | null>(null);
  const [deletingProvider, setDeletingProvider] = useState<string | null>(null);

  const loadModels = useCallback(async () => {
    try {
      const [modelsResult, trustResult] = await Promise.allSettled([
        invoke<ModelRecord[]>('list_models'),
        invoke<ModelTrustConfig>('get_model_trust_state')
      ]);

      if (modelsResult.status === 'fulfilled') {
        const loaded = modelsResult.value;
        setModels(loaded);
        // Collapse all providers on first load
        setCollapsedProviders(prev => {
          if (prev.size > 0) return prev; // user has interacted — don't reset
          const pts = new Set(loaded.map(m => m.provider_type));
          return pts;
        });
        setError(null);
      } else {
        setError(String(modelsResult.reason));
      }

      if (trustResult.status === 'fulfilled') {
        setTrustConfig(trustResult.value);
        setTrustError(null);
      } else {
        setTrustError(String(trustResult.reason));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadModels(); }, [loadModels]);

  useEffect(() => {
  }, []);

  // Group models by provider_type, sorted alphabetically by label
  const groupedModels = useMemo(() => {
    const groups = new Map<string, ModelRecord[]>();
    for (const model of models) {
      const pt = model.provider_type;
      if (!groups.has(pt)) groups.set(pt, []);
      groups.get(pt)!.push(model);
    }
    return [...groups.entries()].sort((a, b) =>
      (PROVIDER_LABELS[a[0] as ProviderType] ?? a[0]).localeCompare(
        PROVIDER_LABELS[b[0] as ProviderType] ?? b[0]
      )
    );
  }, [models]);

  const toggleProvider = (pt: string) => {
    setCollapsedProviders(prev => {
      const next = new Set(prev);
      if (next.has(pt)) next.delete(pt);
      else next.add(pt);
      return next;
    });
  };

  const handleAdd = () => {
    setDefaultProviderType(null);
    setEditingModel(null);
    setModalOpen(true);
  };

  const handleAddForProvider = (pt: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setDefaultProviderType(pt);
    setEditingModel(null);
    setModalOpen(true);
  };

  const handleEdit = (model: ModelRecord) => {
    setEditingModel(model);
    setDefaultProviderType(null);
    setModalOpen(true);
  };

  const handleSaved = (_record: ModelRecord) => {
    setModalOpen(false);
    setEditingModel(null);
    setDefaultProviderType(null);
    loadModels();
  };

  const handleDelete = async (id: string) => {
    try {
      await invoke('delete_model', { id });
      setModels(prev => prev.filter(m => m.id !== id));
      setDeleteConfirmId(null);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await invoke('revoke_bridge_pairing', { modelId: id });
      loadModels();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleToggle = async (model: ModelRecord) => {
    const newEnabled = !model.enabled;
    try {
      await invoke('toggle_model_enabled', { id: model.id, enabled: newEnabled });
      setModels(prev =>
        prev.map(m => m.id === model.id ? { ...m, enabled: newEnabled } : m)
      );
    } catch (e) {
      setError(String(e));
    }
  };

  const handleClearAllModels = async () => {
    try {
      const deleted = await invoke<number>('clear_all_models');
      setClearAllConfirm(false);
      setTestResults({});
      loadModels();
      setError(null);
      setClearAllResult(t('models.clearAllResult', `Removed ${deleted} model${deleted !== 1 ? 's' : ''}. Add new models with the + Add button.`));
      setTimeout(() => setClearAllResult(null), 6000);
    } catch (e) {
      setError(String(e));
      setClearAllConfirm(false);
    }
  };

  const handleDeleteProvider = async (pt: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (deleteProviderConfirmPt !== pt) {
      setDeleteProviderConfirmPt(pt);
      return;
    }
    setDeletingProvider(pt);
    setDeleteProviderConfirmPt(null);
    try {
      const deleted = await invoke<number>('delete_provider_models', { providerType: pt });
      setModels(prev => prev.filter(m => m.provider_type !== pt));
      setTestResults({});
      setClearAllResult(t('models.providerDeletedResult', `Removed ${deleted} model(s) from ${PROVIDER_LABELS[pt as ProviderType] ?? pt}.`));
      setTimeout(() => setClearAllResult(null), 5000);
    } catch (e) {
      setError(String(e));
    } finally {
      setDeletingProvider(null);
    }
  };

  const handleTest = useCallback(async (model: ModelRecord) => {
    setTestResults(prev => ({ ...prev, [model.id]: 'testing' }));
    try {
      const result = await invoke<ConnectionTestResult>('test_model_connection', { id: model.id });
      setTestResults(prev => ({ ...prev, [model.id]: result }));
    } catch (e) {
      setTestResults(prev => ({
        ...prev,
        [model.id]: {
          model_id: model.id,
          valid_config: false,
          reachable: false,
          status_code: null,
          error: String(e),
        },
      }));
    }
  }, []);

  useEffect(() => {
    const unlistenFocus = listen('tauri://focus', () => {
      loadModels();
    });

    const unlistenHealth = listen('bridge:health_updated', () => {
      loadModels();
    });

    const unlistenModels = listen('models:updated', () => {
      loadModels();
    });

    return () => {
      unlistenFocus.then(f => f());
      unlistenHealth.then(f => f());
      unlistenModels.then(f => f());
    };
  }, [loadModels]);

  const handleRefreshPricing = async (model: ModelRecord) => {
    if (!model.pricing_url) return;
    setRefreshingPricing(prev => ({ ...prev, [model.id]: true }));
    try {
      await invoke('refresh_model_pricing', { modelId: model.id });
      await loadModels();
    } catch (e) {
      console.error('Pricing refresh failed:', e);
    } finally {
      setRefreshingPricing(prev => ({ ...prev, [model.id]: false }));
    }
  };

  const getTestBadge = (id: string) => {
    const r = testResults[id];
    if (!r) return null;
    if (r === 'testing') return <span className="test-badge test-badge--testing">{t('models.testing', 'Testing…')}</span>;
    if (!r.valid_config) return <span className="test-badge test-badge--fail">{t('models.invalidConfig', 'Invalid config')}</span>;
    if (r.reachable) {
      if (r.status_code === 401) {
        return <span className="test-badge test-badge--fail" title={t('models.keyInvalidHint', 'Server reached but API key was rejected or not stored — re-enter the key in Edit')}>{t('models.keyInvalid', 'Key invalid / not stored')}</span>;
      }
      const codeLabel = r.status_code && r.status_code !== 200 ? ` (${r.status_code})` : '';
      return <span className="test-badge test-badge--ok">{t('models.reachable', 'Reachable ✓')}{codeLabel}</span>;
    }
    return <span className="test-badge test-badge--fail" title={r.error ?? ''}>{t('models.unreachable', 'Unreachable')}</span>;
  };

  const pricingFreshnessLabel = (model: ModelRecord) => {
    const checked = model.pricing_checked_at ?? model.pricing_updated_at ?? null;
    const source = model.pricing_source_url ?? model.provider_changelog ?? null;
    if (!checked && !source) return null;
    const title = [
      checked ? `Checked: ${checked}` : null,
      model.pricing_source_kind ? `Source type: ${model.pricing_source_kind.replace(/_/g, ' ')}` : null,
      model.pricing_confidence ? `Confidence: ${model.pricing_confidence.replace(/_/g, ' ')}` : null,
      source ? `Source: ${source}` : null,
    ].filter(Boolean).join(' · ');
    const label = `${t('models.priceFreshness', 'Price checked')} ${checked ? checked.slice(0, 10) : 'source'}`;
    if (model.pricing_source_url) {
      return (
        <a
          className="registry-meta-badge registry-meta-freshness"
          href={model.pricing_source_url}
          target="_blank"
          rel="noreferrer"
          title={title}
        >
          {label}
        </a>
      );
    }
    return (
      <span className="registry-meta-badge registry-meta-freshness" title={title}>
        {label}
      </span>
    );
  };

  const sunsetWarning = (model: ModelRecord) => {
    if (!model.sunset_date) return null;
    const sunsetTime = new Date(model.sunset_date).getTime();
    if (!Number.isFinite(sunsetTime)) return null;
    const days = Math.ceil((sunsetTime - Date.now()) / 86_400_000);
    if (days > 60) return null;
    const title = model.replacement_model_id
      ? `Replacement: ${model.replacement_model_id}`
      : 'No replacement model recorded';
    return (
      <span className="registry-meta-badge registry-meta-sunset" title={title}>
        {days < 0 ? t('models.sunsetPast', 'Retired') : t('models.sunsetSoon', 'Retires soon')}
      </span>
    );
  };

  const renderModelRow = (model: ModelRecord) => (
    <li
      key={model.id}
      data-testid={`model-item-${model.provider_type}`}
      className={`registry-item ${model.enabled ? 'registry-item--enabled' : 'registry-item--disabled'}`}
    >
      <div className="registry-item-top">
        <button
          className={`status-dot ${model.enabled ? 'status-dot--on' : 'status-dot--off'}`}
          onClick={() => handleToggle(model)}
          title={model.enabled ? t('models.enabledClickToDisable', 'Enabled — click to disable') : t('models.disabledClickToEnable', 'Disabled — click to enable')}
          aria-label={model.enabled ? t('models.disableModel', 'Disable model') : t('models.enableModel', 'Enable model')}
        />
        <div className="registry-item-info">
          <span className="registry-item-name-row">
            <span className="registry-item-name">{model.display_name}</span>
            <ModelRouteBadge model={model} />
          </span>
          <span className="registry-item-sub">
            {model.model_name}
            {model.provider_type === 'bridge' && model.health_status && (
              <span style={{marginLeft: '0.5rem', fontWeight: 'bold', color:
                model.health_status === 'online' ? 'var(--color-success)' :
                (model.health_status === 'offline' || model.health_status === 'cert_mismatch') ? 'var(--color-error)' :
                'var(--color-warning, orange)'
              }}>
                {model.health_status === 'online' ? `🟢 ${t('models.online', 'Online')}` :
                 model.health_status === 'offline' ? `🔴 ${t('models.offline', 'Offline')}` :
                 model.health_status === 'auth_failed' ? `⚠️ ${t('models.authFailed', 'Auth Failed')}` :
                 model.health_status === 'cert_mismatch' ? `🔒 ${t('models.certMismatch', 'Cert Mismatch')}` :
                 '🟡 ' + model.health_status}
                 {model.last_latency_ms ? ` (${model.last_latency_ms}ms)` : ''}
              </span>
            )}
          </span>
        </div>
        <div className="registry-item-actions">
          <button
            className="action-btn"
            onClick={() => handleTest(model)}
            title={t('models.testConnection', 'Test Connection')}
            aria-label={t('models.testConnection', 'Test Connection')}
          >
            ⚡
          </button>
          <button
            className="action-btn"
            onClick={() => handleEdit(model)}
            title={t('common.edit', 'Edit')}
            aria-label={t('models.editModel', 'Edit model')}
          >
            ✎
          </button>
          {deleteConfirmId === model.id ? (
            <>
              <button
                className="action-btn action-btn--danger"
                onClick={() => handleDelete(model.id)}
                title={t('models.confirmDelete', 'Confirm delete')}
              >
                ✓
              </button>
              <button
                className="action-btn"
                onClick={() => setDeleteConfirmId(null)}
                title={t('common.cancel', 'Cancel')}
              >
                ✕
              </button>
            </>
          ) : (
            <button
              className="action-btn action-btn--danger-ghost"
              onClick={() => setDeleteConfirmId(model.id)}
              title={t('common.delete', 'Delete')}
              aria-label={t('models.deleteModel', 'Delete model')}
            >
              🗑
            </button>
          )}
          {model.provider_type === 'bridge' && (
            revokeConfirmId === model.id ? (
              <>
                <button
                  className="action-btn action-btn--danger"
                  onClick={() => { handleRevoke(model.id); setRevokeConfirmId(null); }}
                  title={t('models.confirmRevokeToken', 'Confirm Revoke Token')}
                >
                  ✓
                </button>
                <button
                  className="action-btn"
                  onClick={() => setRevokeConfirmId(null)}
                  title={t('models.cancelRevoke', 'Cancel Revoke')}
                >
                  ✕
                </button>
              </>
            ) : (
              <button
                className="action-btn action-btn--danger-ghost"
                onClick={() => setRevokeConfirmId(model.id)}
                title={t('models.revokeToken', 'Revoke Token')}
                aria-label={t('models.revokeBridgePairing', 'Revoke Bridge Pairing')}
              >
                🚫
              </button>
            )
          )}
        </div>
      </div>

      <div className="registry-item-bottom">
        <span className="registry-route-note" title={getModelRouteInfo(model).title}>
          {getModelRouteInfo(model).label} route
        </span>
        <span className="registry-item-url" title={model.endpoint_url}>
          {model.endpoint_url}
        </span>
        {model.key_hint && (
          <span className="registry-item-hint" title={t('models.apiKeyHint', 'API key hint (last 4 chars)')}>
            🔑 {model.key_hint}
          </span>
        )}
        {getTestBadge(model.id)}
      </div>

      <div className="registry-item-meta">
        {model.max_context_tokens != null && (
          <span className="registry-meta-badge registry-meta-ctx">
            {model.max_context_tokens >= 1_000_000
              ? `${(model.max_context_tokens / 1_000_000).toFixed(0)}M ctx`
              : model.max_context_tokens >= 1000
              ? `${Math.round(model.max_context_tokens / 1000)}K ctx`
              : `${model.max_context_tokens} ctx`}
          </span>
        )}
        {model.supports_vision && (
          <span className="registry-meta-badge registry-meta-cap" title="Supports image input">
            Vision
          </span>
        )}
        {model.cost_tier && (() => {
          const tierClass = model.cost_tier === 'free'    ? 'registry-meta-tier--free'
                          : model.cost_tier === 'cheap'   ? 'registry-meta-tier--cheap'
                          : model.cost_tier === 'mid'     ? 'registry-meta-tier--mid'
                          : model.cost_tier === 'premium' ? 'registry-meta-tier--premium'
                          : model.cost_tier === 'local'   ? 'registry-meta-tier--local'
                          : '';
          const priceLabel = model.input_cost_per_mtok != null
            ? `$${model.input_cost_per_mtok.toFixed(model.input_cost_per_mtok < 1 ? 2 : 2)}/1M`
            : model.cost_tier.charAt(0).toUpperCase() + model.cost_tier.slice(1);
          return tierClass ? (
            <span
              className={`registry-meta-badge registry-meta-tier ${tierClass}`}
              title={model.input_cost_per_mtok != null
                ? `Input: $${model.input_cost_per_mtok}/1M tokens${model.output_cost_per_mtok ? ` · Output: $${model.output_cost_per_mtok}/1M` : ''}`
                : model.cost_tier}
            >
              {priceLabel}
            </span>
          ) : null;
        })()}
        {model.pricing_url && (
          <button
            className="registry-meta-refresh"
            title={`Refresh pricing from ${model.pricing_url}`}
            onClick={() => handleRefreshPricing(model)}
            disabled={refreshingPricing[model.id]}
          >
            {refreshingPricing[model.id] ? '…' : '⟳'}
          </button>
        )}
        {pricingFreshnessLabel(model)}
        {sunsetWarning(model)}
      </div>

      {trustConfig && (() => {
        const policy = evaluateTrustPolicy(model.id, model.provider_type, trustConfig);
        const isHighRisk = policy.risk_level === 'high';
        const isSuggestOnly = policy.allowed_actions.length === 1 && policy.allowed_actions[0] === 'suggest';

        return (
          <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.65rem', padding: '0.1rem 0.3rem', borderRadius: '3px', backgroundColor: isHighRisk ? 'rgba(var(--error-color-rgb), 0.2)' : 'rgba(var(--accent-color-rgb), 0.1)', border: `1px solid ${isHighRisk ? 'var(--error-color)' : 'var(--accent-color)'}`, color: 'var(--text-color)' }}>
              {t('models.risk', 'Risk')}: {policy.risk_level}
            </span>
            {policy.requires_verifier && (
              <span style={{ fontSize: '0.65rem', padding: '0.1rem 0.3rem', borderRadius: '3px', backgroundColor: 'rgba(255, 165, 0, 0.2)', border: '1px solid orange', color: 'var(--text-color)' }}>
                {t('models.requiresVerifier', 'Requires Verifier')}
              </span>
            )}
            {isSuggestOnly && (
              <span style={{ fontSize: '0.65rem', padding: '0.1rem 0.3rem', borderRadius: '3px', backgroundColor: 'rgba(var(--text-muted-rgb), 0.2)', border: '1px solid var(--text-muted)', color: 'var(--text-muted)' }}>
                {t('models.suggestOnly', 'Suggest Only')}
              </span>
            )}
            <span style={{ fontSize: '0.65rem', padding: '0.1rem 0.3rem', borderRadius: '3px', backgroundColor: 'rgba(var(--text-muted-rgb), 0.1)', border: '1px solid rgba(var(--text-muted-rgb), 0.3)', color: 'var(--text-muted)' }} title={`${t('models.actions', 'Actions')}: ${policy.allowed_actions.join(', ')}`}>
              {policy.allowed_actions.length} {t('models.actionsAllowed', 'actions allowed')}
            </span>
          </div>
        );
      })()}
    </li>
  );

  return (
    <div className="registry-panel" data-testid="model-registry">
      <div className="registry-header">
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
          <button 
            onClick={() => setActiveTab('registry')}
            style={{ 
              background: 'transparent', border: 'none', cursor: 'pointer',
              fontSize: '1.25rem', fontWeight: activeTab === 'registry' ? 600 : 400,
              color: activeTab === 'registry' ? 'var(--text-color)' : 'var(--text-muted)',
              padding: 0
            }}
          >
            {t('models.title', 'Models')}
          </button>
          <button 
            onClick={() => setActiveTab('performance')}
            style={{ 
              background: 'transparent', border: 'none', cursor: 'pointer',
              fontSize: '1.25rem', fontWeight: activeTab === 'performance' ? 600 : 400,
              color: activeTab === 'performance' ? 'var(--text-color)' : 'var(--text-muted)',
              padding: 0
            }}
          >
            {t('models.performance', 'Performance')}
          </button>
        </div>
        <div style={{display: 'flex', gap: '0.5rem'}}>
          {activeTab === 'registry' && (
            <>
              <button
                className="registry-action-btn"
                onClick={() => setGenerateModalOpen(true)}
                aria-label={t('models.generateBridgeInvite', 'Generate bridge invite')}
                style={{background: 'transparent', color: 'var(--text-color)', border: '1px solid var(--border-color)', borderRadius: '4px', padding: '0.25rem 0.5rem', cursor: 'pointer', fontSize: '0.8rem'}}
              >
                {t('models.shareNode', 'Share Node')}
              </button>
              <button
                className="registry-action-btn"
                onClick={() => setImportModalOpen(true)}
                aria-label={t('models.importBridgeInvite', 'Import bridge invite')}
                style={{background: 'transparent', color: 'var(--primary-color)', border: '1px solid var(--primary-color)', borderRadius: '4px', padding: '0.25rem 0.5rem', cursor: 'pointer', fontSize: '0.8rem'}}
              >
                {t('models.connectPeer', 'Connect Peer')}
              </button>
              <button
                className="registry-action-btn"
                onClick={() => setClearAllConfirm(true)}
                aria-label={t('models.clearAllModels', 'Clear all models')}
                style={{background: 'transparent', color: 'var(--error-color)', border: '1px solid var(--error-color)', borderRadius: '4px', padding: '0.25rem 0.5rem', cursor: 'pointer', fontSize: '0.8rem'}}
              >
                {t('models.clearAll', 'Clear All')}
              </button>
              <button
                id="btn-add-model"
                className="registry-add-btn"
                onClick={handleAdd}
                aria-label={t('models.addModel', 'Add model')}
              >
                {t('models.addShort', '+ Add')}
              </button>
            </>
          )}
        </div>
      </div>

      {activeTab === 'performance' ? (
        <ModelPerformancePanel />
      ) : (
        <>

      {clearAllConfirm && (
        <div style={{margin: '0.5rem 1rem', padding: '0.75rem', background: 'rgba(239,68,68,0.08)', border: '1px solid var(--error-color)', borderRadius: '6px', fontSize: '0.85rem'}}>
          <div style={{color: 'var(--error-color)', fontWeight: 600, marginBottom: '0.25rem'}}>{t('models.removeAllModels', 'Remove all models?')}</div>
          <div style={{color: 'var(--text-muted)', marginBottom: '0.5rem'}}>{t('models.removeAllWarning', 'This permanently deletes every model and its stored API key. You will need to add them back.')}</div>
          <div style={{display: 'flex', gap: '0.5rem'}}>
            <button onClick={handleClearAllModels} style={{background: 'var(--error-color)', color: '#fff', border: 'none', borderRadius: '4px', padding: '0.3rem 0.8rem', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600}}>{t('models.yesRemoveAll', 'Yes, remove all')}</button>
            <button onClick={() => setClearAllConfirm(false)} style={{background: 'var(--surface-color)', color: 'var(--text-color)', border: '1px solid var(--border-color)', borderRadius: '4px', padding: '0.3rem 0.8rem', cursor: 'pointer', fontSize: '0.8rem'}}>{t('common.cancel', 'Cancel')}</button>
          </div>
        </div>
      )}

      {clearAllResult && (
        <div style={{margin: '0.5rem 1rem', padding: '0.75rem', background: 'rgba(34,197,94,0.08)', border: '1px solid var(--success-color)', borderRadius: '6px', fontSize: '0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
          <span style={{color: 'var(--success-color)', fontWeight: 600}}>✓ {clearAllResult}</span>
          <button onClick={() => setClearAllResult(null)} style={{background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '1rem', lineHeight: 1}}>×</button>
        </div>
      )}

      {error && <p className="registry-error">{error}</p>}
      {trustError && (
        <div style={{ margin: '0.5rem 1rem', padding: '0.5rem', backgroundColor: 'rgba(var(--error-color-rgb), 0.1)', border: '1px solid var(--error-color)', borderRadius: '4px', fontSize: '0.85rem' }}>
          <strong style={{ color: 'var(--error-color)' }}>{t('models.governanceBlocked', 'Governance Blocked')}:</strong> {trustError}
        </div>
      )}

      {loading ? (
        <p className="registry-empty">{t('common.loading', 'Loading…')}</p>
      ) : models.length === 0 ? (
        <div className="registry-empty">
          <p>{t('models.noModels', 'No models configured yet.')}</p>
          <button className="registry-add-btn" onClick={handleAdd}>{t('models.addFirstModel', 'Add your first model')}</button>
        </div>
      ) : (
        <ul className="registry-list">
          {groupedModels.map(([providerType, providerModels]) => {
            const isCollapsed = collapsedProviders.has(providerType);
            const enabledCount = providerModels.filter(m => m.enabled).length;
            const label = PROVIDER_LABELS[providerType as ProviderType] ?? providerType;

            return (
              <li key={providerType} className="registry-provider-group">
                <div
                  className="registry-provider-header"
                  onClick={() => toggleProvider(providerType)}
                  role="button"
                  aria-expanded={!isCollapsed}
                >
                  <span className="registry-provider-chevron">
                    {isCollapsed ? '▶' : '▼'}
                  </span>
                  <span className="registry-provider-name">{label}</span>
                  <span className="registry-provider-count">
                    {enabledCount} / {providerModels.length} {t('common.enabled', 'Enabled').toLowerCase()}
                  </span>
                  <div className="registry-provider-actions" onClick={e => e.stopPropagation()}>
                    <button
                      className="registry-provider-add"
                      onClick={e => handleAddForProvider(providerType, e)}
                      title={`${t('models.add', 'Add Model')} (${label})`}
                      aria-label={`${t('models.add', 'Add Model')} (${label})`}
                    >
                      {t('models.addShort', '+ Add')}
                    </button>
                    {deleteProviderConfirmPt === providerType ? (
                      <>
                        <button
                          className="registry-provider-del registry-provider-del--confirm"
                          onClick={e => handleDeleteProvider(providerType, e)}
                          title={t('models.confirmDeleteProvider', 'Confirm — delete all')}
                        >
                          {t('models.confirmShort', 'Confirm')}
                        </button>
                        <button
                          className="registry-provider-del-cancel"
                          onClick={e => { e.stopPropagation(); setDeleteProviderConfirmPt(null); }}
                          title={t('common.cancel', 'Cancel')}
                        >
                          ✕
                        </button>
                      </>
                    ) : (
                      <button
                        className="registry-provider-del"
                        onClick={e => handleDeleteProvider(providerType, e)}
                        disabled={deletingProvider === providerType}
                        title={`${t('models.deleteAllInProvider', 'Delete all')} (${label})`}
                        aria-label={`${t('models.deleteAllInProvider', 'Delete all')} (${label})`}
                      >
                        {deletingProvider === providerType ? '…' : t('models.deleteAllShort', '🗑 Delete All')}
                      </button>
                    )}
                  </div>
                </div>

                {!isCollapsed && (
                  <ul className="registry-provider-models">
                    {providerModels.map(model => renderModelRow(model))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {modalOpen && (
        <AddEditModelModal
          model={editingModel}
          defaultProviderType={defaultProviderType ?? undefined}
          onSave={handleSaved}
          onClose={() => { setModalOpen(false); setEditingModel(null); setDefaultProviderType(null); }}
        />
      )}
      {generateModalOpen && (
        <GenerateInviteModal onClose={() => setGenerateModalOpen(false)} />
      )}
      {importModalOpen && (
        <ImportInviteModal
          onSave={() => { setImportModalOpen(false); loadModels(); }}
          onClose={() => setImportModalOpen(false)}
        />
      )}
      </>
      )}
    </div>
  );
}
