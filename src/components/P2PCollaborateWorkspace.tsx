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

import React, { useState, useEffect, useRef, useCallback } from 'react';
import '../p2p-collaborate.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { useTranslation } from '../i18n';
import './P2PCollaborateWorkspace.css';
import { P2PSharedDocumentEditor } from './P2PSharedDocumentEditor';
import P2PModelBar from './P2PModelBar';
import type { ModelRecord } from '../types/models';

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

interface LanPeerInfo {
  peer_id: string;
  public_key: string;
  addresses: string[];
  sdp_port: number;
}

interface ReconnectRequest {
  from_peer_id: string;
  invite_code: string;
  sdp_offer: string;
}

interface RelayAttempt {
  url: string;
  added: boolean;
  error: string | null;
}

interface P2PSignalingStatus {
  mode: string;
  status: string;
  connected: boolean;
  relay_ready: boolean;
  degraded: boolean;
  relays_configured: number;
  relays_added: number;
  subscription_ready: boolean;
  relay_attempts: RelayAttempt[];
  last_error: string | null;
  privacy_note: string;
}

interface WanNetworkScenario {
  scenario: string;
  supported: boolean;
  requires_turn: boolean;
  expected_behavior: string;
}

interface P2PWanNatStatus {
  mode: string;
  stun_servers: string[];
  turn_configured: boolean;
  supported_summary: string;
  failure_summary: string;
  scenarios: WanNetworkScenario[];
}

interface P2PWanTraversalFailure {
  mode: string;
  ice_state: string;
  peer_connection_state: string | null;
  turn_required: boolean;
  message: string;
}

