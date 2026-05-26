// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// VoiceControlCenter.tsx — DugBee Voice Control Center
// ======================================================
// The moderated room UI for the DugBee Voice Bridge.
//
// Architecture: You ↔ DugBee ↔ one agent or panel (two agents)
//
// Modes:
//   Push-to-Talk   — default, safest; click mic to speak
//   Conversation   — mic reopens after DugBee finishes speaking
//   Wake           — "Hey DugBee" keyword activates listening
//   Agent Mode     — one agent routes through DugBee's voice
//   Panel Mode     — two agents, DugBee moderates strict turn order
//   Briefing       — DugBee reads queued agent updates one at a time

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ── Types (mirror voice_conductor.rs) ─────────────────────────────────────────

type VoiceMode =
  | 'push_to_talk'
  | 'conversation'
  | 'wake'
  | 'agent'
  | 'panel'
  | 'briefing';

interface BriefingEvent {
  id: string;
  agent_id: string;
  role: string;
  summary: string;
  detail_ref: string | null;
  priority: 'high' | 'normal' | 'low';
  action_needed: boolean;
  suggested_replies: string[];
  timestamp: string;
}

interface Participant {
  id: string;
  label: string;
  role: string;
  active: boolean;
  available: boolean;
}

interface ConductorState {
  mode: VoiceMode;
  active_agent: string | null;
  panel_agents: string[];
  panel_turn: number;
  is_speaking: boolean;
  is_listening: boolean;
  queue_depth: number;
  next_briefing: BriefingEvent | null;
  participants: Participant[];
  stop_flag: boolean;
}

// ── Props ─────────────────────────────────────────────────────────────────────

interface VoiceControlCenterProps {
  /** Called when user wants to speak a reply chip or typed command */
  onSendText: (text: string) => void;
  /** Called when emergency stop fires — parent should stop TTS */
  onStop: () => void;
  /** Whether DugBee is currently speaking (from parent TTS state) */
  isSpeaking: boolean;
  /** Whether mic is open (from parent STT state) */
  isListening: boolean;
  onClose: () => void;
}

// ── Mode descriptions ─────────────────────────────────────────────────────────

const MODE_LABELS: Record<VoiceMode, string> = {
  push_to_talk: 'Push-to-Talk',
  conversation:  'Conversation',
  wake:          'Wake Word',
  agent:         'Agent Mode',
  panel:         'Panel Mode',
  briefing:      'Briefing',
};

const MODE_DESCRIPTIONS: Record<VoiceMode, string> = {
  push_to_talk: 'Click mic to speak. DugBee answers, stops.',
  conversation:  'Mic reopens after DugBee finishes. Natural back-and-forth.',
  wake:          '"Hey DugBee" activates listening from anywhere.',
  agent:         'One agent speaks through DugBee\'s voice. You route the turns.',
  panel:         'Two agents moderated by DugBee. Strict turn order. You always interrupt.',
  briefing:      'DugBee reads queued agent updates one at a time.',
};

const PARTICIPANT_COLORS: Record<string, string> = {
  bee:     '#f59e0b',
  claude:  '#8b5cf6',
  chatgpt: '#10b981',
  local:   '#3b82f6',
  agent:   '#6b7280',
};

// ── Component ─────────────────────────────────────────────────────────────────

