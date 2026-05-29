// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// TalkToSelector.tsx — "Talk TO:" DugBee brain selector  BYOB — Bring Your Own Brain
// ======================================================================================
// 3-section dropdown:
//   LOCAL       — BitNet + Ollama (always pinned, offline capable, free)
//   CLI AGENTS  — desktop bridge apps detected on this PC (subscription)
//   API MODELS  — one flagship per provider where a key is present (metered)
//
// Visual enhancements:
//   • cost badge: free / metered / sub
//   • offline badge: ⚡ for local brains
//   • recommended star badge for best-fit Ollama
//   • session state: shows active brain in button + "● active" indicator
//
// Brain routing uses serde internally-tagged format: { type: 'anthropic', model: '...' }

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
  group: string;       // "local" | "cli" | "api" | "catalog"
  available: boolean;
  recommended: boolean;
  hint: string;
  cost_class: string;  // "free" | "metered" | "subscription"
  offline: boolean;
}

interface BrainSession {
  brain: Record<string, unknown>;
  started_ms: number;
  turn_count: number;
  last_input: string;
  hard: boolean;
  label: string;
}

interface BrainState {
  session: BrainSession | null;
  session_active: boolean;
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

// ── Brain argument builders — serde(tag="type", rename_all="snake_case") ──
function brainForEntry(id: string, catalogModels: ModelRecord[]): Record<string, unknown> {
  const catalogModel = catalogModels.find(m => m.id === id);
  if (catalogModel) {
    const pt = catalogModel.provider_type;
    if (pt === 'anthropic')  return { type: 'anthropic',   model: catalogModel.model_name };
    if (pt === 'google')     return { type: 'google',      model: catalogModel.model_name };
    if (pt === 'deepseek')   return { type: 'deep_seek',   model: catalogModel.model_name };
    if (pt === 'groq')       return { type: 'groq',        model: catalogModel.model_name };
    if (pt === 'mistral')    return { type: 'mistral',     model: catalogModel.model_name };
    if (pt === 'xai')        return { type: 'xai',         model: catalogModel.model_name };
    if (pt === 'openrouter') return { type: 'open_router', model: catalogModel.model_name };
    return { type: 'open_a_i', model: catalogModel.model_name };
  }
  switch (id) {
    case 'dugbee_local':   return { type: 'none' };  // DugBee skills only, no AI brain
    case 'anthropic_api':  return { type: 'anthropic',   model: 'claude-sonnet-4-6' };
    case 'openai_api':     return { type: 'open_a_i',    model: 'gpt-4o' };
    case 'google_api':     return { type: 'google',      model: 'gemini-2.5-pro' };
    case 'deepseek_api':   return { type: 'deep_seek',   model: 'deepseek-chat' };
    case 'groq_api':       return { type: 'groq',        model: 'llama-3.3-70b-versatile' };
    case 'mistral_api':    return { type: 'mistral',     model: 'mistral-large-latest' };
    case 'xai_api':        return { type: 'xai',         model: 'grok-3' };
    case 'openrouter_api': return { type: 'open_router', model: 'auto' };
    case 'bitnet':         return { type: 'bit_net',     model: 'bitnet' };
  }
  if (id.startsWith('ollama_')) {
    const model = id.slice('ollama_'.length).replace(/_(\d)/, ':$1');
    return { type: 'ollama', model };
  }
  return { type: 'desktop_bridge', app: id };
}

// ── localStorage helpers — DugBee's catalog selection, separate from Chat ──
function loadApiModelIds(): Set<string> {
  try {
    const raw = localStorage.getItem('bee_talk_to_api_model_ids');
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch { return new Set(); }
}
function saveApiModelIds(ids: Set<string>) {
  try { localStorage.setItem('bee_talk_to_api_model_ids', JSON.stringify([...ids])); } catch {}
}

// ── Cost badge component ──
function CostBadge({ costClass, inline }: { costClass: string; inline?: boolean }) {
  const cls = `tts-cost-badge tts-cost-badge--${costClass}${inline ? ' tts-cost-badge--inline' : ''}`;
  if (costClass === 'free')         return <span className={cls}>FREE</span>;
  if (costClass === 'metered')      return <span className={cls}>METERED</span>;
  if (costClass === 'subscription') return <span className={cls}>SUB</span>;
  return null;
}

export default function TalkToSelector() {
  const [list, setList]               = useState<TalkToEntry[]>([]);
  const [open, setOpen]               = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [active, setActive]           = useState<string>('');
  const [loading, setLoading]         = useState(false);
  const [menuPos, setMenuPos]         = useState({ top: 0, left: 0 });
  const [sessionState, setSessionState] = useState<BrainState | null>(null);
  // ID of the local brain currently being started (shows amber "Starting…" badge)
  const [startingId, setStartingId] = useState<string | null>(null);

  const [selectedApiModelIds, setSelectedApiModelIds] = useState<Set<string>>(loadApiModelIds);
  const [catalogModels, setCatalogModels] = useState<ModelRecord[]>([]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef  = useRef<HTMLButtonElement>(null);

  // Poll session state every 5 s so the button reflects active brain
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const s = await invoke<BrainState>('dugbee_brain_get_state');
        if (alive) setSessionState(s);
      } catch { /* not critical */ }
    };
    poll();
    const id = setInterval(poll, 5000);
    return () => { alive = false; clearInterval(id); };
  }, []);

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
      const first = data.find(e => e.group === 'local');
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

  const handleToggleApiModel = useCallback((id: string) => {
    setSelectedApiModelIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveApiModelIds(next);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback((ids: string[]) => {
    setSelectedApiModelIds(prev => {
      const next = new Set([...prev, ...ids]);
      saveApiModelIds(next);
      return next;
    });
  }, []);

  const handleClearAll = useCallback(() => {
    const empty = new Set<string>();
    saveApiModelIds(empty);
    setSelectedApiModelIds(empty);
  }, []);

  const select = useCallback(async (entry: TalkToEntry) => {
    setActive(entry.id);
    setOpen(false);
    try { localStorage.setItem('bee_talk_to_active', entry.id); } catch {}
    // Store friendly label so BeeStrip can show it instead of the raw UUID
    try { localStorage.setItem('bee_talk_to_label', entry.label); } catch {}
    // Notify BeeStrip in the same window — window.storage only fires cross-tab
    window.dispatchEvent(new CustomEvent('bee:brain-changed', { detail: { id: entry.id, label: entry.label } }));
    // Add this model to Chat's selected models so voice input lands there
    if (entry.id !== 'dugbee_local') {
      window.dispatchEvent(new CustomEvent('bee:add-to-chat', {
        detail: { talkToId: entry.id, group: entry.group, label: entry.label },
      }));
    }

    // Auto-start local brain if its server isn't running yet
    if (entry.group === 'local' && entry.offline) {
      setStartingId(entry.id);
      try {
        await invoke('dugbee_start_local_brain', { brainId: entry.id });
        // Poll until it responds (max 45 s — allow time for auto-heal file move)
        const deadline = Date.now() + 45_000;
        let up = false;
        while (Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 1500));
          try {
            const refreshed = await invoke<TalkToEntry[]>('dugbee_get_talk_to_list');
            const found = refreshed.find(e => e.id === entry.id);
            if (found && !found.offline) {
              setList(refreshed);
              up = true;
              break;
            }
          } catch { /* keep polling */ }
        }
        if (!up) {
          // Still offline — update badge to show failure reason
          setList(prev => prev.map(e =>
            e.id === entry.id ? { ...e, hint: 'Did not come online within 45 s — check the BitNet panel for details' } : e
          ));
        }
      } catch (e) {
        // Surface the Rust error (engine not found, model not found, etc.) to the user
        const msg = typeof e === 'string' ? e : (e as { message?: string })?.message ?? String(e);
        setList(prev => prev.map(item =>
          item.id === entry.id ? { ...item, hint: `Start failed: ${msg}` } : item
        ));
        console.error('[TalkTo] start_local_brain failed', e);
      } finally {
        setStartingId(null);
      }
    }

    const brainArg = brainForEntry(entry.id, catalogModels);
    try {
      // Always release any active session first so select_brain_for_input
      // picks up the new default brain immediately (not the stale session brain).
      await invoke('dugbee_brain_release_session').catch(() => {});
      await invoke('dugbee_brain_set_default', { brain: brainArg });
      await invoke('dugbee_brain_set_auto_escalate', { enabled: true, threshold: 0.65 });
      // Refresh session state immediately after switch
      const s = await invoke<BrainState>('dugbee_brain_get_state');
      setSessionState(s);
    } catch (e) {
      console.error('[TalkTo] set brain failed', e, brainArg);
    }
  }, [catalogModels]);

  // Build catalog entries from Edit List selection
  const catalogEntries: TalkToEntry[] = catalogModels.map(m => ({
    id: m.id,
    label: m.display_name,
    icon: providerIcon(m.provider_type),
    group: 'catalog',
    available: m.enabled,
    recommended: false,
    hint: m.model_name,
    cost_class: 'metered',
    offline: false,
  }));

  const dugbeeEntry   = list.find(e => e.group === 'dugbee');  // always option 1
  const localEntries  = list.filter(e => e.group === 'local');
  const cliEntries    = list.filter(e => e.group === 'cli');
  const apiEntries    = list.filter(e => e.group === 'api');
  const allApiEntries = [...apiEntries, ...catalogEntries];

  const allEntries  = [...list, ...catalogEntries];
  const activeEntry = allEntries.find(e => e.id === active);

  const sessionActive = sessionState?.session_active ?? false;
  const sessionLabel  = sessionState?.session?.label ?? '';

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
              const menuWidth = 260;
              const left = Math.max(8, r.right - menuWidth);
              setMenuPos({ top: r.bottom + 4, left });
            }
            if (!list.length) load();
          }
          setOpen(v => !v);
        }}
        title={activeEntry ? `TALK TO: ${activeEntry.label} — choose which AI brain DugBee uses for voice conversations` : 'TALK TO — choose which AI brain DugBee uses for voice conversations'}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="tts-icon">{activeEntry?.icon ?? '🤖'}</span>
        <span className="tts-name">{activeEntry?.label ?? (loading ? 'Scanning…' : 'Choose…')}</span>
        {sessionActive && (
          <span className="tts-session-dot" title={`Session active with ${sessionLabel}`}>●</span>
        )}
        <span className="tts-chevron">{open ? '▲' : '▼'}</span>
      </button>

      {open && createPortal(
        <div
          className="tts-menu"
          style={{ position: 'fixed', top: menuPos.top, left: menuPos.left, zIndex: 2147483647 }}
          role="listbox"
        >
          {/* ── SESSION BANNER — only when a session is active ── */}
          {sessionActive && (
            <div className="tts-session-banner">
              <span className="tts-session-dot">●</span>
              {sessionLabel} active · {sessionState?.session?.turn_count ?? 0} turn{(sessionState?.session?.turn_count ?? 0) !== 1 ? 's' : ''}
            </div>
          )}

          {/* ── OPTION 1: DugBee Local TTS — always first, always available ── */}
          {dugbeeEntry && (
            <button
              className={['tts-item tts-item--dugbee', dugbeeEntry.id === active ? 'tts-item--active' : ''].join(' ')}
              onClick={() => select(dugbeeEntry)}
              title={dugbeeEntry.hint}
              role="option"
              aria-selected={dugbeeEntry.id === active}
            >
              <span className="tts-item-icon">{dugbeeEntry.icon}</span>
              <span className="tts-item-label">{dugbeeEntry.label}</span>
              <span className="tts-item-badges">
                <CostBadge costClass="free" inline />
                <span className="tts-offline-badge">⚡ offline</span>
              </span>
              {dugbeeEntry.id === active && <span className="tts-check">✓</span>}
            </button>
          )}
          <div className="tts-section-divider" />

          {/* ── LOCAL: BitNet + Ollama — always pinned ── */}
          <div className="tts-group-label">— LOCAL —</div>
          {localEntries.length === 0 && (
            <div className="tts-empty-hint">No local models found</div>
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
              <span className="tts-item-badges">
                <CostBadge costClass={e.cost_class} inline />
                {startingId === e.id
                  ? <span className="tts-starting-badge">⏳ starting…</span>
                  : e.offline
                    ? <span className="tts-offline-badge">✕ offline</span>
                    : <span className="tts-live-badge">● live</span>
                }
                {e.recommended && <span className="tts-badge">★ Best fit</span>}
              </span>
              {e.id === active && <span className="tts-check">✓</span>}
            </button>
          ))}

          {/* ── CLI AGENTS: auto-detected desktop bridge apps ── */}
          {cliEntries.length > 0 && (
            <>
              <div className="tts-group-label">— CLI AGENTS —</div>
              {cliEntries.map(e => (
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
                  <span className="tts-item-badges">
                    <CostBadge costClass={e.cost_class} inline />
                  </span>
                  {e.id === active && <span className="tts-check">✓</span>}
                </button>
              ))}
            </>
          )}

          {/* ── API MODELS: keyed providers ── */}
          <div className="tts-group-label">— API MODELS —</div>
          {allApiEntries.length === 0 && (
            <div className="tts-empty-hint">No API keys configured</div>
          )}
          {allApiEntries.map(e => (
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
              <span className="tts-item-badges">
                <CostBadge costClass={e.cost_class} inline />
              </span>
              {e.id === active && <span className="tts-check">✓</span>}
            </button>
          ))}

          {/* ── Footer ── */}
          <div className="tts-footer">
            <button className="tts-refresh" onClick={load} disabled={loading}>
              {loading ? 'Scanning…' : '↻ Refresh'}
            </button>
            <button
              className="tts-edit-list-btn"
              onClick={() => { setOpen(false); setEditModalOpen(true); }}
            >
              ✎ Edit DugBee API List
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* ── Full catalog modal ── */}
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
