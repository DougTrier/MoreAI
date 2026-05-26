// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// TalkToSelector.tsx — "Talk TO:" brain selector
// ================================================
// Standalone component rendered in the app header below the token meters.
// Manages its own state; calls dugbee_brain_set_default on selection.
//
// "Edit List" opens TalkToEditModal — the full API catalog table where the
// user can toggle any online_api model on/off. Selected models are persisted
// in localStorage 'bee_talk_to_api_model_ids' and merged into the dropdown.

import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import type { ModelRecord, ProviderType } from '../types/models';
import TalkToEditModal from './TalkToEditModal';
import './TalkToSelector.css';

interface TalkToEntry {
  id: string;
  label: string;
  icon: string;
  group: string;
  available: boolean;
  recommended: boolean;
  hint: string;
}

const PROVIDER_ICONS: Partial<Record<ProviderType, string>> = {
  anthropic:    '🎭',
  openai:       '🤖',
  google:       '🔮',
  deepseek:     '🌊',
  groq:         '⚡',
  mistral:      '🌬️',
  xai:          '✦',
  perplexity:   '🔍',
  together:     '🤝',
  openrouter:   '🔀',
  azure_openai: '☁️',
};
const providerIcon = (pt: ProviderType) => PROVIDER_ICONS[pt] ?? '🤖';

