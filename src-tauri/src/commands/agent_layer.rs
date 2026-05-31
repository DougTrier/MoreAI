// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/agent_layer.rs — Phase 21 Agent Access Layer
//! ======================================================
//! API token management for external agents (Claude Code, Cursor, custom scripts)
//! that call More AI headlessly. Tokens are stored in keys.db; metadata (label,
//! hint, scopes) is in the main DB so they can be listed without revealing the key.
//!
//! Tokens are passed as `Authorization: Bearer {token}` to the Bridge Agent (19A).

use serde::{Deserialize, Serialize};

use crate::key_store;
use crate::AppState;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentTokenRow {
    pub id: String,
    pub label: String,
    pub hint: String,
    pub scopes: String,
    pub created_at: String,
    pub last_used: Option<String>,
}

#[derive(Serialize)]
pub struct GeneratedToken {
    pub meta: AgentTokenRow,
    pub token: String, // full token — only returned at generation time
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn token_service(id: &str) -> String {
    format!("agent_token:{id}")
}

fn generate_raw_token() -> String {
    // 32 random bytes → 64-char hex string prefixed "mat_"
    let bytes: Vec<u8> = (0..32).map(|_| rand::random::<u8>()).collect();
    format!("mat_{}", hex::encode(bytes))
}

fn make_hint(token: &str) -> String {
    if token.len() > 8 {
        format!("mat_…{}", &token[token.len() - 4..])
    } else {
        "mat_****".to_string()
    }
}

// ── Commands ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_agent_tokens(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<AgentTokenRow>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, label, hint, scopes, created_at, last_used FROM agent_tokens ORDER BY created_at DESC"
    )
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            use sqlx::Row;
            AgentTokenRow {
                id: r.get("id"),
                label: r.get("label"),
                hint: r.get("hint"),
                scopes: r.get("scopes"),
                created_at: r.get("created_at"),
                last_used: r.get("last_used"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn generate_agent_token(
    state: tauri::State<'_, AppState>,
    label: String,
    scopes: String,
) -> Result<GeneratedToken, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let token = generate_raw_token();
    let hint = make_hint(&token);

    // Store metadata in main DB
    sqlx::query(
        "INSERT INTO agent_tokens (id, label, hint, scopes, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&label)
    .bind(&hint)
    .bind(&scopes)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE") {
            "A token with that label already exists".to_string()
        } else {
            e.to_string()
        }
    })?;

    // Store actual token value in keys.db
    key_store::store_key(&token_service(&id), &token)
        .await
        .map_err(|e| format!("Failed to store token: {e}"))?;

    Ok(GeneratedToken {
        meta: AgentTokenRow {
            id,
            label,
            hint,
            scopes,
            created_at: now,
            last_used: None,
        },
        token,
    })
}

#[tauri::command]
pub async fn revoke_agent_token(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    // Remove from keys.db first
    let _ = key_store::delete_key(&token_service(&id)).await;

    // Remove metadata
    sqlx::query("DELETE FROM agent_tokens WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn validate_agent_token(
    state: tauri::State<'_, AppState>,
    token: String,
) -> Result<Option<AgentTokenRow>, String> {
    // Find all tokens and check each stored value — O(n) but n is small
    let all = list_agent_tokens(state.clone()).await?;
    for row in &all {
        if let Ok(stored) = key_store::retrieve_key(&token_service(&row.id)).await {
            if stored == token {
                // Update last_used
                let now = chrono::Utc::now()
                    .format("%Y-%m-%dT%H:%M:%S%.3fZ")
                    .to_string();
                if let Err(e) = sqlx::query("UPDATE agent_tokens SET last_used = ? WHERE id = ?")
                    .bind(&now)
                    .bind(&row.id)
                    .execute(&*state.pool)
                    .await
                {
                    eprintln!(
                        "[agent_layer] Failed to update last_used for token {}: {e}",
                        row.id
                    );
                }
                return Ok(Some(row.clone()));
            }
        }
    }
    Ok(None)
}

/// Deprecated — MCP server is managed by the Bridge Agent (Phase 19).
/// Use the Bridge tab in the UI to start the MCP server.
#[tauri::command]
pub fn start_agent_mcp_server(_port: u16) -> Result<(), String> {
    Err("MCP server is managed by the Bridge Agent. Use the Bridge tab to start it.".into())
}

/// Deprecated — use `generate_agent_token` with explicit scopes instead.
#[tauri::command]
pub fn generate_headless_api_token(_label: String) -> Result<(), String> {
    Err("Use the generate_agent_token command with a label and scopes parameter instead.".into())
}
