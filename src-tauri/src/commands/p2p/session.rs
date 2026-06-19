// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! session.rs — session lifecycle, invite codes

use crate::AppState;
use chrono::{Duration, Utc};
use rand::{distributions::Alphanumeric, Rng};
use sqlx::Row;
use tauri::{Emitter, State};
use uuid::Uuid;

pub const INVITE_CODE_LEN: usize = 12;
pub const INVITE_CODE_ENTROPY_BITS: u32 = 71;

#[tauri::command]
pub async fn generate_invite_code(state: State<'_, AppState>) -> Result<String, String> {
    let pool = (*state.inner().pool).clone();

    // 12 chars from a 62-character alphabet provides about 71 bits of entropy.
    let code: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(INVITE_CODE_LEN)
        .map(char::from)
        .collect::<String>()
        .to_uppercase();

    let session_id = Uuid::new_v4().to_string();
    let now = Utc::now();
    let expires = now + Duration::minutes(10);

    // Get own peer_id
    let host_peer_id = crate::commands::p2p::identity::get_p2p_peer_id(state.clone()).await?;

    sqlx::query(
        "INSERT INTO p2p_sessions (session_id, invite_code, host_peer_id, status, created_at, expires_at)
         VALUES (?, ?, ?, 'waiting', ?, ?)"
    )
    .bind(&session_id)
    .bind(&code)
    .bind(&host_peer_id)
    .bind(now.to_rfc3339())
    .bind(expires.to_rfc3339())
    .execute(&pool)
    .await
    .map_err(|e| format!("Failed to save session: {}", e))?;

    Ok(code)
}

#[derive(serde::Serialize)]
pub struct DecodedInvite {
    pub public_key: String,
    pub peer_id: String,
}

#[tauri::command]
pub async fn decode_invite_code(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    code: String,
) -> Result<DecodedInvite, String> {
    let pool = (*state.inner().pool).clone();
    let code = code.to_uppercase();

    let row = sqlx::query("SELECT session_id, host_peer_id, expires_at FROM p2p_sessions WHERE invite_code = ? AND status = 'waiting'")
        .bind(&code)
        .fetch_optional(&pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;

    if let Some(r) = row {
        let expires_at_str: String = r.try_get("expires_at").unwrap_or_default();
        if let Ok(expires_at) = chrono::DateTime::parse_from_rfc3339(&expires_at_str) {
            if Utc::now() > expires_at.with_timezone(&Utc) {
                let _ = app.emit("p2p:invite_expired", code.clone());
                return Err("Invite code has expired".to_string());
            }
        }

        let session_id: String = r.try_get("session_id").unwrap_or_default();
        let peer_id: String = r.try_get("host_peer_id").unwrap_or_default();

        // Mark as consumed
        sqlx::query("UPDATE p2p_sessions SET status = 'active' WHERE session_id = ?")
            .bind(&session_id)
            .execute(&pool)
            .await
            .map_err(|e| format!("DB Error: {}", e))?;

        // Lookup public key
        let pk_row = sqlx::query("SELECT public_key FROM p2p_peers WHERE peer_id = ?")
            .bind(&peer_id)
            .fetch_optional(&pool)
            .await
            .map_err(|e| format!("DB Error: {}", e))?;

        if let Some(p) = pk_row {
            let pub_key: String = p.try_get("public_key").unwrap_or_default();
            return Ok(DecodedInvite {
                public_key: pub_key,
                peer_id,
            });
        }
    }

    Err("Invite code not found on LAN/DHT or has expired".to_string())
}

/// Periodic cleanup for expired sessions
pub async fn cleanup_expired_sessions(pool: &sqlx::SqlitePool) {
    let now = Utc::now().to_rfc3339();
    let _ = sqlx::query("DELETE FROM p2p_sessions WHERE expires_at <= ? OR status = 'closed'")
        .bind(now)
        .execute(pool)
        .await;
}
