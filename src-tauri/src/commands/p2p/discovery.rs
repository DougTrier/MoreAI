// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! discovery.rs — LAN mDNS + Nostr DHT signaling for WebRTC SDP/ICE exchange

use crate::commands::p2p::identity::{get_p2p_peer_id, get_p2p_public_key};
use crate::commands::p2p::lan_server::LanSdpState;
use crate::AppState;
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use nostr_sdk::{Client, EventBuilder, Filter, Keys, Kind, RelayPoolNotification, Tag, Timestamp};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, OnceLock,
};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

// ── LAN peer cache — discovered peers with their HTTP SDP server address ──────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LanPeerInfo {
    pub peer_id: String,
    pub public_key: String,
    pub addresses: Vec<String>,
    pub sdp_port: u16,
}

fn lan_peer_cache() -> &'static std::sync::Mutex<HashMap<String, LanPeerInfo>> {
    static CACHE: OnceLock<std::sync::Mutex<HashMap<String, LanPeerInfo>>> = OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

// ── mDNS ──────────────────────────────────────────────────────────────────

pub struct DiscoveryState {
    pub daemon: Option<ServiceDaemon>,
    pub browse_task: Option<tokio::task::JoinHandle<()>>,
}

impl DiscoveryState {
    pub fn new() -> Self {
        Self {
            daemon: None,
            browse_task: None,
        }
    }
}

// ── Nostr DHT state ───────────────────────────────────────────────────────

pub struct DhtState {
    pub client: Option<Arc<Client>>,
    pub keys: Option<Keys>,
    pub connected: bool,
    pub stop_flag: Arc<AtomicBool>,
    pub listener_task: Option<tokio::task::JoinHandle<()>>,
}

impl DhtState {
    pub fn new() -> Self {
        Self {
            client: None,
            keys: None,
            connected: false,
            stop_flag: Arc::new(AtomicBool::new(false)),
            listener_task: None,
        }
    }
}

// Custom Nostr event kind used for More AI P2P signaling messages
const P2P_SIGNAL_KIND: u16 = 25050;

/// Signal payload serialized as the Nostr event content.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SignalPayload {
    pub msg_type: String, // "sdp_offer" | "sdp_answer" | "ice_candidate"
    pub peer_id: String,
    pub data: String, // SDP string or candidate JSON
    pub invite_code: String,
}

const NOSTR_RELAYS: &[&str] = &[
    "wss://relay.damus.io",
    "wss://nos.lol",
    "wss://relay.nostr.band",
];

// ── mDNS commands ─────────────────────────────────────────────────────────

const SERVICE_TYPE: &str = "_moreai._tcp.local.";

