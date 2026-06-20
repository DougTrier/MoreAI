// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { type ModelRecord } from '../types/models';
import {
  MODEL_USE_CASE_OPTIONS,
  type BenchmarkScoreKey,
  compareDirectRoutePreference,
  getBenchmarkScore,
  getBenchmarkTrustLabel,
  getConductorScore,
  getPreferDirectRoutes,
  getModelRouteInfo,
  getModelUseCaseSortValue,
  getPrimaryModelUseCaseLabel,
  isConductorQualified,
  isBenchmarkProvisional,
  isModelSelectable,
  modelMatchesUseCase,
  setPreferDirectRoutes,
  type ModelUseCase,
} from '../lib/modelUtils';
import RouteAwareModelSelect from './RouteAwareModelSelect';
import ModelRouteBadge from './ModelRouteBadge';
import type { ModelOffering, ProviderAccount, RouteRecord as RouteRecordType, VendorRecord } from '../types/apiStandards';
import './CatalogWorkspace.css';
import GgufBrowserPanel from './GgufBrowserPanel';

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

interface ProviderSyncResult {
  provider_type: string;
  display_name:  string;
  status:        'ok' | 'no_key' | 'error' | string;
  error:         string | null;
  models_found:  number;
  models_added:  number;
}

interface BenchmarkRefreshResult {
  source: string;
  source_url: string;
  source_last_updated: string | null;
  retrieved_at: string;
  models_seen: number;
  rows_upserted: number;
  models_marked_can_orchestrate: number;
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
  openrouter:   'OpenRouter',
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

function fmtScore(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return '-';
  return Math.round(val).toString();
}

function benchmarkSourceTitle(model: ModelRecord): string {
  const parts: string[] = [getBenchmarkTrustLabel(model)];
  if (model.benchmark_source) parts.push(`Source: ${model.benchmark_source}`);
  if (model.benchmark_source_model_name) parts.push(`Matched model: ${model.benchmark_source_model_name}`);
  if (model.benchmark_source_url) parts.push(`URL: ${model.benchmark_source_url}`);
  if (model.benchmark_confidence) parts.push(`Confidence: ${model.benchmark_confidence.replace(/_/g, ' ')}`);
  return parts.join('. ');
}

function BenchmarkScoreCell({
  model,
  scoreKey,
  label,
}: {
  model: ModelRecord;
  scoreKey: BenchmarkScoreKey;
  label: string;
}) {
  const value = getBenchmarkScore(model, scoreKey);
  const provisional = value != null && isBenchmarkProvisional(model);
  const title = value == null
    ? `No ${label.toLowerCase()} benchmark row matched this model.`
    : `${label}: ${value.toFixed(1)}. ${benchmarkSourceTitle(model)}.${provisional ? ' * = online source not verified by Colosseum.' : ''}`;

  return (
    <td className={`catalog-score${provisional ? ' catalog-score--provisional' : ''}`} title={title}>
      {fmtScore(value)}
      {provisional && <span className="catalog-score-marker" aria-label="not Colosseum verified">*</span>}
    </td>
  );
}

function ConductorScoreCell({ model }: { model: ModelRecord }) {
  const qualified = isConductorQualified(model);
  const value = qualified ? getConductorScore(model) : null;
  const provisional = value != null && isBenchmarkProvisional(model);
  const sourceTitle = (model.role_badges ?? []).includes('conductor')
    ? 'Colosseum conductor badge.'
    : model.can_orchestrate && !model.benchmark_source
      ? 'Backend conductor capability.'
      : benchmarkSourceTitle(model);
  const title = value == null
    ? 'No conductor-capable evidence matched this model.'
    : `Conductor score: ${value.toFixed(1)}. ${sourceTitle}${provisional ? ' * = online source not verified by Colosseum.' : ''}`;

  return (
    <td className={`catalog-score${provisional ? ' catalog-score--provisional' : ''}`} title={title}>
      {fmtScore(value)}
      {provisional && <span className="catalog-score-marker" aria-label="not Colosseum verified">*</span>}
    </td>
  );
}

function fmtUsdPerMillion(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (value === 0) return '$0';
  const maximumFractionDigits = Math.abs(value) < 0.01 ? 4 : 2;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits,
  }).format(value);
}

