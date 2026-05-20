// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! chat.rs — Dual-Channel Chat Backend for P2P

use crate::AppState;
use crate::commands::p2p::transport::{P2PEnvelope, TransportState, send_control_message};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone)]
pub struct ChatMessage {
    pub message_id: String,
    pub session_id: String,
    pub sender_peer_id: String,
    pub channel: String, // "human" or "agent"
    pub content: String,
    pub timestamp: String,
}

#[tauri::command]
pub async fn send_human_message(
    app: AppHandle,
    state: State<'_, AppState>,
    ts: State<'_, Arc<Mutex<TransportState>>>,
    session_id: String,
    content: String,
) -> Result<(), String> {
    let pool = (*state.inner().pool).clone();
    let sender_peer_id = crate::commands::p2p::identity::get_p2p_peer_id(state.clone()).await?;

    let msg = ChatMessage {
        message_id: Uuid::new_v4().to_string(),
        session_id: session_id.clone(),
        sender_peer_id: sender_peer_id.clone(),
        channel: "human".to_string(),
        content: content.clone(),
        timestamp: Utc::now().to_rfc3339(),
    };

    // Persist locally
    sqlx::query(
        "INSERT INTO p2p_messages (message_id, session_id, sender_peer_id, channel, content, timestamp)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&msg.message_id)
    .bind(&msg.session_id)
    .bind(&msg.sender_peer_id)
    .bind(&msg.channel)
    .bind(&msg.content)
    .bind(&msg.timestamp)
    .execute(&pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    // Send to peer via DataChannel — human_chat channel is NEVER injected into agent context
    let payload = serde_json::to_string(&msg).map_err(|e| e.to_string())?;
    let envelope = P2PEnvelope {
        msg_type: "human_chat".to_string(),
        payload,
    };
    let _ = send_control_message(&*ts, &envelope).await;

    // Self-emit so local UI shows the message immediately
    let _ = app.emit("p2p:human_message", &msg);

    Ok(())
}

#[tauri::command]
pub async fn send_agent_message(
    state: State<'_, AppState>,
    ts: State<'_, Arc<Mutex<TransportState>>>,
    session_id: String,
    content: String,
) -> Result<(), String> {
    let pool = (*state.inner().pool).clone();
    let sender_peer_id = crate::commands::p2p::identity::get_p2p_peer_id(state.clone()).await?;

    let msg = ChatMessage {
        message_id: Uuid::new_v4().to_string(),
        session_id: session_id.clone(),
        sender_peer_id: sender_peer_id.clone(),
        channel: "agent".to_string(),
        content: content.clone(),
        timestamp: Utc::now().to_rfc3339(),
    };

    // Persist locally
    sqlx::query(
        "INSERT INTO p2p_messages (message_id, session_id, sender_peer_id, channel, content, timestamp)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&msg.message_id)
    .bind(&msg.session_id)
    .bind(&msg.sender_peer_id)
    .bind(&msg.channel)
    .bind(&msg.content)
    .bind(&msg.timestamp)
    .execute(&pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    // Send to peer via DataChannel
    let payload = serde_json::to_string(&msg).map_err(|e| e.to_string())?;
    let envelope = P2PEnvelope {
        msg_type: "agent_chat".to_string(),
        payload,
    };
    let _ = send_control_message(&*ts, &envelope).await;

    // No self-emit: the frontend adds user prompts and AI replies directly to state.
    // Incoming peer agent messages are handled by transport.rs → p2p:agent_message.

    Ok(())
}