#[tauri::command]
pub async fn start_lan_discovery(
    app: AppHandle,
    state: State<'_, AppState>,
    discovery_state: State<'_, Arc<Mutex<DiscoveryState>>>,
    lan_state: State<'_, Arc<Mutex<LanSdpState>>>,
) -> Result<(), String> {
    let mut ds = discovery_state.lock().await;

    // Stop existing if any
    if let Some(daemon) = ds.daemon.take() {
        let _ = daemon.shutdown();
    }
    if let Some(task) = ds.browse_task.take() {
        task.abort();
    }

    let daemon =
        ServiceDaemon::new().map_err(|e| format!("Failed to create mDNS daemon: {}", e))?;

    let peer_id = get_p2p_peer_id(state.clone()).await?;
    let pub_key = get_p2p_public_key(state.clone()).await?;
    let sdp_port = lan_state.lock().await.port;

    let instance_name = peer_id.clone();
    let host_name = format!("{}.local.", peer_id);

    let mut properties = HashMap::new();
    properties.insert("peer_id".to_string(), peer_id.clone());
    properties.insert("public_key".to_string(), pub_key.clone());
    properties.insert("sdp_port".to_string(), sdp_port.to_string());

    let service_info = ServiceInfo::new(
        SERVICE_TYPE,
        &instance_name,
        &host_name,
        "",
        sdp_port,
        Some(properties),
    )
    .map_err(|e| format!("Failed to create service info: {}", e))?;

    daemon
        .register(service_info)
        .map_err(|e| format!("Failed to register mDNS service: {}", e))?;

    let receiver = daemon
        .browse(SERVICE_TYPE)
        .map_err(|e| format!("Failed to browse: {}", e))?;
    let pool = (*state.inner().pool).clone();

    let browse_task = tokio::spawn(async move {
        while let Ok(event) = receiver.recv_async().await {
            match event {
                ServiceEvent::ServiceResolved(info) => {
                    let props = info.get_properties();
                    let found_peer_id = props
                        .get_property_val_str("peer_id")
                        .unwrap_or("")
                        .to_string();
                    let found_pub_key = props
                        .get_property_val_str("public_key")
                        .unwrap_or("")
                        .to_string();
                    let found_sdp_port: u16 = props
                        .get_property_val_str("sdp_port")
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0);

                    if !found_peer_id.is_empty()
                        && !found_pub_key.is_empty()
                        && found_peer_id != peer_id
                    {
                        // Collect all IPv4 addresses from the mDNS record
                        let addresses: Vec<String> =
                            info.get_addresses().iter().map(|a| a.to_string()).collect();

                        // Store in LAN peer cache for fast lookup
                        let peer_info = LanPeerInfo {
                            peer_id: found_peer_id.clone(),
                            public_key: found_pub_key.clone(),
                            addresses: addresses.clone(),
                            sdp_port: found_sdp_port,
                        };
                        if let Ok(mut cache) = lan_peer_cache().lock() {
                            cache.insert(found_peer_id.clone(), peer_info.clone());
                        }

                        let now = chrono::Utc::now().to_rfc3339();
                        let _ = sqlx::query(
                            "INSERT INTO p2p_peers (peer_id, public_key, display_name, display_abbrev, color, last_seen, trusted)
                             VALUES (?, ?, 'Peer', 'PR', '#aaaaaa', ?, 0)
                             ON CONFLICT(peer_id) DO UPDATE SET last_seen = excluded.last_seen"
                        )
                        .bind(&found_peer_id)
                        .bind(&found_pub_key)
                        .bind(&now)
                        .execute(&pool)
                        .await;

                        let _ = app.emit(
                            "p2p:peer_discovered",
                            serde_json::json!({
                                "peer_id": found_peer_id,
                                "addresses": addresses,
                                "sdp_port": found_sdp_port,
                            }),
                        );
                    }
                }
                ServiceEvent::ServiceRemoved(service_type, instance_name) => {
                    if service_type == SERVICE_TYPE {
                        if let Ok(mut cache) = lan_peer_cache().lock() {
                            cache.remove(&instance_name);
                        }
                        let _ = app.emit("p2p:peer_lost", instance_name);
                    }
                }
                _ => {}
            }
        }
    });

    ds.daemon = Some(daemon);
    ds.browse_task = Some(browse_task);

    Ok(())
}

/// Return all currently-visible LAN peers with their SDP server addresses.
#[tauri::command]
pub async fn get_discovered_lan_peers() -> Result<Vec<LanPeerInfo>, String> {
    let cache = lan_peer_cache()
        .lock()
        .map_err(|_| "Cache lock poisoned".to_string())?;
    Ok(cache.values().cloned().collect())
}

#[tauri::command]
pub async fn stop_lan_discovery(
    discovery_state: State<'_, Arc<Mutex<DiscoveryState>>>,
) -> Result<(), String> {
    let mut ds = discovery_state.lock().await;
    if let Some(task) = ds.browse_task.take() {
        task.abort();
    }
    if let Some(daemon) = ds.daemon.take() {
        let _ = daemon.shutdown();
    }
    Ok(())
}

// ── Nostr DHT commands ────────────────────────────────────────────────────

