// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! context_bus.rs — Shared Semantic Operational Memory Bus
//! ========================================================
//! Pub/sub system connecting all More AI subsystems. Every significant
//! operation publishes a structured message; any subsystem can query
//! relevant context before processing. Zero internet required.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ContextBusMessage {
    pub id: String,
    pub source_system: String, // chat/swarm/pipeline/scheduler/kb/redteam/build/writing/create
    pub message_type: String, // discovery/conclusion/artifact/execution_summary/critique/validation/routing_lesson
    pub content: serde_json::Value,
    pub relevance_tags: Vec<String>,
    pub session_id: Option<String>,
    pub ttl_hours: i64,
    pub created_at: String,
}

/// Publish a message to the context bus.
#[tauri::command]
pub async fn publish_context_bus_message(
    source_system: String,
    message_type: String,
    content_json: String,
    tags: Vec<String>,
    session_id: Option<String>,
    ttl_hours: Option<i64>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let ttl = ttl_hours.unwrap_or(24);
    let tags_json = serde_json::to_string(&tags).unwrap_or_default();
    let content: serde_json::Value = serde_json::from_str(&content_json)
        .unwrap_or(serde_json::Value::String(content_json.clone()));

    let expires_at = chrono::Utc::now()
        .checked_add_signed(chrono::Duration::hours(ttl))
        .map(|t| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
        .unwrap_or_default();

    let content_str = content.to_string();

    sqlx::query!(
        r#"INSERT INTO context_bus_messages
               (id, source_system, message_type, content, relevance_tags, session_id, ttl_hours, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)"#,
        id, source_system, message_type, content_str, tags_json, session_id, ttl, expires_at
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Emit Tauri event for live feed
    let _ = app.emit(
        "context_bus:message",
        serde_json::json!({
            "id": id,
            "source_system": source_system,
            "message_type": message_type,
            "tags": tags,
            "session_id": session_id
        }),
    );

    Ok(id)
}

/// Query context bus messages by relevance tags.
#[tauri::command]
pub async fn query_context_bus(
    tags: Vec<String>,
    limit: Option<i64>,
    max_age_hours: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<ContextBusMessage>, String> {
    let pool = &*state.pool;
    let n = limit.unwrap_or(50);
    let age_hours = max_age_hours.unwrap_or(48);

    let cutoff = chrono::Utc::now()
        .checked_sub_signed(chrono::Duration::hours(age_hours))
        .map(|t| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
        .unwrap_or_default();

    let rows = sqlx::query!(
        r#"SELECT id, source_system, message_type, content, relevance_tags,
                  session_id, ttl_hours, created_at
           FROM context_bus_messages
           WHERE created_at > ?
             AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
           ORDER BY created_at DESC LIMIT ?"#,
        cutoff,
        n
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Filter by tag overlap if tags provided
    let messages: Vec<ContextBusMessage> = rows
        .into_iter()
        .filter_map(|r| {
            let row_tags: Vec<String> = serde_json::from_str(&r.relevance_tags).unwrap_or_default();
            if tags.is_empty() || tags.iter().any(|t| row_tags.contains(t)) {
                let content = serde_json::from_str(&r.content).unwrap_or(serde_json::Value::Null);
                Some(ContextBusMessage {
                    id: r.id.unwrap_or_default(),
                    source_system: r.source_system,
                    message_type: r.message_type,
                    content,
                    relevance_tags: row_tags,
                    session_id: r.session_id,
                    ttl_hours: r.ttl_hours,
                    created_at: r.created_at,
                })
            } else {
                None
            }
        })
        .collect();

    Ok(messages)
}

/// Expire old messages past their TTL.
#[tauri::command]
pub async fn expire_context_bus_messages(state: State<'_, AppState>) -> Result<u64, String> {
    let pool = &*state.pool;

    let result = sqlx::query!(
        "DELETE FROM context_bus_messages WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(result.rows_affected())
}

/// Get recent bus messages for the live feed viewer.
#[tauri::command]
pub async fn get_context_bus_feed(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<ContextBusMessage>, String> {
    query_context_bus(vec![], limit, Some(72), state).await
}

/// I0 wiring — inject recent context bus messages into an agent system prompt.
///
/// Returns a short formatted string (or empty string if no messages) suitable
/// for appending to the system prompt. Reads the last 5 messages from the
/// last 4 hours that match this session or are session-agnostic.
/// Called from engine.rs before each API call.
pub(crate) async fn get_context_snippet(session_id: &str, pool: &sqlx::SqlitePool) -> String {
    use sqlx::Row;
    let cutoff = chrono::Utc::now()
        .checked_sub_signed(chrono::Duration::hours(4))
        .map(|t| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
        .unwrap_or_default();

    let rows = sqlx::query(
        "SELECT source_system, message_type, content FROM context_bus_messages
         WHERE (session_id = ? OR session_id IS NULL)
           AND created_at > ?
           AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ORDER BY created_at DESC LIMIT 5",
    )
    .bind(session_id)
    .bind(&cutoff)
    .fetch_all(pool)
    .await;

    match rows {
        Ok(rows) if !rows.is_empty() => {
            let mut parts = Vec::new();
            for row in &rows {
                let src: String = row.get(0);
                let mtype: String = row.get(1);
                let content: String = row.get(2);
                // Truncate very long content so we don't bloat the prompt
                let snippet = if content.len() > 200 {
                    format!("{}…", crate::text_utils::truncate_bytes(&content, 200))
                } else {
                    content
                };
                parts.push(format!("[{src}/{mtype}] {snippet}"));
            }
            format!(
                "\n\n[Context Bus — recent activity]\n{}\n",
                parts.join("\n")
            )
        }
        _ => String::new(),
    }
}
