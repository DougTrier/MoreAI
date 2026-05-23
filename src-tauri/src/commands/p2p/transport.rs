// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! transport.rs — WebRTC DataChannel, audio track, and P2P message routing

use std::collections::HashSet;
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::Instant;
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, Emitter};
use tokio::sync::Mutex;
use webrtc::api::APIBuilder;
use webrtc::data_channel::data_channel_init::RTCDataChannelInit;
use webrtc::data_channel::data_channel_message::DataChannelMessage;
use webrtc::data_channel::RTCDataChannel;
use webrtc::ice_transport::ice_candidate::{RTCIceCandidate, RTCIceCandidateInit};
use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::track::track_local::track_local_static_sample::TrackLocalStaticSample;
use webrtc::rtp_transceiver::rtp_codec::RTCRtpCodecCapability;
use webrtc::api::media_engine::MIME_TYPE_OPUS;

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

// Session-level resource grant registry — populated by grant_peer_resource, checked before inference
fn granted_inference_sessions() -> &'static std::sync::Mutex<HashSet<String>> {
    static GRANTED: OnceLock<std::sync::Mutex<HashSet<String>>> = OnceLock::new();
    GRANTED.get_or_init(|| std::sync::Mutex::new(HashSet::new()))
}

fn ping_sent_at() -> &'static std::sync::Mutex<Option<Instant>> {
    static PING_TS: OnceLock<std::sync::Mutex<Option<Instant>>> = OnceLock::new();
    PING_TS.get_or_init(|| std::sync::Mutex::new(None))
}

pub fn add_granted_session(session_id: &str) {
    if let Ok(mut s) = granted_inference_sessions().lock() {
        s.insert(session_id.to_string());
    }
}

pub fn remove_granted_session(session_id: &str) {
    if let Ok(mut s) = granted_inference_sessions().lock() {
        s.remove(session_id);
    }
}