/// Connect to Nostr relays and start the background listener.
/// Must be called before any publish/subscribe commands.
#[tauri::command]
pub async fn join_dht_room(
    app: AppHandle,
    _state: State<'_, AppState>,
    dht_state: State<'_, Arc<Mutex<DhtState>>>,
    _target_peer_id: Option<String>,
) -> Result<(), String> {
    let mut ds = dht_state.lock().await;

    // If already connected, no-op
    if ds.connected && ds.client.is_some() {
        return Ok(());
    }

    // Stop any existing listener
    ds.stop_flag.store(true, Ordering::Relaxed);
    if let Some(task) = ds.listener_task.take() {
        task.abort();
    }
    let new_stop = Arc::new(AtomicBool::new(false));
    ds.stop_flag = new_stop.clone();

    // Generate ephemeral secp256k1 keypair — never stored to disk
    let keys = Keys::generate();
    let client = Arc::new(Client::new(keys.clone()));

    for relay in NOSTR_RELAYS {
        let _ = client.add_relay(*relay).await;
    }
    client.connect().await;

    // Subscribe broadly to all P2P signaling events (invite code filter applied in listener)
    let since = Timestamp::from(Timestamp::now().as_secs().saturating_sub(900));
    let filter = Filter::new().kind(Kind::from(P2P_SIGNAL_KIND)).since(since);
    let _ = client.subscribe(filter, None).await;

    // Subscribe to events tagged specifically for this peer (reconnect requests, DMs)
    let my_peer_id = get_p2p_peer_id(_state.clone()).await.unwrap_or_default();
    if !my_peer_id.is_empty() {
        let my_filter = Filter::new()
            .kind(Kind::from(P2P_SIGNAL_KIND))
            .hashtag(my_peer_id)
            .since(since);
        let _ = client.subscribe(my_filter, None).await;
    }

    // Spawn background notification listener
    let client_arc = Arc::clone(&client);
    let app_clone = app.clone();
    let stop_flag = new_stop.clone();

    let listener_task = tokio::spawn(async move {
        let mut notifications = client_arc.notifications();
        loop {
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }
            match tokio::time::timeout(std::time::Duration::from_millis(100), notifications.recv())
                .await
            {
                Ok(Ok(notification)) => {
                    route_dht_notification(&app_clone, notification);
                }
                Ok(Err(_)) => break, // channel closed
                Err(_) => {}         // timeout — loop again to check stop_flag
            }
        }
    });

    ds.client = Some(client);
    ds.keys = Some(keys);
    ds.connected = true;
    ds.listener_task = Some(listener_task);

    Ok(())
}

/// Disconnect from Nostr relays and stop the background listener.
#[tauri::command]
pub async fn leave_dht_room(dht_state: State<'_, Arc<Mutex<DhtState>>>) -> Result<(), String> {
    let mut ds = dht_state.lock().await;
    ds.stop_flag.store(true, Ordering::Relaxed);
    if let Some(task) = ds.listener_task.take() {
        task.abort();
    }
    if let Some(client) = ds.client.take() {
        let _ = client.disconnect().await;
    }
    ds.keys = None;
    ds.connected = false;
    Ok(())
}