function costClassName(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return 'catalog-price-value catalog-price-unknown';
  if (value >= 100) return 'catalog-price-value catalog-price-extreme';
  if (value >= 30) return 'catalog-price-value catalog-price-high';
  return 'catalog-price-value';
}

function costTitle(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return 'No verified token price available for this exact model id.';
  if (value >= 100) return 'Very high token price. Verify before routing normal work here.';
  if (value >= 30) return 'High token price. Best for intentional premium use.';
  return 'Verified token price per 1M tokens.';
}

function pricingDateLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Date(ms).toLocaleDateString();
}

function pricingAgeDays(model: ModelRecord): number | null {
  const stamp = model.pricing_observed_at ?? model.pricing_checked_at;
  if (!stamp) return null;
  const ms = Date.parse(stamp);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
}

function pricingIsStale(model: ModelRecord): boolean {
  const sourceKind = model.pricing_source_kind ?? 'unknown';
  const age = pricingAgeDays(model);
  if (age == null) return sourceKind !== 'unknown';
  const staleAfterDays = sourceKind === 'marketplace_api' ? 7 : 30;
  return age > staleAfterDays;
}

function pricingSourceLabel(model: ModelRecord): string {
  const sourceKind = model.pricing_source_kind ?? 'unknown';
  const hasPrice = model.input_cost_per_mtok != null || model.output_cost_per_mtok != null;
  if (!hasPrice || sourceKind === 'unknown') return 'Unknown';
  if (pricingIsStale(model)) return 'Stale';
  if (sourceKind === 'marketplace_api') return 'Live';
  if (sourceKind === 'curated_official_docs') return 'Official';
  if (model.pricing_confidence === 'provider_reported') return 'Provider';
  return 'Verified';
}

function pricingSourceClass(model: ModelRecord): string {
  const label = pricingSourceLabel(model).toLowerCase();
  return `catalog-price-source-badge catalog-price-source-${label}`;
}

function pricingSourceTitle(model: ModelRecord): string {
  const parts: string[] = [];
  const label = pricingSourceLabel(model);
  const sourceKind = model.pricing_source_kind ?? 'unknown';
  if (label === 'Unknown') {
    parts.push('No verified token price is available for this exact model id.');
  } else if (sourceKind === 'marketplace_api') {
    parts.push('Live marketplace/API catalog price converted to dollars per 1M tokens.');
  } else if (sourceKind === 'curated_official_docs') {
    parts.push('Reviewed price from official provider pricing documentation.');
  } else {
    parts.push('Verified price metadata is present for this model.');
  }
  if (pricingIsStale(model) && label !== 'Unknown') parts.push('This price should be refreshed.');
  const checked = pricingDateLabel(model.pricing_checked_at);
  const observed = pricingDateLabel(model.pricing_observed_at);
  if (checked) parts.push(`Checked: ${checked}.`);
  if (observed && observed !== checked) parts.push(`Observed: ${observed}.`);
  if (model.pricing_confidence) parts.push(`Confidence: ${model.pricing_confidence.replace(/_/g, ' ')}.`);
  if (model.pricing_source_url) parts.push(`Source: ${model.pricing_source_url}`);
  if (model.pricing_note) parts.push(model.pricing_note);
  return parts.join(' ');
}

function pricingSortValue(model: ModelRecord): string {
  const label = pricingSourceLabel(model);
  const age = pricingAgeDays(model);
  return `${label}|${age ?? 9999}|${model.pricing_confidence ?? ''}`;
}

function CostValue({ value, model }: { value: number | null | undefined; model?: ModelRecord }) {
  const baseTitle = costTitle(value);
  const title = model ? `${baseTitle} ${pricingSourceTitle(model)}` : baseTitle;
  return (
    <span className={costClassName(value)} title={title}>
      {fmtUsdPerMillion(value)}
    </span>
  );
}

function PriceSourceBadge({ model }: { model: ModelRecord }) {
  const label = pricingSourceLabel(model);
  const className = pricingSourceClass(model);
  const title = pricingSourceTitle(model);
  if (model.pricing_source_url && label !== 'Unknown') {
    return (
      <a
        className={`${className} catalog-price-source-link`}
        href={model.pricing_source_url}
        target="_blank"
        rel="noreferrer"
        title={`${title} Open pricing source.`}
      >
        {label}
      </a>
    );
  }
  return <span className={className} title={title}>{label}</span>;
}

