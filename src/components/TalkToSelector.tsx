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
//   • local voice badge: built-in DugBee TTS path
//   • offline badge: local model server is not reachable
//   • recommended star badge for best-fit Ollama
//   • session state: shows active brain in button + "● active" indicator
//
// Brain routing uses serde internally-tagged format: { type: 'anthropic', model: '...' }

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { canUseTauriInvoke, listen } from '../lib/tauriEvents';
import type { ModelRecord, ProviderType } from '../types/models';
import { isModelSelectable } from '../lib/modelUtils';
import { decodeOllamaTalkToId, isOllamaTalkToId } from '../lib/talkToModelIdentity';
import ModelRouteBadge from './ModelRouteBadge';
import TalkToEditModal from './TalkToEditModal';
import {
  COE_ACTIVE_STORAGE_KEY,
  COE_STARTUP_RECEPTION_BRAIN_ID,
  COE_STARTUP_RECEPTION_BRAIN_LABEL,
  readCoeStartupActiveState,
  readCoeStartupBrainId,
  readCoeStartupBrainMode as readDefaultCoeBrainMode,
} from '../lib/coeStartupWelcomeContract';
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
  model?: ModelRecord;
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

type CoeBrainMode = 'inherit' | 'dedicated';
type DugBeeTtsStatus = 'warming' | 'ready' | 'fallback';

interface CoeBrainStateDetail {
  active: boolean;
  mode: CoeBrainMode;
  brainId: string;
  brainLabel: string;
  voiceLabel: string;
  unavailable: boolean;
  notice: string;
}

interface CoeBrainConfigChangeDetail {
  mode?: CoeBrainMode;
  brainId?: string;
}

interface TalkToMenuPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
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
const COE_BRAIN_MODE_KEY = 'coe_brain_mode';
const COE_BRAIN_ID_KEY = 'coe_brain_id';
const COE_PREVIOUS_TALK_TO_ID_KEY = 'coe_previous_talk_to_active';
const COE_PREVIOUS_TALK_TO_LABEL_KEY = 'coe_previous_talk_to_label';
const COE_OVERRIDE_ACTIVE_KEY = 'coe_override_active';
const COE_BRAIN_EFFECTIVE_LABEL_KEY = 'coe_brain_effective_label';
const COE_BRAIN_NOTICE_KEY = 'coe_brain_notice';
const COE_TALK_TO_LIST_KEY = 'coe_talk_to_entries';
const COE_BRAIN_CONFIG_EVENT = 'coe:brain-config-changed';
const DEFAULT_DUGBEE_TTS_ENGINE_LABEL = 'DugBee Local TTS';
const DUGBEE_LOCAL_TALK_TO_ID = 'dugbee_local';
const DEFAULT_TALK_TO_ICON = 'AI';
const DUGBEE_TALK_TO_ICON = 'DB';
const TALK_TO_MENU_MIN_WIDTH = 260;
const TALK_TO_MENU_MAX_WIDTH = 420;
const TALK_TO_MENU_MAX_HEIGHT = 400;
const TALK_TO_MENU_MIN_HEIGHT = 180;
const TALK_TO_MENU_MARGIN = 8;

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function calculateTalkToMenuPosition(anchorRect: DOMRect): TalkToMenuPosition {
  const visualViewport = window.visualViewport;
  const viewportLeft = visualViewport?.offsetLeft ?? 0;
  const viewportTop = visualViewport?.offsetTop ?? 0;
  const viewportWidth = visualViewport?.width ?? Math.max(document.documentElement.clientWidth, window.innerWidth || 0);
  const viewportHeight = visualViewport?.height ?? Math.max(document.documentElement.clientHeight, window.innerHeight || 0);
  const viewportRight = viewportLeft + viewportWidth;
  const viewportBottom = viewportTop + viewportHeight;
  const maxWidth = Math.max(TALK_TO_MENU_MIN_WIDTH, viewportWidth - (TALK_TO_MENU_MARGIN * 2));
  const width = clampNumber(
    Math.max(anchorRect.width, TALK_TO_MENU_MIN_WIDTH),
    Math.min(TALK_TO_MENU_MIN_WIDTH, maxWidth),
    Math.min(TALK_TO_MENU_MAX_WIDTH, maxWidth),
  );
  const maxLeft = Math.max(viewportLeft + TALK_TO_MENU_MARGIN, viewportRight - width - TALK_TO_MENU_MARGIN);
  const left = clampNumber(anchorRect.left, viewportLeft + TALK_TO_MENU_MARGIN, maxLeft);
  const belowTop = anchorRect.bottom + 4;
  const availableBelow = viewportBottom - belowTop - TALK_TO_MENU_MARGIN;
  const availableAbove = anchorRect.top - viewportTop - TALK_TO_MENU_MARGIN - 4;

  if (availableBelow >= TALK_TO_MENU_MIN_HEIGHT || availableBelow >= availableAbove) {
    const maxHeight = clampNumber(availableBelow, TALK_TO_MENU_MIN_HEIGHT, TALK_TO_MENU_MAX_HEIGHT);
    const top = clampNumber(belowTop, viewportTop + TALK_TO_MENU_MARGIN, viewportBottom - maxHeight - TALK_TO_MENU_MARGIN);
    return { top, left, width, maxHeight };
  }

  const maxHeight = clampNumber(availableAbove, TALK_TO_MENU_MIN_HEIGHT, TALK_TO_MENU_MAX_HEIGHT);
  const top = clampNumber(anchorRect.top - maxHeight - 4, viewportTop + TALK_TO_MENU_MARGIN, viewportBottom - maxHeight - TALK_TO_MENU_MARGIN);
  return { top, left, width, maxHeight };
}

