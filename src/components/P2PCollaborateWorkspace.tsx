// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * P2PCollaborateWorkspace.tsx — P2P Collaborative Session Workspace
 * ==================================================================
 * Manages invite code generation/joining, dual-channel chat (Human vs Agent),
 * cursor presence overlay, push-to-talk audio, and trusted peer friend list.
 *
 * -- TAURI EVENTS CONSUMED --
 *   p2p:connected           — WebRTC DataChannel opened
 *   p2p:disconnected        — DataChannel closed
 *   p2p:human_message       — Incoming human-channel message from peer
 *   p2p:agent_message       — Incoming agent-channel message from peer
 *   p2p:cursor_moved        — Incoming cursor position from peer
 *   p2p:audio_state_changed — Peer or local audio mute state changed
 *   p2p:invite_expired      — Invite code TTL elapsed
 */

import React, { useState, useEffect, useRef } from 'react';
import '../p2p-collaborate.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { useTranslation } from '../i18n';
import './P2PCollaborateWorkspace.css';
import { P2PSharedDocumentEditor } from './P2PSharedDocumentEditor';

interface ChatMsg {
  message_id: string;
  sender_peer_id: string;
  channel: string;
  content: string;
  timestamp: string;
}

interface CursorState {
  peer_id: string;
  peer_abbrev: string;
  color: string;
  x: number;
  y: number;
}

interface TrustedPeer {
  peer_id: string;
  display_name: string;
  public_key: string;
}

interface AudioDevice {
  id: string;
  name: string;
}

interface ResourceRequest {
  requesting_peer_id: string;
  model_name: string;
  task_description: string;
  session_id: string;
}

