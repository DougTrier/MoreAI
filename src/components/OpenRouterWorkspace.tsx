// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * OpenRouterWorkspace.tsx — OpenRouter Model Catalog Browser
 * ===========================================================
 * Sync the full OpenRouter model catalog and add models to the registry.
 * Key management, searchable table, contextual badges.
 *
 * -- TAURI COMMANDS USED --
 *   sync_openrouter_catalog      — fetch + cache catalog from OpenRouter API
 *   get_openrouter_catalog       — list cached rows with optional search
 *   get_openrouter_catalog_count — count of cached models
 *   add_openrouter_model         — add a model to the local registry
 *   remove_openrouter_model      — remove a model from the registry
 *   get_added_openrouter_models  — model_ids already in registry
 *   save_openrouter_key          — store API key
 *   get_openrouter_key_hint      — retrieve masked key hint
 *   clear_openrouter_key         — delete stored key
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import './OpenRouterWorkspace.css';
import { useTranslation } from '../i18n';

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

// ── Pricing helpers ────────────────────────────────────────────────────────────

function parsePricing(val: string | null): number | null {
  if (!val) return null;
  const n = parseFloat(val);
  return isNaN(n) ? null : n;
}

function pricingBadge(promptPer1M: number | null): { label: string; cls: string } {
  if (promptPer1M === null) return { label: 'Unknown', cls: '' };
  if (promptPer1M === 0)    return { label: 'Free',    cls: 'or-badge--free' };
  if (promptPer1M < 0.5)    return { label: 'Cheap',   cls: 'or-badge--cheap' };
  if (promptPer1M < 5)      return { label: 'Mid',     cls: 'or-badge--mid' };
  return                           { label: 'Premium', cls: 'or-badge--premium' };
}