function readDugBeeTtsStatus(): { status: DugBeeTtsStatus; engineLabel: string } {
  const globalStatus = (window as Window & {
    __moreAiDugBeeTtsStatus?: { status?: DugBeeTtsStatus; engineLabel?: string; updatedAt?: number };
  }).__moreAiDugBeeTtsStatus;
  return {
    status: globalStatus?.status ?? 'warming',
    engineLabel: globalStatus?.engineLabel || DEFAULT_DUGBEE_TTS_ENGINE_LABEL,
  };
}

function isDugBeeLocalEntry(entry: Pick<TalkToEntry, 'id' | 'group'> | undefined): boolean {
  return entry?.id === DUGBEE_LOCAL_TALK_TO_ID || entry?.group === 'dugbee';
}

function getTalkToDisplayIcon(entry: TalkToEntry | undefined): string {
  if (isDugBeeLocalEntry(entry)) return DUGBEE_TALK_TO_ICON;
  const icon = entry?.icon?.trim();
  if (!icon || /[\uFFFD\u00C2\u00E2\u00F0]/.test(icon)) return DEFAULT_TALK_TO_ICON;
  return icon;
}

function getTalkToIconClass(baseClass: string, entry: TalkToEntry | undefined): string {
  return isDugBeeLocalEntry(entry) ? `${baseClass} ${baseClass}--dugbee` : baseClass;
}

