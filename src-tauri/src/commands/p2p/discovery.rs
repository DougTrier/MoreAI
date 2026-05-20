// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! discovery.rs — LAN mDNS + DHT signaling

use crate::AppState;
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{AppHandle, State, Emitter};
use tokio::sync::Mutex;
use crate::commands::p2p::identity::{get_p2p_peer_id, get_p2p_public_key};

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

pub struct DhtState {
    pub connected: bool,
}

impl DhtState {
    pub fn new() -> Self {
        Self { connected: false }
    }
}

const SERVICE_TYPE: &str = "_moreai._tcp.local.";

#[tauri::command]
pub async fn start_lan_discovery(
    app: AppHandle,
    state: State<'_, AppState>,
    discovery_state: State<'_, Arc<Mutex<DiscoveryState>>>,
) -> Result<(), String> {
    let mut ds = discovery_state.lock().await;
    
    // Stop existing if any
    if let Some(daemon) = ds.daemon.take() {
        let _ = daemon.shutdown();
    }
    if let Some(task) = ds.browse_task.take() {
        task.abort();
    }

    let daemon = ServiceDaemon::new().map_err(|e| format!("Failed to create mDNS daemon: {}", e))?;
    
    // 1. Get identity
    let peer_id = get_p2p_peer_id(state.clone()).await?;
    let pub_key = get_p2p_public_key(state.clone()).await?;

    // 2. Broadcast presence
    let instance_name = peer_id.clone();
    let host_name = format!("{}.local.", peer_id);
    let port = 0; // Placeholder until transport binds a port
    
    let mut properties = HashMap::new();
    properties.insert("peer_id".to_string(), peer_id.clone());
    properties.insert("public_key".to_string(), pub_key.clone());
    
    let service_info = ServiceInfo::new(
        SERVICE_TYPE,
        &instance_name,
        &host_name,
        "",
        port,
        Some(properties),
    ).map_err(|e| format!("Failed to create service info: {}", e))?;

    daemon.register(service_info).map_err(|e| format!("Failed to register mDNS service: {}", e))?;

    // 3. Listen for others
    let receiver = daemon.browse(SERVICE_TYPE).map_err(|e| format!("Failed to browse: {}", e))?;
    let pool = (*state.inner().pool).clone();

    let _daemon_clone = daemon.clone();
    let browse_task = tokio::spawn(async move {
        // We use a blocking iterator in a separate thread/task but wait, receiver.recv_async() is available?
        while let Ok(event) = receiver.recv_async().await {
            match event {
                ServiceEvent::ServiceResolved(info) => {
                    let props = info.get_properties();
                    let found_peer_id = props.get_property_val_str("peer_id").unwrap_or("");
                    let found_pub_key = props.get_property_val_str("public_key").unwrap_or("");
                    
                    if !found_peer_id.is_empty() && !found_pub_key.is_empty() && found_peer_id != peer_id {
                        let now = chrono::Utc::now().to_rfc3339();
                        let _ = sqlx::query(
                            "INSERT INTO p2p_peers (peer_id, public_key, display_name, display_abbrev, color, last_seen, trusted)
                             VALUES (?, ?, 'Peer', 'PR', '#aaaaaa', ?, 0)
                             ON CONFLICT(peer_id) DO UPDATE SET last_seen = excluded.last_seen"
                        )
                        .bind(found_peer_id)
                        .bind(found_pub_key)
                        .bind(now)
                        .execute(&pool)
                        .await;
                        
                        let _ = app.emit("p2p:peer_discovered", found_peer_id);
                    }
                }
                ServiceEvent::ServiceRemoved(service_type, instance_name) => {
                    if service_type == SERVICE_TYPE {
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

#[tauri::command]
pub async fn join_dht_room(
    _app: AppHandle,
    _state: State<'_, AppState>,
    dht_state: State<'_, Arc<Mutex<DhtState>>>,
    _target_peer_id: Option<String>,
) -> Result<(), String> {
    let mut ds = dht_state.lock().await;
    // TODO: Implement nostr-sdk client initialization here
    // - Generate ephemeral secp256k1 key
    // - Connect to Damus/Nos.lol relays
    // - Subscribe to target_peer_id and own peer_id events (NIP-04/NIP-44)
    // - Emit ICE candidates and SDP to the peer via the Nostr relay network
    ds.connected = true;
    Ok(())
}

#[tauri::command]
pub async fn leave_dht_room(
    dht_state: State<'_, Arc<Mutex<DhtState>>>,
) -> Result<(), String> {
    let mut ds = dht_state.lock().await;
    // TODO: Disconnect nostr-sdk client cleanly
    ds.connected = false;
    Ok(())
}