export default function VoiceControlCenter({
  onSendText,
  onStop,
  isSpeaking,
  isListening,
  onClose,
}: VoiceControlCenterProps) {
  const [state, setState] = useState<ConductorState | null>(null);
  const [panelAgentA, setPanelAgentA] = useState('claude');
  const [panelAgentB, setPanelAgentB] = useState('chatgpt');
  const [showPanelSetup, setShowPanelSetup] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Poll conductor state every 1.5 s
  const refreshState = useCallback(async () => {
    try {
      const s = await invoke<ConductorState>('vc_get_state');
      setState(s);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    refreshState();
    pollRef.current = setInterval(refreshState, 1500);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [refreshState]);

  // Sync speaking/listening state to conductor
  useEffect(() => {
    invoke('vc_set_speaking', { isSpeaking }).catch(() => {});
  }, [isSpeaking]);

  useEffect(() => {
    invoke('vc_set_listening', { isListening }).catch(() => {});
  }, [isListening]);

  const setMode = useCallback(async (mode: VoiceMode) => {
    await invoke('vc_set_mode', { mode }).catch(() => {});
    await refreshState();
  }, [refreshState]);

  const setActiveAgent = useCallback(async (agentId: string | null) => {
    await invoke('vc_set_active_agent', { agentId }).catch(() => {});
    await refreshState();
  }, [refreshState]);

  const handleStop = useCallback(async () => {
    await invoke('vc_stop_all').catch(() => {});
    onStop();
    await refreshState();
  }, [onStop, refreshState]);

  const activatePanel = useCallback(async () => {
    await invoke('vc_set_panel_agents', { agentA: panelAgentA, agentB: panelAgentB }).catch(() => {});
    setShowPanelSetup(false);
    await refreshState();
  }, [panelAgentA, panelAgentB, refreshState]);

  const clearPanel = useCallback(async () => {
    await invoke('vc_clear_panel').catch(() => {});
    await refreshState();
  }, [refreshState]);

  const popBriefing = useCallback(async () => {
    const b = await invoke<BriefingEvent | null>('vc_pop_briefing').catch(() => null);
    if (b) {
      onSendText(`DugBee, read this briefing: ${b.summary}`);
    }
    await refreshState();
  }, [onSendText, refreshState]);

  const dismissBriefing = useCallback(async (id: string) => {
    await invoke('vc_dismiss_briefing', { id }).catch(() => {});
    await refreshState();
  }, [refreshState]);

  const s = state;

  return (
    <div style={{
      width: 340,
      background: '#161b22',
      border: '1px solid #30363d',
      borderRadius: 12,
      overflow: 'hidden',
      fontFamily: 'system-ui, sans-serif',
      color: '#e6edf3',
      boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
      userSelect: 'none',
    }}>

      {/* Header */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '12px 16px', background: '#0d1117',
        borderBottom: '1px solid #30363d',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 18 }}>🎙️</span>
          <span style={{ fontWeight: 700, fontSize: 14 }}>Voice Control Center</span>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {/* Live indicators */}
          {isSpeaking && (
            <span style={{
              fontSize: 10, padding: '2px 6px', borderRadius: 4,
              background: '#7c3aed', color: '#fff', fontWeight: 600,
            }}>🔊 SPEAKING</span>
          )}
          {isListening && (
            <span style={{
              fontSize: 10, padding: '2px 6px', borderRadius: 4,
              background: '#059669', color: '#fff', fontWeight: 600,
            }}>🎤 LISTENING</span>
          )}
          <button onClick={onClose} style={{
            background: 'none', border: 'none', color: '#8b949e',
            cursor: 'pointer', fontSize: 16, padding: 2,
          }}>✕</button>
        </div>
      </div>

      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>

        {/* STOP button — always visible, always works */}
        <button onClick={handleStop} style={{
          width: '100%', padding: '10px 0', borderRadius: 8,
          background: '#dc2626', border: 'none', color: '#fff',
          fontSize: 15, fontWeight: 700, cursor: 'pointer',
          letterSpacing: '0.05em',
          transition: 'background 0.15s',
        }}
          onMouseEnter={e => (e.currentTarget.style.background = '#b91c1c')}
          onMouseLeave={e => (e.currentTarget.style.background = '#dc2626')}
        >
          ⏹ STOP (Stop Speaking / Stop Listening)
        </button>

        {/* Voice Mode */}
        <section>
          <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            Voice Mode
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {(['push_to_talk', 'conversation', 'wake', 'briefing'] as VoiceMode[]).map(mode => (
              <button
                key={mode}
                onClick={() => setMode(mode)}
                title={MODE_DESCRIPTIONS[mode]}
                style={{
                  padding: '7px 10px',
                  borderRadius: 6,
                  border: s?.mode === mode ? '1.5px solid #f59e0b' : '1px solid #30363d',
                  background: s?.mode === mode ? '#1c1a0f' : '#0d1117',
                  color: s?.mode === mode ? '#f59e0b' : '#8b949e',
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: s?.mode === mode ? 700 : 400,
                  textAlign: 'left',
                  transition: 'all 0.15s',
                }}
              >
                {MODE_LABELS[mode]}
              </button>
            ))}
          </div>
          {s && (
            <div style={{ fontSize: 11, color: '#6e7681', marginTop: 6 }}>
              {MODE_DESCRIPTIONS[s.mode]}
            </div>
          )}
        </section>

        {/* Participants */}
        <section>
          <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            Participants — click to route
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(s?.participants ?? []).map(p => {
              const color = PARTICIPANT_COLORS[p.role] ?? '#6b7280';
              const isActive = p.active && s?.mode !== 'push_to_talk';
              return (
                <button
                  key={p.id}
                  onClick={() => {
                    if (p.id === 'dugbee') {
                      setActiveAgent(null);
                    } else {
                      setActiveAgent(p.id);
                    }
                  }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10,
                    padding: '8px 10px', borderRadius: 7,
                    border: isActive ? `1.5px solid ${color}` : '1px solid #21262d',
                    background: isActive ? `${color}18` : '#0d1117',
                    cursor: 'pointer', textAlign: 'left',
                    transition: 'all 0.15s',
                  }}
                >
                  {/* Status dot */}
                  <div style={{
                    width: 8, height: 8, borderRadius: '50%',
                    background: isActive ? color : '#30363d',
                    boxShadow: isActive ? `0 0 6px ${color}` : 'none',
                    flexShrink: 0,
                  }} />
                  <div style={{ flex: 1 }}>
                    <div style={{
                      fontSize: 13, fontWeight: isActive ? 700 : 400,
                      color: isActive ? color : '#c9d1d9',
                    }}>
                      {p.label}
                      {p.id === 'dugbee' && ' (always moderating)'}
                    </div>
                    {isActive && s?.mode === 'agent' && (
                      <div style={{ fontSize: 10, color: '#6e7681', marginTop: 1 }}>
                        Active — speaking through DugBee's voice
                      </div>
                    )}
                  </div>
                  {isActive && (
                    <span style={{ fontSize: 10, color: '#6e7681' }}>active</span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* Panel Mode Setup */}
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Panel Mode
            </div>
            {s?.mode === 'panel' ? (
              <button onClick={clearPanel} style={{
                fontSize: 11, padding: '2px 8px', borderRadius: 4,
                background: '#dc2626', border: 'none', color: '#fff', cursor: 'pointer',
              }}>End Panel</button>
            ) : (
              <button onClick={() => setShowPanelSetup(v => !v)} style={{
                fontSize: 11, padding: '2px 8px', borderRadius: 4,
                background: '#1f6feb', border: 'none', color: '#fff', cursor: 'pointer',
              }}>
                {showPanelSetup ? 'Cancel' : 'Setup Panel'}
              </button>
            )}
          </div>

          {s?.mode === 'panel' && (
            <div style={{
              padding: '8px 10px', borderRadius: 7,
              border: '1.5px solid #8b5cf6', background: '#1a0a2e',
              fontSize: 12, color: '#c4b5fd',
            }}>
              <span style={{ fontWeight: 700 }}>Panel active:</span>{' '}
              {s.panel_agents.map((a, i) => (
                <span key={a}>
                  {a === 'claude' ? 'Claude' : a === 'chatgpt' ? 'ChatGPT' : a}
                  {i < s.panel_agents.length - 1 ? ' + ' : ''}
                </span>
              ))}
              <div style={{ marginTop: 4, color: '#9ca3af', fontSize: 11 }}>
                Ask your question — DugBee will route to each agent in turn.
              </div>
            </div>
          )}

          {showPanelSetup && s?.mode !== 'panel' && (
            <div style={{
              padding: 12, borderRadius: 8, border: '1px solid #30363d',
              background: '#0d1117', display: 'flex', flexDirection: 'column', gap: 8,
            }}>
              <div style={{ fontSize: 12, color: '#8b949e' }}>
                Select two agents for the moderated room:
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <select
                  value={panelAgentA}
                  onChange={e => setPanelAgentA(e.target.value)}
                  style={{
                    flex: 1, padding: '6px 8px', borderRadius: 6,
                    background: '#161b22', border: '1px solid #30363d',
                    color: '#e6edf3', fontSize: 13,
                  }}
                >
                  <option value="claude">Claude</option>
                  <option value="chatgpt">ChatGPT</option>
                  <option value="ollama:llama3">Local (llama3)</option>
                </select>
                <span style={{ alignSelf: 'center', color: '#6e7681', fontSize: 12 }}>+</span>
                <select
                  value={panelAgentB}
                  onChange={e => setPanelAgentB(e.target.value)}
                  style={{
                    flex: 1, padding: '6px 8px', borderRadius: 6,
                    background: '#161b22', border: '1px solid #30363d',
                    color: '#e6edf3', fontSize: 13,
                  }}
                >
                  <option value="chatgpt">ChatGPT</option>
                  <option value="claude">Claude</option>
                  <option value="ollama:llama3">Local (llama3)</option>
                </select>
              </div>
              <button onClick={activatePanel} style={{
                padding: '7px 0', borderRadius: 6,
                background: '#8b5cf6', border: 'none', color: '#fff',
                fontSize: 13, fontWeight: 600, cursor: 'pointer',
              }}>
                🎙️ Start Panel
              </button>
              <div style={{ fontSize: 11, color: '#6e7681' }}>
                Turn order: You → {panelAgentA === 'claude' ? 'Claude' : panelAgentA === 'chatgpt' ? 'ChatGPT' : 'Local'} → {panelAgentB === 'claude' ? 'Claude' : panelAgentB === 'chatgpt' ? 'ChatGPT' : 'Local'} → You
              </div>
            </div>
          )}
        </section>

        {/* Briefing Queue */}
        {(s?.queue_depth ?? 0) > 0 && (
          <section>
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8,
            }}>
              <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                Agent Briefings
              </div>
              <span style={{
                fontSize: 11, padding: '2px 7px', borderRadius: 10,
                background: s!.next_briefing?.priority === 'high' ? '#dc2626' : '#1f6feb',
                color: '#fff', fontWeight: 700,
              }}>
                {s!.queue_depth} waiting
              </span>
            </div>

            {s?.next_briefing && (
              <div style={{
                padding: '10px 12px', borderRadius: 8,
                border: `1.5px solid ${s.next_briefing.priority === 'high' ? '#dc2626' : '#30363d'}`,
                background: s.next_briefing.priority === 'high' ? '#1a0505' : '#0d1117',
                display: 'flex', flexDirection: 'column', gap: 6,
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#f59e0b' }}>
                    {s.next_briefing.role}
                  </span>
                  {s.next_briefing.action_needed && (
                    <span style={{ fontSize: 10, color: '#dc2626', fontWeight: 700 }}>⚠ ACTION NEEDED</span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: '#c9d1d9', lineHeight: 1.5 }}>
                  {s.next_briefing.summary}
                </div>
                {/* Suggested reply chips */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
                  {s.next_briefing.suggested_replies.map(reply => (
                    <button
                      key={reply}
                      onClick={() => onSendText(reply)}
                      style={{
                        padding: '3px 10px', borderRadius: 12,
                        background: '#1f2937', border: '1px solid #374151',
                        color: '#9ca3af', cursor: 'pointer', fontSize: 11,
                        transition: 'all 0.15s',
                      }}
                      onMouseEnter={e => {
                        e.currentTarget.style.background = '#374151';
                        e.currentTarget.style.color = '#e6edf3';
                      }}
                      onMouseLeave={e => {
                        e.currentTarget.style.background = '#1f2937';
                        e.currentTarget.style.color = '#9ca3af';
                      }}
                    >
                      {reply}
                    </button>
                  ))}
                  <button
                    onClick={() => popBriefing()}
                    style={{
                      padding: '3px 10px', borderRadius: 12,
                      background: '#f59e0b22', border: '1px solid #f59e0b',
                      color: '#f59e0b', cursor: 'pointer', fontSize: 11, fontWeight: 600,
                    }}
                  >
                    🔊 Read aloud
                  </button>
                  <button
                    onClick={() => dismissBriefing(s.next_briefing!.id)}
                    style={{
                      padding: '3px 10px', borderRadius: 12,
                      background: '#1f2937', border: '1px solid #374151',
                      color: '#6e7681', cursor: 'pointer', fontSize: 11,
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Global voice commands hint */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
          fontSize: 11, color: '#6e7681', lineHeight: 1.7,
        }}>
          <div style={{ fontWeight: 600, color: '#8b949e', marginBottom: 4 }}>Global voice commands:</div>
          <div>"stop" · "next" · "ask Claude [question]" · "ask ChatGPT [question]"</div>
          <div>"let me talk to Claude" · "back to DugBee" · "panel with Claude and ChatGPT"</div>
          <div>"end panel" · "what's in the news" · "where am I"</div>
        </section>

      </div>
    </div>
  );
}
