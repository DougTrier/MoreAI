// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ModelRecord, ModelInput, ProviderType, SourceClass, ScannedModel, ProbeResult } from '../types/models';
import { PROVIDER_LABELS, SOURCE_CLASS_LABELS } from '../types/models';
import { OLLAMA_BASE_URL } from '../lib/constants';
import { useTranslation } from '../i18n';
import './AddEditModelModal.css';

interface Props {
  model: ModelRecord | null;
  defaultProviderType?: string;
  onSave: (record: ModelRecord) => void;
  onClose: () => void;
}

const EMPTY_FORM: ModelInput = {
  display_name: '',
  provider_type: 'deepseek',
  source_class: 'online_api',
  endpoint_url: '',
  api_key: '',
  model_name: '',
  enabled: true,
  supports_streaming: true,
  cost_tier: '',
  shareable: false,
  max_context_tokens: null,
};

const PROVIDER_ENDPOINTS: Partial<Record<string, string>> = {
  openai:       'https://api.openai.com/v1',
  anthropic:    'https://api.anthropic.com',
  deepseek:     'https://api.deepseek.com/v1',
  openrouter:   'https://openrouter.ai/api/v1',
  groq:         'https://api.groq.com/openai/v1',
  together:     'https://api.together.xyz/v1',
  mistral:      'https://api.mistral.ai/v1',
  perplexity:   'https://api.perplexity.ai',
  xai:          'https://api.x.ai/v1',
  google:       'https://generativelanguage.googleapis.com/v1beta/openai',
  ollama:       OLLAMA_BASE_URL,
  lm_studio:    'http://localhost:1234/v1',
  vllm:         'http://localhost:8000/v1',
  llama_cpp:    'http://localhost:8080/v1',
};

// Local providers that don't use an API key
const LOCAL_PROVIDERS = new Set(['ollama', 'lm_studio', 'vllm', 'llama_cpp', 'test_adapter']);