function loadApiModelIds(): Set<string> {
  try {
    const raw = localStorage.getItem('bee_talk_to_api_model_ids');
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch { return new Set(); }
}
function saveApiModelIds(ids: Set<string>) {
  try { localStorage.setItem('bee_talk_to_api_model_ids', JSON.stringify([...ids])); } catch {}
}

export default function TalkToSelector() {
  const [list, setList]               = useState<TalkToEntry[]>([]);
  const [open, setOpen]               = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [active, setActive]           = useState<string>('');
  const [loading, setLoading]         = useState(false);
  const [menuPos, setMenuPos]         = useState({ top: 0, left: 0 });

  // IDs of catalog API models the user added via Edit List
  const [selectedApiModelIds, setSelectedApiModelIds] = useState<Set<string>>(loadApiModelIds);
  // Full ModelRecord for selected catalog models (to build TalkToEntry + brain arg)
  const [catalogModels, setCatalogModels] = useState<ModelRecord[]>([]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef  = useRef<HTMLButtonElement>(null);

  // Load catalog models whenever selectedApiModelIds changes
  useEffect(() => {
    if (selectedApiModelIds.size === 0) { setCatalogModels([]); return; }
    invoke<ModelRecord[]>('list_models')
      .then(all => setCatalogModels(all.filter(m => selectedApiModelIds.has(m.id))))
      .catch(console.error);
  }, [selectedApiModelIds]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await invoke<TalkToEntry[]>('dugbee_get_talk_to_list');
      setList(data);
      const saved = (() => { try { return localStorage.getItem('bee_talk_to_active') ?? ''; } catch { return ''; } })();
      const first = data.find(e => e.available);
      setActive(saved && data.some(e => e.id === saved) ? saved : (first?.id ?? ''));
    } catch (e) {
      console.error('[TalkTo] load failed', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const tid = setTimeout(() => {
      const handler = (e: MouseEvent) => {
        const t = e.target as Node;
        if (wrapRef.current?.contains(t)) return;
        if (document.querySelector('.tts-menu')?.contains(t)) return;
        setOpen(false);
      };
      document.addEventListener('mousedown', handler);
      return () => document.removeEventListener('mousedown', handler);
    }, 50);
    return () => clearTimeout(tid);
  }, [open]);

  // Toggle a single catalog API model on/off
  const handleToggleApiModel = useCallback((id: string) => {
    setSelectedApiModelIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveApiModelIds(next);
      return next;
    });
  }, []);

  // Add every model ID in the catalog to the list
  const handleSelectAll = useCallback((ids: string[]) => {
    setSelectedApiModelIds(prev => {
      const next = new Set([...prev, ...ids]);
      saveApiModelIds(next);
      return next;
    });
  }, []);

  // Remove all catalog models from the list
  const handleClearAll = useCallback(() => {
    const empty = new Set<string>();
    saveApiModelIds(empty);
    setSelectedApiModelIds(empty);
  }, []);

  const select = useCallback(async (entry: TalkToEntry) => {
    setActive(entry.id);
    setOpen(false);
    try { localStorage.setItem('bee_talk_to_active', entry.id); } catch {}

    let brainArg: Record<string, unknown>;

    // Check if this is a catalog API model selected via Edit List
    const catalogModel = catalogModels.find(m => m.id === entry.id);
    if (catalogModel) {
      if (catalogModel.provider_type === 'anthropic') {
        brainArg = { Anthropic: { model: catalogModel.model_name } };
      } else {
        // OpenAI-compatible: openai, deepseek, groq, mistral, xai, together, openrouter, etc.
        brainArg = { OpenAI: { model: catalogModel.model_name } };
      }
    } else if (entry.id === 'bitnet') {
      brainArg = { BitNet: { model: 'bitnet' } };
    } else if (entry.id.startsWith('ollama_')) {
      const model = entry.id.slice('ollama_'.length).replace(/_(\d)/, ':$1');
      brainArg = { Ollama: { model } };
    } else if (entry.id === 'anthropic_api') {
      brainArg = { Anthropic: { model: 'claude-sonnet-4-6' } };
    } else if (entry.id === 'openai_api') {
      brainArg = { OpenAI: { model: 'gpt-4o' } };
    } else if (entry.id === 'openrouter_api') {
      brainArg = { OpenAI: { model: 'openrouter' } };
    } else if (entry.group === 'api') {
      brainArg = { DesktopBridge: { app: entry.id } };
    } else {
      brainArg = { BitNet: { model: 'bitnet' } };
    }

    try {
      await invoke('dugbee_brain_set_default', { brain: brainArg });
      await invoke('dugbee_brain_set_auto_escalate', { enabled: true, threshold: 0.65 });
    } catch (e) {
      console.error('[TalkTo] set brain failed', e);
    }
  }, [catalogModels]);

  // Build TalkToEntry objects from catalog ModelRecord selections
  const catalogEntries: TalkToEntry[] = catalogModels.map(m => ({
    id: m.id,
    label: m.display_name,
    icon: providerIcon(m.provider_type),
    group: 'catalog',
    available: m.enabled,
    recommended: false,
    hint: m.model_name,
  }));

  const activeEntry = [...list, ...catalogEntries].find(e => e.id === active);
  const localEntries  = list.filter(e => e.group === 'local');
  const bridgeEntries = list.filter(e => e.group === 'api');
  // Catalog entries go in their own group (or merged into CLOUD)
  const allCloudEntries = [...bridgeEntries, ...catalogEntries];

  return (
    <div className="tts-wrap" ref={wrapRef}>
      <span className="tts-label">Talk TO:</span>
      <button
        ref={btnRef}
        className={`tts-btn${open ? ' tts-btn--open' : ''}`}
        onClick={() => {
          if (!open) {
            const r = btnRef.current?.getBoundingClientRect();
            if (r) {
              const menuWidth = 230;
              const left = Math.max(8, r.right - menuWidth);
              setMenuPos({ top: r.bottom + 4, left });
            }
            if (!list.length) load();
          }
          setOpen(v => !v);
        }}
        title={activeEntry ? `Active: ${activeEntry.label}` : 'Choose who to talk to'}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="tts-icon">{activeEntry?.icon ?? '🤖'}</span>
        <span className="tts-name">{activeEntry?.label ?? (loading ? 'Scanning…' : 'Choose…')}</span>
        <span className="tts-chevron">{open ? '▲' : '▼'}</span>
      </button>

      {open && createPortal(
        <div
          className="tts-menu"
          style={{ position: 'fixed', top: menuPos.top, left: menuPos.left, zIndex: 2147483647 }}
          role="listbox"
        >
          {localEntries.length > 0 && (
            <div className="tts-group-label">— LOCAL —</div>
          )}
          {localEntries.map(e => (
            <button
              key={e.id}
              className={['tts-item', e.id === active ? 'tts-item--active' : '', e.recommended ? 'tts-item--rec' : ''].join(' ')}
              onClick={() => select(e)}
              title={e.hint}
              role="option"
              aria-selected={e.id === active}
            >
              <span className="tts-item-icon">{e.icon}</span>
              <span className="tts-item-label">{e.label}</span>
              {e.recommended && <span className="tts-badge">★ Best fit</span>}
              {e.id === active && <span className="tts-check">✓</span>}
            </button>
          ))}

          {allCloudEntries.length > 0 && (
            <div className="tts-group-label">— CLOUD —</div>
          )}
          {allCloudEntries.map(e => (
            <button
              key={e.id}
              className={['tts-item', e.id === active ? 'tts-item--active' : ''].join(' ')}
              onClick={() => select(e)}
              title={e.hint}
              role="option"
              aria-selected={e.id === active}
            >
              <span className="tts-item-icon">{e.icon}</span>
              <span className="tts-item-label">{e.label}</span>
              {e.id === active && <span className="tts-check">✓</span>}
            </button>
          ))}

          <div className="tts-footer">
            <button className="tts-refresh" onClick={load} disabled={loading}>
              {loading ? 'Scanning…' : '↻ Refresh'}
            </button>
            <button
              className="tts-edit-list-btn"
              onClick={() => { setOpen(false); setEditModalOpen(true); }}
            >
              ✎ Edit List
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* ── Full catalog modal — portaled to body to escape header stacking context ── */}
      {editModalOpen && createPortal(
        <TalkToEditModal
          selectedIds={selectedApiModelIds}
          onToggle={handleToggleApiModel}
          onSelectAll={handleSelectAll}
          onClearAll={handleClearAll}
          onClose={() => setEditModalOpen(false)}
        />,
        document.body
      )}
    </div>
  );
}