fn is_inference_granted(session_id: &str) -> bool {
    granted_inference_sessions().lock().map(|s| s.contains(session_id)).unwrap_or(false)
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
            "human_chat"             => { let _ = app.emit("p2p:human_message",       &envelope.payload); }
            "agent_chat"             => { let _ = app.emit("p2p:agent_message",        &envelope.payload); }
            "cursor"                 => { let _ = app.emit("p2p:cursor_moved",         &envelope.payload); }
            "crdt"                   => { let _ = app.emit("p2p:crdt_changes",         &envelope.payload); }
            "create_doc"             => { let _ = app.emit("p2p:create_doc",           &envelope.payload); }
            "doc_crdt"               => { let _ = app.emit("p2p:doc_crdt",             &envelope.payload); }
            "peer_models"            => { let _ = app.emit("p2p:peer_models_updated",  &envelope.payload); }
            "peer_inference_chunk"   => { let _ = app.emit("p2p:peer_inference_chunk", &envelope.payload); }
            "peer_inference_done"    => { let _ = app.emit("p2p:peer_inference_done",  &envelope.payload); }
            "peer_inference_error"   => { let _ = app.emit("p2p:peer_inference_error", &envelope.payload); }
            "resource_request"       => { let _ = app.emit("p2p:resource_request",     &envelope.payload); }
            "resource_granted"       => { let _ = app.emit("p2p:resource_granted",     &envelope.payload); }
            "resource_denied"        => { let _ = app.emit("p2p:resource_denied",      &envelope.payload); }
            // Latency measurement — respond to peer's ping with a pong
            "ping" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    let ts = app_clone.state::<Arc<Mutex<TransportState>>>();
                    let _ = send_control_message(ts.inner(), &P2PEnvelope {
                        msg_type: "pong".to_string(),
                        payload: "".to_string(),
                    }).await;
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
            "audio_chunk"            => { let _ = app.emit("p2p:audio_chunk",          &envelope.payload); }
            // Peer mute state change — show/hide muted badge in UI
            "audio_state"            => { let _ = app.emit("p2p:peer_audio_state",     &envelope.payload); }
            "peer_inference_request" => {
                if let Ok(req) = serde_json::from_str::<PeerInferenceMsg>(&envelope.payload) {
                    if !is_inference_granted(&req.session_id) {
                        // Surface consent modal on the host's UI
                        let consent_payload = serde_json::json!({
                            "requesting_peer_id": "peer",
                            "model_name": &req.model_id,
                            "task_description": "Peer inference request",
                            "session_id": &req.session_id
                        }).to_string();
                        let _ = app.emit("p2p:resource_request", consent_payload);
                        // Reject this attempt; requester must retry after host grants
                        let err_payload = serde_json::json!({
                            "session_id": &req.session_id,
                            "error": "Resource consent required — host must grant access first"
                        }).to_string();
                        let app_err = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let ts = app_err.state::<Arc<Mutex<TransportState>>>();
                            let _ = send_control_message(ts.inner(), &P2PEnvelope {
                                msg_type: "peer_inference_error".to_string(),
                                payload: err_payload,
                            }).await;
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
            urls: vec!["stun:stun.l.google.com:19302".to_owned()],
            ..Default::default()
        }],
        ..Default::default()
    };
    api.new_peer_connection(config)
        .await
        .map(Arc::new)
        .map_err(|e| e.to_string())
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
        .add_track(Arc::clone(&audio_track) as Arc<dyn webrtc::track::track_local::TrackLocal + Send + Sync>)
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
            // Start latency ping loop — 5-second interval, exits when DataChannel closes
            let app_ping = app.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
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
            });
        })
    }));

    let app_close = app.clone();
    control_dc.on_close(Box::new(move || {
        let app = app_close.clone();
        Box::pin(async move {
            let _ = app.emit("p2p:disconnected", ());
            // G7: Auto-degrade any active federations for the disconnecting peer
            let ts_ref = app.state::<Arc<Mutex<TransportState>>>();
            let peer_id = ts_ref.lock().await.remote_peer_id.clone();
            if let Some(pid) = peer_id {
                if let Some(app_state) = app.try_state::<crate::AppState>() {
                    let _ = crate::commands::fractal_swarm::degrade_federations_for_peer(
                        &*app_state.pool, &pid,
                    ).await;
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
    pc.set_local_description(offer.clone()).await.map_err(|e| e.to_string())?;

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

    // Audio track for the answerer
    let audio_track = make_audio_track();
    let _ = pc
        .add_track(Arc::clone(&audio_track) as Arc<dyn webrtc::track::track_local::TrackLocal + Send + Sync>)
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
                        // Start latency ping loop for answerer side
                        let app_ping = app.clone();
                        tokio::spawn(async move {
                            loop {
                                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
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
                        });
                    })
                }));

                let app_close = app.clone();
                dc.on_close(Box::new(move || {
                    let app = app_close.clone();
                    Box::pin(async move {
                        let _ = app.emit("p2p:disconnected", ());
                        // G7: Auto-degrade any active federations for the disconnecting peer
                        let ts_ref = app.state::<Arc<Mutex<TransportState>>>();
                        let peer_id = ts_ref.lock().await.remote_peer_id.clone();
                        if let Some(pid) = peer_id {
                            if let Some(app_state) = app.try_state::<crate::AppState>() {
                                let _ = crate::commands::fractal_swarm::degrade_federations_for_peer(
                                    &*app_state.pool, &pid,
                                ).await;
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
    pc.set_remote_description(desc).await.map_err(|e| e.to_string())?;

    let answer = pc.create_answer(None).await.map_err(|e| e.to_string())?;
    pc.set_local_description(answer.clone()).await.map_err(|e| e.to_string())?;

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
        pc.add_ice_candidate(init).await.map_err(|e| e.to_string())?;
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
    let pc = state.peer_connection.as_ref().ok_or("No active PeerConnection")?;
    let desc = RTCSessionDescription::answer(answer_sdp).map_err(|e| e.to_string())?;
    pc.set_remote_description(desc).await.map_err(|e| e.to_string())?;
    Ok(())
}

// Called by route_envelope when the peer asks us to run inference locally.
// Streams Ollama tokens back over the DataChannel as peer_inference_chunk messages.
async fn handle_peer_inference_inner(
    ts: Arc<Mutex<TransportState>>,
    req: PeerInferenceMsg,
) {
    let client = reqwest::Client::new();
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
            let _ = send_control_message(&ts, &P2PEnvelope { msg_type: "peer_inference_error".to_string(), payload }).await;
            return;
        }
    };

    if !response.status().is_success() {
        let payload = serde_json::json!({ "session_id": req.session_id, "error": format!("Ollama HTTP {}", response.status()) }).to_string();
        let _ = send_control_message(&ts, &P2PEnvelope { msg_type: "peer_inference_error".to_string(), payload }).await;
        return;
    }

    loop {
        match response.chunk().await {
            Ok(Some(bytes)) => {
                let text = String::from_utf8_lossy(&bytes);
                for line in text.lines() {
                    if line.trim().is_empty() { continue; }
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(line) {
                        if let Some(token) = json.get("response").and_then(|v| v.as_str()) {
                            if !token.is_empty() {
                                let payload = serde_json::json!({ "session_id": req.session_id, "chunk": token }).to_string();
                                let _ = send_control_message(&ts, &P2PEnvelope { msg_type: "peer_inference_chunk".to_string(), payload }).await;
                            }
                        }
                        if json.get("done").and_then(|v| v.as_bool()).unwrap_or(false) {
                            let payload = serde_json::json!({ "session_id": req.session_id }).to_string();
                            let _ = send_control_message(&ts, &P2PEnvelope { msg_type: "peer_inference_done".to_string(), payload }).await;
                            return;
                        }
                    }
                }
            }
            Ok(None) => {
                // Stream ended without explicit done flag
                let payload = serde_json::json!({ "session_id": req.session_id }).to_string();
                let _ = send_control_message(&ts, &P2PEnvelope { msg_type: "peer_inference_done".to_string(), payload }).await;
                return;
            }
            Err(e) => {
                let payload = serde_json::json!({ "session_id": req.session_id, "error": format!("Stream error: {}", e) }).to_string();
                let _ = send_control_message(&ts, &P2PEnvelope { msg_type: "peer_inference_error".to_string(), payload }).await;
                return;
            }
        }
    }
}