export default function AddEditModelModal({ model, defaultProviderType, onSave, onClose }: Props) {
  const { t } = useTranslation();
  const [form, setForm] = useState<ModelInput>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isEdit = model !== null;

  // Scan state
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<ScannedModel[] | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [selectedModels, setSelectedModels] = useState<Set<string>>(new Set());
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Probe state
  const [probing, setProbing] = useState(false);
  const [probeResults, setProbeResults] = useState<Map<string, ProbeResult>>(new Map());

  useEffect(() => {
    if (model) {
      setForm({
        display_name:       model.display_name,
        provider_type:      model.provider_type,
        source_class:       model.source_class || 'online_api',
        endpoint_url:       model.endpoint_url,
        api_key:            '',
        model_name:         model.model_name,
        enabled:            model.enabled,
        supports_streaming: model.supports_streaming,
        cost_tier:          model.cost_tier || '',
        shareable:          model.shareable || false,
        max_context_tokens: model.max_context_tokens ?? null,
      });
      setShowAdvanced(true);
    } else {
      const pt = (defaultProviderType as ProviderType) ?? 'deepseek';
      const defaults: typeof EMPTY_FORM = {
        ...EMPTY_FORM,
        provider_type: pt,
        endpoint_url:  PROVIDER_ENDPOINTS[pt] ?? '',
        source_class:  LOCAL_PROVIDERS.has(pt) ? 'local_llm' : 'online_api',
      };
      setForm(defaults);
      setShowAdvanced(false);
    }
    setError(null);
    setScanned(null);
    setScanError(null);
    setSelectedModels(new Set());
    setProbeResults(new Map());
  }, [model, defaultProviderType]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const set = (field: keyof ModelInput, value: unknown) =>
    setForm(prev => ({ ...prev, [field]: value }));

  const handleProviderChange = (pt: ProviderType) => {
    const knownEndpoint = PROVIDER_ENDPOINTS[pt] ?? '';
    const suggestedName = PROVIDER_LABELS[pt] ?? pt;
    setForm(prev => ({
      ...prev,
      provider_type: pt,
      endpoint_url: knownEndpoint,
      source_class: LOCAL_PROVIDERS.has(pt) ? 'local_llm' : 'online_api',
      display_name: prev.display_name || suggestedName,
    }));
    setScanned(null);
    setScanError(null);
    setSelectedModels(new Set());
    setProbeResults(new Map());
  };

  const handleProbe = async () => {
    if (!scanned || scanned.length === 0) return;
    const url = form.endpoint_url.trim();
    const key = (form.api_key ?? '').trim();
    setProbing(true);
    try {
      const results = await invoke<ProbeResult[]>('probe_models', {
        endpointUrl: url,
        apiKey: key,
        modelIds: scanned.map(m => m.id),
      });
      const map = new Map(results.map(r => [r.id, r]));
      setProbeResults(map);
      // Auto-deselect models that are confirmed unreachable
      setSelectedModels(prev => {
        const next = new Set(prev);
        for (const r of results) {
          if (!r.reachable) next.delete(r.id);
        }
        return next;
      });
    } catch (e) {
      console.error('Probe failed:', e);
    } finally {
      setProbing(false);
    }
  };

  const handleScan = async () => {
    const url = form.endpoint_url.trim();
    const key = (form.api_key ?? '').trim();
    if (!url) return setScanError('Endpoint URL is required. Check Advanced Settings.');

    setScanning(true);
    setScanError(null);
    setScanned(null);
    setSelectedModels(new Set());
    setProbeResults(new Map());
    try {
      const models = await invoke<ScannedModel[]>('fetch_available_models', {
        endpointUrl: url,
        apiKey: key,
      });
      setScanned(models);
      // Pre-select only chat/reasoning models — embeddings, audio, image-gen are unchecked
      const chatCapable = new Set(
        models.filter(m => m.kind === 'chat' || m.kind === 'reasoning').map(m => m.id)
      );
      setSelectedModels(chatCapable);
      if (!form.display_name.trim()) {
        set('display_name', PROVIDER_LABELS[form.provider_type] ?? form.provider_type);
      }
    } catch (e) {
      setScanError(String(e));
    } finally {
      setScanning(false);
    }
  };

  const toggleModel = (id: string) => {
    setSelectedModels(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const bulkAddMode = !isEdit && scanned !== null && selectedModels.size > 0;
  const isLocal = LOCAL_PROVIDERS.has(form.provider_type);

  const KIND_LABEL: Record<string, string> = {
    chat:       'Chat',
    reasoning:  'Reasoning',
    embedding:  'Embeddings',
    image_gen:  'Image Gen',
    audio:      'Audio',
    moderation: 'Moderation',
    unknown:    'Unknown',
  };

  const handleSave = async () => {
    setError(null);
    if (!form.display_name.trim()) return setError('Display name is required.');
    if (!form.endpoint_url.trim() && form.provider_type !== 'test_adapter')
      return setError('Endpoint URL is required.');
    if (!bulkAddMode && !form.model_name.trim())
      return setError('Model name is required — scan above or enter it manually in Advanced Settings.');

    setSaving(true);
    try {
      if (bulkAddMode) {
        const ids = [...selectedModels];
        // Build a quick lookup of scanned model metadata
        const scannedMap = new Map((scanned ?? []).map(m => [m.id, m]));
        let lastRecord: ModelRecord | null = null;
        for (const modelId of ids) {
          const meta = scannedMap.get(modelId);
          const displayName = ids.length === 1
            ? form.display_name.trim()
            : `${form.display_name.trim()} — ${modelId}`;
          const payload: ModelInput = {
            ...form,
            display_name: displayName,
            model_name: modelId,
            api_key: form.api_key || null,
            // Use inferred streaming capability; fall back to form value
            supports_streaming: meta?.streaming ?? form.supports_streaming,
          };
          lastRecord = await invoke<ModelRecord>('create_model', { input: payload });
        }
        setForm(prev => ({ ...prev, api_key: '' }));
        onSave(lastRecord!);
      } else {
        const payload: ModelInput = {
          ...form,
          endpoint_url: (form.provider_type === 'test_adapter' && !form.endpoint_url.trim())
            ? 'test://local' : form.endpoint_url,
          api_key: (isEdit && form.api_key === '') ? null : (form.api_key || null),
        };
        const record: ModelRecord = isEdit
          ? await invoke<ModelRecord>('update_model', { id: model!.id, input: payload })
          : await invoke<ModelRecord>('create_model', { input: payload });
        setForm(prev => ({ ...prev, api_key: '' }));
        onSave(record);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const saveLabel = saving ? 'Saving…'
    : isEdit ? 'Save Changes'
    : bulkAddMode ? `Add ${selectedModels.size} Model${selectedModels.size > 1 ? 's' : ''}`
    : 'Add Model';

  const canScan = form.endpoint_url.trim().length > 0
    && (isLocal || (form.api_key ?? '').trim().length > 0);

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">{isEdit ? t('addModel.editTitle', 'Edit Model') : t('addModel.title', 'Add Model')}</h2>
          <button className="modal-close" onClick={onClose} aria-label={t('addModel.cancel', 'Close')}>✕</button>
        </div>

        <div className="modal-body">

          {/* ── Step 1: Provider + Source ── */}
          <div className="form-row">
            <div className="form-field">
              <label htmlFor="field-provider-type">{t('addModel.provider', 'Provider')}</label>
              <select
                id="field-provider-type"
                value={form.provider_type}
                onChange={e => handleProviderChange(e.target.value as ProviderType)}
              >
                {Object.entries(PROVIDER_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="field-source-class">{t('addModel.source', 'Source')}</label>
              <select
                id="field-source-class"
                value={form.source_class}
                onChange={e => set('source_class', e.target.value as SourceClass)}
              >
                {Object.entries(SOURCE_CLASS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
          </div>

          {/* ── Step 2: API Key (online providers only) ── */}
          {!isEdit && !isLocal && (
            <div className="form-field">
              <label htmlFor="field-api-key">{t('addModel.apiKey', 'API Key')}</label>
              <input
                id="field-api-key"
                type="password"
                value={form.api_key ?? ''}
                onChange={e => { set('api_key', e.target.value); setScanned(null); }}
                placeholder="Paste your API key (sk-...)"
                autoComplete="new-password"
              />
            </div>
          )}

          {/* ── Step 3: Scan button ── */}
          {!isEdit && (
            <div className="scan-section">
              <button
                type="button"
                className={`scan-btn${scanning ? ' scanning' : ''}${scanned !== null && !scanError ? ' scan-done' : ''}`}
                onClick={handleScan}
                disabled={scanning || !canScan}
              >
                {scanning ? `⏳ ${t('addModel.scanning', 'Scanning…')}`
                  : scanned !== null && !scanError ? `✓ ${t('addModel.scanComplete', 'Scan complete — rescan?')}`
                  : isLocal ? `🔍 ${t('addModel.scanLocal', 'Scan Local Server')}`
                  : `🔍 ${t('addModel.scanCloud', 'Scan Available Models')}`}
              </button>
              {!canScan && !scanning && (
                <span className="scan-hint">
                  {isLocal ? t('addModel.scanHintLocal', 'Endpoint URL required (check Advanced)') : t('addModel.scanHintApi', 'Enter API key above to scan')}
                </span>
              )}
              {scanError && <p className="form-error" style={{ marginTop: '6px' }}>{scanError}</p>}

              {scanned !== null && !scanError && (
                <div className="scan-results">
                  {scanned.length === 0 ? (
                    <p className="scan-empty">{t('addModel.noModelsReturned', 'No models returned by this endpoint.')}</p>
                  ) : (
                    <>
                      <div className="scan-results-header">
                        <span>
                          {scanned.length} {t('addModel.modelsFound', scanned.length !== 1 ? 'models found' : 'model found')}
                          {' · '}{selectedModels.size} {t('addModel.selected', 'selected')}
                        </span>
                        <div className="scan-header-actions">
                          {!isLocal && (
                            <button
                              type="button"
                              className={`scan-probe-btn${probing ? ' probing' : ''}${probeResults.size > 0 && !probing ? ' probe-done' : ''}`}
                              onClick={handleProbe}
                              disabled={probing}
                              title="Send a real test request to each model to confirm it works with your key"
                            >
                              {probing ? `⏳ ${t('addModel.probing', 'Probing…')}` : probeResults.size > 0 ? `✓ ${t('addModel.reprobe', 'Re-probe')}` : `🔬 ${t('addModel.probeReachability', 'Probe Reachability')}`}
                            </button>
                          )}
                          <button
                            type="button"
                            className="scan-toggle-all"
                            onClick={() => setSelectedModels(
                              selectedModels.size === scanned.length
                                ? new Set()
                                : new Set(scanned.map(m => m.id))
                            )}
                          >
                            {selectedModels.size === scanned.length ? t('addModel.deselectAll', 'Deselect all') : t('addModel.selectAll', 'Select all')}
                          </button>
                        </div>
                      </div>
                      <div className="scan-model-list">
                        {scanned.map(m => {
                          const probe = probeResults.get(m.id);
                          // If probe confirmed chat, upgrade "unknown" kind display
                          const displayKind = (m.kind === 'unknown' && probe?.is_chat) ? 'chat' : m.kind;
                          const isUnreachable = probe && !probe.reachable;
                          const probeNote = probe?.error ?? null;
                          return (
                          <label key={m.id} className={`scan-model-item${isUnreachable ? ' scan-model-unreachable' : ''}`}>
                            <input
                              type="checkbox"
                              checked={selectedModels.has(m.id)}
                              onChange={() => toggleModel(m.id)}
                            />
                            {/* Probe status dot */}
                            {probe && (
                              <span
                                className={`scan-probe-dot${probe.reachable ? ' probe-ok' : ' probe-fail'}`}
                                title={probe.reachable ? 'Reachable with your key' : (probe.error ?? 'Unreachable')}
                              />
                            )}
                            <div className="scan-model-body">
                              <div className="scan-model-row">
                                <span className="scan-model-id">{m.id}</span>
                                <div className="scan-model-caps">
                                  <span className={`scan-kind-badge scan-kind-${displayKind}`}>
                                    {KIND_LABEL[displayKind] ?? displayKind}
                                  </span>
                                  {m.vision    && <span className="scan-cap-pill" title="Vision — can read images">👁</span>}
                                  {m.tools     && <span className="scan-cap-pill" title="Tools / function calling">🔧</span>}
                                  {m.streaming && <span className="scan-cap-pill" title="Streaming supported">⚡</span>}
                                  {m.context_k != null && (
                                    <span className="scan-ctx-badge">{m.context_k}k</span>
                                  )}
                                </div>
                              </div>
                              {/* Show original note OR probe error (prefer probe error if unreachable) */}
                              {(isUnreachable && probeNote)
                                ? <p className="scan-model-note scan-model-note--error">{probeNote}</p>
                                : m.note && <p className="scan-model-note">{m.note}</p>
                              }
                            </div>
                          </label>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── Display Name (shown after scan or always on edit) ── */}
          {(isEdit || scanned !== null || showAdvanced) && (
            <div className="form-field">
              <label htmlFor="field-display-name">{t('addModel.displayName', 'Display Name')} *</label>
              <input
                id="field-display-name"
                type="text"
                value={form.display_name}
                onChange={e => set('display_name', e.target.value)}
                placeholder="e.g. DeepSeek, My GPT-4, Local Llama"
                autoFocus={isEdit}
              />
            </div>
          )}

          {/* ── Advanced Settings (collapsible) ── */}
          <div className="advanced-section">
            <button
              type="button"
              className="advanced-toggle"
              onClick={() => setShowAdvanced(v => !v)}
            >
              <span className="advanced-toggle-arrow">{showAdvanced ? '▼' : '▶'}</span>
              {t('addModel.advancedSettings', 'Advanced Settings')}
            </button>

            {showAdvanced && (
              <div className="advanced-body">
                <div className="form-field">
                  <label htmlFor="field-endpoint-url">
                    {t('addModel.endpoint', 'Endpoint URL')} {form.provider_type !== 'test_adapter' && '*'}
                  </label>
                  <input
                    id="field-endpoint-url"
                    type="url"
                    value={form.endpoint_url}
                    onChange={e => { set('endpoint_url', e.target.value); setScanned(null); }}
                    placeholder="https://api.openai.com/v1"
                  />
                </div>

                {/* API key shown in advanced for edit mode, and for local providers in add mode */}
                {(isEdit || isLocal) && (
                  <div className="form-field">
                    <label htmlFor="field-api-key-adv">
                      {t('addModel.apiKey', 'API Key')}
                      {isEdit && form.api_key === '' && (
                        <span className="form-field-hint"> — leave blank to keep existing</span>
                      )}
                    </label>
                    <input
                      id="field-api-key-adv"
                      type="password"
                      value={form.api_key ?? ''}
                      onChange={e => set('api_key', e.target.value)}
                      placeholder={isEdit ? '(unchanged)' : 'sk-...'}
                      autoComplete="new-password"
                    />
                  </div>
                )}

                <div className="form-field">
                  <label htmlFor="field-model-name">
                    {t('addModel.modelId', 'Model Name')}
                    {!isEdit && <span className="form-field-hint"> — overrides scan selection</span>}
                  </label>
                  <input
                    id="field-model-name"
                    type="text"
                    value={form.model_name}
                    onChange={e => set('model_name', e.target.value)}
                    placeholder="e.g. deepseek-v4-flash, gpt-4o"
                  />
                </div>

                <div className="form-row form-toggles">
                  <label className="toggle-label">
                    <input type="checkbox" checked={form.enabled}
                      onChange={e => set('enabled', e.target.checked)} />
                    <span>{t('addModel.enabled', 'Enabled')}</span>
                  </label>
                  <label className="toggle-label">
                    <input type="checkbox" checked={form.supports_streaming}
                      onChange={e => set('supports_streaming', e.target.checked)} />
                    <span>{t('addModel.supportsStreaming', 'Supports Streaming')}</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {error && <p className="form-error">{error}</p>}
        </div>

        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>{t('addModel.cancel', 'Cancel')}</button>
          <button
            id="btn-save-model"
            className="btn-primary"
            onClick={handleSave}
            disabled={saving}
          >
            {saveLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

