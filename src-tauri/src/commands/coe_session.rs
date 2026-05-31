// COE-4: Spokesperson Session Persistence
// =========================================
// Stores DugBee conversation turns across tab switches so the brain always
// has context from earlier in the session.  Uses the MODULE_POOL pattern
// (same as ambient_context) so bee_get_response can call it without State.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::sync::OnceLock;
use tauri::State;

// ── Module pool (pool-free access for bee.rs) ────────────────────────────────

static MODULE_POOL: OnceLock<SqlitePool> = OnceLock::new();

pub fn init_module_pool(pool: SqlitePool) {
    let _ = MODULE_POOL.set(pool);
}

fn module_pool() -> Option<&'static SqlitePool> {
    MODULE_POOL.get()
}

// ── Types ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoeTurn {
    pub id: i64,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub tab_context: Option<String>,
    pub timestamp: String,
}

// ── Internal helpers (called from bee.rs / coe_context.rs) ───────────────────

/// Append one turn to the session log.  Silently no-ops if pool not ready.
pub async fn log_turn(session_id: &str, role: &str, content: &str, tab_context: &str) {
    let Some(pool) = module_pool() else { return };
    let _ = sqlx::query(
        "INSERT INTO coe_turns (session_id, role, content, tab_context) VALUES (?, ?, ?, ?)",
    )
    .bind(session_id)
    .bind(role)
    .bind(content)
    .bind(tab_context)
    .execute(pool)
    .await;
}

/// Fetch the most recent `limit` turns for a session (oldest-first order).
pub async fn get_recent_turns(session_id: &str, limit: i64) -> Vec<CoeTurn> {
    let Some(pool) = module_pool() else {
        return vec![];
    };
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, session_id, role, content, tab_context, timestamp
         FROM coe_turns WHERE session_id = ?
         ORDER BY id DESC LIMIT ?",
    )
    .bind(session_id)
    .bind(limit)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    // Reverse to chronological order for brain context
    let mut turns: Vec<CoeTurn> = rows
        .into_iter()
        .map(|r| CoeTurn {
            id: r.get::<i64, _>("id"),
            session_id: r.get::<String, _>("session_id"),
            role: r.get::<String, _>("role"),
            content: r.get::<String, _>("content"),
            tab_context: r.try_get::<String, _>("tab_context").ok(),
            timestamp: r.get::<String, _>("timestamp"),
        })
        .collect();
    turns.reverse();
    turns
}

/// Build a compact conversation-history block for brain injection.
/// Returns None when there are no prior turns.
pub async fn get_session_history_text(session_id: &str, limit: i64) -> Option<String> {
    let turns = get_recent_turns(session_id, limit).await;
    if turns.is_empty() {
        return None;
    }

    let mut lines = vec!["[COE SESSION HISTORY]".to_string()];
    for turn in &turns {
        let speaker = if turn.role == "user" { "You" } else { "DugBee" };
        // Truncate each turn so history block stays under ~500 tokens total
        let snippet: String = turn.content.chars().take(180).collect();
        let ellipsis = if turn.content.chars().count() > 180 {
            "…"
        } else {
            ""
        };
        lines.push(format!("{}: {}{}", speaker, snippet, ellipsis));
    }
    Some(lines.join("\n"))
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Retrieve recent turns for a session (for the frontend history view).
#[tauri::command]
pub async fn coe_get_session_history(
    session_id: String,
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<CoeTurn>, String> {
    use sqlx::Row;
    let pool: &SqlitePool = &state.pool;
    let lim = limit.unwrap_or(20);
    let rows = sqlx::query(
        "SELECT id, session_id, role, content, tab_context, timestamp
         FROM coe_turns WHERE session_id = ?
         ORDER BY id DESC LIMIT ?",
    )
    .bind(&session_id)
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut turns: Vec<CoeTurn> = rows
        .into_iter()
        .map(|r| CoeTurn {
            id: r.get::<i64, _>("id"),
            session_id: r.get::<String, _>("session_id"),
            role: r.get::<String, _>("role"),
            content: r.get::<String, _>("content"),
            tab_context: r.try_get::<String, _>("tab_context").ok(),
            timestamp: r.get::<String, _>("timestamp"),
        })
        .collect();
    turns.reverse();
    Ok(turns)
}

/// Delete all turns for a session (called on COE disable).
#[tauri::command]
pub async fn coe_clear_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query("DELETE FROM coe_turns WHERE session_id = ?")
        .bind(&session_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
