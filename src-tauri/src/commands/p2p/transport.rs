// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! transport.rs — WebRTC DataChannel, audio track, and P2P message routing

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use webrtc::api::media_engine::MIME_TYPE_OPUS;
use webrtc::api::APIBuilder;
use webrtc::data_channel::data_channel_init::RTCDataChannelInit;
use webrtc::data_channel::data_channel_message::DataChannelMessage;
use webrtc::data_channel::RTCDataChannel;
use webrtc::ice_transport::ice_candidate::{RTCIceCandidate, RTCIceCandidateInit};
use webrtc::ice_transport::ice_connection_state::RTCIceConnectionState;
use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtp_transceiver::rtp_codec::RTCRtpCodecCapability;
use webrtc::track::track_local::track_local_static_sample::TrackLocalStaticSample;

/// Envelope for all messages sent over the control DataChannel.
#[derive(Serialize, Deserialize, Clone)]
pub struct P2PEnvelope {
    pub msg_type: String,
    pub payload: String,
}

#[derive(serde::Deserialize)]
struct PeerInferenceMsg {
    session_id: String,
    model_id: String,
    prompt: String,
}

const STUN_SERVER_URL: &str = "stun:stun.l.google.com:19302";
const WAN_MODE: &str = "stun_only_direct_webrtc_no_turn";
const WAN_STATUS_TEXT: &str = "WAN mode is STUN-only direct WebRTC. LAN and many ordinary home WANs can connect directly, but symmetric NAT, carrier-grade NAT, corporate networks, VPN lockdowns, and restrictive firewalls require TURN relay support, which is not configured in this build.";
const WAN_FAILURE_TEXT: &str = "WebRTC could not establish a direct peer-to-peer path with STUN only. This network likely requires a TURN relay or less restrictive firewall/NAT settings. More AI does not currently relay session traffic through TURN.";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct WanNetworkScenario {
    pub scenario: String,
    pub supported: bool,
    pub requires_turn: bool,
    pub expected_behavior: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct P2PWanNatStatus {
    pub mode: String,
    pub stun_servers: Vec<String>,
    pub turn_configured: bool,
    pub supported_summary: String,
    pub failure_summary: String,
    pub scenarios: Vec<WanNetworkScenario>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct P2PWanTraversalFailure {
    pub mode: String,
    pub ice_state: String,
    pub peer_connection_state: Option<String>,
    pub turn_required: bool,
    pub message: String,
}

fn wan_network_scenarios() -> Vec<WanNetworkScenario> {
    vec![
        WanNetworkScenario {
            scenario: "LAN / same subnet".to_string(),
            supported: true,
            requires_turn: false,
            expected_behavior: "Supported through mDNS discovery plus direct WebRTC candidates.".to_string(),
        },
        WanNetworkScenario {
            scenario: "Ordinary WAN with endpoint-independent or port-preserving NAT".to_string(),
            supported: true,
            requires_turn: false,
            expected_behavior: "Best-effort support through STUN-discovered direct candidates; connection may still fail if UDP is blocked.".to_string(),
        },
        WanNetworkScenario {
            scenario: "Symmetric NAT / carrier-grade NAT".to_string(),
            supported: false,
            requires_turn: true,
            expected_behavior: "Unsupported until TURN relay credentials and relay routing are configured.".to_string(),
        },
        WanNetworkScenario {
            scenario: "Restrictive firewall, blocked UDP, or locked-down VPN".to_string(),
            supported: false,
            requires_turn: true,
            expected_behavior: "Unsupported until TURN over an allowed transport is configured.".to_string(),
        },
    ]
}

fn current_wan_nat_status() -> P2PWanNatStatus {
    P2PWanNatStatus {
        mode: WAN_MODE.to_string(),
        stun_servers: vec![STUN_SERVER_URL.to_string()],
        turn_configured: false,
        supported_summary: WAN_STATUS_TEXT.to_string(),
        failure_summary: WAN_FAILURE_TEXT.to_string(),
        scenarios: wan_network_scenarios(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scenario(name: &str) -> WanNetworkScenario {
        wan_network_scenarios()
            .into_iter()
            .find(|s| s.scenario == name)
            .expect("expected WAN scenario")
    }

    #[test]
    fn wan_nat_status_is_stun_only_without_turn() {
        let status = current_wan_nat_status();
        assert_eq!(status.mode, WAN_MODE);
        assert_eq!(status.stun_servers, vec![STUN_SERVER_URL.to_string()]);
        assert!(!status.turn_configured);
        assert!(status.failure_summary.contains("TURN"));
    }

    #[test]
    fn wan_nat_matrix_covers_required_network_scenarios() {
        let lan = scenario("LAN / same subnet");
        assert!(lan.supported);
        assert!(!lan.requires_turn);

        let ordinary_wan =
            scenario("Ordinary WAN with endpoint-independent or port-preserving NAT");
        assert!(ordinary_wan.supported);
        assert!(!ordinary_wan.requires_turn);
        assert!(ordinary_wan.expected_behavior.contains("Best-effort"));

        let symmetric_nat = scenario("Symmetric NAT / carrier-grade NAT");
        assert!(!symmetric_nat.supported);
        assert!(symmetric_nat.requires_turn);

        let firewall = scenario("Restrictive firewall, blocked UDP, or locked-down VPN");
        assert!(!firewall.supported);
        assert!(firewall.requires_turn);
    }
}

#[tauri::command]
pub async fn get_p2p_wan_nat_status() -> Result<P2PWanNatStatus, String> {
    Ok(current_wan_nat_status())
}

fn emit_wan_failure(
    app: &AppHandle,
    ice_state: RTCIceConnectionState,
    peer_connection_state: Option<RTCPeerConnectionState>,
) {
    let payload = P2PWanTraversalFailure {
        mode: WAN_MODE.to_string(),
        ice_state: ice_state.to_string(),
        peer_connection_state: peer_connection_state.map(|state| state.to_string()),
        turn_required: true,
        message: WAN_FAILURE_TEXT.to_string(),
    };
    let _ = app.emit("p2p:wan_nat_traversal_failed", payload);
}

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT-HIGH-007 — Peer-bound inference grant leases
//
// Previously grants were a bare HashSet<session_id> — no expiry, no budget,
// no model binding.  An attacker knowing any granted session_id could send
// unlimited inference requests for any model indefinitely.
//
// Now each grant is an InferenceGrant that encodes:
//   • model_id — only the specific model that was requested in the consent
//     modal may be run; if None (legacy) any model is allowed.
//   • expires_at — grant is valid for GRANT_TTL_SECS (1 hour) from approval.
//   • budget_remaining — maximum GRANT_DEFAULT_BUDGET (10) requests per grant;
//     decremented on every accepted inference, revoked when it reaches zero.
//
// Pending model tracking: when a peer sends `peer_inference_request` and the
// host hasn't granted yet, the requested model_id is cached in PENDING_MODELS.
// When the host calls grant_peer_resource(), that cached model_id is bound
// into the grant so the approval is model-specific.

const GRANT_TTL_SECS: u64 = 3600; // 1-hour lease
const GRANT_DEFAULT_BUDGET: u32 = 10; // max inference calls per grant

/// A time-bounded, model-specific, budget-limited inference grant.
struct InferenceGrant {
    /// Restricts this grant to a single model_id.  `None` = any model (legacy path).
    model_id: Option<String>,
    /// Monotonic expiry — grant is rejected after this instant.
    expires_at: Instant,
    /// Requests remaining — decremented each time inference is accepted.
    budget_remaining: u32,
}

/// Registry of active inference grants — maps session_id → InferenceGrant.
fn granted_inference_sessions() -> &'static std::sync::Mutex<HashMap<String, InferenceGrant>> {
    static GRANTED: OnceLock<std::sync::Mutex<HashMap<String, InferenceGrant>>> = OnceLock::new();
    GRANTED.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

/// Pending model-id requests — session_id → model_id the peer requested.
/// Populated when a consent-required peer_inference_request arrives;
/// consumed (and cleared) when the host calls grant_peer_resource().
fn pending_model_for_session() -> &'static std::sync::Mutex<HashMap<String, String>> {
    static PENDING: OnceLock<std::sync::Mutex<HashMap<String, String>>> = OnceLock::new();
    PENDING.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn ping_sent_at() -> &'static std::sync::Mutex<Option<Instant>> {
    static PING_TS: OnceLock<std::sync::Mutex<Option<Instant>>> = OnceLock::new();
    PING_TS.get_or_init(|| std::sync::Mutex::new(None))
}

/// AUDIT-HIGH-008 — Active ping-loop cancellation token.
///
/// At most one ping loop should be running per transport.  When `on_open` fires
/// on reconnect, the previous token is cancelled before a new loop is spawned.
/// On `on_close`, the token is cancelled and cleared, and all inference grants
/// are revoked (the peer connection is gone — no further requests are valid).
fn active_ping_token() -> &'static std::sync::Mutex<Option<CancellationToken>> {
    static TOKEN: OnceLock<std::sync::Mutex<Option<CancellationToken>>> = OnceLock::new();
    TOKEN.get_or_init(|| std::sync::Mutex::new(None))
}

/// Register a new inference grant for `session_id`.
/// Binds to the model_id captured when the consent modal was raised (if any).
/// Grant expires in GRANT_TTL_SECS and allows GRANT_DEFAULT_BUDGET requests.
pub fn add_granted_session(session_id: &str) {
    // Pop the pending model_id that was cached when the request arrived.
    let model_id = pending_model_for_session()
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .remove(session_id);

    let grant = InferenceGrant {
        model_id,
        expires_at: Instant::now() + Duration::from_secs(GRANT_TTL_SECS),
        budget_remaining: GRANT_DEFAULT_BUDGET,
    };

    if let Ok(mut map) = granted_inference_sessions().lock() {
        map.insert(session_id.to_string(), grant);
    }
}

pub fn remove_granted_session(session_id: &str) {
    if let Ok(mut map) = granted_inference_sessions().lock() {
        map.remove(session_id);
    }
    // Also clear any cached pending model.
    let _ = pending_model_for_session()
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .remove(session_id);
}

/// Check whether `session_id` has an active grant for `model_id`.
/// Performs expiry and budget checks; decrements budget_remaining on success.
/// Returns false and revokes the grant if it is expired or exhausted.
fn is_inference_granted(session_id: &str, model_id: &str) -> bool {
    let mut map = match granted_inference_sessions().lock() {
        Ok(g) => g,
        Err(e) => {
            eprintln!("[P2P-GRANT] mutex poisoned — recovering");
            e.into_inner()
        }
    };

    if let Some(grant) = map.get_mut(session_id) {
        // Expiry check.
        if Instant::now() >= grant.expires_at {
            map.remove(session_id);
            eprintln!("[P2P-GRANT] session {} expired — grant revoked", session_id);
            return false;
        }
        // Budget check.
        if grant.budget_remaining == 0 {
            map.remove(session_id);
            eprintln!(
                "[P2P-GRANT] session {} budget exhausted — grant revoked",
                session_id
            );
            return false;
        }
        // Model binding check — reject if the request uses a different model than approved.
        if let Some(ref allowed) = grant.model_id {
            if allowed != model_id {
                eprintln!(
                    "[P2P-GRANT] session {} model mismatch — approved '{}', requested '{}'",
                    session_id, allowed, model_id
                );
                return false;
            }
        }
        // Grant is valid — consume one budget slot.
        grant.budget_remaining -= 1;
        true
    } else {
        false
    }
}

pub struct TransportState {
    pub peer_connection: Option<Arc<RTCPeerConnection>>,
    /// Control channel — reliable, ordered. Used for chat and signaling.
    pub control_dc: Option<Arc<RTCDataChannel>>,
    /// Stream channel — unreliable, unordered. Used for cursor presence.
    pub stream_dc: Option<Arc<RTCDataChannel>>,
    /// Local audio track added to the PeerConnection.
    pub audio_track: Option<Arc<TrackLocalStaticSample>>,
    /// G7: The federation peer_id of the remote node we are connected to.
    /// Set by the frontend via `p2p_set_remote_peer_id` after the P2P session
    /// establishes its federation identity. Used in on_close to auto-degrade
    /// the conductor_p2p_federation row when the DataChannel closes.
    pub remote_peer_id: Option<String>,
}

impl TransportState {
    pub fn new() -> Self {
        Self {
            peer_connection: None,
            control_dc: None,
            stream_dc: None,
            audio_track: None,
            remote_peer_id: None,
        }
    }
}

/// Store the federation peer_id of the remote node for this WebRTC session.
/// Called by the frontend right after the P2P federation identity is resolved
/// (i.e., after `conductor_p2p_elect_master` returns the remote peer_id).
/// The stored value is read by the on_close handler to auto-degrade the federation.
#[tauri::command]
pub async fn p2p_set_remote_peer_id(
    ts: State<'_, Arc<Mutex<TransportState>>>,
    peer_id: String,
) -> Result<(), String> {
    let mut guard = ts.lock().await;
    guard.remote_peer_id = Some(peer_id);
    Ok(())
}

/// Send a message over the control DataChannel. No-op if not yet connected.
pub async fn send_control_message(
    ts: &Arc<Mutex<TransportState>>,
    envelope: &P2PEnvelope,
) -> Result<(), String> {
    let state = ts.lock().await;
    if let Some(dc) = &state.control_dc {
        let json = serde_json::to_string(envelope).map_err(|e| e.to_string())?;
        dc.send(&Bytes::copy_from_slice(json.as_bytes()))
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Send a message over the stream DataChannel (unreliable). Used for cursor.
pub async fn send_stream_message(
    ts: &Arc<Mutex<TransportState>>,
    envelope: &P2PEnvelope,
) -> Result<(), String> {
    let state = ts.lock().await;
    let dc = state.stream_dc.as_ref().or(state.control_dc.as_ref());
    if let Some(dc) = dc {
        let json = serde_json::to_string(envelope).map_err(|e| e.to_string())?;
        dc.send(&Bytes::copy_from_slice(json.as_bytes()))
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn route_envelope(app: &AppHandle, raw: &[u8]) {
    if let Ok(envelope) = serde_json::from_slice::<P2PEnvelope>(raw) {
        match envelope.msg_type.as_str() {
            "human_chat" => {
                let _ = app.emit("p2p:human_message", &envelope.payload);
            }
            "agent_chat" => {
                let _ = app.emit("p2p:agent_message", &envelope.payload);
            }
            "cursor" => {
                let _ = app.emit("p2p:cursor_moved", &envelope.payload);
            }
            "crdt" => {
                let _ = app.emit("p2p:crdt_changes", &envelope.payload);
            }
            "create_doc" => {
                let _ = app.emit("p2p:create_doc", &envelope.payload);
            }
            "doc_crdt" => {
                let _ = app.emit("p2p:doc_crdt", &envelope.payload);
            }
            "peer_models" => {
                let _ = app.emit("p2p:peer_models_updated", &envelope.payload);
            }
            "peer_inference_chunk" => {
                let _ = app.emit("p2p:peer_inference_chunk", &envelope.payload);
            }
            "peer_inference_done" => {
                let _ = app.emit("p2p:peer_inference_done", &envelope.payload);
            }
            "peer_inference_error" => {
                let _ = app.emit("p2p:peer_inference_error", &envelope.payload);
            }
            "resource_request" => {
                let _ = app.emit("p2p:resource_request", &envelope.payload);
            }
            "resource_granted" => {
                let _ = app.emit("p2p:resource_granted", &envelope.payload);
            }
            "resource_denied" => {
                let _ = app.emit("p2p:resource_denied", &envelope.payload);
            }
            // Latency measurement — respond to peer's ping with a pong
            "ping" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    let ts = app_clone.state::<Arc<Mutex<TransportState>>>();
                    let _ = send_control_message(
                        ts.inner(),
                        &P2PEnvelope {
                            msg_type: "pong".to_string(),
                            payload: "".to_string(),
                        },
                    )
                    .await;
                });
            }
            // Pong received — measure round-trip time and emit p2p:latency (ms)
            "pong" => {
                if let Ok(mut guard) = ping_sent_at().lock() {
                    if let Some(sent_at) = guard.take() {
                        let rtt_ms = sent_at.elapsed().as_millis() as u64;
                        let _ = app.emit("p2p:latency", rtt_ms);
                    }
                }
            }
            // PCM audio chunk from peer — emitted to React for Web Audio API playback
            "audio_chunk" => {
                let _ = app.emit("p2p:audio_chunk", &envelope.payload);
            }
            // Peer mute state change — show/hide muted badge in UI
            "audio_state" => {
                let _ = app.emit("p2p:peer_audio_state", &envelope.payload);
            }
            "peer_inference_request" => {
                if let Ok(req) = serde_json::from_str::<PeerInferenceMsg>(&envelope.payload) {
                    // AUDIT-HIGH-007: pass model_id to the grant check so the bound model
                    // restriction and budget/expiry checks are enforced.
                    if !is_inference_granted(&req.session_id, &req.model_id) {
                        // Cache the requested model_id so grant_peer_resource() can bind
                        // the grant to this specific model when the user approves.
                        pending_model_for_session()
                            .lock()
                            .unwrap_or_else(|e| {
                                eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                                e.into_inner()
                            })
                            .insert(req.session_id.clone(), req.model_id.clone());
                        // Surface consent modal on the host's UI
                        let consent_payload = serde_json::json!({
                            "requesting_peer_id": "peer",
                            "model_name": &req.model_id,
                            "task_description": "Peer inference request",
                            "session_id": &req.session_id
                        })
                        .to_string();
                        let _ = app.emit("p2p:resource_request", consent_payload);
                        // Reject this attempt; requester must retry after host grants
                        let err_payload = serde_json::json!({
                            "session_id": &req.session_id,
                            "error": "Resource consent required — host must grant access first"
                        })
                        .to_string();
                        let app_err = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let ts = app_err.state::<Arc<Mutex<TransportState>>>();
                            let _ = send_control_message(
                                ts.inner(),
                                &P2PEnvelope {
                                    msg_type: "peer_inference_error".to_string(),
                                    payload: err_payload,
                                },
                            )
                            .await;
                        });
                        return;
                    }
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let ts = app_clone.state::<Arc<Mutex<TransportState>>>();
                        handle_peer_inference_inner(ts.inner().clone(), req).await;
                    });
                }
            }
            _ => {}
        }
    }
}