export const P2PCollaborateWorkspace: React.FC = () => {
  const { t } = useTranslation();

  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [inviteCountdown, setInviteCountdown] = useState<number | null>(null);
  // tracks which invite code is active for ICE candidate publishing
  const activeInviteCodeRef = useRef<string | null>(null);
  // Web Audio context for playing peer audio
  const audioCtxRef = useRef<AudioContext | null>(null);
  const [sessionId] = useState(() => {
    let id = localStorage.getItem('p2p_session_id');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('p2p_session_id', id);
    }
    return id;
  });
  const [trustedPeers, setTrustedPeers] = useState<TrustedPeer[]>([]);
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState('0');
  const [cursors, setCursors] = useState<Record<string, CursorState>>({});
  const [humanMessages, setHumanMessages] = useState<ChatMsg[]>([]);
  const [agentMessages, setAgentMessages] = useState<ChatMsg[]>([]);
  const [humanInput, setHumanInput] = useState('');
  const [agentInput, setAgentInput] = useState('');
  const [pttActive, setPttActive] = useState(false);
  const [alwaysOn, setAlwaysOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resourceRequest, setResourceRequest] = useState<ResourceRequest | null>(null);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<'copying' | 'done' | null>(null);
  const cursorThrottleRef = useRef<number>(0);

  const showError = (msg: string) => {
    setError(msg);
    setTimeout(() => setError(null), 8000);
  };

  useEffect(() => {
    invoke<AudioDevice[]>('p2p_get_audio_devices')
      .then(setDevices)
      .catch(() => showError('Could not enumerate audio devices.'));

    invoke<TrustedPeer[]>('get_trusted_peers')
      .then(setTrustedPeers)
      .catch(() => showError('Could not load trusted peers.'));

    const unlisteners = [
      listen('p2p:connected', () => { setConnected(true); setConnecting(false); setInviteCountdown(null); }),
      listen('p2p:disconnected', () => { setConnected(false); setConnecting(false); }),
      listen<string>('p2p:invite_expired', () => {
        showError('Invite code expired. Generate a new one.');
        setInviteCode(null);
        setInviteCountdown(null);
        activeInviteCodeRef.current = null;
      }),
      // ── Nostr signaling events ──
      listen<{ msg_type: string; peer_id: string; data: string; invite_code: string }>('p2p:sdp_offer_received', async (e) => {
        // We are the joiner — received the host's SDP offer
        if (e.payload.invite_code !== activeInviteCodeRef.current) return;
        try {
          await invoke('decode_invite_code', { code: e.payload.invite_code });
          const answerSdp = await invoke<string>('webrtc_create_answer', { offerSdp: e.payload.data });
          await invoke('publish_sdp_answer', { inviteCode: e.payload.invite_code, sdpAnswer: answerSdp });
        } catch {
          setConnecting(false);
          showError('Could not complete connection. Check your internet connection and try again.');
        }
      }),
      listen<{ msg_type: string; peer_id: string; data: string; invite_code: string }>('p2p:sdp_answer_received', async (e) => {
        // We are the host — received the joiner's SDP answer
        if (e.payload.invite_code !== activeInviteCodeRef.current) return;
        try {
          await invoke('webrtc_set_remote_answer', { answerSdp: e.payload.data });
        } catch {
          showError('Connection negotiation failed. Ask your collaborator to try again.');
        }
      }),
      listen<{ msg_type: string; peer_id: string; data: string; invite_code: string }>('p2p:ice_candidate_received', async (e) => {
        if (e.payload.invite_code !== activeInviteCodeRef.current) return;
        await invoke('webrtc_add_ice_candidate', { candidateJson: e.payload.data }).catch(() => {});
      }),
      // Own ICE candidates gathered by WebRTC — publish to relay
      listen<string>('p2p:ice_candidate', async (e) => {
        const code = activeInviteCodeRef.current;
        if (!code) return;
        await invoke('publish_ice_candidate', { inviteCode: code, candidateJson: e.payload }).catch(() => {});
      }),
      // Peer audio chunks — play via Web Audio API (16kHz mono i16 PCM, base64 encoded)
      listen<string>('p2p:audio_chunk', (e) => {
        try {
          if (!audioCtxRef.current) {
            audioCtxRef.current = new AudioContext({ sampleRate: 16000 });
          }
          const ctx = audioCtxRef.current;
          const raw = atob(e.payload);
          const i16 = new Int16Array(raw.length / 2);
          for (let i = 0; i < i16.length; i++) {
            i16[i] = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
          }
          const f32 = Float32Array.from(i16, s => s / 32768.0);
          const buf = ctx.createBuffer(1, f32.length, 16000);
          buf.copyToChannel(f32, 0);
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(ctx.destination);
          src.start(ctx.currentTime);
        } catch {
          // audio playback errors are non-fatal
        }
      }),
      listen<ChatMsg>('p2p:human_message', (e) =>
        setHumanMessages((prev) => [...prev, e.payload])
      ),
      listen<ChatMsg>('p2p:agent_message', (e) =>
        setAgentMessages((prev) => [...prev, e.payload])
      ),
      listen<CursorState>('p2p:cursor_moved', (e) =>
        setCursors((prev) => ({ ...prev, [e.payload.peer_id]: e.payload }))
      ),
      listen<{ doc_id: string; session_id: string; title: string }>('p2p:create_doc', (e) => {
        if (e.payload.session_id === sessionId) {
          setActiveDocId(e.payload.doc_id);
        }
      }),
      listen<string>('p2p:resource_request', (e) => {
        try { setResourceRequest(JSON.parse(e.payload)); } catch {}
      }),
    ];

    return () => {
      unlisteners.forEach((p) => p.then((f) => f()));
    };
  }, [sessionId]);

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!connected) return;
    const now = Date.now();
    if (now - cursorThrottleRef.current < 16) return; // ~60fps
    cursorThrottleRef.current = now;
    invoke('broadcast_cursor_position', {
      x: e.clientX,
      y: e.clientY,
      workspaceId: 'p2p',
      filePath: '',
    }).catch(() => {}); // cursor errors are non-fatal
  };

  // Countdown timer for invite code expiry
  useEffect(() => {
    if (inviteCountdown === null || inviteCountdown <= 0) return;
    const timer = setTimeout(() => setInviteCountdown(v => (v !== null && v > 0 ? v - 1 : null)), 1000);
    return () => clearTimeout(timer);
  }, [inviteCountdown]);

  const generateInvite = async () => {
    try {
      setConnecting(false);
      // 1. Get 6-char invite code (stored in DB with 10-min TTL)
      const code = await invoke<string>('generate_invite_code');
      setInviteCode(code);
      activeInviteCodeRef.current = code;

      // 2. Create WebRTC offer on this machine
      const sdpOffer = await invoke<string>('webrtc_create_offer');

      // 3. Connect to Nostr relays
      await invoke('join_dht_room');

      // 4. Subscribe to events tagged with this invite code (to receive the answer)
      await invoke('subscribe_to_signaling', { inviteCode: code });

      // 5. Publish the SDP offer to the relay, tagged with the invite code
      await invoke('publish_sdp_offer', { inviteCode: code, sdpOffer });

      // 6. Start 10-minute countdown timer
      setInviteCountdown(600);
    } catch {
      showError('Could not create invite. Check your internet connection and try again.');
    }
  };

  const joinSession = async () => {
    if (!joinCode.trim()) return;
    const code = joinCode.trim().toUpperCase();
    try {
      setConnecting(true);
      activeInviteCodeRef.current = code;

      // 1. Connect to Nostr relays
      await invoke('join_dht_room');

      // 2. Subscribe to events for this invite code — the p2p:sdp_offer_received listener
      //    handles the rest (create answer → publish answer → ICE exchange)
      await invoke('subscribe_to_signaling', { inviteCode: code });

    } catch {
      setConnecting(false);
      showError('Could not join session. Check the code and your internet connection.');
    }
  };

  const connectToPeer = async (peerId: string) => {
    try {
      await invoke('connect_to_trusted_peer', { peerId });
    } catch {
      showError('Could not connect to peer. They may be offline or unreachable.');
    }
  };

  const handleCreateDoc = async () => {
    try {
      const doc = await invoke<{ doc_id: string }>('create_shared_document', {
        sessionId,
        title: 'New Shared Document',
      });
      setActiveDocId(doc.doc_id);
    } catch {
      showError('Could not create shared document. Make sure you are connected to a peer.');
    }
  };

  const handleSyncToLocal = async () => {
    try {
      const selectedPath = await open({
        directory: true,
        multiple: false,
        title: 'Select Destination Folder for Sync',
      });
      if (selectedPath) {
        setSyncStatus('copying');
        await invoke('sync_sandbox_to_guest_local', {
          sessionId,
          localPath: selectedPath,
        });
        setSyncStatus('done');
        setTimeout(() => setSyncStatus(null), 3000);
      }
    } catch (e: any) {
      showError('Sync failed. Check that the destination folder is writable.');
      setSyncStatus(null);
    }
  };

  const sendHuman = async () => {
    if (!humanInput.trim()) return;
    try {
      await invoke('send_human_message', { sessionId, content: humanInput.trim() });
      setHumanInput('');
    } catch {
      showError('Message could not be sent. Check your connection and try again.');
    }
  };

  const sendAgent = async () => {
    if (!agentInput.trim()) return;
    try {
      await invoke('send_agent_message', { sessionId, content: agentInput.trim() });
      setAgentInput('');
    } catch {
      showError('Agent prompt could not be sent. Check your connection and try again.');
    }
  };

  const handleDeviceChange = async (id: string) => {
    setSelectedDevice(id);
    await invoke('set_audio_device', { deviceId: id }).catch(() =>
      showError('Could not set audio device.')
    );
  };

  const handlePttMouseDown = () => {
    invoke('enable_ptt_audio').catch(() => showError('Could not start microphone.'));
    setPttActive(true);
  };

  const handlePttMouseUp = () => {
    if (!alwaysOn) {
      invoke('disable_ptt_audio').catch(() => {});
      setPttActive(false);
    }
  };

  const handleAlwaysOnToggle = async (checked: boolean) => {
    setAlwaysOn(checked);
    await invoke('set_audio_mode', { mode: checked ? 'always_on' : 'push_to_talk' });
    if (checked) {
      await invoke('enable_ptt_audio').catch(() => showError('Could not start microphone.'));
      setPttActive(true);
    } else {
      await invoke('disable_ptt_audio').catch(() => {});
      setPttActive(false);
    }
  };

  const handleGrantResource = async () => {
    if (!resourceRequest) return;
    try {
      await invoke('grant_peer_resource', { sessionId: resourceRequest.session_id });
    } catch { showError('Could not grant resource access. Try again.'); }
    setResourceRequest(null);
  };

  const handleDenyResource = async () => {
    if (!resourceRequest) return;
    try {
      await invoke('deny_peer_resource', { sessionId: resourceRequest.session_id });
    } catch { /* denial failure is non-fatal */ }
    setResourceRequest(null);
  };

  return (
    <div className="p2p-workspace-container" onMouseMove={handleMouseMove}>

      {/* Error Toast */}
      {error && (
        <div className="p2p-error-toast" role="alert">
          {error}
        </div>
      )}

      {/* Resource Consent Modal */}
      {resourceRequest && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000 }}>
          <div style={{ background: 'var(--bg-color, #1e1e2e)', border: '1px solid var(--border-color, #444)', borderRadius: 10, padding: '2rem', maxWidth: 420, width: '90%', boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}>
            <h3 style={{ margin: '0 0 1rem', fontSize: '1.1rem' }}>{t('p2p.resourceRequestTitle', 'Resource Sharing Request')}</h3>
            <p style={{ margin: '0 0 0.5rem', fontSize: '0.9rem', color: 'var(--text-secondary, #aaa)' }}>
              Peer <strong style={{ color: 'var(--text-color, #fff)' }}>{resourceRequest.requesting_peer_id.slice(0, 12)}…</strong> wants to use your local model:
            </p>
            <div style={{ background: 'rgba(255,255,255,0.05)', borderRadius: 6, padding: '0.75rem 1rem', margin: '0.75rem 0', fontFamily: 'monospace', fontSize: '0.9rem' }}>
              {resourceRequest.model_name}
            </div>
            <p style={{ margin: '0 0 1.5rem', fontSize: '0.8rem', color: 'var(--text-secondary, #aaa)' }}>
              Task: {resourceRequest.task_description}
            </p>
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button
                onClick={handleDenyResource}
                style={{ padding: '0.5rem 1.25rem', borderRadius: 6, border: '1px solid var(--border-color, #444)', background: 'transparent', color: 'var(--text-color, #fff)', cursor: 'pointer', fontSize: '0.9rem' }}
              >
                {t('p2p.deny', 'Deny')}
              </button>
              <button
                onClick={handleGrantResource}
                style={{ padding: '0.5rem 1.25rem', borderRadius: 6, border: 'none', background: 'var(--accent-color, #3b82f6)', color: '#fff', cursor: 'pointer', fontSize: '0.9rem', fontWeight: 600 }}
              >
                {t('p2p.allow', 'Allow')}
              </button>
            </div>
          </div>
        </div>
      )}

      <header className="p2p-header">
        <h2>{t('p2p.title')}</h2>
        <div className="p2p-status-bar">
          <div className={`status-dot ${connected ? 'green' : 'red'}`} />
          <span>{connected ? t('p2p.connected') : t('p2p.disconnected')}</span>
        </div>
      </header>

      <main className="p2p-main">
        <aside className="p2p-sidebar">
          {/* Start Session */}
          <div className="p2p-panel">
            <h3>{t('p2p.startSession')}</h3>
            <button onClick={generateInvite} disabled={connected || connecting}>
              {t('p2p.generateCode')}
            </button>
            {inviteCode && !connected && (
              <div className="invite-code-block">
                <strong className="invite-code-text">{inviteCode}</strong>
                {inviteCountdown !== null && (
                  <p className={`invite-code-ttl${inviteCountdown < 60 ? ' invite-code-ttl--urgent' : ''}`}>
                    {t('p2p.expiresIn', 'Expires in')} {Math.floor(inviteCountdown / 60)}:{String(inviteCountdown % 60).padStart(2, '0')}
                  </p>
                )}
                <p className="invite-code-hint muted">{t('p2p.shareHint', 'Share this code with your collaborator')}</p>
                {connecting && <p className="muted" style={{ fontSize: '0.8rem' }}>{t('p2p.waitingForPeer', 'Waiting for peer…')}</p>}
              </div>
            )}
          </div>

          {/* Join Session */}
          <div className="p2p-panel">
            <h3>{t('p2p.joinSession')}</h3>
            <div className="input-group">
              <input
                type="text"
                placeholder={t('p2p.codePlaceholder')}
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                onKeyDown={(e) => e.key === 'Enter' && joinSession()}
                maxLength={6}
                disabled={connected || connecting}
              />
              <button onClick={joinSession} disabled={connected || connecting || !joinCode.trim()}>
                {connecting ? t('p2p.connecting', 'Connecting…') : t('p2p.joinBtn')}
              </button>
            </div>
          </div>

          {/* Friend List */}
          <div className="p2p-panel">
            <h3>{t('p2p.friendList')}</h3>
            {trustedPeers.length === 0 ? (
              <p className="muted">{t('p2p.noTrustedPeers')}</p>
            ) : (
              <ul className="peer-list">
                {trustedPeers.map((p) => (
                  <li key={p.peer_id} className="peer-list-item">
                    <span>{p.display_name}</span>
                    <button onClick={() => connectToPeer(p.peer_id)}>
                      {t('p2p.connectBtn')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Shared Documents */}
          <div className="p2p-panel">
            <h3>{t('p2p.sharedDocs', 'Shared Documents')}</h3>
            <button onClick={handleCreateDoc} disabled={!connected}>
              + {t('p2p.newDoc', 'New Document')}
            </button>
          </div>

          {/* Sync to Local */}
          <div className="p2p-panel">
            <h3>{t('p2p.workspaceSync', 'Workspace Sync')}</h3>
            <button onClick={handleSyncToLocal} disabled={!connected}>
              {t('p2p.syncBtn', 'Sync to My Machine')}
            </button>
            {syncStatus && (
              <p className="muted" style={{ marginTop: '0.5rem', fontSize: '0.85rem' }}>
                {syncStatus === 'copying' ? t('p2p.syncCopying', 'Copying files…') : t('p2p.syncDone', 'Sync complete!')}
              </p>
            )}
          </div>
        </aside>

        <section className="p2p-chat-area">
          {activeDocId && (
            <P2PSharedDocumentEditor
              sessionId={sessionId}
              docId={activeDocId}
              onClose={() => setActiveDocId(null)}
            />
          )}
          {/* Human Chat — NEVER exposed to agent context */}
          <div className="chat-box human-chat">
            <div className="chat-header">
              <span>👤</span> {t('p2p.humanChat')}
            </div>
            <div className="chat-messages">
              {humanMessages.map((m) => (
                <div key={m.message_id} className="chat-message">
                  <span className="chat-sender">{m.sender_peer_id.slice(0, 8)}</span>
                  <span className="chat-content">{m.content}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Agent Chat */}
          <div className="chat-box agent-chat">
            <div className="chat-header">
              <span>🤖</span> {t('p2p.agentChat')}
            </div>
            <div className="chat-messages">
              {agentMessages.map((m) => (
                <div key={m.message_id} className="chat-message">
                  <span className="chat-sender">{m.sender_peer_id.slice(0, 8)}</span>
                  <span className="chat-content">{m.content}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="p2p-footer">
        {/* Human prompt — routes to human channel only */}
        <div className="input-group">
          <input
            type="text"
            placeholder={t('p2p.humanPlaceholder')}
            value={humanInput}
            onChange={(e) => setHumanInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && sendHuman()}
          />
          <button onClick={sendHuman}>{t('p2p.send')}</button>
        </div>

        {/* Agent prompt — routes to agent channel */}
        <div className="input-group">
          <input
            type="text"
            placeholder={t('p2p.agentPlaceholder')}
            value={agentInput}
            onChange={(e) => setAgentInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && sendAgent()}
          />
          <button onClick={sendAgent}>{t('p2p.askAgent')}</button>
        </div>

        {/* Audio controls */}
        <div className="audio-controls">
          <select
            title="Audio Device"
            value={selectedDevice}
            onChange={(e) => handleDeviceChange(e.target.value)}
          >
            {devices.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>

          <button
            className={`ptt-btn ${pttActive ? 'active' : 'muted'}`}
            onMouseDown={handlePttMouseDown}
            onMouseUp={handlePttMouseUp}
            onTouchStart={handlePttMouseDown}
            onTouchEnd={handlePttMouseUp}
          >
            {pttActive ? '🎤' : '🔇'} {t('p2p.holdToTalk')}
          </button>

          <label className="always-on-label">
            <input
              type="checkbox"
              checked={alwaysOn}
              onChange={(e) => handleAlwaysOnToggle(e.target.checked)}
            />
            {t('p2p.alwaysOn')}
          </label>
        </div>
      </footer>

      {/* Peer cursor overlay — fixed position, full-app coverage */}
      {Object.values(cursors).map((c) => (
        <div
          key={c.peer_id}
          className="peer-cursor"
          style={{
            position: 'fixed',
            left: 0,
            top: 0,
            transform: `translate(${c.x}px, ${c.y}px)`,
            color: c.color,
            pointerEvents: 'none',
            zIndex: 9999,
          }}
        >
          <div className="cursor-pointer">▲</div>
          <div className="cursor-label" style={{ background: c.color }}>
            {c.peer_abbrev}
          </div>
        </div>
      ))}
    </div>
  );
};

export default P2PCollaborateWorkspace;