type SortDir = 'asc' | 'desc';
type MyModelSortCol =
  | 'route'
  | 'provider'
  | 'source'
  | 'model'
  | 'status'
  | 'tier'
  | 'input'
  | 'output'
  | 'pricing'
  | 'context'
  | 'conductor'
  | 'agentic'
  | 'coding'
  | 'reasoning'
  | 'purpose'
  | 'caps';
type OrModelSortCol =
  | 'purpose'
  | 'route'
  | 'provider'
  | 'model'
  | 'context'
  | 'input'
  | 'output'
  | 'caps';

function compareText(a: string | null | undefined, b: string | null | undefined): number {
  return (a ?? '').localeCompare(b ?? '', undefined, { numeric: true, sensitivity: 'base' });
}

function compareNullableNumber(
  a: number | null | undefined,
  b: number | null | undefined,
  dir: SortDir = 'asc',
): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const cmp = a - b;
  return dir === 'asc' ? cmp : -cmp;
}

function parseOrCost(raw: string | null): number | null {
  if (!raw) return null;
  const n = parseFloat(raw);
  return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : null;
}

function OrCostValue({ raw }: { raw: string | null }) {
  const value = parseOrCost(raw);
  return <CostValue value={value} />;
}

function sourceLabel(model: ModelRecord): string {
  if (model.source_class === 'online_api') return 'Cloud API';
  if (LOCAL_PROVIDERS.has(model.provider_type)) return 'Local';
  return model.source_class.replace(/_/g, ' ');
}

function modelStatusLabel(model: ModelRecord): string {
  if (model.availability_status === 'deprecated') return 'Deprecated';
  if (model.availability_status === 'unavailable') return 'Unavailable';
  return model.selection_status === 'selectable' ? 'Ready' : model.selection_status.replace(/_/g, ' ');
}

function modelStatusClass(model: ModelRecord): string {
  if (model.availability_status === 'deprecated') return 'deprecated';
  if (model.availability_status === 'unavailable') return 'unavailable';
  return model.selection_status;
}

function modelStatusTitle(model: ModelRecord): string {
  if (model.availability_status === 'deprecated') {
    const parts = ['Provider catalog no longer returned this model.'];
    if (model.deprecated_at) parts.push(`Marked deprecated: ${pricingDateLabel(model.deprecated_at)}.`);
    if (model.deprecated_reason) parts.push(`Reason: ${model.deprecated_reason.replace(/_/g, ' ')}.`);
    return parts.join(' ');
  }
  if (model.availability_status === 'unavailable') return 'Provider health check marked this model unavailable.';
  return model.selection_status === 'selectable'
    ? 'Ready for routing with the currently configured key.'
    : model.selection_status.replace(/_/g, ' ');
}

function capabilitySortValue(model: ModelRecord): string {
  return [
    model.supports_vision ? 'vision' : '',
    model.supports_streaming ? 'streaming' : '',
  ].filter(Boolean).join('|');
}

function orUseCaseInput(model: OrModelRow) {
  return {
    id: model.id,
    name: model.name,
    model_name: model.id,
    description: model.description,
    provider_type: model.provider ?? model.id.split('/')[0],
    has_vision: model.has_vision,
    has_video: model.has_video,
  };
}

function orProvider(model: OrModelRow): string {
  return model.provider ?? model.id.split('/')[0];
}

function orCapabilitySortValue(model: OrModelRow): string {
  return [
    model.has_vision ? 'vision' : '',
    model.has_video ? 'video' : '',
  ].filter(Boolean).join('|');
}

interface SortableThProps<T extends string> {
  column: T;
  sortColumn: T;
  sortDir: SortDir;
  onSort: (column: T) => void;
  children: ReactNode;
}