async fn create_peer_connection() -> Result<Arc<RTCPeerConnection>, String> {
    let api = APIBuilder::new().build();
    let config = RTCConfiguration {
        ice_servers: vec![RTCIceServer {
            urls: vec![STUN_SERVER_URL.to_owned()],
            ..Default::default()
        }],
        ..Default::default()
    };
    api.new_peer_connection(config)
        .await
        .map(Arc::new)
        .map_err(|e| e.to_string())
}

fn install_wan_state_handlers(pc: &Arc<RTCPeerConnection>, app: AppHandle) {
    let app_ice = app.clone();
    pc.on_ice_connection_state_change(Box::new(move |state: RTCIceConnectionState| {
        let app = app_ice.clone();
        Box::pin(async move {
            if state == RTCIceConnectionState::Failed {
                emit_wan_failure(&app, state, None);
            }
        })
    }));

    let app_peer = app;
    pc.on_peer_connection_state_change(Box::new(move |state: RTCPeerConnectionState| {
        let app = app_peer.clone();
        Box::pin(async move {
            if state == RTCPeerConnectionState::Failed {
                emit_wan_failure(&app, RTCIceConnectionState::Failed, Some(state));
            }
        })
    }));
}

fn make_audio_track() -> Arc<TrackLocalStaticSample> {
    Arc::new(TrackLocalStaticSample::new(
        RTCRtpCodecCapability {
            mime_type: MIME_TYPE_OPUS.to_owned(),
            ..Default::default()
        },
        "audio".to_owned(),
        "more-ai-p2p".to_owned(),
    ))
}

