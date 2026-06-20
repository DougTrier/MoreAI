// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// P2PModelBar — same model-bar layout as ChatWorkspace (bee buttons + Local/AI Web/OpenRouter/Peer/Swarms tabs).
// Used in P2PCollaborateWorkspace header so users can select models and swarm directly from the collaborate view.

import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { useTranslation } from '../i18n';
import EasySwarmLocalButton from './EasySwarmLocalButton';
import FullSwarmButton from './FullSwarmButton';
import theBeeImg from '../assets/TheBee.png';
import beeSwarmUrl from '../assets/bee_swarm.wav';
import type { ModelRecord } from '../types/models';
import { parseQuant, quantClass, isBitNet } from '../utils/quantUtils';
import { findLocalModelConflict, localConflictMessage } from '../lib/localModelConflict';
import { filterSelectableModels } from '../lib/modelUtils';

const closingAudioContexts = new WeakSet<AudioContext>();

function closeAudioContextQuietly(ctx: AudioContext | null | undefined): void {
  if (!ctx || ctx.state === 'closed' || closingAudioContexts.has(ctx)) return;
  closingAudioContexts.add(ctx);
  try {
    void ctx.close()
      .catch(() => {})
      .finally(() => closingAudioContexts.delete(ctx));
  } catch {
    closingAudioContexts.delete(ctx);
  }
}

interface SwarmPreset {
  id: string;
  name: string;
  member_count: number;
}

interface P2PModelBarProps {
  /** Called whenever the user's model selection changes. */
  onModelsChange?: (models: ModelRecord[]) => void;
  /** Optional: show status dot + label on the right side of the bar */
  statusLabel?: React.ReactNode;
}

