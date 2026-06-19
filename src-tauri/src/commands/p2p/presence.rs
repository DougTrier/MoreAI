// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! presence.rs — Cursor Presence Backend for P2P

use crate::commands::p2p::transport::{send_stream_message, P2PEnvelope, TransportState};
use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
#[cfg(debug_assertions)]
use tauri::Emitter;
use tauri::{AppHandle, State};
use tokio::sync::Mutex;

#[derive(Serialize, Deserialize, Clone)]
pub struct CursorPayload {
    pub peer_id: String,
    pub peer_abbrev: String,
    pub color: String,
    pub x: f64,
    pub y: f64,
    pub workspace_id: String,
    pub file_path: String,
    pub timestamp: String,
}

#[tauri::command]
pub async fn broadcast_cursor_position(
    #[allow(unused_variables)] app: AppHandle,
    state: State<'_, AppState>,
    ts: State<'_, Arc<Mutex<TransportState>>>,
    x: f64,
    y: f64,
    workspace_id: String,
    file_path: String,
) -> Result<(), String> {
    let pool = (*state.inner().pool).clone();
    let peer_id = crate::commands::p2p::identity::get_p2p_peer_id(state.clone()).await?;

    // Lookup self peer info for abbrev and color
    let row = sqlx::query("SELECT display_abbrev, color FROM p2p_peers WHERE peer_id = ?")
        .bind(&peer_id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;

    let (peer_abbrev, color) = if let Some(r) = row {
        use sqlx::Row;
        (
            r.try_get::<String, _>("display_abbrev")
                .unwrap_or_else(|_| "ME".to_string()),
            r.try_get::<String, _>("color")
                .unwrap_or_else(|_| "#5b6ef5".to_string()),
        )
    } else {
        ("ME".to_string(), "#5b6ef5".to_string())
    };

    let payload = CursorPayload {
        peer_id,
        peer_abbrev,
        color,
        x,
        y,
        workspace_id,
        file_path,
        timestamp: Utc::now().to_rfc3339(),
    };

    // Send to peer via stream DataChannel (unreliable — stale cursor data is fine to drop)
    let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let envelope = P2PEnvelope {
        msg_type: "cursor".to_string(),
        payload: payload_json,
    };
    let _ = send_stream_message(&*ts, &envelope).await;

    // Self-emit so local render loop shows own cursor in debug builds
    #[cfg(debug_assertions)]
    let _ = app.emit("p2p:cursor_moved", &payload);

    Ok(())
}