#[tauri::command]
pub async fn webrtc_create_offer(
    app: AppHandle,
    ts: State<'_, Arc<Mutex<TransportState>>>,
) -> Result<String, String> {
    let ts_arc = Arc::clone(&*ts);
    let pc = create_peer_connection().await?;
    install_wan_state_handlers(&pc, app.clone());

    // Control channel — reliable, ordered
    let control_dc = pc
        .create_data_channel(
            "control",
            Some(RTCDataChannelInit {
                ordered: Some(true),
                max_retransmits: None,
                ..Default::default()
            }),
        )
        .await
        .map_err(|e| e.to_string())?;

    // Stream channel — unreliable, unordered (low-latency cursor)
    let stream_dc = pc
        .create_data_channel(
            "stream",
            Some(RTCDataChannelInit {
                ordered: Some(false),
                max_retransmits: Some(0),
                ..Default::default()
            }),
        )
        .await
        .map_err(|e| e.to_string())?;

    // Audio track
    let audio_track = make_audio_track();
    let _ = pc
        .add_track(Arc::clone(&audio_track)
            as Arc<dyn webrtc::track::track_local::TrackLocal + Send + Sync>)
        .await
        .map_err(|e| e.to_string())?;

    // Route incoming messages from peer
    let app_msg = app.clone();
    control_dc.on_message(Box::new(move |msg: DataChannelMessage| {
        let app = app_msg.clone();
        let data = msg.data.to_vec();
        Box::pin(async move {
            route_envelope(&app, &data);
        })
    }));

    // Connection lifecycle events
    let app_open = app.clone();
    control_dc.on_open(Box::new(move || {
        let app = app_open.clone();
        Box::pin(async move {
            let _ = app.emit("p2p:connected", ());

            // AUDIT-HIGH-008: Cancel any previous ping loop before starting a new one.
            // Prevents accumulation of ghost loops on reconnect.
            let new_token = CancellationToken::new();
            let ping_token = new_token.clone();
            {
                let mut guard = active_ping_token().lock().unwrap_or_else(|e| {
                    eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                    e.into_inner()
                });
                if let Some(old) = guard.take() {
                    old.cancel();
                }
                *guard = Some(new_token);
            }

            // Start latency ping loop — 5-second interval, exits on cancel or DC close.
            let app_ping = app.clone();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        _ = ping_token.cancelled() => break,
                        _ = tokio::time::sleep(std::time::Duration::from_secs(5)) => {
                            if let Ok(mut guard) = ping_sent_at().lock() {
                                *guard = Some(Instant::now());
                            }
                            let ts = app_ping.state::<Arc<Mutex<TransportState>>>();
                            if send_control_message(ts.inner(), &P2PEnvelope {
                                msg_type: "ping".to_string(),
                                payload: "".to_string(),
                            }).await.is_err() {
                                break;
                            }
                        }
                    }
                }
            });
        })
    }));

    let app_close = app.clone();
    control_dc.on_close(Box::new(move || {
        let app = app_close.clone();
        Box::pin(async move {
            let _ = app.emit("p2p:disconnected", ());

            // AUDIT-HIGH-008: Cancel ping loop and revoke all inference grants on disconnect.
            // The peer connection is gone — no further inference requests from this peer
            // are valid, and the ping loop has no channel to send on.
            {
                let mut guard = active_ping_token().lock().unwrap_or_else(|e| {
                    eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                    e.into_inner()
                });
                if let Some(old) = guard.take() {
                    old.cancel();
                }
            }
            // Revoke all granted sessions — peer disconnected, sessions are stale.
            if let Ok(mut map) = granted_inference_sessions().lock() {
                map.clear();
            }

            // G7: Auto-degrade any active federations for the disconnecting peer
            let ts_ref = app.state::<Arc<Mutex<TransportState>>>();
            let peer_id = ts_ref.lock().await.remote_peer_id.clone();
            if let Some(pid) = peer_id {
                if let Some(app_state) = app.try_state::<crate::AppState>() {
                    let _ = crate::commands::fractal_swarm::degrade_federations_for_peer(
                        &*app_state.pool,
                        &pid,
                    )
                    .await;
                }
            }
        })
    }));

    // ICE candidates → React
    let app_ice = app.clone();
    pc.on_ice_candidate(Box::new(move |c: Option<RTCIceCandidate>| {
        let app = app_ice.clone();
        Box::pin(async move {
            if let Some(candidate) = c {
                if let Ok(init) = candidate.to_json() {
                    if let Ok(json) = serde_json::to_string(&init) {
                        let _ = app.emit("p2p:ice_candidate", json);
                    }
                }
            }
        })
    }));

    let offer = pc.create_offer(None).await.map_err(|e| e.to_string())?;
    pc.set_local_description(offer.clone())
        .await
        .map_err(|e| e.to_string())?;

    // Store everything in state
    {
        let mut state = ts_arc.lock().await;
        state.peer_connection = Some(pc);
        state.control_dc = Some(control_dc);
        state.stream_dc = Some(stream_dc);
        state.audio_track = Some(audio_track);
    }

    Ok(offer.sdp)
}