export default function P2PModelBar({ onModelsChange, statusLabel }: P2PModelBarProps) {
  const { t } = useTranslation();

  // ── Model data ──────────────────────────────────────────────────────────────
  const [models, setModels] = useState<ModelRecord[]>([]);
  const modelsRef = useRef<ModelRecord[]>([]);
  useEffect(() => {
    const loadModels = () => invoke<ModelRecord[]>('list_models').then(m => {
      const selectable = filterSelectableModels(m);
      setModels(selectable);
      modelsRef.current = selectable;
    }).catch(() => {});
    loadModels();
    const unlistenModels = listen('models:updated', loadModels);
    return () => {
      unlistenModels.then(fn => fn());
    };
  }, []);

  const localModels = models.filter(m =>
    m.source_class === 'local_llm' ||
    m.source_class === 'local_image' ||
    m.source_class === 'local_video' ||
    m.source_class === 'local_api'
  );
  const openRouterModels = models.filter(m => m.provider_type === 'openrouter' || m.endpoint_url?.includes('openrouter.ai'));
  const openRouterIdSet = new Set(openRouterModels.map(m => m.id));
  const localIdSet = new Set(localModels.map(m => m.id));
  const onlineModels = models.filter(m =>
    (m.source_class === 'online_api' || m.source_class === 'headless_agent') &&
    !openRouterIdSet.has(m.id) &&
    !localIdSet.has(m.id)
  );
  const peerModels = models.filter(m => ['bridge', 'p2p_friend_share'].includes(m.source_class));

  // ── Selection state ─────────────────────────────────────────────────────────
  const [selectedLocalIds, setSelectedLocalIds] = useState<Set<string>>(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem('p2p_local_model_ids') ?? '[]')); } catch { return new Set(); }
  });
  const [selectedOnlineIds, setSelectedOnlineIds] = useState<Set<string>>(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem('p2p_online_model_ids') ?? '[]')); } catch { return new Set(); }
  });
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(() => localStorage.getItem('p2p_peer_model_id'));

  // Persist selections across tab switches and refreshes
  useEffect(() => { localStorage.setItem('p2p_local_model_ids', JSON.stringify([...selectedLocalIds])); }, [selectedLocalIds]);
  useEffect(() => { localStorage.setItem('p2p_online_model_ids', JSON.stringify([...selectedOnlineIds])); }, [selectedOnlineIds]);
  useEffect(() => {
    if (selectedPeerId) localStorage.setItem('p2p_peer_model_id', selectedPeerId);
    else localStorage.removeItem('p2p_peer_model_id');
  }, [selectedPeerId]);

  const [localConflictMsg, setLocalConflictMsg] = useState<string | null>(null);

  const toggleLocal = (id: string) => {
    if (!selectedLocalIds.has(id)) {
      const conflict = findLocalModelConflict(id, 'p2p');
      if (conflict) { setLocalConflictMsg(localConflictMessage(conflict)); return; }
    }
    setSelectedLocalIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleOnline = (id: string) => setSelectedOnlineIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  // Notify parent whenever selection changes — pass full ModelRecord objects
  useEffect(() => {
    const selected: ModelRecord[] = [
      ...models.filter(m => selectedLocalIds.has(m.id)),
      ...models.filter(m => selectedOnlineIds.has(m.id)),
      ...(selectedPeerId ? models.filter(m => m.id === selectedPeerId) : []),
    ];
    onModelsChange?.(selected);
  }, [selectedLocalIds, selectedOnlineIds, selectedPeerId, models]);

  // ── Popover open state ──────────────────────────────────────────────────────
  const [localOpen, setLocalOpen] = useState(false);
  const [onlineOpen, setOnlineOpen] = useState(false);
  const [openRouterOpen, setOpenRouterOpen] = useState(false);
  const [peerOpen, setPeerOpen] = useState(false);
  const [swarmOpen, setSwarmOpen] = useState(false);

  const closeAll = () => { setLocalOpen(false); setOnlineOpen(false); setOpenRouterOpen(false); setPeerOpen(false); setSwarmOpen(false); };

  // Refs for portal positioning (buttons)
  const localBtnRef = useRef<HTMLButtonElement>(null);
  const onlineBtnRef = useRef<HTMLButtonElement>(null);
  const orBtnRef = useRef<HTMLButtonElement>(null);
  const peerBtnRef = useRef<HTMLButtonElement>(null);
  const swarmBtnRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  // Refs for portal popover containers (needed for outside-click detection)
  const localPopoverRef = useRef<HTMLDivElement>(null);
  const onlinePopoverRef = useRef<HTMLDivElement>(null);
  const orPopoverRef = useRef<HTMLDivElement>(null);
  const peerPopoverRef = useRef<HTMLDivElement>(null);
  const swarmPopoverRef = useRef<HTMLDivElement>(null);

  // Close popovers on outside click — must check all portal refs since portals
  // render to document.body and are NOT inside barRef in the DOM tree.
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      const inBar   = barRef.current?.contains(t) ?? false;
      const inLocal = localPopoverRef.current?.contains(t) ?? false;
      const inOnline = onlinePopoverRef.current?.contains(t) ?? false;
      const inOr    = orPopoverRef.current?.contains(t) ?? false;
      const inPeer  = peerPopoverRef.current?.contains(t) ?? false;
      const inSwarm = swarmPopoverRef.current?.contains(t) ?? false;
      if (!inBar && !inLocal && !inOnline && !inOr && !inPeer && !inSwarm) closeAll();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // ── Swarm presets ───────────────────────────────────────────────────────────
  const [savedSwarms, setSavedSwarms] = useState<SwarmPreset[]>([]);
  const [activeSwarmId, setActiveSwarmId] = useState<string | null>(null);

  useEffect(() => {
    invoke<SwarmPreset[]>('list_swarm_presets').then(setSavedSwarms).catch(() => {});
  }, []);


  const loadSwarm = async (id: string) => {
    try {
      const LOCAL_CLASSES = ['local_llm', 'local_image', 'local_video', 'local_api'];
      const result = await invoke<{ id: string; name: string; members: { model_id: string; source_class: string }[] }>('get_swarm_preset', { id });
      setSelectedLocalIds(new Set(result.members.filter(m => LOCAL_CLASSES.includes(m.source_class)).map(m => m.model_id)));
      setSelectedOnlineIds(new Set(result.members.filter(m => !LOCAL_CLASSES.includes(m.source_class)).map(m => m.model_id)));
      setActiveSwarmId(id);
    } catch (e) {
      console.error("Failed to load swarm preset:", e);
      alert("Failed to load swarm preset.");
    }
    setSwarmOpen(false);
  };

  const deleteSwarm = async (id: string) => {
    try {
      await invoke('delete_swarm_preset', { id });
      setSavedSwarms(prev => prev.filter(s => s.id !== id));
      if (activeSwarmId === id) setActiveSwarmId(null);
    } catch { /* non-fatal */ }
  };

  // ── Bee sound ───────────────────────────────────────────────────────────────
  const [beeSound, setBeeSound] = useState(() => localStorage.getItem('bee_sound_enabled') !== 'false');
  const beeAudioCtx = useRef<AudioContext | null>(null);
  const beeBuffer = useRef<AudioBuffer | null>(null);
  const beeSource = useRef<AudioBufferSourceNode | null>(null);

  const handleBeeEnter = async () => {
    if (!beeSound) return;
    if (!beeAudioCtx.current) beeAudioCtx.current = new AudioContext();
    const ctx = beeAudioCtx.current;
    if (ctx.state === 'suspended') await ctx.resume();
    if (!beeBuffer.current) {
      const resp = await fetch(beeSwarmUrl);
      const ab = await resp.arrayBuffer();
      beeBuffer.current = await ctx.decodeAudioData(ab);
    }
    try { beeSource.current?.stop(0); } catch (_) {}
    const src = ctx.createBufferSource();
    src.buffer = beeBuffer.current;
    src.loop = true;
    src.connect(ctx.destination);
    src.start(0);
    beeSource.current = src;
  };

  const handleBeeLeave = () => {
    try { beeSource.current?.stop(0); } catch (_) {}
    beeSource.current?.disconnect();
    beeSource.current = null;
  };

  const toggleBeeSound = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !beeSound;
    setBeeSound(next);
    localStorage.setItem('bee_sound_enabled', String(next));
    if (!next) handleBeeLeave();
  };

  useEffect(() => {
    return () => {
      try { beeSource.current?.stop(0); } catch (_) {}
      beeSource.current?.disconnect();
      closeAudioContextQuietly(beeAudioCtx.current);
    };
  }, []);

  // ── Swarm auto-select ───────────────────────────────────────────────────────
  // When Easy Swarm activates in this workspace, auto-select the activated models
  // so the agent chat can use them without requiring manual tab selection.
  const handleSwarmActivated = (config: { gpu_lanes: string[]; ram_lanes: string[]; llama_cpp_lane_model_ids: string[]; api_lane_model_ids: string[] }) => {
    const allModels = modelsRef.current;
    const ollamaNames = new Set([...config.gpu_lanes, ...config.ram_lanes]);
    const dbIds = new Set([...config.llama_cpp_lane_model_ids, ...config.api_lane_model_ids]);
    const activated = allModels.filter(m =>
      dbIds.has(m.id) || ollamaNames.has(m.model_name)
    );
    const localIds = new Set(activated.filter(m =>
      m.source_class === 'local_llm' || m.source_class === 'local_image' ||
      m.source_class === 'local_video' || m.source_class === 'local_api'
    ).map(m => m.id));
    const onlineIds = new Set(activated.filter(m =>
      m.source_class === 'online_api' || m.source_class === 'headless_agent'
    ).map(m => m.id));
    if (localIds.size > 0) setSelectedLocalIds(localIds);
    if (onlineIds.size > 0) setSelectedOnlineIds(prev => new Set([...prev, ...onlineIds]));
  };

  // ── Portal popover position helper ──────────────────────────────────────────
  const popoverPos = (ref: React.RefObject<HTMLElement | null>) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return { top: 0, left: 0 };
    return {
      top: r.bottom + 6,
      left: Math.max(8, Math.min(r.left, window.innerWidth - 320 - 8)),
    };
  };

  const popoverStyle = (ref: React.RefObject<HTMLElement | null>): React.CSSProperties => ({
    position: 'fixed',
    ...popoverPos(ref),
    zIndex: 2147483100,
    background: 'var(--color-bg-surface, #1c1c2e)',
    border: '1px solid var(--color-border-active, rgba(255,255,255,0.14))',
    borderRadius: 10,
    minWidth: 300,
    maxWidth: 420,
    maxHeight: 340,
    overflowY: 'auto',
    boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
  });

  return (
    <>
    {localConflictMsg && (
      <div className="local-conflict-banner" role="alert">
        <span>{localConflictMsg}</span>
        <button className="local-conflict-dismiss" onClick={() => setLocalConflictMsg(null)} aria-label="Dismiss">✕</button>
      </div>
    )}
    <div className="chat-model-bar" ref={barRef}>

      {/* ── Left: Bee / Swarm buttons ── */}
      <div
        className="model-bar-left"
        style={{ display: 'flex', gap: '8px', alignItems: 'center' }}
        onMouseEnter={handleBeeEnter}
        onMouseLeave={handleBeeLeave}
        onClick={handleBeeLeave}
      >
        <EasySwarmLocalButton workspaceContext="p2p" onActivated={handleSwarmActivated} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0, alignItems: 'center' }}>
          <img src={theBeeImg} alt="" style={{ width: 33, height: 33, objectFit: 'contain', pointerEvents: 'none' }} />
          <img src={theBeeImg} alt="" style={{ width: 33, height: 33, objectFit: 'contain', pointerEvents: 'none', transform: 'scaleX(-1)' }} />
          <button
            title={beeSound ? 'Mute swarm sound' : 'Unmute swarm sound'}
            onClick={toggleBeeSound}
            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, padding: 0, lineHeight: 1, opacity: beeSound ? 0.55 : 0.35, pointerEvents: 'all', userSelect: 'none' }}
          >
            {beeSound ? '🔊' : '🔇'}
          </button>
        </div>
        <FullSwarmButton workspaceContext="p2p" onActivated={handleSwarmActivated} />
      </div>

      {/* ── Right: API label + model tabs ── */}
      <div className="model-bar-right">
        <span className="model-bar-section-label">API</span>
        <div className="model-bar-extra">

          {/* Local */}
          <div className="model-bar-popover-wrap">
            <button
              ref={localBtnRef}
              className={`model-bar-btn${selectedLocalIds.size > 0 ? ' active' : ''}`}
              onClick={() => { setLocalOpen(v => !v); setOnlineOpen(false); setOpenRouterOpen(false); setPeerOpen(false); setSwarmOpen(false); }}
              title="Local — models running on your machine via Ollama (no internet required after download)"
            >
              {t('chat.localBtn', 'Local')}{selectedLocalIds.size > 0 && <span className="model-bar-btn-count">{selectedLocalIds.size}</span>}
            </button>
            {localOpen && createPortal(
              <div ref={localPopoverRef} style={popoverStyle(localBtnRef)} className="chat-model-centered-popup">
                <div className="chat-online-popover-header">
                  <span>{t('chat.localModels', 'Local Models')}</span>
                  <button className="model-select-panel-close" onClick={() => setLocalOpen(false)}>✕</button>
                </div>
                {localModels.length === 0 ? (
                  <div className="model-bar-popover-empty">{t('chat.noLocalModels', 'No local models installed.')}</div>
                ) : (
                  <div className="chat-online-table-wrap">
                    <table className="chat-online-table">
                      <thead>
                        <tr>
                          <th className="chat-online-th">{t('chat.colModel', 'Model')}</th>
                          <th className="chat-online-th chat-online-th--c">{t('chat.colActive', 'Active')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {localModels.map(m => {
                          const active = selectedLocalIds.has(m.id);
                          const quant = parseQuant(m.model_name);
                          return (
                            <tr key={m.id} className={`chat-online-row${active ? ' chat-online-row--active' : ''}`} onClick={() => toggleLocal(m.id)}>
                              <td className="chat-online-td">
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <span className="chat-online-model-name">{m.display_name}</span>
                                  {(m.provider_type === 'llama_cpp' || isBitNet(m.model_name)) && (
                                    <span className="ms-quant-badge ms-quant-bitnet">llama.cpp</span>
                                  )}
                                  {quant && (
                                    <span className={`ms-quant-badge ms-quant-${quantClass(quant)}`}>{quant.label}</span>
                                  )}
                                </div>
                                <span className="chat-online-model-id">{m.model_name}</span>
                              </td>
                              <td className="chat-online-td chat-online-td--c">
                                <span className={`chat-online-toggle${active ? ' chat-online-toggle--on' : ''}`}>
                                  {active ? t('chat.toggleOn', 'On') : t('chat.toggleOff', 'Off')}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {selectedLocalIds.size > 0 && (
                  <div className="model-select-panel-footer">{selectedLocalIds.size} local model{selectedLocalIds.size !== 1 ? 's' : ''} active</div>
                )}
              </div>,
              document.body
            )}
          </div>

          {/* AI Web */}
          <div className="model-bar-popover-wrap">
            <button
              ref={onlineBtnRef}
              className={`model-bar-btn${[...selectedOnlineIds].some(id => !openRouterIdSet.has(id)) ? ' active' : ''}`}
              onClick={() => { setOnlineOpen(v => !v); setLocalOpen(false); setOpenRouterOpen(false); setPeerOpen(false); setSwarmOpen(false); }}
              title="API — direct cloud AI models using your own API keys (Anthropic, OpenAI, Google, DeepSeek, etc.)"
            >
              {t('chat.aiWeb', 'AI Web')}
              {(() => { const n = [...selectedOnlineIds].filter(id => !openRouterIdSet.has(id)).length; return n > 0 ? <span className="model-bar-btn-count">{n}</span> : null; })()}
            </button>
            {onlineOpen && createPortal(
              <div ref={onlinePopoverRef} style={popoverStyle(onlineBtnRef)} className="chat-model-centered-popup">
                <div className="chat-online-popover-header">
                  <span>AI Web Models</span>
                  <button className="model-select-panel-close" onClick={() => setOnlineOpen(false)}>✕</button>
                </div>
                {onlineModels.length === 0 ? (
                  <div className="model-bar-popover-empty">{t('chat.noApiModels', 'No API models configured.')}</div>
                ) : (
                  <div className="chat-online-table-wrap">
                    <table className="chat-online-table">
                      <thead>
                        <tr>
                          <th className="chat-online-th">Model</th>
                          <th className="chat-online-th chat-online-th--c">Active</th>
                        </tr>
                      </thead>
                      <tbody>
                        {onlineModels.map(m => {
                          const active = selectedOnlineIds.has(m.id);
                          return (
                            <tr key={m.id} className={`chat-online-row${active ? ' chat-online-row--active' : ''}`} onClick={() => toggleOnline(m.id)}>
                              <td className="chat-online-td">
                                <span className="chat-online-model-name">{m.display_name}</span>
                                <span className="chat-online-model-id">{m.model_name}</span>
                              </td>
                              <td className="chat-online-td chat-online-td--c">
                                <span className={`chat-online-toggle${active ? ' chat-online-toggle--on' : ''}`}>
                                  {active ? 'On' : 'Off'}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>,
              document.body
            )}
          </div>

          {/* OpenRouter */}
          <div className="model-bar-popover-wrap">
            <button
              ref={orBtnRef}
              className={`model-bar-btn${[...selectedOnlineIds].some(id => openRouterIdSet.has(id)) ? ' active' : ''}`}
              onClick={() => { setOpenRouterOpen(v => !v); setLocalOpen(false); setOnlineOpen(false); setPeerOpen(false); setSwarmOpen(false); }}
              title="OpenRouter — 200+ cloud models via the OpenRouter marketplace using your API key"
            >
              OpenRouter
              {(() => { const n = [...selectedOnlineIds].filter(id => openRouterIdSet.has(id)).length; return n > 0 ? <span className="model-bar-btn-count">{n}</span> : null; })()}
            </button>
            {openRouterOpen && createPortal(
              <div ref={orPopoverRef} style={popoverStyle(orBtnRef)} className="chat-model-centered-popup">
                <div className="chat-online-popover-header">
                  <span>OpenRouter Models</span>
                  <button className="model-select-panel-close" onClick={() => setOpenRouterOpen(false)}>✕</button>
                </div>
                {openRouterModels.length === 0 ? (
                  <div className="model-bar-popover-empty">No OpenRouter models configured.</div>
                ) : (
                  <div className="chat-online-table-wrap">
                    <table className="chat-online-table">
                      <thead>
                        <tr>
                          <th className="chat-online-th">Model</th>
                          <th className="chat-online-th chat-online-th--c">Active</th>
                        </tr>
                      </thead>
                      <tbody>
                        {openRouterModels.map(m => {
                          const active = selectedOnlineIds.has(m.id);
                          return (
                            <tr key={m.id} className={`chat-online-row${active ? ' chat-online-row--active' : ''}`} onClick={() => toggleOnline(m.id)}>
                              <td className="chat-online-td">
                                <span className="chat-online-model-name">{m.display_name}</span>
                                <span className="chat-online-model-id">{m.model_name}</span>
                              </td>
                              <td className="chat-online-td chat-online-td--c">
                                <span className={`chat-online-toggle${active ? ' chat-online-toggle--on' : ''}`}>
                                  {active ? 'On' : 'Off'}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>,
              document.body
            )}
          </div>

          {/* Peer */}
          <div className="model-bar-popover-wrap">
            <button
              ref={peerBtnRef}
              className={`model-bar-btn${selectedPeerId !== null ? ' active' : ''}`}
              onClick={() => { setPeerOpen(v => !v); setLocalOpen(false); setOnlineOpen(false); setOpenRouterOpen(false); setSwarmOpen(false); }}
              title="Peer — models shared by a connected P2P Collaborate session partner"
            >
              Peer{selectedPeerId && <span className="model-bar-btn-count">1</span>}
            </button>
            {peerOpen && createPortal(
              <div ref={peerPopoverRef} style={popoverStyle(peerBtnRef)} className="chat-model-centered-popup">
                <div className="model-bar-popover-title">Peer / Bridge Models</div>
                {peerModels.length === 0 ? (
                  <div className="model-bar-popover-empty">No peer models available.</div>
                ) : (
                  <ul className="model-bar-popover-list">
                    {peerModels.map(m => (
                      <li key={m.id}>
                        <label className="model-bar-popover-item">
                          <input
                            type="radio"
                            name="p2p-peer-model"
                            checked={selectedPeerId === m.id}
                            onChange={() => { setSelectedPeerId(m.id); setPeerOpen(false); }}
                          />
                          {m.display_name}
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>,
              document.body
            )}
          </div>

          {/* ⚡ Swarms */}
          <div style={{ position: 'relative' }} ref={swarmBtnRef}>
            <button
              className={`model-bar-btn${activeSwarmId ? ' active' : ''}`}
              title="Load or manage saved swarm presets"
              onClick={() => { setSwarmOpen(v => !v); setLocalOpen(false); setOnlineOpen(false); setOpenRouterOpen(false); setPeerOpen(false); }}
            >
              ⚡ Swarms{savedSwarms.length > 0 && <span className="model-bar-btn-count">{savedSwarms.length}</span>}
            </button>
            {swarmOpen && createPortal(
              <div ref={swarmPopoverRef} style={{
                position: 'fixed',
                top: (swarmBtnRef.current?.getBoundingClientRect().bottom ?? 0) + 6,
                left: Math.max(8, Math.min((swarmBtnRef.current?.getBoundingClientRect().left ?? 0), window.innerWidth - 260 - 8)),
                zIndex: 2147483100,
                background: 'var(--color-bg-surface, #1c1c2e)',
                border: '1px solid var(--color-border-active, rgba(255,255,255,0.14))',
                borderRadius: 8,
                minWidth: 260,
                boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
                overflow: 'hidden',
              }}>
                {savedSwarms.length === 0 ? (
                  <div style={{ padding: '12px 14px', fontSize: 12, color: 'var(--color-text-secondary, rgba(255,255,255,0.45))' }}>
                    No saved swarms yet.<br />Select models and save a swarm in the Chat workspace.
                  </div>
                ) : (
                  savedSwarms.map(s => (
                    <div
                      key={s.id}
                      style={{ display: 'flex', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid rgba(255,255,255,0.04)', gap: 8 }}
                      onMouseEnter={e => (e.currentTarget.style.background = 'rgba(91,110,245,0.08)')}
                      onMouseLeave={e => (e.currentTarget.style.background = '')}
                    >
                      <button
                        style={{ flex: 1, textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', color: activeSwarmId === s.id ? 'var(--color-accent, #7c8ef7)' : 'var(--color-text-primary, #fff)', fontSize: 13, fontWeight: activeSwarmId === s.id ? 700 : 400, padding: 0 }}
                        onClick={() => loadSwarm(s.id)}
                      >
                        {activeSwarmId === s.id ? '✓ ' : ''}{s.name}
                        <span style={{ fontSize: 11, color: 'var(--color-text-dim, rgba(255,255,255,0.35))', marginLeft: 6 }}>{s.member_count} model{s.member_count !== 1 ? 's' : ''}</span>
                      </button>
                      <button
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-error, #ef4444)', fontSize: 13, padding: '0 4px', opacity: 0.6 }}
                        title="Delete this swarm preset"
                        onClick={e => { e.stopPropagation(); deleteSwarm(s.id); }}
                      >×</button>
                    </div>
                  ))
                )}
              </div>,
              document.body
            )}
          </div>

        </div>
      </div>

      {/* Optional status label (connection dot etc.) */}
      {statusLabel && <div style={{ marginLeft: 'auto', paddingLeft: 16 }}>{statusLabel}</div>}
    </div>
    </>
  );
}