export const P2PCollaborateWorkspace: React.FC = () => {
  const { t } = useTranslation();

  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [inviteCountdown, setInviteCountdown] = useState<number | null>(null);
  const activeInviteCodeRef = useRef<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // ── Resizable panels ───────────────────────────────────────────────────────
  const [sidebarW, setSidebarW] = useState(270);
  const [humanFraction, setHumanFraction] = useState(0.5);
  const chatAreaRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<'sidebar' | 'chat' | null>(null);
  const dragOriginX = useRef(0);
  const dragOriginVal = useRef(0);
  const chatAreaWidthAtDrag = useRef(0);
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
  const [showDevicePicker, setShowDevicePicker] = useState(false);
  const [agentRunning, setAgentRunning] = useState(false);
  const [selectedModels, setSelectedModels] = useState<ModelRecord[]>([]);
  const [resourceRequest, setResourceRequest] = useState<ResourceRequest | null>(null);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<'copying' | 'done' | null>(null);
  const [latency, setLatency] = useState<number | null>(null);
  const [peerFound, setPeerFound] = useState(false);
  const [reconnectRequest, setReconnectRequest] = useState<ReconnectRequest | null>(null);
  const [peerMuted, setPeerMuted] = useState(false);
  const [signalingStatus, setSignalingStatus] = useState<P2PSignalingStatus | null>(null);
  const [wanNatStatus, setWanNatStatus] = useState<P2PWanNatStatus | null>(null);
  const [wanFailure, setWanFailure] = useState<P2PWanTraversalFailure | null>(null);
  const cursorThrottleRef = useRef<number>(0);

  const showError = (msg: string) => {
    setError(msg);
    setTimeout(() => setError(null), 8000);
  };

  const refreshSignalingStatus = useCallback(async () => {
    try {
      const status = await invoke<P2PSignalingStatus>('get_p2p_signaling_status');
      setSignalingStatus(status);
      return status;
    } catch {
      return null;
    }
  }, []);

  const relayErrorMessage = (fallback: string, err: unknown) => {
    const detail = String(err || '').trim();
    return detail ? `${fallback} ${detail}` : fallback;
  };

  const refreshWanNatStatus = useCallback(async () => {
    try {
      const status = await invoke<P2PWanNatStatus>('get_p2p_wan_nat_status');
      setWanNatStatus(status);
      return status;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    invoke<AudioDevice[]>('p2p_get_audio_devices')
      .then(setDevices)
      .catch(() => showError('Could not enumerate audio devices.'));

    invoke<TrustedPeer[]>('get_trusted_peers')
      .then(setTrustedPeers)
      .catch(() => showError('Could not load trusted peers.'));

    refreshSignalingStatus();
    refreshWanNatStatus();

    const unlisteners = [
      listen<P2PSignalingStatus>('p2p:signaling_status', (e) => {
        setSignalingStatus(e.payload);
      }),
      listen<P2PWanTraversalFailure>('p2p:wan_nat_traversal_failed', (e) => {
        setWanFailure(e.payload);
        setConnected(false);
        setConnecting(false);
        setPeerFound(false);
        showError(e.payload.message);
      }),
      listen('p2p:connected', () => {
        setConnected(true);
        setConnecting(false);
        setPeerFound(false);
        setWanFailure(null);
        setInviteCountdown(null);
        // COE-6-5: announce peer join
        if (localStorage.getItem('coe_active') === 'true') {
          window.dispatchEvent(new CustomEvent('coe:peer_event', { detail: { type: 'connected' } }));
        }
      }),
      listen('p2p:disconnected', () => {
        setConnected(false);
        setConnecting(false);
        setPeerFound(false);
        setLatency(null);
        setPeerMuted(false);
        // COE-6-5: announce peer leave
        if (localStorage.getItem('coe_active') === 'true') {
          window.dispatchEvent(new CustomEvent('coe:peer_event', { detail: { type: 'disconnected' } }));
        }
        // Clean up any LAN SDP entries for the current invite code
        const code = activeInviteCodeRef.current;
        if (code) {
          invoke('cleanup_lan_sdp', { inviteCode: code }).catch(() => {});
        }
      }),
      listen<string>('p2p:invite_expired', () => {
        showError('Invite code expired. Generate a new one.');
        const code = activeInviteCodeRef.current;
        if (code) {
          invoke('cleanup_lan_sdp', { inviteCode: code }).catch(() => {});
        }
        setInviteCode(null);
        setInviteCountdown(null);
        activeInviteCodeRef.current = null;
      }),
      // ── Nostr signaling events ──
      listen<{ msg_type: string; peer_id: string; data: string; invite_code: string }>('p2p:sdp_offer_received', async (e) => {
        // We are the joiner — received the host's SDP offer via Nostr (not reconnect path)
        if (e.payload.invite_code !== activeInviteCodeRef.current) return;
        setPeerFound(true);
        try {
          await invoke('decode_invite_code', { code: e.payload.invite_code });
          const answerSdp = await invoke<string>('webrtc_create_answer', { offerSdp: e.payload.data });
          await invoke('publish_sdp_answer', { inviteCode: e.payload.invite_code, sdpAnswer: answerSdp });
        } catch {
          setConnecting(false);
          setPeerFound(false);
          showError('Could not complete connection. Check your internet connection and try again.');
        }
      }),
      listen<{ msg_type: string; peer_id: string; data: string; invite_code: string }>('p2p:sdp_answer_received', async (e) => {
        // We are the host — received the joiner's SDP answer
        if (e.payload.invite_code !== activeInviteCodeRef.current) return;
        setPeerFound(true);
        try {
          await invoke('webrtc_set_remote_answer', { answerSdp: e.payload.data });
        } catch {
          setPeerFound(false);
          showError('Connection negotiation failed. Ask your collaborator to try again.');
        }
      }),
      // Latency measurement from ping/pong
      listen<number>('p2p:latency', (e) => setLatency(e.payload)),
      // Peer mute state from DataChannel notification
      listen<{active: boolean}>('p2p:peer_audio_state', (e) => {
        setPeerMuted(!e.payload.active);
      }),
      // Trusted peer reconnect request
      listen<string>('p2p:reconnect_request', (e) => {
        try { setReconnectRequest(JSON.parse(e.payload)); } catch {}
      }),
      listen<{ msg_type: string; peer_id: string; data: string; invite_code: string }>('p2p:ice_candidate_received', async (e) => {
        if (e.payload.invite_code !== activeInviteCodeRef.current) return;
        await invoke('webrtc_add_ice_candidate', { candidateJson: e.payload.data }).catch(() => {});
      }),
      // Own ICE candidates gathered by WebRTC — publish to relay
      listen<string>('p2p:ice_candidate', async (e) => {
        const code = activeInviteCodeRef.current;
        if (!code) return;
        try {
          await invoke('publish_ice_candidate', { inviteCode: code, candidateJson: e.payload });
        } catch (iceError) {
          await refreshSignalingStatus();
          showError(relayErrorMessage('Could not publish a WebRTC ICE candidate through relay signaling.', iceError));
        }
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
  }, [sessionId, refreshSignalingStatus, refreshWanNatStatus]);

  const startResize = (which: 'sidebar' | 'chat') => (e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = which;
    dragOriginX.current = e.clientX;
    dragOriginVal.current = which === 'sidebar' ? sidebarW : humanFraction;
    if (which === 'chat' && chatAreaRef.current) {
      chatAreaWidthAtDrag.current = chatAreaRef.current.getBoundingClientRect().width;
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    // Cursor broadcast for peer overlay
    if (connected) {
      const now = Date.now();
      if (now - cursorThrottleRef.current >= 16) {
        cursorThrottleRef.current = now;
        invoke('broadcast_cursor_position', { x: e.clientX, y: e.clientY, workspaceId: 'p2p', filePath: '' }).catch(() => {});
      }
    }
    // Panel resize
    if (!dragging.current) return;
    const dx = e.clientX - dragOriginX.current;
    if (dragging.current === 'sidebar') {
      setSidebarW(Math.max(200, Math.min(480, dragOriginVal.current + dx)));
    } else {
      const totalW = chatAreaWidthAtDrag.current;
      if (totalW <= 0) return;
      setHumanFraction(Math.max(0.2, Math.min(0.8, dragOriginVal.current + dx / totalW)));
    }
  };

  const stopResize = () => { dragging.current = null; };

  // Countdown timer for invite code expiry
  useEffect(() => {
    if (inviteCountdown === null || inviteCountdown <= 0) return;
    const timer = setTimeout(() => setInviteCountdown(v => (v !== null && v > 0 ? v - 1 : null)), 1000);
    return () => clearTimeout(timer);
  }, [inviteCountdown]);

  useEffect(() => {
    if (!connecting || connected || !peerFound) return;
    const timer = setTimeout(() => {
      if (!connected) {
        const fallback = wanNatStatus?.failure_summary ||
          'WebRTC could not establish a direct peer-to-peer path with STUN only. This network likely requires TURN relay support.';
        const failure: P2PWanTraversalFailure = {
          mode: wanNatStatus?.mode || 'stun_only_direct_webrtc_no_turn',
          ice_state: 'timeout',
          peer_connection_state: null,
          turn_required: true,
          message: fallback,
        };
        setWanFailure(failure);
        setConnecting(false);
        setPeerFound(false);
        showError(fallback);
      }
    }, 45_000);
    return () => clearTimeout(timer);
  }, [connecting, connected, peerFound, wanNatStatus]);

  // Pre-warm newly selected local Ollama models so they load while the user types.
  const prevP2PModelsRef = useRef<ModelRecord[]>([]);
  useEffect(() => {
    const prevIds = new Set(prevP2PModelsRef.current.map(m => m.id));
    selectedModels.forEach(model => {
      if (prevIds.has(model.id)) return;
      if (model.provider_type === 'ollama' || model.source_class === 'local_llm') {
        if (model.model_name) {
          invoke('prewarm_ollama_model', { modelName: model.model_name }).catch(() => {});
        }
      }
    });
    prevP2PModelsRef.current = selectedModels;
  }, [selectedModels]);


  const generateInvite = async () => {
    try {
      setConnecting(false);
      // 1. Get high-entropy invite code (stored in DB with 10-min TTL)
      const code = await invoke<string>('generate_invite_code');
      activeInviteCodeRef.current = code;

      // 2. Create WebRTC offer on this machine
      const sdpOffer = await invoke<string>('webrtc_create_offer');

      // 3. Connect to Nostr relays
      await invoke('join_dht_room');

      // 4. Subscribe to events tagged with this invite code (to receive the answer)
      await invoke('subscribe_to_signaling', { inviteCode: code });

      // 5. Publish the SDP offer to the relay, tagged with the invite code
      await invoke('publish_sdp_offer', { inviteCode: code, sdpOffer });

      // 5b. Register offer with LAN server so same-network peers can skip Nostr
      invoke('register_lan_sdp_offer', { inviteCode: code, sdpOffer }).catch(() => {});

      // 6. Start 10-minute countdown timer
      setInviteCode(code);
      setInviteCountdown(600);
      await refreshSignalingStatus();
    } catch (e) {
      setConnecting(false);
      setInviteCode(null);
      activeInviteCodeRef.current = null;
      await refreshSignalingStatus();
      showError(relayErrorMessage('Could not create invite. Public relay signaling is required for full P2P negotiation.', e));
    }
  };

  const joinSession = async () => {
    if (!joinCode.trim()) return;
    const code = joinCode.trim().toUpperCase();
    try {
      setConnecting(true);
      activeInviteCodeRef.current = code;

      // Try LAN fast path first — check discovered mDNS peers for this invite code
      try {
        const lanPeers = await invoke<LanPeerInfo[]>('get_discovered_lan_peers');
        for (const peer of lanPeers) {
          if (peer.sdp_port === 0 || peer.addresses.length === 0) continue;
          for (const addr of peer.addresses) {
            const offerSdp = await invoke<string | null>('fetch_lan_sdp_offer', {
              host: addr,
              port: peer.sdp_port,
              inviteCode: code,
            });
            if (offerSdp) {
              // LAN path: answer the offer and post answer to LAN server + Nostr.
              // LAN server is used for low-latency delivery to the host's local HTTP poller.
              // Nostr publish is required because the host ONLY listens for p2p:sdp_answer_received
              // from Nostr — it never polls poll_lan_sdp_answer. Without this, the host never
              // receives the SDP answer and the WebRTC negotiation hangs.
              setPeerFound(true);
              const answerSdp = await invoke<string>('webrtc_create_answer', { offerSdp });
              await invoke('post_lan_sdp_answer', {
                host: addr,
                port: peer.sdp_port,
                inviteCode: code,
                sdpAnswer: answerSdp,
              });
              try {
                // Connect to Nostr so ICE candidates and answer both route correctly
                await invoke('join_dht_room');
                await invoke('subscribe_to_signaling', { inviteCode: code });
                // Publish answer via Nostr so the host receives it through its sdp_answer listener
                await invoke('publish_sdp_answer', { inviteCode: code, sdpAnswer: answerSdp });
                await refreshSignalingStatus();
              } catch (relayError) {
                await refreshSignalingStatus();
                setConnecting(false);
                setPeerFound(false);
                showError(relayErrorMessage('LAN offer found, but public relay signaling is unavailable. Full negotiation still requires relay delivery for the SDP answer and ICE candidates.', relayError));
              }
              return;
            }
          }
        }
      } catch { /* LAN check failed — fall through to Nostr */ }

      // Nostr path: subscribe and wait for p2p:sdp_offer_received
      await invoke('join_dht_room');
      await invoke('subscribe_to_signaling', { inviteCode: code });
      await refreshSignalingStatus();

    } catch (e) {
      setConnecting(false);
      await refreshSignalingStatus();
      showError(relayErrorMessage('Could not join session. Public relay signaling is required when LAN fast path is unavailable.', e));
    }
  };

  const connectToPeer = async (peerId: string) => {
    try {
      // Validate peer is trusted (Rust checks DB)
      await invoke('connect_to_trusted_peer', { peerId });
      setConnecting(true);

      // Generate invite + WebRTC offer (same as normal invite flow)
      const code = await invoke<string>('generate_invite_code');
      const sdpOffer = await invoke<string>('webrtc_create_offer');
      activeInviteCodeRef.current = code;

      // Connect to Nostr + subscribe to signaling for this code
      await invoke('join_dht_room');
      await invoke('subscribe_to_signaling', { inviteCode: code });
      await invoke('publish_sdp_offer', { inviteCode: code, sdpOffer });
      await refreshSignalingStatus();

      // Register on LAN server for same-network path
      invoke('register_lan_sdp_offer', { inviteCode: code, sdpOffer }).catch(() => {});

      // Send targeted reconnect_request directly to the peer via Nostr
      await invoke('send_reconnect_request', {
        targetPeerId: peerId,
        inviteCode: code,
        sdpOffer,
      });
    } catch (e) {
      setConnecting(false);
      await refreshSignalingStatus();
      showError(relayErrorMessage('Could not connect to peer. Public relay signaling is required for trusted-peer reconnect.', e));
    }
  };

  const handleAcceptReconnect = async () => {
    if (!reconnectRequest) return;
    const req = reconnectRequest;
    setReconnectRequest(null);
    try {
      setConnecting(true);
      activeInviteCodeRef.current = req.invite_code;
      // The SDP offer is bundled in the reconnect_request — no need to wait for Nostr event
      const answerSdp = await invoke<string>('webrtc_create_answer', { offerSdp: req.sdp_offer });
      await invoke('join_dht_room');
      await invoke('subscribe_to_signaling', { inviteCode: req.invite_code });
      await invoke('publish_sdp_answer', { inviteCode: req.invite_code, sdpAnswer: answerSdp });
      setPeerFound(true);
    } catch {
      setConnecting(false);
      showError('Could not accept reconnection. Try again.');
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
      const selectedPath = await invoke<string | null>('pick_sync_target', {
        sessionId,
        copyExisting: true,
      });
      if (selectedPath) {
        setSyncStatus('copying');
        setSyncStatus('done');
        setTimeout(() => setSyncStatus(null), 3000);
      }
    } catch (_e: any) {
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
    if (selectedModels.length === 0) {
      showError('Select at least one model in the bar above before prompting the agent.');
      return;
    }
    const prompt = agentInput.trim();
    setAgentInput('');

    const userMsg: ChatMsg = {
      message_id: crypto.randomUUID(),
      sender_peer_id: 'me',
      channel: 'agent',
      content: prompt,
      timestamp: new Date().toISOString(),
    };
    setAgentMessages(prev => [...prev, userMsg]);

    // Broadcast to peer (fire-and-forget — must not block local inference)
    invoke('send_agent_message', { sessionId, content: prompt }).catch(() => {});

    try {
      const agentSessionId = crypto.randomUUID();
      const challenge = await invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
        'issue_antigravity_challenge', { sessionId: agentSessionId }
      );
      const complianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
        acknowledged: true,
        nonce: challenge.nonce,
        antigravity_hash: challenge.antigravity_hash,
        session_id: agentSessionId,
        timestamp: new Date().toISOString(),
      });

      setAgentRunning(true);
      let completedCount = 0;

      // Await all listeners before firing execute_prompt to avoid a race where
      // stream events for later models arrive before their listeners are registered.
      await Promise.all(selectedModels.map(async (model) => {
        let acc = '';
        const unsubChunk = await listen<{ chunk: string }>(`stream:chunk:${agentSessionId}:${model.id}`, e => {
          acc += e.payload.chunk;
        });
        const unsubDone = await listen(`stream:done:${agentSessionId}:${model.id}`, () => {
          completedCount++;
          if (acc.trim()) {
            const reply: ChatMsg = {
              message_id: crypto.randomUUID(),
              sender_peer_id: `agent:${model.display_name}`,
              channel: 'agent',
              content: acc,
              timestamp: new Date().toISOString(),
            };
            setAgentMessages(prev => [...prev, reply]);
            invoke('send_agent_message', { sessionId, content: `[${model.display_name}] ${acc}` }).catch(() => {});
          }
          if (completedCount >= selectedModels.length) setAgentRunning(false);
          unsubChunk();
          unsubDone();
        });
        await listen(`stream:error:${agentSessionId}:${model.id}`, () => {
          completedCount++;
          if (completedCount >= selectedModels.length) setAgentRunning(false);
          unsubChunk();
          unsubDone();
        });
      }));

      await invoke('execute_prompt', {
        input: {
          prompt,
          model_ids: selectedModels.map(m => m.id),
          model_instances: selectedModels.map(m => ({ id: m.id, count: 1 })),
          context_files: null,
          images: null,
          session_id: agentSessionId,
          compliance_block: complianceBlock,
          conversation_id: null,
          system_prompt_override: null,
          project_id: null,
          referenced_conversation_ids: null,
          history_depth_override: 0,
        }
      });
    } catch (err: any) {
      setAgentRunning(false);
      const detail = typeof err === 'string' ? err : (err?.message ?? String(err));
      showError(detail || 'Agent prompt could not be sent. Check your connection and try again.');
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
    <div
      className={`p2p-workspace-container${dragging.current ? ' p2p-resizing' : ''}`}
      onMouseMove={handleMouseMove}
      onMouseUp={stopResize}
      onMouseLeave={stopResize}
    >

      {/* Error Toast */}
      {error && (
        <div className="p2p-error-toast" role="alert">
          <span>{error}</span>
          <button
            className="p2p-error-retry-btn"
            onClick={() => {
              setError(null);
              setConnecting(false);
              setPeerFound(false);
            }}
            aria-label="Dismiss and try again"
          >
            Try Again
          </button>
        </div>
      )}

      {/* Resource Consent Modal */}
      {resourceRequest && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000 }}>
          <div style={{ background: '#1a1a2e', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 12, padding: '1.75rem', maxWidth: 420, width: '90%', boxShadow: '0 12px 40px rgba(0,0,0,0.6)' }}>
            <h3 style={{ margin: '0 0 1rem', fontSize: '1.05rem' }}>{t('p2p.resourceRequestTitle', 'Resource Sharing Request')}</h3>
            <p style={{ margin: '0 0 0.5rem', fontSize: '0.88rem', color: 'rgba(255,255,255,0.6)' }}>
              Peer <strong style={{ color: '#fff' }}>{resourceRequest.requesting_peer_id.slice(0, 12)}…</strong> wants to use your local model:
            </p>
            <div style={{ background: 'rgba(255,255,255,0.05)', borderRadius: 7, padding: '0.65rem 1rem', margin: '0.75rem 0', fontFamily: 'monospace', fontSize: '0.88rem' }}>
              {resourceRequest.model_name}
            </div>
            <p style={{ margin: '0 0 1.5rem', fontSize: '0.8rem', color: 'rgba(255,255,255,0.5)' }}>
              Task: {resourceRequest.task_description}
            </p>
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button onClick={handleDenyResource} style={{ padding: '0.5rem 1.25rem', borderRadius: 7, border: '1px solid rgba(255,255,255,0.15)', background: 'transparent', color: '#fff', cursor: 'pointer' }}>
                {t('p2p.deny', 'Deny')}
              </button>
              <button onClick={handleGrantResource} style={{ padding: '0.5rem 1.25rem', borderRadius: 7, border: 'none', background: '#3b82f6', color: '#fff', cursor: 'pointer', fontWeight: 600 }}>
                {t('p2p.allow', 'Allow')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reconnect Request Banner */}
      {reconnectRequest && (
        <div style={{ position: 'fixed', top: '60px', left: '50%', transform: 'translateX(-50%)', background: '#1a1a2e', border: '1px solid rgba(91,110,245,0.5)', borderRadius: 8, padding: '0.7rem 1.25rem', zIndex: 9998, display: 'flex', alignItems: 'center', gap: '1rem', boxShadow: '0 4px 20px rgba(0,0,0,0.5)', fontSize: '0.88rem' }}>
          <span><strong>{reconnectRequest.from_peer_id.slice(0, 12)}…</strong> {t('p2p.reconnectTitle', 'wants to reconnect')}</span>
          <button onClick={handleAcceptReconnect} style={{ padding: '0.35rem 0.9rem', borderRadius: 6, border: 'none', background: '#3b82f6', color: '#fff', cursor: 'pointer', fontWeight: 600 }}>
            {t('p2p.accept', 'Accept')}
          </button>
          <button onClick={() => setReconnectRequest(null)} style={{ padding: '0.35rem 0.9rem', borderRadius: 6, border: '1px solid rgba(255,255,255,0.15)', background: 'transparent', color: '#fff', cursor: 'pointer' }}>
            {t('p2p.ignore', 'Ignore')}
          </button>
        </div>
      )}

      {/* ── Model Bar (same layout as Chat) ── */}
      <P2PModelBar
        onModelsChange={setSelectedModels}
        statusLabel={
          <div className="p2p-status-bar">
            <div className={`status-dot ${connected ? 'green' : (peerFound || connecting) ? 'yellow' : 'red'}`} />
            <span>
              {connected
                ? `${t('p2p.connected')}${latency !== null ? ` · ${latency}ms` : ''}`
                : peerFound
                  ? t('p2p.negotiating', 'Peer found — negotiating…')
                  : connecting
                    ? t('p2p.connecting', 'Connecting…')
                    : t('p2p.disconnected')
              }
            </span>
          </div>
        }
      />

      {/* ── Main: sidebar + resize handle + chat panels ── */}
      <main className="p2p-main">

        {/* Sidebar */}
        <aside className="p2p-sidebar" style={{ width: sidebarW }}>

          <div className="p2p-sidebar-title">{t('p2p.title')}</div>

          <div className="p2p-sidebar-section-label">Connect</div>

          <div className="p2p-panel">
            <h3>Signaling</h3>
            <p className="muted" style={{ marginTop: 0 }}>
              P2P Collaborate requires outbound WebSocket access to public or configured Nostr relays for invite signaling.
            </p>
            <p className="muted" style={{ marginTop: 0 }}>
              {signalingStatus?.relay_ready
                ? signalingStatus.degraded
                  ? `Relay signaling degraded: ${signalingStatus.relays_added}/${signalingStatus.relays_configured} relays available.`
                  : `Relay signaling ready: ${signalingStatus.relays_added}/${signalingStatus.relays_configured} relays available.`
                : signalingStatus?.status === 'not_started'
                  ? 'Public relay signaling not started. LAN peer discovery is local-only, but full invite negotiation uses Nostr relays.'
                  : `Relay signaling unavailable: ${signalingStatus?.last_error || signalingStatus?.status || 'unknown error'}.`}
            </p>
            <p className="muted" style={{ marginBottom: 0 }}>
              {signalingStatus?.privacy_note || 'Public relays carry invite/signaling metadata only; session content stays peer-to-peer after connection.'}
            </p>
          </div>

          <div className="p2p-panel">
            <h3>WAN / NAT Reachability</h3>
            <p className="muted" style={{ marginTop: 0 }}>
              {wanNatStatus?.supported_summary ||
                'WAN mode is STUN-only direct WebRTC. LAN and many ordinary home WANs can connect directly, but TURN relay support is not configured.'}
            </p>
            <p className="muted" style={{ marginBottom: 0 }}>
              TURN relay: <strong style={{ color: wanNatStatus?.turn_configured ? '#22c55e' : '#f59e0b' }}>
                {wanNatStatus?.turn_configured ? 'configured' : 'not configured'}
              </strong>
              {wanNatStatus?.stun_servers?.length
                ? ` · STUN: ${wanNatStatus.stun_servers.join(', ')}`
                : ''}
            </p>
            {wanNatStatus?.scenarios?.length ? (
              <ul className="p2p-wan-list">
                {wanNatStatus.scenarios.map(s => (
                  <li key={s.scenario}>
                    <span className={s.supported ? 'p2p-wan-ok' : 'p2p-wan-limited'}>
                      {s.supported ? 'Supported' : 'Needs TURN'}
                    </span>
                    <span>{s.scenario}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {wanFailure && (
              <p className="p2p-wan-failure">
                {wanFailure.message}
              </p>
            )}
          </div>

          {/* Host: generate invite */}
          <div className="p2p-panel">
            <h3>{t('p2p.startSession')}</h3>
            <button onClick={generateInvite} disabled={connected || connecting} title="Generate Invite Code — create a session code to share with a collaborator">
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
                <p className="invite-code-hint">{t('p2p.shareHint', 'Share this code with your collaborator')}</p>
                {connecting && <p className="muted">{t('p2p.waitingForPeer', 'Waiting for peer…')}</p>}
              </div>
            )}
          </div>

          {/* Join: enter friend's code */}
          <div className="p2p-panel">
            <h3>{t('p2p.joinSession')}</h3>
            <input
              type="text"
              placeholder={t('p2p.codePlaceholder')}
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === 'Enter' && joinSession()}
              maxLength={12}
              disabled={connected || connecting}
            />
            <button
              className="p2p-join-btn"
              onClick={joinSession}
              disabled={connected || connecting || !joinCode.trim()}
              title="Join Session - enter the invite code to connect to a collaborator's session"
            >
              {connecting ? t('p2p.connecting', 'Connecting…') : t('p2p.joinBtn')}
            </button>
          </div>

          <div className="p2p-sidebar-section-label" style={{ marginTop: 4 }}>Friends</div>

          {/* Trusted peer quick-connect */}
          <div className="p2p-panel">
            <h3>{t('p2p.friendList')}</h3>
            {trustedPeers.length === 0 ? (
              <p className="muted" style={{ fontSize: '0.78rem', lineHeight: 1.5 }}>
                {t('p2p.noTrustedPeers', 'No trusted peers yet. Connect with someone and accept each other to appear here.')}
              </p>
            ) : (
              <ul className="peer-list">
                {trustedPeers.map((p) => (
                  <li key={p.peer_id} className="peer-list-item">
                    <span title={p.peer_id}>{p.display_name}</span>
                    <button onClick={() => connectToPeer(p.peer_id)} title="Connect — connect to this friend for a direct P2P session">
                      {t('p2p.connectBtn')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="p2p-sidebar-section-label" style={{ marginTop: 4 }}>Workspace</div>

          {/* Shared Documents */}
          <div className="p2p-panel">
            <h3>{t('p2p.sharedDocs', 'Shared Documents')}</h3>
            <button onClick={handleCreateDoc} disabled={!connected} title="New Document — create a shared document visible to both participants">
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
              <p className="muted">
                {syncStatus === 'copying' ? t('p2p.syncCopying', 'Copying files…') : t('p2p.syncDone', 'Sync complete!')}
              </p>
            )}
          </div>
        </aside>

        {/* Sidebar drag handle */}
        <div className="p2p-resize-handle" onMouseDown={startResize('sidebar')} />

        {/* Chat area */}
        <div className="p2p-chat-area" ref={chatAreaRef}>

          {/* Human Chat panel */}
          <div className="chat-panel-wrap" style={{ flex: humanFraction, minWidth: 180 }}>
            {activeDocId && (
              <P2PSharedDocumentEditor
                sessionId={sessionId}
                docId={activeDocId}
                onClose={() => setActiveDocId(null)}
              />
            )}
            <div className="chat-box human-chat">
              <div className="chat-header">
                <span>👤</span> {t('p2p.humanChat')}
                <button
                  className="chat-clear-btn"
                  onClick={() => setHumanMessages([])}
                  title="Human Chat — encrypted real-time messages between you and your collaborator"
                >✕ Clear</button>
              </div>
              <div className="chat-messages">
                {humanMessages.map((m) => (
                  <div key={m.message_id} className="chat-message">
                    <span className="chat-sender">{m.sender_peer_id === 'me' ? 'You' : m.sender_peer_id.slice(0, 8)}</span>
                    <span className="chat-content">{m.content}</span>
                  </div>
                ))}
              </div>
              <div className="chat-input-row">
                <input
                  type="text"
                  placeholder={t('p2p.humanPlaceholder')}
                  value={humanInput}
                  onChange={(e) => setHumanInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && sendHuman()}
                />
                <button onClick={sendHuman}>{t('p2p.send')}</button>
              </div>
            </div>
          </div>

          {/* Chat panel drag handle */}
          <div className="p2p-resize-handle" onMouseDown={startResize('chat')} />

          {/* Agent Chat panel */}
          <div className="chat-panel-wrap" style={{ flex: 1 - humanFraction, minWidth: 180 }}>
            <div className="chat-box agent-chat">
              <div className="chat-header">
                <span>🤖</span> {t('p2p.agentChat')}
                {selectedModels.length > 0 && (
                  <span className="chat-agent-model-count" title={selectedModels.map(m => m.display_name).join(', ')}>
                    {selectedModels.length} model{selectedModels.length !== 1 ? 's' : ''}
                  </span>
                )}
                <button
                  className="chat-clear-btn"
                  onClick={() => setAgentMessages([])}
                  title="Agent Chat — share an AI agent session with your collaborator"
                >✕ Clear</button>
              </div>
              <div className="chat-messages">
                {agentMessages.map((m) => {
                  const isAgent = m.sender_peer_id.startsWith('agent:') || m.sender_peer_id === 'agent';
                  const senderLabel = m.sender_peer_id === 'me'
                    ? 'You'
                    : m.sender_peer_id.startsWith('agent:')
                      ? m.sender_peer_id.slice(6)
                      : m.sender_peer_id === 'agent'
                        ? 'Agent'
                        : m.sender_peer_id.slice(0, 8);
                  return (
                    <div key={m.message_id} className={`chat-message${isAgent ? ' agent-reply' : ''}`}>
                      <span className="chat-sender">{senderLabel}</span>
                      <span className="chat-content">{m.content}</span>
                    </div>
                  );
                })}
                {agentRunning && (
                  <div className="chat-message agent-reply">
                    <span className="chat-sender">{selectedModels.length > 0 ? selectedModels.map(m => m.display_name).join(' · ') : 'Agent'}</span>
                    <span className="chat-content chat-thinking">thinking…</span>
                  </div>
                )}
              </div>
              <div className="chat-input-row">
                <input
                  type="text"
                  placeholder={selectedModels.length > 0
                    ? `Ask ${selectedModels.map(m => m.display_name).join(', ')}…`
                    : 'Select models in the bar above…'}
                  value={agentInput}
                  onChange={(e) => setAgentInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && sendAgent()}
                  disabled={agentRunning}
                />
                <button onClick={sendAgent} disabled={agentRunning || !agentInput.trim() || selectedModels.length === 0}>
                  {agentRunning ? '…' : t('p2p.askAgent')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* ── Footer — audio controls ── */}
      <footer className="p2p-footer" onClick={() => { setShowDevicePicker(false); }}>
        <div className="audio-controls">

          {/* Custom drop-UP device picker */}
          <div className="device-picker-wrap" style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
            <button
              className="device-picker-btn"
              onClick={() => setShowDevicePicker(v => !v)}
              title="Select audio input device"
            >
              🎙 {devices.find(d => d.id === selectedDevice)?.name?.slice(0, 20) ?? 'Microphone'}
              <span className="device-picker-caret">{showDevicePicker ? '▼' : '▲'}</span>
            </button>
            {showDevicePicker && (
              <div className="device-picker-list">
                {devices.length === 0 && <div className="device-picker-empty">No devices found</div>}
                {devices.map((d) => (
                  <button
                    key={d.id}
                    className={`device-picker-item${d.id === selectedDevice ? ' selected' : ''}`}
                    onClick={() => { handleDeviceChange(d.id); setShowDevicePicker(false); }}
                  >
                    {d.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            className={`ptt-btn ${pttActive ? 'active' : 'muted'}`}
            onMouseDown={handlePttMouseDown}
            onMouseUp={handlePttMouseUp}
            onTouchStart={handlePttMouseDown}
            onTouchEnd={handlePttMouseUp}
            title="Hold to Talk — hold this button to speak; release to send your voice message"
          >
            {pttActive ? '🎤' : '🔇'} {t('p2p.holdToTalk')}
          </button>

          <label className="always-on-label" title="Always On — keep the microphone open continuously instead of push-to-talk">
            <input type="checkbox" checked={alwaysOn} onChange={(e) => handleAlwaysOnToggle(e.target.checked)} />
            {t('p2p.alwaysOn')}
          </label>

          {connected && peerMuted && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '11px', color: '#ef4444', padding: '2px 8px', borderRadius: 4, background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
              🔇 {t('p2p.peerMuted', 'Peer muted')}
            </span>
          )}
        </div>
      </footer>

      {/* Peer cursor overlay */}
      {Object.values(cursors).map((c) => (
        <div
          key={c.peer_id}
          className="peer-cursor"
          style={{ position: 'fixed', left: 0, top: 0, transform: `translate(${c.x}px, ${c.y}px)`, color: c.color, pointerEvents: 'none', zIndex: 9999 }}
        >
          <div className="cursor-pointer">▲</div>
          <div className="cursor-label" style={{ background: c.color }}>{c.peer_abbrev}</div>
        </div>
      ))}
    </div>
  );
};

export default P2PCollaborateWorkspace;