#[tauri::command]
pub async fn webrtc_create_answer(
    app: AppHandle,
    ts: State<'_, Arc<Mutex<TransportState>>>,
    offer_sdp: String,
) -> Result<String, String> {
    let ts_arc = Arc::clone(&*ts);
    let pc = create_peer_connection().await?;
    install_wan_state_handlers(&pc, app.clone());

    // Audio track for the answerer
    let audio_track = make_audio_track();
    let _ = pc
        .add_track(Arc::clone(&audio_track)
            as Arc<dyn webrtc::track::track_local::TrackLocal + Send + Sync>)
        .await
        .map_err(|e| e.to_string())?;

    // Answerer receives DataChannels created by the offerer
    let ts_dc = Arc::clone(&ts_arc);
    let app_dc = app.clone();
    pc.on_data_channel(Box::new(move |dc: Arc<RTCDataChannel>| {
        let ts = Arc::clone(&ts_dc);
        let app = app_dc.clone();
        Box::pin(async move {
            let label = dc.label().to_owned();

            if label == "control" {
                let app_msg = app.clone();
                dc.on_message(Box::new(move |msg: DataChannelMessage| {
                    let app = app_msg.clone();
                    let data = msg.data.to_vec();
                    Box::pin(async move {
                        route_envelope(&app, &data);
                    })
                }));

                let app_open = app.clone();
                dc.on_open(Box::new(move || {
                    let app = app_open.clone();
                    Box::pin(async move {
                        let _ = app.emit("p2p:connected", ());

                        // AUDIT-HIGH-008: Cancel any previous ping loop before starting new.
                        let new_token = CancellationToken::new();
                        let ping_token = new_token.clone();
                        {
                            let mut guard = active_ping_token().lock().unwrap_or_else(|e| {
                                eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                                e.into_inner()
                            });
                            if let Some(old) = guard.take() {
                                old.cancel();
                            }
                            *guard = Some(new_token);
                        }

                        // Start latency ping loop for answerer side
                        let app_ping = app.clone();
                        tokio::spawn(async move {
                            loop {
                                tokio::select! {
                                    _ = ping_token.cancelled() => break,
                                    _ = tokio::time::sleep(std::time::Duration::from_secs(5)) => {
                                        if let Ok(mut guard) = ping_sent_at().lock() {
                                            *guard = Some(Instant::now());
                                        }
                                        let ts = app_ping.state::<Arc<Mutex<TransportState>>>();
                                        if send_control_message(ts.inner(), &P2PEnvelope {
                                            msg_type: "ping".to_string(),
                                            payload: "".to_string(),
                                        }).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                            }
                        });
                    })
                }));

                let app_close = app.clone();
                dc.on_close(Box::new(move || {
                    let app = app_close.clone();
                    Box::pin(async move {
                        let _ = app.emit("p2p:disconnected", ());

                        // AUDIT-HIGH-008: Cancel ping loop and revoke inference grants on disconnect.
                        {
                            let mut guard = active_ping_token().lock().unwrap_or_else(|e| {
                                eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
                                e.into_inner()
                            });
                            if let Some(old) = guard.take() {
                                old.cancel();
                            }
                        }
                        if let Ok(mut map) = granted_inference_sessions().lock() {
                            map.clear();
                        }

                        // G7: Auto-degrade any active federations for the disconnecting peer
                        let ts_ref = app.state::<Arc<Mutex<TransportState>>>();
                        let peer_id = ts_ref.lock().await.remote_peer_id.clone();
                        if let Some(pid) = peer_id {
                            if let Some(app_state) = app.try_state::<crate::AppState>() {
                                let _ =
                                    crate::commands::fractal_swarm::degrade_federations_for_peer(
                                        &*app_state.pool,
                                        &pid,
                                    )
                                    .await;
                            }
                        }
                    })
                }));

                let mut state = ts.lock().await;
                state.control_dc = Some(dc);
            } else if label == "stream" {
                let app_msg = app.clone();
                dc.on_message(Box::new(move |msg: DataChannelMessage| {
                    let app = app_msg.clone();
                    let data = msg.data.to_vec();
                    Box::pin(async move {
                        route_envelope(&app, &data);
                    })
                }));
                let mut state = ts.lock().await;
                state.stream_dc = Some(dc);
            }
        })
    }));

    // ICE candidates → React
    let app_ice = app.clone();
    pc.on_ice_candidate(Box::new(move |c: Option<RTCIceCandidate>| {
        let app = app_ice.clone();
        Box::pin(async move {
            if let Some(candidate) = c {
                if let Ok(init) = candidate.to_json() {
                    if let Ok(json) = serde_json::to_string(&init) {
                        let _ = app.emit("p2p:ice_candidate", json);
                    }
                }
            }
        })
    }));

    let desc = RTCSessionDescription::offer(offer_sdp).map_err(|e| e.to_string())?;
    pc.set_remote_description(desc)
        .await
        .map_err(|e| e.to_string())?;

    let answer = pc.create_answer(None).await.map_err(|e| e.to_string())?;
    pc.set_local_description(answer.clone())
        .await
        .map_err(|e| e.to_string())?;

    {
        let mut state = ts_arc.lock().await;
        state.peer_connection = Some(pc);
        state.audio_track = Some(audio_track);
    }

    Ok(answer.sdp)
}

#[tauri::command]
pub async fn webrtc_add_ice_candidate(
    ts: State<'_, Arc<Mutex<TransportState>>>,
    candidate_json: String,
) -> Result<(), String> {
    let state = ts.lock().await;
    if let Some(pc) = &state.peer_connection {
        let init: RTCIceCandidateInit =
            serde_json::from_str(&candidate_json).map_err(|e| e.to_string())?;
        pc.add_ice_candidate(init)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Set the remote SDP answer on the offerer side after the joiner has responded.
/// Called from React when `p2p:sdp_answer_received` fires on the host machine.
#[tauri::command]
pub async fn webrtc_set_remote_answer(
    ts: State<'_, Arc<Mutex<TransportState>>>,
    answer_sdp: String,
) -> Result<(), String> {
    let state = ts.lock().await;
    let pc = state
        .peer_connection
        .as_ref()
        .ok_or("No active PeerConnection")?;
    let desc = RTCSessionDescription::answer(answer_sdp).map_err(|e| e.to_string())?;
    pc.set_remote_description(desc)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// Called by route_envelope when the peer asks us to run inference locally.
// Streams Ollama tokens back over the DataChannel as peer_inference_chunk messages.
// AUDIT-HIGH-031: Per-chunk timeout (30 s) prevents hanging forever if Ollama stalls.
async fn handle_peer_inference_inner(ts: Arc<Mutex<TransportState>>, req: PeerInferenceMsg) {
    const CONNECT_TIMEOUT_SECS: u64 = 10;
    const CHUNK_TIMEOUT_SECS: u64 = 30;

    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            let payload = serde_json::json!({ "session_id": req.session_id, "error": format!("HTTP client build failed: {e}") }).to_string();
            let _ = send_control_message(
                &ts,
                &P2PEnvelope {
                    msg_type: "peer_inference_error".to_string(),
                    payload,
                },
            )
            .await;
            return;
        }
    };
    let body = serde_json::json!({
        "model": req.model_id,
        "prompt": req.prompt,
        "stream": true,
    });

    let mut response = match client
        .post("http://localhost:11434/api/generate")
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            let payload = serde_json::json!({ "session_id": req.session_id, "error": format!("Ollama unreachable: {}", e) }).to_string();
            let _ = send_control_message(
                &ts,
                &P2PEnvelope {
                    msg_type: "peer_inference_error".to_string(),
                    payload,
                },
            )
            .await;
            return;
        }
    };

    if !response.status().is_success() {
        let payload = serde_json::json!({ "session_id": req.session_id, "error": format!("Ollama HTTP {}", response.status()) }).to_string();
        let _ = send_control_message(
            &ts,
            &P2PEnvelope {
                msg_type: "peer_inference_error".to_string(),
                payload,
            },
        )
        .await;
        return;
    }

    loop {
        // AUDIT-HIGH-031: Wrap each chunk() call in a 30-second timeout.
        // If Ollama stalls mid-stream (OOM, scheduler freeze), this unblocks the task.
        let chunk_result = tokio::time::timeout(
            std::time::Duration::from_secs(CHUNK_TIMEOUT_SECS),
            response.chunk(),
        )
        .await;

        match chunk_result {
            Err(_elapsed) => {
                let payload = serde_json::json!({
                    "session_id": req.session_id,
                    "error": format!("Ollama stream timed out after {CHUNK_TIMEOUT_SECS}s — possible OOM or scheduler stall")
                }).to_string();
                let _ = send_control_message(
                    &ts,
                    &P2PEnvelope {
                        msg_type: "peer_inference_error".to_string(),
                        payload,
                    },
                )
                .await;
                return;
            }
            Ok(Ok(Some(bytes))) => {
                let text = String::from_utf8_lossy(&bytes);
                for line in text.lines() {
                    if line.trim().is_empty() {
                        continue;
                    }
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(line) {
                        if let Some(token) = json.get("response").and_then(|v| v.as_str()) {
                            if !token.is_empty() {
                                let payload = serde_json::json!({ "session_id": req.session_id, "chunk": token }).to_string();
                                let _ = send_control_message(
                                    &ts,
                                    &P2PEnvelope {
                                        msg_type: "peer_inference_chunk".to_string(),
                                        payload,
                                    },
                                )
                                .await;
                            }
                        }
                        if json.get("done").and_then(|v| v.as_bool()).unwrap_or(false) {
                            let payload =
                                serde_json::json!({ "session_id": req.session_id }).to_string();
                            let _ = send_control_message(
                                &ts,
                                &P2PEnvelope {
                                    msg_type: "peer_inference_done".to_string(),
                                    payload,
                                },
                            )
                            .await;
                            return;
                        }
                    }
                }
            }
            Ok(Ok(None)) => {
                // Stream ended without explicit done flag
                let payload = serde_json::json!({ "session_id": req.session_id }).to_string();
                let _ = send_control_message(
                    &ts,
                    &P2PEnvelope {
                        msg_type: "peer_inference_done".to_string(),
                        payload,
                    },
                )
                .await;
                return;
            }
            Ok(Err(e)) => {
                let payload = serde_json::json!({ "session_id": req.session_id, "error": format!("Stream error: {}", e) }).to_string();
                let _ = send_control_message(
                    &ts,
                    &P2PEnvelope {
                        msg_type: "peer_inference_error".to_string(),
                        payload,
                    },
                )
                .await;
                return;
            }
        }
    }
}
