// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { type ModelRecord } from '../types/models';
import RouteAwareModelSelect from './RouteAwareModelSelect';
import type { ModelOffering, ProviderAccount, RouteRecord as RouteRecordType, VendorRecord } from '../types/apiStandards';
import './CatalogWorkspace.css';

// ── Types ─────────────────────────────────────────────────────────────────────

interface OrModelRow {
  id: string;
  name: string;
  description: string | null;
  context_length: number | null;
  has_vision: boolean;
  has_video: boolean;
  pricing_prompt: string | null;
  pricing_completion: string | null;
  provider: string | null;
  last_synced_at: string;
}

interface OrSyncResult {
  catalog_synced: number;
  models_imported: number;
}

interface SmokeTestSummary {
  tested:  number;
  ok:      number;
  failed:  number;
}

interface ProviderKeyHint {
  provider_type: string;
  display_name:  string;
  hint:          string | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const PROVIDER_LABELS: Record<string, string> = {
  anthropic:    'Anthropic',
  openai:       'OpenAI',
  google:       'Google',
  deepseek:     'DeepSeek',
  xai:          'xAI',
  mistral:      'Mistral',
  groq:         'Groq',
  custom_openai:'OpenRouter',
  ollama:       'Ollama',
  llama_cpp:    'llama.cpp',
  vllm:         'vLLM',
  bitnet:       'BitNet',
  embedded:     'Embedded',
};

const COST_TIER_COLORS: Record<string, string> = {
  free: '#10b981', cheap: '#3b82f6', mid: '#f59e0b', paid: '#f59e0b', premium: '#ec4899',
};

const LOCAL_PROVIDERS = new Set(['ollama', 'llama_cpp', 'vllm', 'bitnet', 'embedded']);

function fmtCtx(val: number | null): string {
  if (val === null) return '—';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(0)}M`;
  if (val >= 1_000) return `${Math.round(val / 1_000)}K`;
  return String(val);
}

function fmtOrCost(raw: string | null): string {
  if (!raw) return '—';
  const n = parseFloat(raw);
  if (isNaN(n)) return '—';
  // OR prices are per-token — multiply by 1M
  const perM = n * 1_000_000;
  return perM === 0 ? '$0' : `$${perM.toFixed(3)}`;
}

function inferCategory(name: string, id: string, hasVision: boolean): string {
  const s = (name + ' ' + id).toLowerCase();
  if (hasVision) return 'Vision';
  if (/\bcode\b|coder|codex|coding|program/.test(s)) return 'Code';
  if (/reason|think(?:ing)?|\br1\b|\bo1\b|\bo3\b|qwq|deepthink/.test(s)) return 'Reasoning';
  if (/embed|retriev/.test(s)) return 'Embeddings';
  if (/instruct|chat|convers/.test(s)) return 'General';
  return 'General';
}

const CATEGORY_ORDER = ['Reasoning', 'Vision', 'Code', 'General', 'Embeddings'];

// ── Main component ────────────────────────────────────────────────────────────

type SourceTab = 'my_models' | 'openrouter' | 'route_aware';

export default function CatalogWorkspace() {
  const [sourceTab, setSourceTab] = useState<SourceTab>('my_models');

  // Route-aware catalog (Phase 6 / 0300 schema)
  const [raOfferings, setRaOfferings]   = useState<ModelOffering[]>([]);
  const [raAccounts, setRaAccounts]     = useState<ProviderAccount[]>([]);
  const [raRoutes, setRaRoutes]         = useState<RouteRecordType[]>([]);
  const [raVendors, setRaVendors]       = useState<VendorRecord[]>([]);
  const [raSelected, setRaSelected]     = useState('');
  const [raLoading, setRaLoading]       = useState(false);

  // My models (local registry)
  const [myModels, setMyModels]   = useState<ModelRecord[]>([]);
  const [myLoading, setMyLoading] = useState(true);

  // OpenRouter catalog
  const [orModels, setOrModels]         = useState<OrModelRow[]>([]);
  const [orCount, setOrCount]           = useState(0);
  const [orSyncing, setOrSyncing]       = useState(false);
  const [orTesting, setOrTesting]       = useState(false);
  const [orLoading, setOrLoading]       = useState(false);
  const [orSearch, setOrSearch]         = useState('');
  const [orLastSync, setOrLastSync]     = useState<string | null>(null);
  const [orSyncMsg, setOrSyncMsg]       = useState<string | null>(null);
  const [orTestMsg, setOrTestMsg]       = useState<string | null>(null);
  const [orCategoryFilter, setOrCategoryFilter] = useState('all');

  // My models filters
  const [mySearch, setMySearch]           = useState('');
  const [myFilterProvider, setMyFilterProvider] = useState('all');
  const [myFilterSource, setMyFilterSource]   = useState<'all' | 'online' | 'local'>('all');
  const [myShowDisabled, setMyShowDisabled]   = useState(false);

  // Provider key panel
  const [showKeyPanel, setShowKeyPanel]   = useState(false);
  const [keyHints, setKeyHints]           = useState<ProviderKeyHint[]>([]);
  const [keyInput, setKeyInput]           = useState<Record<string, string>>({});
  const [keySaving, setKeySaving]         = useState<string | null>(null);

  // Catalog refresh + smoke test
  const [refreshing, setRefreshing]       = useState(false);
  const [refreshMsg, setRefreshMsg]       = useState<string | null>(null);
  const [smokeTesting, setSmokeTesting]   = useState(false);
  const [smokeMsg, setSmokeMsg]           = useState<string | null>(null);

  // Load my models
  useEffect(() => {
    invoke<ModelRecord[]>('list_models')
      .then(rows => { setMyModels(rows); setMyLoading(false); })
      .catch(() => setMyLoading(false));
  }, []);

  // Load OR count on mount
  useEffect(() => {
    invoke<number>('get_openrouter_catalog_count')
      .then(n => setOrCount(n))
      .catch(() => {});
  }, []);

  // Fetch OR models when switching to that tab or searching
  const fetchOrModels = useCallback((search: string) => {
    setOrLoading(true);
    invoke<OrModelRow[]>('get_openrouter_catalog', { search: search || null })
      .then(rows => {
        setOrModels(rows);
        if (rows.length > 0) setOrLastSync(rows[0].last_synced_at);
        setOrLoading(false);
      })
      .catch(() => setOrLoading(false));
  }, []);

  useEffect(() => {
    if (sourceTab === 'openrouter') {
      fetchOrModels(orSearch);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceTab]);

  // Debounce OR search
  useEffect(() => {
    if (sourceTab !== 'openrouter') return;
    const t = setTimeout(() => fetchOrModels(orSearch), 300);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orSearch]);

  // Load route-aware catalog when tab is selected
  useEffect(() => {
    if (sourceTab !== 'route_aware') return;
    setRaLoading(true);
    Promise.all([
      invoke<ModelOffering[]>('list_model_offerings').catch(() => []),
      invoke<ProviderAccount[]>('list_provider_accounts').catch(() => []),
      invoke<RouteRecordType[]>('list_routes').catch(() => []),
      invoke<VendorRecord[]>('list_vendors').catch(() => []),
    ]).then(([offerings, accounts, routes, vendors]) => {
      setRaOfferings(offerings);
      setRaAccounts(accounts);
      setRaRoutes(routes);
      setRaVendors(vendors);
    }).finally(() => setRaLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceTab]);

  // Load provider key hints on mount
  const loadKeyHints = () => {
    invoke<ProviderKeyHint[]>('get_provider_key_hints')
      .then(hints => setKeyHints(hints))
      .catch(() => {});
  };
  useEffect(loadKeyHints, []);

  const handleSaveKey = async (providerType: string) => {
    const key = (keyInput[providerType] ?? '').trim();
    if (!key) return;
    setKeySaving(providerType);
    try {
      await invoke('save_direct_provider_key', { providerType, key });
      setKeyInput(prev => ({ ...prev, [providerType]: '' }));
      loadKeyHints();
      // Reload my models — new catalog models may have been inserted
      invoke<ModelRecord[]>('list_models')
        .then(rows => setMyModels(rows))
        .catch(() => {});
    } catch (e) {
      alert(`Failed to save key: ${e}`);
    } finally {
      setKeySaving(null);
    }
  };

  const handleClearKey = async (providerType: string) => {
    setKeySaving(providerType);
    try {
      await invoke('clear_direct_provider_key', { providerType });
      loadKeyHints();
      invoke<ModelRecord[]>('list_models')
        .then(rows => setMyModels(rows))
        .catch(() => {});
    } catch (e) {
      alert(`Failed to clear key: ${e}`);
    } finally {
      setKeySaving(null);
    }
  };

  const handleRefreshCatalog = async () => {
    setRefreshing(true);
    setRefreshMsg(null);
    try {
      const count = await invoke<number>('refresh_api_catalog_models');
      setRefreshMsg(`Catalog refreshed — ${count} enabled online model${count !== 1 ? 's' : ''} registered.`);
      const rows = await invoke<ModelRecord[]>('list_models');
      setMyModels(rows);
    } catch (e) {
      setRefreshMsg(`Refresh failed: ${e}`);
    } finally {
      setRefreshing(false);
      setTimeout(() => setRefreshMsg(null), 6000);
    }
  };

  const handleSmokeTestMyModels = async () => {
    setSmokeTesting(true);
    setSmokeMsg(null);
    try {
      const result = await invoke<SmokeTestSummary>('smoke_test_my_models');
      setSmokeMsg(`Tested ${result.tested} models: ${result.ok} OK, ${result.failed} offline — dropdowns updated.`);
      const rows = await invoke<ModelRecord[]>('list_models');
      setMyModels(rows);
    } catch (e) {
      setSmokeMsg(`Smoke test failed: ${e}`);
    } finally {
      setSmokeTesting(false);
      setTimeout(() => setSmokeMsg(null), 8000);
    }
  };

  const handleSync = async () => {
    setOrSyncing(true);
    setOrSyncMsg(null);
    try {
      const result = await invoke<OrSyncResult>('sync_openrouter_catalog');
      setOrCount(result.catalog_synced);
      setOrSyncMsg(`Synced ${result.catalog_synced} models — ${result.models_imported} new added to My Models`);
      fetchOrModels(orSearch);
      // Reload my models too since new ones were imported
      invoke<ModelRecord[]>('list_models')
        .then(rows => setMyModels(rows))
        .catch(() => {});
    } catch (e) {
      setOrSyncMsg(`Sync failed: ${e}`);
    } finally {
      setOrSyncing(false);
    }
  };

  const handleSmokeTest = async () => {
    setOrTesting(true);
    setOrTestMsg(null);
    try {
      const result = await invoke<SmokeTestSummary>('smoke_test_openrouter', { limit: 40 });
      setOrTestMsg(`Tested ${result.tested} models: ${result.ok} working, ${result.failed} unavailable`);
      // Reload my models to reflect updated health_status
      invoke<ModelRecord[]>('list_models')
        .then(rows => setMyModels(rows))
        .catch(() => {});
    } catch (e) {
      setOrTestMsg(`Verify failed: ${e}`);
    } finally {
      setOrTesting(false);
    }
  };

  // ── My models filtered ────────────────────────────────────────────────────
  const allProviders = ['all', ...Array.from(new Set(myModels.map(m => m.provider_type))).sort()];
  const myFiltered = myModels.filter(m => {
    if (!myShowDisabled && !m.enabled) return false;
    if (myFilterSource === 'online' && LOCAL_PROVIDERS.has(m.provider_type)) return false;
    if (myFilterSource === 'local'  && !LOCAL_PROVIDERS.has(m.provider_type)) return false;
    if (myFilterProvider !== 'all'  && m.provider_type !== myFilterProvider) return false;
    if (mySearch) {
      const q = mySearch.toLowerCase();
      return m.display_name.toLowerCase().includes(q)
          || m.model_name.toLowerCase().includes(q)
          || (PROVIDER_LABELS[m.provider_type] ?? m.provider_type).toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="catalog-ws">
      {/* ── Top bar ─────────────────────────────────────────────────────────── */}
      <div className="catalog-topbar">
        <div className="catalog-source-tabs">
          <button
            className={`catalog-src-tab ${sourceTab === 'my_models' ? 'active' : ''}`}
            onClick={() => setSourceTab('my_models')}
          >
            My Models
            <span className="catalog-src-count">{myModels.filter(m => m.enabled).length}</span>
          </button>
          <button
            className={`catalog-src-tab ${sourceTab === 'openrouter' ? 'active' : ''}`}
            onClick={() => setSourceTab('openrouter')}
          >
            OpenRouter Catalog
            <span className="catalog-src-count">{orCount > 0 ? orCount : '—'}</span>
          </button>
          <button
            className={`catalog-src-tab ${sourceTab === 'route_aware' ? 'active' : ''}`}
            onClick={() => setSourceTab('route_aware')}
            title="Phase 6 normalized route/offering catalog (vendors, routes, offerings)"
          >
            Route Catalog
            <span className="catalog-src-count">{raOfferings.length > 0 ? raOfferings.length : '—'}</span>
          </button>
        </div>

        {/* Filters change per tab */}
        {sourceTab === 'my_models' ? (
          <div className="catalog-filters">
            <input id="catalog-search" name="catalog-search" className="catalog-search" placeholder="Search…" value={mySearch} onChange={e => setMySearch(e.target.value)} />
            <select className="catalog-select" value={myFilterSource} onChange={e => setMyFilterSource(e.target.value as 'all' | 'online' | 'local')}>
              <option value="all">All Sources</option>
              <option value="online">Cloud API</option>
              <option value="local">Local</option>
            </select>
            <select className="catalog-select" value={myFilterProvider} onChange={e => setMyFilterProvider(e.target.value)}>
              {allProviders.map(p => <option key={p} value={p}>{p === 'all' ? 'All Providers' : (PROVIDER_LABELS[p] ?? p)}</option>)}
            </select>
            <label className="catalog-toggle">
              <input name="catalog-show-disabled" type="checkbox" checked={myShowDisabled} onChange={e => setMyShowDisabled(e.target.checked)} />
              Show disabled
            </label>
            <button
              className="catalog-sync-btn"
              onClick={handleRefreshCatalog}
              disabled={refreshing}
              title="Re-seed catalog models from your current API keys"
            >
              {refreshing ? 'Refreshing…' : '↻ Refresh Catalog'}
            </button>
            <button
              className="catalog-verify-btn"
              onClick={handleSmokeTestMyModels}
              disabled={smokeTesting}
              title="Send a live test request to every enabled online model — marks failures offline"
            >
              {smokeTesting ? 'Testing…' : '✓ Smoke Test All'}
            </button>
            <button
              className={`catalog-keys-btn${showKeyPanel ? ' active' : ''}`}
              onClick={() => setShowKeyPanel(p => !p)}
              title="Configure direct provider API keys for the swarm builder"
            >
              {keyHints.filter(h => h.hint).length > 0
                ? `🔑 ${keyHints.filter(h => h.hint).length} key${keyHints.filter(h => h.hint).length !== 1 ? 's' : ''}`
                : '🔑 Add Keys'}
            </button>
          </div>
        ) : (
          <div className="catalog-filters">
            <input
              className="catalog-search catalog-search-wide"
              placeholder="Search 400+ models by name or provider…"
              value={orSearch}
              onChange={e => setOrSearch(e.target.value)}
            />
            <select className="catalog-select" value={orCategoryFilter} onChange={e => setOrCategoryFilter(e.target.value)}>
              <option value="all">All Categories</option>
              {CATEGORY_ORDER.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            {orLastSync && (
              <span className="catalog-sync-ts">
                Last sync: {new Date(orLastSync).toLocaleDateString()}
              </span>
            )}
            <button className="catalog-sync-btn" onClick={handleSync} disabled={orSyncing}>
              {orSyncing ? 'Syncing…' : orCount === 0 ? '⬇ Sync OpenRouter' : '↻ Refresh'}
            </button>
            <button className="catalog-verify-btn" onClick={handleSmokeTest} disabled={orTesting || orCount === 0}>
              {orTesting ? 'Verifying…' : '✓ Verify'}
            </button>
          </div>
        )}
      </div>

      {/* ── Provider Key Panel ──────────────────────────────────────────────── */}
      {sourceTab === 'my_models' && showKeyPanel && (
        <div className="catalog-key-panel">
          <div className="catalog-key-panel-title">
            Direct API Keys — configure once, swarm builder auto-discovers all models
          </div>
          <div className="catalog-key-grid">
            {keyHints.map(h => (
              <div key={h.provider_type} className="catalog-key-row">
                <span className="catalog-key-provider">{h.display_name}</span>
                {h.hint ? (
                  <span className="catalog-key-set">···{h.hint}</span>
                ) : (
                  <input
                    className="catalog-key-input"
                    type="password"
                    placeholder="sk-..."
                    value={keyInput[h.provider_type] ?? ''}
                    onChange={e => setKeyInput(prev => ({ ...prev, [h.provider_type]: e.target.value }))}
                    onKeyDown={e => { if (e.key === 'Enter') handleSaveKey(h.provider_type); }}
                  />
                )}
                {h.hint ? (
                  <button
                    className="catalog-key-clear-btn"
                    onClick={() => handleClearKey(h.provider_type)}
                    disabled={keySaving === h.provider_type}
                  >
                    {keySaving === h.provider_type ? '…' : 'Clear'}
                  </button>
                ) : (
                  <button
                    className="catalog-key-save-btn"
                    onClick={() => handleSaveKey(h.provider_type)}
                    disabled={keySaving === h.provider_type || !(keyInput[h.provider_type] ?? '').trim()}
                  >
                    {keySaving === h.provider_type ? '…' : 'Save'}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── My Models status messages ────────────────────────────────────────── */}
      {sourceTab === 'my_models' && (refreshMsg || smokeMsg) && (
        <div className="catalog-status-msg catalog-status-ok">
          {refreshMsg ?? smokeMsg}
        </div>
      )}

      {/* ── My Models table ──────────────────────────────────────────────────── */}
      {sourceTab === 'my_models' && (
        myLoading ? (
          <div className="catalog-loading">Loading models…</div>
        ) : (
          <div className="catalog-table-wrap">
            <div className="catalog-result-count">{myFiltered.length} model{myFiltered.length !== 1 ? 's' : ''}</div>
            <table className="catalog-table">
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Source</th>
                  <th>Model</th>
                  <th>Status</th>
                  <th>Tier</th>
                  <th>Input $/M</th>
                  <th>Output $/M</th>
                  <th>Context</th>
                  <th>Caps</th>
                </tr>
              </thead>
              <tbody>
                {myFiltered.map(m => (
                  <tr key={m.id} className={m.enabled ? '' : 'catalog-row-disabled'}>
                    <td><span className="catalog-provider-badge">{PROVIDER_LABELS[m.provider_type] ?? m.provider_type}</span></td>
                    <td><span className={`catalog-source-badge catalog-source-${m.source_class}`}>{m.source_class === 'online_api' ? 'Cloud API' : 'Local'}</span></td>
                    <td>
                      <div className="catalog-model-name">{m.display_name}</div>
                      <div className="catalog-model-id">{m.model_name}</div>
                    </td>
                    <td>
                      <span className={`catalog-status-pill catalog-status-${m.selection_status}`}>
                        {m.selection_status === 'selectable' ? '● Ready' : m.selection_status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td><span className="catalog-tier-badge" style={{ color: COST_TIER_COLORS[m.cost_tier] ?? '#999' }}>{m.cost_tier}</span></td>
                    <td className="catalog-cost">{m.input_cost_per_mtok !== null ? `$${m.input_cost_per_mtok.toFixed(3)}` : '—'}</td>
                    <td className="catalog-cost">{m.output_cost_per_mtok !== null ? `$${m.output_cost_per_mtok.toFixed(3)}` : '—'}</td>
                    <td className="catalog-ctx">{fmtCtx(m.effective_context_tokens ?? m.max_context_tokens)}</td>
                    <td>
                      <div className="catalog-caps">
                        {m.supports_vision    && <span className="catalog-cap" title="Vision">👁</span>}
                        {m.supports_streaming && <span className="catalog-cap" title="Streaming">⚡</span>}
                      </div>
                    </td>
                  </tr>
                ))}
                {myFiltered.length === 0 && (
                  <tr><td colSpan={9} className="catalog-empty">
                    {myModels.length === 0
                      ? 'No models configured. Go to Agents LLM/API → Connect AI to add models.'
                      : 'No models match your filters.'}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        )
      )}

      {/* ── OpenRouter catalog table ─────────────────────────────────────────── */}
      {sourceTab === 'openrouter' && (
        orCount === 0 && !orLoading ? (
          <div className="catalog-or-empty">
            <div className="catalog-or-empty-icon">🌐</div>
            <div className="catalog-or-empty-title">OpenRouter catalog not yet synced</div>
            <div className="catalog-or-empty-body">
              Click <strong>Sync OpenRouter</strong> to fetch 400+ models. No API key needed for the catalog —
              all models are automatically added to My Models.
            </div>
            <button className="catalog-sync-btn-large" onClick={handleSync} disabled={orSyncing}>
              {orSyncing ? 'Syncing…' : '⬇ Sync OpenRouter Catalog'}
            </button>
          </div>
        ) : (() => {
          // Apply category filter on the frontend
          const filtered = orModels.filter(m => {
            if (orCategoryFilter === 'all') return true;
            return inferCategory(m.name, m.id, m.has_vision) === orCategoryFilter;
          });

          // Group by category for display
          const grouped = new Map<string, OrModelRow[]>();
          for (const m of filtered) {
            const cat = inferCategory(m.name, m.id, m.has_vision);
            if (!grouped.has(cat)) grouped.set(cat, []);
            grouped.get(cat)!.push(m);
          }
          const orderedCategories = CATEGORY_ORDER.filter(c => grouped.has(c));

          return (
            <div className="catalog-table-wrap">
              {orSyncMsg && <div className="catalog-status-msg catalog-status-ok">{orSyncMsg}</div>}
              {orTestMsg && <div className="catalog-status-msg catalog-status-ok">{orTestMsg}</div>}
              {orLoading
                ? <div className="catalog-loading">Loading…</div>
                : <div className="catalog-result-count">
                    {filtered.length} model{filtered.length !== 1 ? 's' : ''}
                    {orSearch || orCategoryFilter !== 'all' ? ' matching' : ''} (of {orCount} total)
                    {orCount > 0 && <span className="catalog-imported-hint"> — all auto-added to My Models</span>}
                  </div>
              }
              <table className="catalog-table">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Provider</th>
                    <th>Model</th>
                    <th>Context</th>
                    <th>Input $/M</th>
                    <th>Output $/M</th>
                    <th>Caps</th>
                  </tr>
                </thead>
                <tbody>
                  {orderedCategories.length > 0
                    ? orderedCategories.flatMap(cat =>
                        (grouped.get(cat) ?? []).map((m, i) => (
                          <tr key={m.id}>
                            <td>{i === 0 ? <span className="catalog-category-badge">{cat}</span> : ''}</td>
                            <td><span className="catalog-provider-badge">{m.provider ?? m.id.split('/')[0]}</span></td>
                            <td>
                              <div className="catalog-model-name">{m.name}</div>
                              <div className="catalog-model-id">{m.id}</div>
                            </td>
                            <td className="catalog-ctx">{fmtCtx(m.context_length)}</td>
                            <td className="catalog-cost">{fmtOrCost(m.pricing_prompt)}</td>
                            <td className="catalog-cost">{fmtOrCost(m.pricing_completion)}</td>
                            <td>
                              <div className="catalog-caps">
                                {m.has_vision && <span className="catalog-cap" title="Vision">👁</span>}
                                {m.has_video  && <span className="catalog-cap" title="Video">🎥</span>}
                              </div>
                            </td>
                          </tr>
                        ))
                      )
                    : !orLoading && (
                        <tr><td colSpan={7} className="catalog-empty">
                          {orCount === 0
                            ? 'No models synced yet.'
                            : `No models match "${orSearch}"` }
                        </td></tr>
                      )
                  }
                </tbody>
              </table>
            </div>
          );
        })()
      )}

      {/* ── Route-Aware catalog (Phase 6 / 0300 schema) ──────────────────────── */}
      {sourceTab === 'route_aware' && (
        <div style={{ padding: '16px' }}>
          {raLoading ? (
            <div className="catalog-loading">Loading route catalog…</div>
          ) : raOfferings.length === 0 ? (
            <div className="catalog-or-empty">
              <div className="catalog-or-empty-icon">🗂️</div>
              <div className="catalog-or-empty-title">No route-aware offerings yet</div>
              <div className="catalog-or-empty-body">
                Configure provider accounts and routes to populate this view.
                The normalized catalog schema (migration 0300) is ready.
              </div>
            </div>
          ) : (
            <div>
              <div style={{ marginBottom: 12, fontSize: 13, color: 'var(--color-muted)' }}>
                {raOfferings.length} offerings across {raRoutes.length} routes from {raVendors.length} vendors
              </div>
              <RouteAwareModelSelect
                offerings={raOfferings}
                accounts={raAccounts}
                routes={raRoutes}
                vendors={raVendors}
                value={raSelected}
                onChange={setRaSelected}
                placeholder="— browse offerings —"
              />
              {raSelected && (
                <div style={{ marginTop: 12, padding: 10, background: 'rgba(255,255,255,0.04)',
                              borderRadius: 6, fontSize: 12, color: 'var(--color-text)' }}>
                  Selected offering: <code>{raSelected}</code>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