function readStorage(key: string, fallback = ''): string {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

function writeStorage(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

function removeStorage(key: string) {
  try { localStorage.removeItem(key); } catch { /* storage unavailable */ }
}

function readCoeBrainMode(): CoeBrainMode {
  return readDefaultCoeBrainMode(readStorage, writeStorage);
}

function isEntryUsable(entry: TalkToEntry | undefined): entry is TalkToEntry {
  return !!entry && entry.available !== false;
}

function brainForEntry(id: string, catalogModels: ModelRecord[]): Record<string, unknown> {
  // DB catalog model entries (added by dugbee_get_talk_to_list) — resolved async in select()
  if (id.startsWith('catalog_model_')) return { type: '__catalog_resolve__', id };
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
  if (isOllamaTalkToId(id)) {
    const model = decodeOllamaTalkToId(id) ?? id;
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
  const [menuPos, setMenuPos]         = useState<TalkToMenuPosition>({ top: 0, left: 0, width: TALK_TO_MENU_MIN_WIDTH, maxHeight: TALK_TO_MENU_MAX_HEIGHT });
  const [sessionState, setSessionState] = useState<BrainState | null>(null);
  // ID of the local brain currently being started (shows amber "Starting…" badge)
  const [startingId, setStartingId] = useState<string | null>(null);
  const [releasingId, setReleasingId] = useState<string | null>(null);

  const [selectedApiModelIds, setSelectedApiModelIds] = useState<Set<string>>(loadApiModelIds);
  const [catalogModels, setCatalogModels] = useState<ModelRecord[]>([]);
  const [coeActive, setCoeActive] = useState<boolean>(() => readCoeStartupActiveState(readStorage, writeStorage));
  const [coeBrainMode, setCoeBrainMode] = useState<CoeBrainMode>(readCoeBrainMode);
  const [coeBrainId, setCoeBrainId] = useState<string>(() => readCoeStartupBrainId(readStorage, writeStorage));
  const [coeBrainNotice, setCoeBrainNotice] = useState<string>(() => readStorage(COE_BRAIN_NOTICE_KEY));
  const [dugBeeTtsStatus, setDugBeeTtsStatus] = useState<DugBeeTtsStatus>(() => readDugBeeTtsStatus().status);
  const [dugBeeTtsEngineLabel, setDugBeeTtsEngineLabel] = useState(() => readDugBeeTtsStatus().engineLabel);

  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef  = useRef<HTMLButtonElement>(null);
  const coeOverrideActiveRef = useRef(readStorage(COE_OVERRIDE_ACTIVE_KEY) === 'true');

  const updateMenuPosition = useCallback(() => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMenuPos(calculateTalkToMenuPosition(rect));
  }, []);

  // Poll session state every 5 s so the button reflects active brain
  useEffect(() => {
    if (!canUseTauriInvoke()) return;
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

  useEffect(() => {
    if (!open) return;

    let frame = 0;
    const schedulePositionUpdate = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(updateMenuPosition);
    };

    schedulePositionUpdate();
    window.addEventListener('resize', schedulePositionUpdate);
    window.addEventListener('scroll', schedulePositionUpdate, true);
    window.visualViewport?.addEventListener('resize', schedulePositionUpdate);
    window.visualViewport?.addEventListener('scroll', schedulePositionUpdate);

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(schedulePositionUpdate)
      : null;
    if (observer && btnRef.current) observer.observe(btnRef.current);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedulePositionUpdate);
      window.removeEventListener('scroll', schedulePositionUpdate, true);
      window.visualViewport?.removeEventListener('resize', schedulePositionUpdate);
      window.visualViewport?.removeEventListener('scroll', schedulePositionUpdate);
      observer?.disconnect();
    };
  }, [open, updateMenuPosition]);

  useEffect(() => {
    const syncDugBeeTtsStatus = (event?: Event) => {
      const detail = (event as CustomEvent<{ status?: DugBeeTtsStatus; engineLabel?: string }> | undefined)?.detail;
      const current = readDugBeeTtsStatus();
      setDugBeeTtsStatus(detail?.status ?? current.status);
      setDugBeeTtsEngineLabel(detail?.engineLabel || current.engineLabel);
    };
    syncDugBeeTtsStatus();
    window.addEventListener('dugbee:tts-warming', syncDugBeeTtsStatus);
    window.addEventListener('dugbee:tts-ready', syncDugBeeTtsStatus);
    window.addEventListener('dugbee:tts-fallback', syncDugBeeTtsStatus);
    return () => {
      window.removeEventListener('dugbee:tts-warming', syncDugBeeTtsStatus);
      window.removeEventListener('dugbee:tts-ready', syncDugBeeTtsStatus);
      window.removeEventListener('dugbee:tts-fallback', syncDugBeeTtsStatus);
    };
  }, []);

  // Load catalog models whenever selectedApiModelIds changes
  useEffect(() => {
    if (selectedApiModelIds.size === 0) { setCatalogModels([]); return; }
    if (!canUseTauriInvoke()) { setCatalogModels([]); return; }
    const loadCatalogModels = () => invoke<ModelRecord[]>('list_models')
      .then(all => setCatalogModels(all.filter(m => selectedApiModelIds.has(m.id) && isModelSelectable(m))))
      .catch(console.error);
    loadCatalogModels();
    const unlistenModels = listen('models:updated', loadCatalogModels);
    return () => {
      unlistenModels.then(fn => fn());
    };
  }, [selectedApiModelIds]);

  const load = useCallback(async () => {
    setLoading(true);
    if (!canUseTauriInvoke()) {
      setList([]);
      setLoading(false);
      return;
    }
    try {
      const data = await invoke<TalkToEntry[]>('dugbee_get_talk_to_list');
      setList(data);
      const saved = (() => { try { return localStorage.getItem('bee_talk_to_active') ?? ''; } catch { return ''; } })();
      const first = data.find(e => e.id === DUGBEE_LOCAL_TALK_TO_ID || e.group === 'dugbee') ?? data.find(e => e.group === 'local');
      setActive(saved && data.some(e => e.id === saved) ? saved : (first?.id ?? ''));
    } catch (e) {
      console.error('[TalkTo] load failed', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const unlistenModels = listen('models:updated', load);
    return () => {
      unlistenModels.then(fn => fn());
    };
  }, [load]);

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
    if (coeActive && coeBrainMode === 'dedicated' && coeBrainId !== entry.id) {
      setCoeBrainId(entry.id);
      writeStorage(COE_BRAIN_ID_KEY, entry.id);
      setCoeBrainNotice('');
    }
    // Notify BeeStrip in the same window — window.storage only fires cross-tab
    window.dispatchEvent(new CustomEvent('bee:brain-changed', { detail: { id: entry.id, label: entry.label } }));
    if (entry.id === 'dugbee_local') {
      window.dispatchEvent(new CustomEvent('dugbee:tts-retry-local'));
    }
    // Add this model to Chat's selected models so voice input lands there
    if (entry.id !== 'dugbee_local') {
      window.dispatchEvent(new CustomEvent('bee:add-to-chat', {
        detail: { talkToId: entry.id, group: entry.group, label: entry.label },
      }));
    }

    // NOTE: We intentionally do NOT prewarm Ollama COE brain models here.
    // Eagerly loading the voice brain into VRAM causes VRAM contention with Chat/IDE
    // models, producing the slow-response problem we were trying to fix. Voice queries
    // are infrequent enough that loading on-demand is the right trade-off.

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

    let brainArg = brainForEntry(entry.id, catalogModels);
    // catalog_model_* entries need an async DB resolve for the exact model name
    if ((brainArg as Record<string, string>).type === '__catalog_resolve__') {
      try {
        const resolved = await invoke<Record<string, unknown> | null>(
          'dugbee_resolve_catalog_model', { brainId: entry.id }
        );
        if (resolved) brainArg = resolved;
      } catch { /* fall through with placeholder */ }
    }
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
  }, [catalogModels, coeActive, coeBrainId, coeBrainMode]);

  // Build catalog entries from Edit List selection
  const catalogEntries: TalkToEntry[] = useMemo(() => catalogModels.map(m => ({
    id: m.id,
    label: m.display_name,
    icon: providerIcon(m.provider_type),
    group: 'catalog',
    available: isModelSelectable(m),
    recommended: false,
    hint: m.model_name,
    cost_class: 'metered',
    offline: false,
    model: m,
  })), [catalogModels]);

  const dugbeeEntry     = list.find(e => e.group === 'dugbee');  // always option 1
  const localEntries    = list.filter(e => e.group === 'local');
  const cliEntries      = list.filter(e => e.group === 'cli');
  const apiEntries      = list.filter(e => e.group === 'api');
  // DB catalog entries injected by dugbee_get_talk_to_list (specific sub-models)
  const dbCatalogEntries = list.filter(e => e.group === 'catalog');
  const allApiEntries   = [...apiEntries, ...catalogEntries];

  const allEntries  = useMemo(() => [...list, ...catalogEntries], [list, catalogEntries]);
  const activeEntry = allEntries.find(e => e.id === active);

  const sessionActive = sessionState?.session_active ?? false;
  const sessionLabel  = sessionState?.session?.label ?? '';
  const coeDedicatedEntry = allEntries.find(e => e.id === coeBrainId);
  const coeAvailableEntries = allEntries.filter(isEntryUsable);
  const coeFallbackEntry = dugbeeEntry ?? coeAvailableEntries[0];
  const coeAlternateEntry = coeAvailableEntries.find(e => e.id !== (coeFallbackEntry?.id ?? 'dugbee_local'));
  const coeBrainUnavailable = coeBrainMode === 'dedicated' && !!coeBrainId && allEntries.length > 0 && !isEntryUsable(coeDedicatedEntry);
  const coeBrainLabel = coeBrainMode === 'dedicated'
    ? (isEntryUsable(coeDedicatedEntry)
      ? coeDedicatedEntry.label
      : (coeBrainId === COE_STARTUP_RECEPTION_BRAIN_ID ? COE_STARTUP_RECEPTION_BRAIN_LABEL : (coeBrainId ? `Unavailable (${coeBrainId})` : 'Choose a dedicated brain')))
    : (activeEntry?.label ?? 'current Talk To model');

  useEffect(() => {
    writeStorage(COE_BRAIN_MODE_KEY, coeBrainMode);
  }, [coeBrainMode]);

  useEffect(() => {
    if (coeBrainId) writeStorage(COE_BRAIN_ID_KEY, coeBrainId);
    else removeStorage(COE_BRAIN_ID_KEY);
  }, [coeBrainId]);

  // Release an Ollama model from VRAM. If it was the active brain, switch back to DugBee Local.
  const releaseLocalModel = useCallback(async (e: TalkToEntry, event: React.SyntheticEvent) => {
    event.stopPropagation();
    if (!isOllamaTalkToId(e.id)) return;
    const modelName = decodeOllamaTalkToId(e.id);
    if (!modelName) return;
    setReleasingId(e.id);
    try {
      await invoke('release_ollama_model', { modelName });
      if (active === e.id && dugbeeEntry) {
        await select(dugbeeEntry);
      }
      const refreshed = await invoke<TalkToEntry[]>('dugbee_get_talk_to_list');
      setList(refreshed);
    } catch { /* best-effort */ }
    setReleasingId(null);
  }, [active, dugbeeEntry, select]);

  useEffect(() => {
    const applyBrainConfig = (detail: CoeBrainConfigChangeDetail) => {
      const nextMode = detail.mode;
      const nextBrainId = detail.brainId;
      if (nextMode) {
        setCoeBrainMode(nextMode);
        writeStorage(COE_BRAIN_MODE_KEY, nextMode);
      }
      if (nextBrainId) {
        setCoeBrainId(nextBrainId);
        writeStorage(COE_BRAIN_ID_KEY, nextBrainId);
        if (!nextMode) {
          setCoeBrainMode('dedicated');
          writeStorage(COE_BRAIN_MODE_KEY, 'dedicated');
        }
      } else if (nextMode === 'dedicated' && !readStorage(COE_BRAIN_ID_KEY)) {
        setCoeBrainId(COE_STARTUP_RECEPTION_BRAIN_ID);
        writeStorage(COE_BRAIN_ID_KEY, COE_STARTUP_RECEPTION_BRAIN_ID);
      }
      setCoeBrainNotice('');
    };
    const onBrainConfigChanged = (event: Event) => {
      applyBrainConfig((event as CustomEvent<CoeBrainConfigChangeDetail>).detail ?? {});
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === COE_ACTIVE_STORAGE_KEY) setCoeActive(event.newValue === 'true');
      if (event.key === COE_BRAIN_MODE_KEY) setCoeBrainMode(readCoeBrainMode());
      if (event.key === COE_BRAIN_ID_KEY) setCoeBrainId(event.newValue || COE_STARTUP_RECEPTION_BRAIN_ID);
    };
    window.addEventListener(COE_BRAIN_CONFIG_EVENT, onBrainConfigChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(COE_BRAIN_CONFIG_EVENT, onBrainConfigChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    const entries = allEntries.map(entry => ({
      id: entry.id,
      label: entry.label,
      group: entry.group,
      available: entry.available,
      offline: entry.offline,
      cost_class: entry.cost_class,
    }));
    writeStorage(COE_TALK_TO_LIST_KEY, JSON.stringify(entries));
    window.dispatchEvent(new CustomEvent('coe:talk-to-list-changed', { detail: { entries } }));
  }, [allEntries]);

  useEffect(() => {
    const detail: CoeBrainStateDetail = {
      active: coeActive,
      mode: coeBrainMode,
      brainId: coeBrainMode === 'dedicated' ? (coeBrainId || 'dugbee_local') : (active || 'dugbee_local'),
      brainLabel: coeBrainLabel,
      voiceLabel: `DugBee Voice: ${dugBeeTtsStatus} (${dugBeeTtsEngineLabel})`,
      unavailable: coeBrainUnavailable,
      notice: coeBrainNotice,
    };
    writeStorage(COE_BRAIN_EFFECTIVE_LABEL_KEY, detail.brainLabel);
    if (coeBrainNotice) writeStorage(COE_BRAIN_NOTICE_KEY, coeBrainNotice);
    else removeStorage(COE_BRAIN_NOTICE_KEY);
    window.dispatchEvent(new CustomEvent<CoeBrainStateDetail>('coe:brain-state-changed', { detail }));
  }, [active, coeActive, coeBrainId, coeBrainLabel, coeBrainMode, coeBrainNotice, coeBrainUnavailable, dugBeeTtsEngineLabel, dugBeeTtsStatus]);

  useEffect(() => {
    let cancelled = false;

    const restorePreviousTalkTo = async () => {
      const overrideWasActive = coeOverrideActiveRef.current || readStorage(COE_OVERRIDE_ACTIVE_KEY) === 'true';
      if (!overrideWasActive || allEntries.length === 0) return;

      const previousId = readStorage(COE_PREVIOUS_TALK_TO_ID_KEY, 'dugbee_local');
      const previous = allEntries.find(entry => entry.id === previousId);
      const target = isEntryUsable(previous) ? previous : coeFallbackEntry;
      if (target && active !== target.id) await select(target);

      coeOverrideActiveRef.current = false;
      writeStorage(COE_OVERRIDE_ACTIVE_KEY, 'false');
      removeStorage(COE_PREVIOUS_TALK_TO_ID_KEY);
      removeStorage(COE_PREVIOUS_TALK_TO_LABEL_KEY);
      if (!cancelled) setCoeBrainNotice('');
    };

    const applyDedicatedBrain = async () => {
      if (allEntries.length === 0) return;

      if (!coeActive || coeBrainMode !== 'dedicated') {
        await restorePreviousTalkTo();
        return;
      }

      const requestedId = coeBrainId || COE_STARTUP_RECEPTION_BRAIN_ID;
      const requested = allEntries.find(entry => entry.id === requestedId);
      const target = isEntryUsable(requested) ? requested : coeFallbackEntry;
      if (!target) return;

      if (!coeOverrideActiveRef.current && readStorage(COE_OVERRIDE_ACTIVE_KEY) !== 'true') {
        writeStorage(COE_PREVIOUS_TALK_TO_ID_KEY, readStorage('bee_talk_to_active', active || 'dugbee_local'));
        writeStorage(COE_PREVIOUS_TALK_TO_LABEL_KEY, readStorage('bee_talk_to_label', activeEntry?.label ?? 'DugBee Local'));
        coeOverrideActiveRef.current = true;
        writeStorage(COE_OVERRIDE_ACTIVE_KEY, 'true');
      }

      if (!isEntryUsable(requested)) {
        const fallbackLabel = target.label;
        const message = `Selected COE Brain is unavailable. Using ${fallbackLabel} for COE until you choose another available brain.`;
        if (!cancelled) setCoeBrainNotice(message);
      } else if (coeBrainNotice) {
        if (!cancelled) setCoeBrainNotice('');
      }

      if (active !== target.id) await select(target);
    };

    void applyDedicatedBrain();
    return () => { cancelled = true; };
  }, [
    active,
    activeEntry?.label,
    allEntries,
    coeActive,
    coeBrainId,
    coeBrainMode,
    coeBrainNotice,
    coeFallbackEntry,
    select,
  ]);

  const ttsWrapClass = ['tts-wrap', `tts-wrap--voice-${dugBeeTtsStatus}`].join(' ');
  const ttsButtonClass = [
    'tts-btn',
    open ? 'tts-btn--open' : '',
    `tts-btn--voice-${dugBeeTtsStatus}`,
  ].filter(Boolean).join(' ');
  const ttsCoePanelClass = [
    'tts-coe-panel',
    coeActive ? 'tts-coe-panel--active' : '',
    `tts-coe-panel--voice-${dugBeeTtsStatus}`,
  ].filter(Boolean).join(' ');

  return (
    <div className={ttsWrapClass} data-testid="talk-to-selector" data-dugbee-tts-status={dugBeeTtsStatus} ref={wrapRef}>
      <div className="tts-main-row">
      <span className="tts-label">Talk TO:</span>
      <button
        ref={btnRef}
        className={ttsButtonClass}
        data-testid="talk-to-selector-button"
        data-active-talk-to-id={active || ''}
        data-dugbee-tts-status={dugBeeTtsStatus}
        data-dugbee-tts-engine={dugBeeTtsEngineLabel}
        onClick={() => {
          if (!open) {
            updateMenuPosition();
            if (!list.length) load();
          }
          setOpen(v => !v);
        }}
        title={activeEntry ? `TALK TO: ${activeEntry.label} - choose which AI brain DugBee uses for voice conversations` : 'TALK TO - choose which AI brain DugBee uses for voice conversations'}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className={getTalkToIconClass('tts-icon', activeEntry)}>{getTalkToDisplayIcon(activeEntry)}</span>
        <span className="tts-name" title={activeEntry?.label ?? (loading ? 'Scanning...' : 'Choose...')}>
          {activeEntry?.label ?? (loading ? 'Scanning…' : 'Choose…')}
        </span>
        {sessionActive && (
          <span className="tts-session-dot" title={`Session active with ${sessionLabel}`}>●</span>
        )}
        <span className="tts-chevron">{open ? '▲' : '▼'}</span>
      </button>
      </div>

      <div
        className={ttsCoePanelClass}
        data-dugbee-tts-status={dugBeeTtsStatus}
        data-testid="coe-brain-settings"
      >
        <div
          className="tts-coe-state"
          data-testid="coe-brain-status"
          title={`COE Brain: ${coeBrainLabel}. DugBee Voice: ${dugBeeTtsStatus} (${dugBeeTtsEngineLabel}).`}
        >
          <span title={`COE Brain: ${coeBrainLabel}`}>COE Brain: {coeBrainLabel}</span>
          <span title={`DugBee Voice: ${dugBeeTtsStatus} (${dugBeeTtsEngineLabel})`}>{`DugBee Voice: ${dugBeeTtsStatus}`}</span>
        </div>
        <div className="tts-coe-controls">
          <select
            className="tts-coe-mode"
            value={coeBrainMode}
            onChange={event => {
              const next = event.target.value as CoeBrainMode;
              setCoeBrainMode(next);
              if (next === 'dedicated' && !coeBrainId) setCoeBrainId(COE_STARTUP_RECEPTION_BRAIN_ID);
            }}
            aria-label="COE Brain mode"
            data-testid="coe-brain-mode-select"
            title="Choose whether COE follows Talk To or uses a dedicated brain"
          >
            <option value="inherit">Current Talk To</option>
            <option value="dedicated">Dedicated COE Brain</option>
          </select>
          {coeBrainMode === 'dedicated' && (
            <select
              className="tts-coe-brain"
              value={coeBrainId || COE_STARTUP_RECEPTION_BRAIN_ID}
              onChange={event => { setCoeBrainId(event.target.value); setCoeBrainNotice(''); }}
              aria-label="Dedicated COE Brain"
              data-testid="coe-brain-select"
              title={`Dedicated COE Brain: ${coeBrainLabel}. Uses the same source list as Talk To.`}
            >
              {dugbeeEntry && <option value={dugbeeEntry.id}>{dugbeeEntry.label}</option>}
              {localEntries.length > 0 && (
                <optgroup label="Local">
                  {localEntries.map(entry => (
                    <option key={entry.id} value={entry.id} disabled={!isEntryUsable(entry)}>
                      {entry.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {cliEntries.length > 0 && (
                <optgroup label="CLI / Desktop">
                  {cliEntries.map(entry => (
                    <option key={entry.id} value={entry.id} disabled={!isEntryUsable(entry)}>
                      {entry.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {allApiEntries.length > 0 && (
                <optgroup label="API / Catalog">
                  {allApiEntries.map(entry => (
                    <option key={entry.id} value={entry.id} disabled={!isEntryUsable(entry)}>
                      {entry.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          )}
        </div>
        {coeBrainNotice && (
          <div className="tts-coe-notice" role="status" data-testid="coe-brain-notice">
            <span>{coeBrainNotice}</span>
            <div className="tts-coe-notice-actions">
              {dugbeeEntry && (
                <button type="button" onClick={() => { setCoeBrainId(dugbeeEntry.id); setCoeBrainNotice(''); }}>
                  Use DugBee skills
                </button>
              )}
              {coeAlternateEntry && (
                <button type="button" onClick={() => { setCoeBrainId(coeAlternateEntry.id); setCoeBrainNotice(''); }}>
                  Use {coeAlternateEntry.label}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {open && createPortal(
        <div
          className="tts-menu"
          data-testid="talk-to-menu"
          style={{ position: 'fixed', top: menuPos.top, left: menuPos.left, width: menuPos.width, maxHeight: menuPos.maxHeight, zIndex: 2147483647 }}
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
              data-testid="talk-to-option"
              data-talk-to-id={dugbeeEntry.id}
              data-talk-to-group={dugbeeEntry.group}
              onClick={() => select(dugbeeEntry)}
              title={`${dugbeeEntry.hint} Voice: ${dugBeeTtsStatus}. Engine: ${dugBeeTtsEngineLabel}.`}
              role="option"
              aria-selected={dugbeeEntry.id === active}
            >
              <span className={getTalkToIconClass('tts-item-icon', dugbeeEntry)}>{getTalkToDisplayIcon(dugbeeEntry)}</span>
              <span className="tts-item-label">{dugbeeEntry.label}</span>
              <span className="tts-item-badges">
                <CostBadge costClass="free" inline />
                <span className={dugBeeTtsStatus === 'ready' ? 'tts-live-badge' : dugBeeTtsStatus === 'fallback' ? 'tts-offline-badge' : 'tts-starting-badge'}>
                  {dugBeeTtsStatus === 'ready' ? 'live' : dugBeeTtsStatus === 'fallback' ? 'fallback' : 'warming'}
                </span>
                <span className="tts-local-voice-badge">{dugBeeTtsEngineLabel}</span>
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
              data-testid="talk-to-option"
              data-talk-to-id={e.id}
              data-talk-to-group={e.group}
              onClick={() => select(e)}
              title={e.hint}
              role="option"
              aria-selected={e.id === active}
            >
              <span className={getTalkToIconClass('tts-item-icon', e)}>{getTalkToDisplayIcon(e)}</span>
              <span className="tts-item-label">{e.label}</span>
              <span className="tts-item-badges">
                <CostBadge costClass={e.cost_class} inline />
                {startingId === e.id
                  ? <span className="tts-starting-badge">⏳ starting…</span>
                  : releasingId === e.id
                    ? <span className="tts-starting-badge">releasing…</span>
                    : e.offline
                      ? <span className="tts-offline-badge">✕ offline</span>
                      : <span className="tts-live-badge">● live</span>
                }
                {e.recommended && <span className="tts-badge">★ Best fit</span>}
                {!e.offline && !e.id.startsWith('bitnet') && releasingId !== e.id && startingId !== e.id && (
                  <span
                    className="tts-release-btn"
                    onClick={(ev) => releaseLocalModel(e, ev)}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter' || ev.key === ' ') {
                        ev.preventDefault();
                        releaseLocalModel(e, ev);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    title="Release from memory — unloads this model from VRAM"
                  >
                    unload
                  </span>
                )}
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
                  data-testid="talk-to-option"
                  data-talk-to-id={e.id}
                  data-talk-to-group={e.group}
                  onClick={() => select(e)}
                  title={e.hint}
                  role="option"
                  aria-selected={e.id === active}
                >
                  <span className={getTalkToIconClass('tts-item-icon', e)}>{getTalkToDisplayIcon(e)}</span>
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
              data-testid="talk-to-option"
              data-talk-to-id={e.id}
              data-talk-to-group={e.group}
              onClick={() => select(e)}
              title={e.hint}
              role="option"
              aria-selected={e.id === active}
            >
              <span className={getTalkToIconClass('tts-item-icon', e)}>{getTalkToDisplayIcon(e)}</span>
              <span className="tts-item-label">{e.label}</span>
              <span className="tts-item-badges">
                <CostBadge costClass={e.cost_class} inline />
                {e.model ? (
                  <ModelRouteBadge model={e.model} />
                ) : e.group === 'api' ? (
                  <span className="route-badge route-badge--direct" title="Direct provider API key route">Direct</span>
                ) : null}
              </span>
              {e.id === active && <span className="tts-check">✓</span>}
            </button>
          ))}

          {/* ── SPECIFIC MODELS: individual sub-models from DB ── */}
          {dbCatalogEntries.length > 0 && (
            <>
              <div className="tts-group-label">— SPECIFIC MODELS —</div>
              {dbCatalogEntries.map(e => (
                <button
                  key={e.id}
                  className={['tts-item', e.id === active ? 'tts-item--active' : ''].join(' ')}
                  data-testid="talk-to-option"
                  data-talk-to-id={e.id}
                  data-talk-to-group={e.group}
                  onClick={() => select(e)}
                  title={e.hint}
                  role="option"
                  aria-selected={e.id === active}
                >
                  <span className="tts-item-icon">{e.icon}</span>
                  <span className="tts-item-label" style={{ fontSize: 11 }}>{e.label}</span>
                  <span className="tts-item-badges">
                    <CostBadge costClass={e.cost_class} inline />
                  </span>
                  {e.id === active && <span className="tts-check">✓</span>}
                </button>
              ))}
            </>
          )}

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