/// Publish an SDP offer to Nostr relay tagged with the invite code.
/// Called by the host after generating a WebRTC offer.
#[tauri::command]
pub async fn publish_sdp_offer(
    state: State<'_, AppState>,
    dht_state: State<'_, Arc<Mutex<DhtState>>>,
    invite_code: String,
    sdp_offer: String,
) -> Result<(), String> {
    let peer_id = get_p2p_peer_id(state).await?;
    let ds = dht_state.lock().await;
    let client = ds
        .client
        .as_ref()
        .ok_or("Not connected to DHT — call join_dht_room first")?;
    let keys = ds.keys.as_ref().ok_or("No DHT keys")?;

    let payload = SignalPayload {
        msg_type: "sdp_offer".to_string(),
        peer_id,
        data: sdp_offer,
        invite_code: invite_code.clone(),
    };
    let content = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    let event = EventBuilder::new(Kind::from(P2P_SIGNAL_KIND), content)
        .tag(Tag::hashtag(invite_code))
        .sign_with_keys(keys)
        .map_err(|e| e.to_string())?;

    client.send_event(&event).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Publish an SDP answer tagged with the same invite code.
/// Called by the joiner after creating a WebRTC answer.
#[tauri::command]
pub async fn publish_sdp_answer(
    state: State<'_, AppState>,
    dht_state: State<'_, Arc<Mutex<DhtState>>>,
    invite_code: String,
    sdp_answer: String,
) -> Result<(), String> {
    let peer_id = get_p2p_peer_id(state).await?;
    let ds = dht_state.lock().await;
    let client = ds.client.as_ref().ok_or("Not connected to DHT")?;
    let keys = ds.keys.as_ref().ok_or("No DHT keys")?;

    let payload = SignalPayload {
        msg_type: "sdp_answer".to_string(),
        peer_id,
        data: sdp_answer,
        invite_code: invite_code.clone(),
    };
    let content = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    let event = EventBuilder::new(Kind::from(P2P_SIGNAL_KIND), content)
        .tag(Tag::hashtag(invite_code))
        .sign_with_keys(keys)
        .map_err(|e| e.to_string())?;

    client.send_event(&event).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Publish an ICE candidate for the peer to receive.
/// Called when the local `p2p:ice_candidate` event fires.
#[tauri::command]
pub async fn publish_ice_candidate(
    state: State<'_, AppState>,
    dht_state: State<'_, Arc<Mutex<DhtState>>>,
    invite_code: String,
    candidate_json: String,
) -> Result<(), String> {
    let peer_id = get_p2p_peer_id(state).await?;
    let ds = dht_state.lock().await;
    let client = ds.client.as_ref().ok_or("Not connected to DHT")?;
    let keys = ds.keys.as_ref().ok_or("No DHT keys")?;

    let payload = SignalPayload {
        msg_type: "ice_candidate".to_string(),
        peer_id,
        data: candidate_json,
        invite_code: invite_code.clone(),
    };
    let content = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    let event = EventBuilder::new(Kind::from(P2P_SIGNAL_KIND), content)
        .tag(Tag::hashtag(invite_code))
        .sign_with_keys(keys)
        .map_err(|e| e.to_string())?;

    client.send_event(&event).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Add a targeted subscription for a specific invite code.
/// Called by the joiner immediately after entering the code, and by the host
/// immediately after publishing the offer. Filters for events with this
/// specific hashtag and requests recent history (last 15 min).
#[tauri::command]
pub async fn subscribe_to_signaling(
    dht_state: State<'_, Arc<Mutex<DhtState>>>,
    invite_code: String,
) -> Result<(), String> {
    let ds = dht_state.lock().await;
    let client = ds
        .client
        .as_ref()
        .ok_or("Not connected to DHT — call join_dht_room first")?;

    let since = Timestamp::from(Timestamp::now().as_secs().saturating_sub(900));
    let filter = Filter::new()
        .kind(Kind::from(P2P_SIGNAL_KIND))
        .hashtag(invite_code)
        .since(since);

    let _ = client.subscribe(filter, None).await;
    Ok(())
}

// ── Internal: route notification from Nostr relay to frontend ─────────────

fn route_dht_notification(app: &AppHandle, notification: RelayPoolNotification) {
    if let RelayPoolNotification::Event { event, .. } = notification {
        if event.kind == Kind::from(P2P_SIGNAL_KIND) {
            if let Ok(payload) = serde_json::from_str::<SignalPayload>(&event.content) {
                match payload.msg_type.as_str() {
                    "sdp_offer" => {
                        let _ = app.emit("p2p:sdp_offer_received", &payload);
                    }
                    "sdp_answer" => {
                        let _ = app.emit("p2p:sdp_answer_received", &payload);
                    }
                    "ice_candidate" => {
                        let _ = app.emit("p2p:ice_candidate_received", &payload);
                    }
                    "reconnect_request" => {
                        // A trusted peer wants to reconnect — payload.data contains invite_code + sdp_offer
                        if let Ok(data) = serde_json::from_str::<serde_json::Value>(&payload.data) {
                            let invite_code = data
                                .get("invite_code")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let sdp_offer = data
                                .get("sdp_offer")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let emit_payload = serde_json::json!({
                                "from_peer_id": payload.peer_id,
                                "invite_code": invite_code,
                                "sdp_offer": sdp_offer,
                            });
                            let _ = app.emit("p2p:reconnect_request", emit_payload.to_string());
                        }
                    }
                    _ => {}
                }
            }
        }
    }
}

/// Send a targeted reconnect request to a trusted peer via Nostr.
/// The request includes the invite code and SDP offer so the target can accept without
/// waiting for a separate SDP offer event — one Nostr round-trip instead of two.
#[tauri::command]
pub async fn send_reconnect_request(
    state: State<'_, AppState>,
    dht_state: State<'_, Arc<Mutex<DhtState>>>,
    target_peer_id: String,
    invite_code: String,
    sdp_offer: String,
) -> Result<(), String> {
    let from_peer_id = get_p2p_peer_id(state).await?;
    let ds = dht_state.lock().await;
    let client = ds
        .client
        .as_ref()
        .ok_or("Not connected to DHT — call join_dht_room first")?;
    let keys = ds.keys.as_ref().ok_or("No DHT keys")?;

    let payload = SignalPayload {
        msg_type: "reconnect_request".to_string(),
        peer_id: from_peer_id,
        data: serde_json::json!({
            "invite_code": invite_code,
            "sdp_offer": sdp_offer,
        })
        .to_string(),
        // Tag with target's peer_id so they receive it through their peer_id subscription
        invite_code: target_peer_id.clone(),
    };
    let content = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    let event = EventBuilder::new(Kind::from(P2P_SIGNAL_KIND), content)
        .tag(Tag::hashtag(target_peer_id))
        .sign_with_keys(keys)
        .map_err(|e| e.to_string())?;

    client.send_event(&event).await.map_err(|e| e.to_string())?;
    Ok(())
}