function ctxLabel(ctx: number | null): string | null {
  if (!ctx || ctx <= 0) return null;
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(0)}M ctx`;
  if (ctx >= 1_000)     return `${Math.round(ctx / 1_000)}K ctx`;
  return `${ctx} ctx`;
}

function dedupeOpenRouterRows(rows: OrModelRow[]): OrModelRow[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    const id = row.id.trim().toLowerCase();
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function OpenRouterWorkspace() {
  const { t } = useTranslation();
  const [models, setModels]           = useState<OrModelRow[]>([]);
  const [added, setAdded]             = useState<Set<string>>(new Set());
  const [search, setSearch]           = useState('');
  const [catalogCount, setCatalogCount] = useState<number>(0);
  const [syncing, setSyncing]         = useState(false);
  const [syncMsg, setSyncMsg]         = useState<string | null>(null);
  const [loadError, setLoadError]     = useState<string | null>(null);

  // Key management
  const [keyInput, setKeyInput]       = useState('');
  const [keyHint, setKeyHint]         = useState<string | null>(null);
  const [keySaving, setKeySaving]     = useState(false);
  const [keyMsg, setKeyMsg]           = useState<string | null>(null);
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Smoke test
  const [testing, setTesting]         = useState(false);
  const [testMsg, setTestMsg]         = useState<string | null>(null);

  // Per-row feedback
  const [rowMsg, setRowMsg]           = useState<Record<string, string>>({});

  // Sortable columns
  type SortCol = 'pricing' | 'context';
  type SortDir = 'asc' | 'desc';
  const [sortCol, setSortCol] = useState<SortCol | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  function handleSort(col: SortCol) {
    if (sortCol === col) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  }

  function sortedModels(rows: OrModelRow[]): OrModelRow[] {
    if (!sortCol) return rows;
    return [...rows].sort((a, b) => {
      let av: number | null, bv: number | null;
      if (sortCol === 'pricing') {
        const ap = parsePricing(a.pricing_prompt); av = ap !== null ? ap * 1_000_000 : null;
        const bp = parsePricing(b.pricing_prompt); bv = bp !== null ? bp * 1_000_000 : null;
      } else {
        av = a.context_length; bv = b.context_length;
      }
      // nulls always last regardless of direction
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      return sortDir === 'asc' ? av - bv : bv - av;
    });
  }

  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Data loading ─────────────────────────────────────────────────────────────

  const loadCatalog = useCallback(async (q: string) => {
    setLoadError(null);
    try {
      const rows = await invoke<OrModelRow[]>('get_openrouter_catalog', { search: q || null });
      setModels(dedupeOpenRouterRows(rows));
    } catch (e) {
      setLoadError(String(e));
    }
  }, []);

  const loadCount = useCallback(async () => {
    try {
      const n = await invoke<number>('get_openrouter_catalog_count');
      setCatalogCount(n);
    } catch { /* ignore */ }
  }, []);

  const loadAdded = useCallback(async () => {
    try {
      const ids = await invoke<string[]>('get_added_openrouter_models');
      setAdded(new Set(ids));
    } catch { /* ignore */ }
  }, []);

  const loadKeyHint = useCallback(async () => {
    try {
      const hint = await invoke<string | null>('get_openrouter_key_hint');
      setKeyHint(hint);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    loadCount();
    loadAdded();
    loadKeyHint();
    loadCatalog('');
  }, [loadCount, loadAdded, loadKeyHint, loadCatalog]);

  useEffect(() => {
    const refreshOpenRouterKeyState = () => {
      loadKeyHint();
      loadAdded();
    };
    const unlistenModels = listen('models:updated', refreshOpenRouterKeyState);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refreshOpenRouterKeyState();
    };
    window.addEventListener('focus', refreshOpenRouterKeyState);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      unlistenModels.then(unlisten => unlisten());
      window.removeEventListener('focus', refreshOpenRouterKeyState);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [loadAdded, loadKeyHint]);

  // Debounced search
  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => loadCatalog(search), 280);
    return () => { if (searchTimer.current) clearTimeout(searchTimer.current); };
  }, [search, loadCatalog]);

  // ── Actions ───────────────────────────────────────────────────────────────────

  const handleSync = async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const count = await invoke<number>('sync_openrouter_catalog');
      setSyncMsg(`Synced ${count} models`);
      await Promise.all([loadCount(), loadCatalog(search)]);
    } catch (e) {
      setSyncMsg(`Error: ${e}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveKey = async () => {
    if (!keyInput.trim()) return;
    setKeySaving(true);
    setKeyMsg(null);
    try {
      await invoke('save_openrouter_key', { key: keyInput.trim() });
      setKeyInput('');
      setShowKeyInput(false);
      await loadKeyHint();
      setKeyMsg('Key saved');
    } catch (e) {
      setKeyMsg(`Error: ${e}`);
    } finally {
      setKeySaving(false);
    }
  };

  const handleClearKey = async () => {
    setKeyMsg(null);
    setConfirmRemove(false);
    try {
      await invoke('clear_openrouter_key');
      setKeyHint(null);
      setKeyMsg('Key removed');
    } catch (e) {
      setKeyMsg(`Error: ${e}`);
    }
  };

  const handleSmokeTest = async () => {
    if (!keyHint) {
      setTestMsg('No API key configured — add a key first.');
      return;
    }
    setTesting(true);
    setTestMsg(null);
    try {
      const result = await invoke<{ tested: number; ok: number; failed: number }>(
        'smoke_test_openrouter', { limit: 10 }
      );
      setTestMsg(`Tested ${result.tested} models — ${result.ok} OK, ${result.failed} failed`);
    } catch (e) {
      setTestMsg(`Error: ${e}`);
    } finally {
      setTesting(false);
    }
  };

  const handleAdd = async (row: OrModelRow) => {
    const label = `${row.name} (OpenRouter)`;
    try {
      await invoke('add_openrouter_model', { modelId: row.id, displayName: label });
      const next = new Set(added);
      next.add(row.id);
      setAdded(next);
      setRowMsg(m => ({ ...m, [row.id]: 'Added to Chat' }));
      setTimeout(() => setRowMsg(m => { const n = { ...m }; delete n[row.id]; return n; }), 2000);
    } catch (e) {
      setRowMsg(m => ({ ...m, [row.id]: `Error: ${e}` }));
    }
  };

  const handleRemove = async (row: OrModelRow) => {
    try {
      await invoke('remove_openrouter_model', { modelId: row.id });
      const next = new Set(added);
      next.delete(row.id);
      setAdded(next);
      setRowMsg(m => ({ ...m, [row.id]: 'Removed' }));
      setTimeout(() => setRowMsg(m => { const n = { ...m }; delete n[row.id]; return n; }), 2000);
    } catch (e) {
      setRowMsg(m => ({ ...m, [row.id]: `Error: ${e}` }));
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────────

  const isEmpty = catalogCount === 0;
  const visibleModels = dedupeOpenRouterRows(sortedModels(models));

  return (
    <div className="or-workspace">

      {/* ── Header bar ── */}
      <div className="or-topbar">
        <div className="or-topbar-left">
          <span className="or-title">{t('or.title', 'OpenRouter Catalog')}</span>
          {catalogCount > 0 && (
            <span className="or-count-badge">{catalogCount} {t('or.modelsCached', 'models cached')}</span>
          )}
        </div>
        <div className="or-topbar-right">
          <button
            className="or-btn or-btn--test"
            onClick={handleSmokeTest}
            disabled={testing || syncing}
            title="Send a test request to 10 models to verify your API key works"
          >
            {testing ? t('or.testing', 'Testing…') : t('or.testKey', 'Test Key')}
          </button>
          {testMsg && <span className="or-sync-msg">{testMsg}</span>}
          <button
            className="or-btn or-btn--sync"
            onClick={handleSync}
            disabled={syncing}
          >
            {syncing ? t('or.syncing', 'Syncing…') : isEmpty ? t('or.syncCatalog', 'Sync Catalog') : t('or.resync', 'Re-sync')}
          </button>
          {syncMsg && <span className="or-sync-msg">{syncMsg}</span>}
        </div>
      </div>

      {/* ── Key management ── */}
      <div className="or-key-section">
        <div className="or-key-row">
          <span className="or-key-label">{t('or.apiKey', 'API Key')}</span>
          {keyHint ? (
            <>
              <span className="or-key-hint">{keyHint}</span>
              {confirmRemove ? (
                <>
                  <span className="or-key-confirm-label">{t('or.confirmRemove', 'Remove this key?')}</span>
                  <button className="or-btn or-btn--danger-solid" onClick={handleClearKey}>
                    {t('or.yesRemove', 'Yes, remove')}
                  </button>
                  <button className="or-btn or-btn--ghost" onClick={() => setConfirmRemove(false)}>
                    {t('or.cancel', 'Cancel')}
                  </button>
                </>
              ) : (
                <>
                  <button className="or-btn or-btn--ghost" onClick={() => { setShowKeyInput(v => !v); setConfirmRemove(false); }}>
                    {showKeyInput ? t('or.cancel', 'Cancel') : t('or.replace', 'Replace')}
                  </button>
                  <button className="or-btn or-btn--danger" onClick={() => { setConfirmRemove(true); setShowKeyInput(false); }}>
                    {t('or.removeKey', 'Remove Key')}
                  </button>
                </>
              )}
            </>
          ) : (
            <button className="or-btn or-btn--ghost" onClick={() => setShowKeyInput(v => !v)}>
              {showKeyInput ? t('or.cancel', 'Cancel') : t('or.addKey', 'Add Key')}
            </button>
          )}
          {keyMsg && <span className="or-key-msg">{keyMsg}</span>}
        </div>
        {showKeyInput && (
          <div className="or-key-input-row">
            <input
              className="or-key-input"
              type="password"
              value={keyInput}
              onChange={e => setKeyInput(e.target.value)}
              placeholder="sk-or-v1-…"
              onKeyDown={e => e.key === 'Enter' && handleSaveKey()}
              autoFocus
            />
            <button
              className="or-btn or-btn--primary"
              onClick={handleSaveKey}
              disabled={keySaving || !keyInput.trim()}
            >
              {keySaving ? t('or.saving', 'Saving…') : t('or.save', 'Save')}
            </button>
          </div>
        )}
        <p className="or-key-note">
          {t('or.keyNote', 'Required to use OpenRouter models in Chat. Get a free key at')}{' '}
          <span className="or-link-text">openrouter.ai/keys</span>
          {' '}{t('or.keyNoteTrail', '— catalog browsing and adding models works without a key.')}
          {' '}{t('or.sharedKeyNote', 'This is the same key used by Add Model > OpenRouter. Saving it in either place replaces the same stored key and does not duplicate billing.')}
        </p>
      </div>

      {/* ── Search ── */}
      <div className="or-search-row">
        <input
          className="or-search"
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder={t('or.searchPlaceholder', 'Search models by name, ID, or provider…')}
        />
        {search && (
          <button className="or-search-clear" onClick={() => setSearch('')}>✕</button>
        )}
      </div>

      {/* ── Empty state ── */}
      {isEmpty && !loadError && (
        <div className="or-empty">
          <p>{t('or.noCatalogYet', 'No catalog data yet.')}</p>
          <p>{t('or.syncHint', 'Click')} <strong>{t('or.syncCatalog', 'Sync Catalog')}</strong> {t('or.syncHintTrail', 'to fetch all 200+ models from OpenRouter.')}</p>
          <p className="or-empty-note">{t('or.noKeyRequired', 'No API key required to browse the catalog.')}</p>
        </div>
      )}

      {loadError && (
        <div className="or-error">{t('or.failedToLoad', 'Failed to load catalog:')} {loadError}</div>
      )}

      {/* ── Model table ── */}
      {!isEmpty && (
        <div className="or-table-wrap">
          <table className="or-table">
            <thead>
              <tr>
                <th className="or-th or-th--name">{t('or.colModel', 'Model')}</th>
                <th
                  className={`or-th or-th--ctx or-th--sortable${sortCol === 'context' ? ' or-th--sorted' : ''}`}
                  onClick={() => handleSort('context')}
                  title="Sort by context length"
                >
                  {t('or.colContext', 'Context')}
                  <span className="or-sort-icon">
                    {sortCol === 'context' ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ' ↕'}
                  </span>
                </th>
                <th className="or-th or-th--caps">{t('or.colCapabilities', 'Capabilities')}</th>
                <th
                  className={`or-th or-th--price or-th--sortable${sortCol === 'pricing' ? ' or-th--sorted' : ''}`}
                  onClick={() => handleSort('pricing')}
                  title="Sort by prompt price per 1M tokens"
                >
                  {t('or.colPricing', 'Pricing')}
                  <span className="or-sort-icon">
                    {sortCol === 'pricing' ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ' ↕'}
                  </span>
                </th>
                <th className="or-th or-th--action"></th>
              </tr>
            </thead>
            <tbody>
              {visibleModels.map((row, index) => {
                const promptCost = parsePricing(row.pricing_prompt);
                const promptPer1M = promptCost !== null ? promptCost * 1_000_000 : null;
                const price = pricingBadge(promptPer1M);
                const ctx = ctxLabel(row.context_length);
                const isAdded = added.has(row.id);
                const msg = rowMsg[row.id];

                return (
                  <tr key={`${row.id || row.name}-${index}`} className={`or-row${isAdded ? ' or-row--added' : ''}`}>
                    <td className="or-td or-td--name">
                      <div className="or-model-name">{row.name}</div>
                      <div className="or-model-id">{row.id}</div>
                    </td>
                    <td className="or-td or-td--ctx">
                      {ctx && <span className="or-badge or-badge--ctx">{ctx}</span>}
                    </td>
                    <td className="or-td or-td--caps">
                      {row.has_vision && <span className="or-badge or-badge--vision">{t('or.vision', 'Vision')}</span>}
                      {row.has_video  && <span className="or-badge or-badge--video">{t('or.video', 'Video')}</span>}
                    </td>
                    <td className="or-td or-td--price">
                      {price.label !== 'Unknown' && (
                        <span className={`or-badge ${price.cls}`}>{price.label}</span>
                      )}
                      {promptPer1M !== null && promptPer1M > 0 && (
                        <span className="or-price-detail">
                          ${promptPer1M.toFixed(2)}/1M
                        </span>
                      )}
                    </td>
                    <td className="or-td or-td--action">
                      {msg ? (
                        <span className="or-row-msg">{msg}</span>
                      ) : isAdded ? (
                        <button
                          className="or-btn or-btn--remove"
                          onClick={() => handleRemove(row)}
                          title={t('or.removeFromChat', 'Remove from Chat models')}
                        >
                          {t('or.remove', 'Remove')}
                        </button>
                      ) : (
                        <button
                          className="or-btn or-btn--add"
                          onClick={() => handleAdd(row)}
                          title={t('or.addToChat', 'Add to Chat models')}
                        >
                          {t('or.addToChatBtn', '+ Add to Chat')}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {visibleModels.length === 0 && !isEmpty && (
                <tr>
                  <td colSpan={5} className="or-no-results">{t('or.noModelsMatch', 'No models match')} "{search}"</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
