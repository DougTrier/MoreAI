// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State, Emitter};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PlatformInfo {
    pub platform: String,
    pub has_key: bool,
}

#[tauri::command]
pub async fn save_stream_key(
    state: State<'_, AppState>,
    platform: String,
    key: String,
) -> Result<(), String> {
    let key_ref = format!("stream_key_{}", platform);
    
    // Store actual key in secure keys.db
    crate::key_store::store_key(&key_ref, &key).await?;

    // Record reference in main DB
    sqlx::query(
        "INSERT INTO p2p_stream_keys (platform, key_ref) VALUES (?, ?)
         ON CONFLICT(platform) DO UPDATE SET key_ref = excluded.key_ref"
    )
    .bind(&platform)
    .bind(&key_ref)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn get_configured_platforms(
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    // Return only names, never the keys
    let rows = sqlx::query_scalar::<_, String>("SELECT platform FROM p2p_stream_keys")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?;

    Ok(rows)
}

#[tauri::command]
pub async fn delete_stream_key(
    state: State<'_, AppState>,
    platform: String,
) -> Result<(), String> {
    let key_ref = format!("stream_key_{}", platform);
    
    // Remove from secure keys.db
    crate::key_store::delete_key(&key_ref).await?;

    // Remove from main DB
    sqlx::query("DELETE FROM p2p_stream_keys WHERE platform = ?")
        .bind(&platform)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?;

    Ok(())
}

// Global streaming state simulation
struct StreamState {
    pub active: bool,
    pub platform: Option<String>,
    pub mic_muted: bool,
}

lazy_static::lazy_static! {
    static ref STREAM_STATE: Arc<Mutex<StreamState>> = Arc::new(Mutex::new(StreamState {
        active: false,
        platform: None,
        mic_muted: false,
    }));
}

#[tauri::command]
pub async fn start_stream(
    app: AppHandle,
    _state: State<'_, AppState>,
    platform: String,
) -> Result<(), String> {
    let key_ref = format!("stream_key_{}", platform);
    
    // Retrieve actual key from secure keys.db
    let _raw_key = crate::key_store::retrieve_key(&key_ref).await?;

    let mut st = STREAM_STATE.lock().unwrap();
    if st.active {
        return Err("Stream already active".to_string());
    }

    st.active = true;
    st.platform = Some(platform.clone());
    
    // Simulate connection and streaming
    let _ = app.emit("stream:status_changed", serde_json::json!({
        "status": "live",
        "platform": platform,
    }));

    Ok(())
}

#[tauri::command]
pub async fn stop_stream(
    app: AppHandle,
) -> Result<(), String> {
    let mut st = STREAM_STATE.lock().unwrap();
    st.active = false;
    st.platform = None;

    let _ = app.emit("stream:status_changed", serde_json::json!({
        "status": "offline",
    }));

    Ok(())
}

#[tauri::command]
pub async fn get_stream_status() -> Result<serde_json::Value, String> {
    let st = STREAM_STATE.lock().unwrap();
    Ok(serde_json::json!({
        "active": st.active,
        "platform": st.platform,
        "mic_muted": st.mic_muted,
    }))
}

#[tauri::command]
pub async fn mute_stream_mic(app: AppHandle) -> Result<(), String> {
    let mut st = STREAM_STATE.lock().unwrap();
    st.mic_muted = true;
    let _ = app.emit("stream:mic_state_changed", serde_json::json!({ "muted": true }));
    Ok(())
}

#[tauri::command]
pub async fn unmute_stream_mic(app: AppHandle) -> Result<(), String> {
    let mut st = STREAM_STATE.lock().unwrap();
    st.mic_muted = false;
    let _ = app.emit("stream:mic_state_changed", serde_json::json!({ "muted": false }));
    Ok(())
}

#[tauri::command]
pub async fn get_app_hwnd(app: AppHandle) -> Result<String, String> {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(hwnd) = window.hwnd() {
            return Ok(format!("{:?}", hwnd));
        }
    }
    Err("Failed to get HWND".to_string())
}