function SortableTh<T extends string>({ column, sortColumn, sortDir, onSort, children }: SortableThProps<T>) {
  const active = column === sortColumn;
  return (
    <th
      className={`catalog-sort-th${active ? ' catalog-sort-th--active' : ''}`}
      onClick={() => onSort(column)}
    >
      {children}<span className="catalog-sort-indicator">{active ? (sortDir === 'asc' ? '^' : 'v') : '<>'}</span>
    </th>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

type SourceTab = 'my_models' | 'openrouter' | 'route_aware' | 'gguf';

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
  const [orPurposeFilter, setOrPurposeFilter] = useState<ModelUseCase>('all');
  const [orSortCol, setOrSortCol]       = useState<OrModelSortCol>('purpose');
  const [orSortDir, setOrSortDir]       = useState<SortDir>('asc');

  // My models filters
  const [mySearch, setMySearch]           = useState('');
  const [myFilterProvider, setMyFilterProvider] = useState('all');
  const [myFilterSource, setMyFilterSource]   = useState<'all' | 'online' | 'local'>('all');
  const [myPurposeFilter, setMyPurposeFilter] = useState<ModelUseCase>('all');
  const [myShowDisabled, setMyShowDisabled]   = useState(false);
  const [mySortCol, setMySortCol]         = useState<MyModelSortCol>('model');
  const [mySortDir, setMySortDir]         = useState<SortDir>('asc');
  const [preferDirect, setPreferDirect]   = useState(getPreferDirectRoutes);

  // Provider key panel
  const [showKeyPanel, setShowKeyPanel]   = useState(false);
  const [keyHints, setKeyHints]           = useState<ProviderKeyHint[]>([]);
  const [keyInput, setKeyInput]           = useState<Record<string, string>>({});
  const [keySaving, setKeySaving]         = useState<string | null>(null);

  // Catalog refresh + smoke test
  const [refreshing, setRefreshing]       = useState(false);
  const [refreshMsg, setRefreshMsg]       = useState<string | null>(null);
  const [benchmarkRefreshing, setBenchmarkRefreshing] = useState(false);
  const [benchmarkMsg, setBenchmarkMsg]   = useState<string | null>(null);
  const [smokeTesting, setSmokeTesting]   = useState(false);
  const [smokeMsg, setSmokeMsg]           = useState<string | null>(null);

  const loadMyModels = useCallback(() => {
    invoke<ModelRecord[]>('list_models')
      .then(rows => { setMyModels(rows); setMyLoading(false); })
      .catch(() => setMyLoading(false));
  }, []);

  // Load my models
  useEffect(() => {
    loadMyModels();
  }, [loadMyModels]);

  useEffect(() => {
    const unlistenModels = listen('models:updated', () => loadMyModels());
    const onPreferenceChanged = () => setPreferDirect(getPreferDirectRoutes());
    window.addEventListener('models:route-preference-changed', onPreferenceChanged);
    return () => {
      unlistenModels.then(fn => fn());
      window.removeEventListener('models:route-preference-changed', onPreferenceChanged);
    };
  }, [loadMyModels]);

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
      loadMyModels();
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
      loadMyModels();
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
      let syncResults: ProviderSyncResult[] = [];
      let syncWarning = '';
      try {
        syncResults = await invoke<ProviderSyncResult[]>('sync_all_provider_models');
      } catch (e) {
        syncWarning = ` Direct provider sync failed: ${e}.`;
      }
      const count = await invoke<number>('refresh_api_catalog_models');
      const syncedProviders = syncResults.filter(r => r.status === 'ok').length;
      const added = syncResults.reduce((sum, r) => sum + r.models_added, 0);
      const errors = syncResults.filter(r => r.status === 'error').length;
      const errorText = errors > 0 ? ` ${errors} provider${errors !== 1 ? 's' : ''} could not sync.` : '';
      setRefreshMsg(
        `Catalog refreshed: ${count} enabled online model${count !== 1 ? 's' : ''}, ${syncedProviders} provider${syncedProviders !== 1 ? 's' : ''} checked, ${added} new model${added !== 1 ? 's' : ''}. Unknown prices remain unknown.${errorText}${syncWarning}`,
      );
      loadMyModels();
    } catch (e) {
      setRefreshMsg(`Refresh failed: ${e}`);
    } finally {
      setRefreshing(false);
      setTimeout(() => setRefreshMsg(null), 6000);
    }
  };

  const handleRefreshBenchmarks = async () => {
    setBenchmarkRefreshing(true);
    setBenchmarkMsg(null);
    try {
      const result = await invoke<BenchmarkRefreshResult>('refresh_benchmark_metrics');
      setBenchmarkMsg(
        `${result.source} metrics refreshed: ${result.rows_upserted} score row${result.rows_upserted !== 1 ? 's' : ''}, ${result.models_marked_can_orchestrate} conductor-qualified model${result.models_marked_can_orchestrate !== 1 ? 's' : ''}.`,
      );
      loadMyModels();
    } catch (e) {
      setBenchmarkMsg(`Benchmark refresh failed: ${e}`);
    } finally {
      setBenchmarkRefreshing(false);
      setTimeout(() => setBenchmarkMsg(null), 8000);
    }
  };

  const handleSmokeTestMyModels = async () => {
    setSmokeTesting(true);
    setSmokeMsg(null);
    try {
      const result = await invoke<SmokeTestSummary>('smoke_test_my_models');
      setSmokeMsg(`Tested ${result.tested} models: ${result.ok} OK, ${result.failed} offline — dropdowns updated.`);
      loadMyModels();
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
      loadMyModels();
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
      loadMyModels();
    } catch (e) {
      setOrTestMsg(`Verify failed: ${e}`);
    } finally {
      setOrTesting(false);
    }
  };

  // ── My models filtered ────────────────────────────────────────────────────
  const handleMySort = (column: MyModelSortCol) => {
    if (mySortCol === column) {
      setMySortDir(dir => dir === 'asc' ? 'desc' : 'asc');
    } else {
      setMySortCol(column);
      setMySortDir(['conductor', 'agentic', 'coding', 'reasoning'].includes(column) ? 'desc' : 'asc');
    }
  };

  const handleOrSort = (column: OrModelSortCol) => {
    if (orSortCol === column) {
      setOrSortDir(dir => dir === 'asc' ? 'desc' : 'asc');
    } else {
      setOrSortCol(column);
      setOrSortDir('asc');
    }
  };

  const allProviders = ['all', ...Array.from(new Set(myModels.map(m => m.provider_type))).sort()];
  const myFiltered = myModels.filter(m => {
    if (!myShowDisabled && !isModelSelectable(m)) return false;
    if (myFilterSource === 'online' && LOCAL_PROVIDERS.has(m.provider_type)) return false;
    if (myFilterSource === 'local'  && !LOCAL_PROVIDERS.has(m.provider_type)) return false;
    if (myFilterProvider !== 'all'  && m.provider_type !== myFilterProvider) return false;
    if (myPurposeFilter !== 'all' && !modelMatchesUseCase(m, myPurposeFilter)) return false;
    if (mySearch) {
      const q = mySearch.toLowerCase();
      return m.display_name.toLowerCase().includes(q)
          || m.model_name.toLowerCase().includes(q)
          || (PROVIDER_LABELS[m.provider_type] ?? m.provider_type).toLowerCase().includes(q);
    }
    return true;
  });

  const myVisibleModels = [...myFiltered].sort((a, b) => {
    let cmp = 0;
    if (mySortCol === 'route') cmp = compareText(getModelRouteInfo(a).label, getModelRouteInfo(b).label);
    if (mySortCol === 'provider') cmp = compareText(PROVIDER_LABELS[a.provider_type] ?? a.provider_type, PROVIDER_LABELS[b.provider_type] ?? b.provider_type);
    if (mySortCol === 'source') cmp = compareText(sourceLabel(a), sourceLabel(b));
    if (mySortCol === 'model') cmp = compareText(a.display_name, b.display_name) || compareText(a.model_name, b.model_name);
    if (mySortCol === 'status') cmp = compareText(modelStatusLabel(a), modelStatusLabel(b));
    if (mySortCol === 'tier') cmp = compareText(a.cost_tier, b.cost_tier);
    if (mySortCol === 'input') cmp = compareNullableNumber(a.input_cost_per_mtok, b.input_cost_per_mtok, mySortDir);
    if (mySortCol === 'output') cmp = compareNullableNumber(a.output_cost_per_mtok, b.output_cost_per_mtok, mySortDir);
    if (mySortCol === 'pricing') cmp = compareText(pricingSortValue(a), pricingSortValue(b));
    if (mySortCol === 'context') cmp = compareNullableNumber(a.effective_context_tokens ?? a.max_context_tokens, b.effective_context_tokens ?? b.max_context_tokens, mySortDir);
    if (mySortCol === 'conductor') cmp = compareNullableNumber(getConductorScore(a), getConductorScore(b), mySortDir);
    if (mySortCol === 'agentic') cmp = compareNullableNumber(getBenchmarkScore(a, 'agentic'), getBenchmarkScore(b, 'agentic'), mySortDir);
    if (mySortCol === 'coding') cmp = compareNullableNumber(getBenchmarkScore(a, 'coding'), getBenchmarkScore(b, 'coding'), mySortDir);
    if (mySortCol === 'reasoning') cmp = compareNullableNumber(getBenchmarkScore(a, 'reasoning'), getBenchmarkScore(b, 'reasoning'), mySortDir);
    if (mySortCol === 'purpose') cmp = compareText(getModelUseCaseSortValue(a), getModelUseCaseSortValue(b));
    if (mySortCol === 'caps') cmp = compareText(capabilitySortValue(a), capabilitySortValue(b));
    cmp ||= compareDirectRoutePreference(a, b, preferDirect);
    if (mySortCol === 'input' || mySortCol === 'output' || mySortCol === 'context' ||
        mySortCol === 'conductor' || mySortCol === 'agentic' || mySortCol === 'coding' ||
        mySortCol === 'reasoning') return cmp;
    return mySortDir === 'asc' ? cmp : -cmp;
  });
  const configuredKeyHints = keyHints.filter(h => h.hint);
  const configuredProviderNames = configuredKeyHints.map(h => h.display_name).join(', ');
  const onlineReadyCount = myModels.filter(
    m => m.source_class === 'online_api' && m.enabled && isModelSelectable(m),
  ).length;

  return (
    <div className="catalog-ws" data-testid="catalog-workspace">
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
          <button
            className={`catalog-src-tab ${sourceTab === 'gguf' ? 'active' : ''}`}
            onClick={() => setSourceTab('gguf')}
            title="Browse and import GGUF models from LM Studio or HuggingFace directly into Ollama"
          >
            GGUF / LM Studio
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
            <select className="catalog-select" value={myPurposeFilter} onChange={e => setMyPurposeFilter(e.target.value as ModelUseCase)}>
              {MODEL_USE_CASE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <label className="catalog-toggle">
              <input name="catalog-show-disabled" type="checkbox" checked={myShowDisabled} onChange={e => setMyShowDisabled(e.target.checked)} />
              Show disabled
            </label>
            <label className="catalog-toggle" title="When the same model is available directly and through OpenRouter, show the direct-key route first.">
              <input
                name="catalog-prefer-direct"
                type="checkbox"
                checked={preferDirect}
                onChange={event => {
                  setPreferDirect(event.target.checked);
                  setPreferDirectRoutes(event.target.checked);
                }}
              />
              Prefer direct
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
              className="catalog-sync-btn"
              onClick={handleRefreshBenchmarks}
              disabled={benchmarkRefreshing}
              title="Refresh sourced benchmark metrics used for Conductor sorting"
            >
              {benchmarkRefreshing ? 'Scoring...' : 'Benchmarks'}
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
            <select className="catalog-select" value={orPurposeFilter} onChange={e => setOrPurposeFilter(e.target.value as ModelUseCase)}>
              {MODEL_USE_CASE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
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
      {sourceTab === 'my_models' && (
        <div className="catalog-key-availability" data-testid="provider-key-availability">
          <span>
            API providers available: <strong>{configuredProviderNames || 'none yet'}</strong>
          </span>
          <span>
            Showing {onlineReadyCount} keyed cloud model{onlineReadyCount !== 1 ? 's' : ''}. Removing a key disables that provider immediately.
          </span>
          {configuredKeyHints.length === 0 && (
            <span className="catalog-key-availability-hint">
              Add OpenRouter for the broadest hosted model list, or add direct provider keys for Claude, OpenAI, Gemini, and DeepSeek.
            </span>
          )}
        </div>
      )}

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
      {sourceTab === 'my_models' && (refreshMsg || benchmarkMsg || smokeMsg) && (
        <div className="catalog-status-msg catalog-status-ok">
          {refreshMsg ?? benchmarkMsg ?? smokeMsg}
        </div>
      )}

      {/* ── My Models table ──────────────────────────────────────────────────── */}
      {sourceTab === 'my_models' && (
        myLoading ? (
          <div className="catalog-loading">Loading models…</div>
        ) : (
          <div className="catalog-table-wrap">
            <div className="catalog-result-count">{myVisibleModels.length} model{myVisibleModels.length !== 1 ? 's' : ''}</div>
            <table className="catalog-table">
              <thead>
                <tr>
                  <SortableTh column="route" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Route</SortableTh>
                  <SortableTh column="provider" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Provider</SortableTh>
                  <SortableTh column="source" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Source</SortableTh>
                  <SortableTh column="model" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Model</SortableTh>
                  <SortableTh column="status" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Status</SortableTh>
                  <SortableTh column="tier" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Tier</SortableTh>
                  <SortableTh column="input" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Input $/M</SortableTh>
                  <SortableTh column="output" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Output $/M</SortableTh>
                  <SortableTh column="pricing" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Price Source</SortableTh>
                  <SortableTh column="context" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Context</SortableTh>
                  <SortableTh column="conductor" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Orch</SortableTh>
                  <SortableTh column="agentic" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Agent</SortableTh>
                  <SortableTh column="coding" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Code</SortableTh>
                  <SortableTh column="reasoning" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Reason</SortableTh>
                  <SortableTh column="purpose" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Purpose</SortableTh>
                  <SortableTh column="caps" sortColumn={mySortCol} sortDir={mySortDir} onSort={handleMySort}>Caps</SortableTh>
                </tr>
              </thead>
              <tbody>
                {myVisibleModels.map(m => (
                  <tr key={m.id} className={m.enabled ? '' : 'catalog-row-disabled'}>
                    <td><ModelRouteBadge model={m} size="pill" /></td>
                    <td><span className="catalog-provider-badge">{PROVIDER_LABELS[m.provider_type] ?? m.provider_type}</span></td>
                    <td><span className={`catalog-source-badge catalog-source-${m.source_class}`}>{sourceLabel(m)}</span></td>
                    <td>
                      <div className="catalog-model-name">{m.display_name}</div>
                      <div className="catalog-model-id">{m.model_name}</div>
                    </td>
                    <td>
                      <span className={`catalog-status-pill catalog-status-${modelStatusClass(m)}`} title={modelStatusTitle(m)}>
                        {modelStatusLabel(m) === 'Ready' ? '● Ready' : modelStatusLabel(m)}
                      </span>
                    </td>
                    <td><span className="catalog-tier-badge" style={{ color: COST_TIER_COLORS[m.cost_tier] ?? '#999' }}>{m.cost_tier}</span></td>
                    <td className="catalog-cost"><CostValue value={m.input_cost_per_mtok} model={m} /></td>
                    <td className="catalog-cost"><CostValue value={m.output_cost_per_mtok} model={m} /></td>
                    <td><PriceSourceBadge model={m} /></td>
                    <td className="catalog-ctx">{fmtCtx(m.effective_context_tokens ?? m.max_context_tokens)}</td>
                    <ConductorScoreCell model={m} />
                    <BenchmarkScoreCell model={m} scoreKey="agentic" label="Agentic score" />
                    <BenchmarkScoreCell model={m} scoreKey="coding" label="Coding score" />
                    <BenchmarkScoreCell model={m} scoreKey="reasoning" label="Reasoning score" />
                    <td><span className="catalog-category-badge">{getPrimaryModelUseCaseLabel(m)}</span></td>
                    <td>
                      <div className="catalog-caps">
                        {m.supports_vision    && <span className="catalog-cap" title="Vision">👁</span>}
                        {m.supports_streaming && <span className="catalog-cap" title="Streaming">⚡</span>}
                      </div>
                    </td>
                  </tr>
                ))}
                {myVisibleModels.length === 0 && (
                  <tr><td colSpan={16} className="catalog-empty">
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
              Click <strong>Sync OpenRouter</strong> to fetch 400+ models. The catalog can be browsed without a key,
              but models become usable only after an OpenRouter key is added.
            </div>
            <button className="catalog-sync-btn-large" onClick={handleSync} disabled={orSyncing}>
              {orSyncing ? 'Syncing…' : '⬇ Sync OpenRouter Catalog'}
            </button>
          </div>
        ) : (() => {
          const filtered = orModels.filter(m =>
            orPurposeFilter === 'all' || modelMatchesUseCase(orUseCaseInput(m), orPurposeFilter)
          );
          const sorted = [...filtered].sort((a, b) => {
            let cmp = 0;
            if (orSortCol === 'purpose') cmp = compareText(getModelUseCaseSortValue(orUseCaseInput(a)), getModelUseCaseSortValue(orUseCaseInput(b)));
            if (orSortCol === 'route') cmp = 0;
            if (orSortCol === 'provider') cmp = compareText(orProvider(a), orProvider(b));
            if (orSortCol === 'model') cmp = compareText(a.name, b.name) || compareText(a.id, b.id);
            if (orSortCol === 'context') cmp = compareNullableNumber(a.context_length, b.context_length, orSortDir);
            if (orSortCol === 'input') cmp = compareNullableNumber(parseOrCost(a.pricing_prompt), parseOrCost(b.pricing_prompt), orSortDir);
            if (orSortCol === 'output') cmp = compareNullableNumber(parseOrCost(a.pricing_completion), parseOrCost(b.pricing_completion), orSortDir);
            if (orSortCol === 'caps') cmp = compareText(orCapabilitySortValue(a), orCapabilitySortValue(b));
            if (orSortCol === 'input' || orSortCol === 'output' || orSortCol === 'context') return cmp;
            return orSortDir === 'asc' ? cmp : -cmp;
          });

          return (
            <div className="catalog-table-wrap">
              {orSyncMsg && <div className="catalog-status-msg catalog-status-ok">{orSyncMsg}</div>}
              {orTestMsg && <div className="catalog-status-msg catalog-status-ok">{orTestMsg}</div>}
              {orLoading
                ? <div className="catalog-loading">Loading…</div>
                : <div className="catalog-result-count">
                    {sorted.length} model{sorted.length !== 1 ? 's' : ''}
                    {orSearch || orPurposeFilter !== 'all' ? ' matching' : ''} (of {orCount} total)
                    {orCount > 0 && <span className="catalog-imported-hint"> - usable when your OpenRouter key is configured</span>}
                  </div>
              }
              <table className="catalog-table">
                <thead>
                  <tr>
                    <SortableTh column="purpose" sortColumn={orSortCol} sortDir={orSortDir} onSort={handleOrSort}>Purpose</SortableTh>
                    <SortableTh column="route" sortColumn={orSortCol} sortDir={orSortDir} onSort={handleOrSort}>Route</SortableTh>
                    <SortableTh column="provider" sortColumn={orSortCol} sortDir={orSortDir} onSort={handleOrSort}>Provider</SortableTh>
                    <SortableTh column="model" sortColumn={orSortCol} sortDir={orSortDir} onSort={handleOrSort}>Model</SortableTh>
                    <SortableTh column="context" sortColumn={orSortCol} sortDir={orSortDir} onSort={handleOrSort}>Context</SortableTh>
                    <SortableTh column="input" sortColumn={orSortCol} sortDir={orSortDir} onSort={handleOrSort}>Input $/M</SortableTh>
                    <SortableTh column="output" sortColumn={orSortCol} sortDir={orSortDir} onSort={handleOrSort}>Output $/M</SortableTh>
                    <SortableTh column="caps" sortColumn={orSortCol} sortDir={orSortDir} onSort={handleOrSort}>Caps</SortableTh>
                  </tr>
                </thead>
                <tbody>
                  {sorted.length > 0
                    ? sorted.map(m => (
                          <tr key={m.id}>
                            <td><span className="catalog-category-badge">{getPrimaryModelUseCaseLabel(orUseCaseInput(m))}</span></td>
                            <td><span className="route-badge route-badge--openrouter" title="Routes via OpenRouter">OpenRouter</span></td>
                            <td><span className="catalog-provider-badge">{orProvider(m)}</span></td>
                            <td>
                              <div className="catalog-model-name">{m.name}</div>
                              <div className="catalog-model-id">{m.id}</div>
                            </td>
                            <td className="catalog-ctx">{fmtCtx(m.context_length)}</td>
                            <td className="catalog-cost"><OrCostValue raw={m.pricing_prompt} /></td>
                            <td className="catalog-cost"><OrCostValue raw={m.pricing_completion} /></td>
                            <td>
                              <div className="catalog-caps">
                                {m.has_vision && <span className="catalog-cap" title="Vision">👁</span>}
                                {m.has_video  && <span className="catalog-cap" title="Video">🎥</span>}
                              </div>
                            </td>
                          </tr>
                    ))
                    : !orLoading && (
                        <tr><td colSpan={8} className="catalog-empty">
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
      {sourceTab === 'gguf' && (
        <div className="catalog-gguf-panel">
          <GgufBrowserPanel />
        </div>
      )}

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
