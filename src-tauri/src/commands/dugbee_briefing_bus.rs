// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// dugbee_briefing_bus.rs — D3: Agent → DugBee Briefing Bus
// =========================================================
// Any internal agent or module pushes structured briefings to this bus.
// The bus routes them to two places simultaneously:
//   1. `voice_conductor`'s in-memory queue — for immediate TTS delivery
//   2. `briefing_log` DB table — for persistence across restarts
//
// On startup, unread briefings in the DB are replayed into the conductor queue
// so DugBee never loses messages from a previous session.
//
// Priority rules:
//   High   — inserted at the front of the queue (DugBee speaks it next)
//   Normal — appended to the queue
//   Low    — appended, only spoken in Briefing mode (not proactive)
//
// NOTE: Uses sqlx::query() (non-macro) throughout because briefing_log is created
// by migration 0288, not present in the .sqlx/ offline cache.
//
// Commands exposed to the frontend:
//   briefing_push          — push a new briefing (also wires to voice_conductor)
//   briefing_list          — recent briefings, unread-first
//   briefing_acknowledge   — mark as read (by ID)
//   briefing_mark_spoken   — mark as spoken (by ID)
//   briefing_clear_read    — delete all read briefings older than N days
//   briefing_unread_count  — fast count of unread entries
//   briefing_load_startup  — replay unread briefings from DB into queue (startup)

use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use tauri::{command, State};
use uuid::Uuid;
use crate::AppState;
use crate::commands::voice_conductor::{BriefingPriority, push_briefing_internal};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BriefingEntry {
    pub id: String,
    pub agent_id: String,
    pub role: String,
    pub summary: String,
    pub detail: Option<String>,
    pub priority: String,
    pub action_needed: bool,
    pub suggested_replies: Vec<String>,
    pub read_at: Option<String>,
    pub spoken_at: Option<String>,
    pub created_at: String,
}

/// Input for pushing a new briefing from the frontend or an internal agent.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BriefingInput {
    pub agent_id: String,
    pub role: String,
    pub summary: String,
    pub detail: Option<String>,
    pub priority: Option<String>, // "high" | "normal" | "low"; defaults to "normal"
    pub action_needed: Option<bool>,
    pub suggested_replies: Option<Vec<String>>,
}

// ---------------------------------------------------------------------------
// Row mapping helper
// ---------------------------------------------------------------------------

fn row_to_entry(row: &sqlx::sqlite::SqliteRow) -> BriefingEntry {
    let replies_json: Option<String> = row.get("suggested_replies");
    let suggested_replies: Vec<String> = replies_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();

    BriefingEntry {
        id:               row.get("id"),
        agent_id:         row.get("agent_id"),
        role:             row.get("role"),
        summary:          row.get("summary"),
        detail:           row.get("detail"),
        priority:         row.get("priority"),
        action_needed:    row.get::<i64, _>("action_needed") != 0,
        suggested_replies,
        read_at:          row.get("read_at"),
        spoken_at:        row.get("spoken_at"),
        created_at:       row.get("created_at"),
    }
}

fn parse_priority(s: &str) -> BriefingPriority {
    match s {
        "high" => BriefingPriority::High,
        "low"  => BriefingPriority::Low,
        _      => BriefingPriority::Normal,
    }
}

// ---------------------------------------------------------------------------
// Module-level pool — stored at load_startup time for pool-free calls
// ---------------------------------------------------------------------------

use std::sync::OnceLock;
static MODULE_POOL: OnceLock<SqlitePool> = OnceLock::new();

fn module_pool() -> Option<&'static SqlitePool> {
    MODULE_POOL.get()
}

// ---------------------------------------------------------------------------
// Public Rust API — call from other modules without going through Tauri
// ---------------------------------------------------------------------------

/// Push a briefing from any internal Rust module (no Tauri State needed).
/// Stores to DB and forwards to the voice_conductor queue.
pub async fn bus_push(
    agent_id:         impl Into<String>,
    role:             impl Into<String>,
    summary:          impl Into<String>,
    detail:           Option<String>,
    priority_str:     &str,
    action_needed:    bool,
    suggested_replies: Vec<String>,
) {
    let agent_id   = agent_id.into();
    let role       = role.into();
    let summary    = summary.into();
    let priority   = parse_priority(priority_str);
    let id         = format!("brfg_{}", &Uuid::new_v4().to_string().replace('-', "")[..12]);
    let now        = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let action_i   = action_needed as i64;
    let replies_json = serde_json::to_string(&suggested_replies).unwrap_or_default();

    // Write to DB (non-fatal if pool not ready)
    if let Some(pool) = module_pool() {
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO briefing_log
             (id, agent_id, role, summary, detail, priority, action_needed,
              suggested_replies, created_at)
             VALUES (?,?,?,?,?,?,?,?,?)"
        )
        .bind(&id)
        .bind(&agent_id)
        .bind(&role)
        .bind(&summary)
        .bind(&detail)
        .bind(priority_str)
        .bind(action_i)
        .bind(&replies_json)
        .bind(&now)
        .execute(pool)
        .await;
    }

    // Forward to voice_conductor queue (6-param signature; detail stored in DB only)
    push_briefing_internal(
        &agent_id,
        &role,
        &summary,
        priority,
        action_needed,
        suggested_replies,
    );
}

// ---------------------------------------------------------------------------
// Startup replay — called from lib.rs after DB init
// ---------------------------------------------------------------------------

/// Load unread briefings from the DB into the voice_conductor queue.
/// Called at startup so DugBee doesn't lose messages from previous sessions.
pub async fn load_unread_briefings_to_queue(pool: &SqlitePool) -> Result<(), String> {
    // Store pool reference for pool-free helpers
    let _ = MODULE_POOL.set(pool.clone());

    let rows = sqlx::query(
        "SELECT id, agent_id, role, summary, detail, priority, action_needed,
                suggested_replies, read_at, spoken_at, created_at
         FROM briefing_log
         WHERE read_at IS NULL
         ORDER BY priority DESC, created_at ASC
         LIMIT 50"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("briefing_bus load_unread: {e}"))?;

    let count = rows.len();
    for row in &rows {
        let entry = row_to_entry(row);
        let priority = parse_priority(&entry.priority);
        push_briefing_internal(
            &entry.agent_id,
            &entry.role,
            &entry.summary,
            priority,
            entry.action_needed,
            entry.suggested_replies,
        );
    }

    if count > 0 {
        tracing::info!("Briefing bus: replayed {} unread briefing(s) into conductor queue", count);
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Push a new briefing. Stores to DB + wires to voice_conductor queue.
/// Any agent, any module — this is the single entry point.
#[command]
pub async fn briefing_push(
    input: BriefingInput,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool       = &*state.pool;
    let priority_s = input.priority.as_deref().unwrap_or("normal");
    let priority   = parse_priority(priority_s);
    let id         = format!("brfg_{}", &Uuid::new_v4().to_string().replace('-', "")[..12]);
    let now        = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let action_i   = input.action_needed.unwrap_or(false) as i64;
    let replies    = input.suggested_replies.clone().unwrap_or_default();
    let replies_json = serde_json::to_string(&replies).unwrap_or_default();

    sqlx::query(
        "INSERT INTO briefing_log
         (id, agent_id, role, summary, detail, priority, action_needed,
          suggested_replies, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)"
    )
    .bind(&id)
    .bind(&input.agent_id)
    .bind(&input.role)
    .bind(&input.summary)
    .bind(&input.detail)
    .bind(priority_s)
    .bind(action_i)
    .bind(&replies_json)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("briefing_push: {e}"))?;

    // Wire to voice_conductor queue (detail stored in DB; not in in-memory event)
    push_briefing_internal(
        &input.agent_id,
        &input.role,
        &input.summary,
        priority,
        input.action_needed.unwrap_or(false),
        replies,
    );

    Ok(id)
}

/// Fetch recent briefings, unread-first, newest within each group.
#[command]
pub async fn briefing_list(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<BriefingEntry>, String> {
    let pool = &*state.pool;
    let lim  = limit.unwrap_or(50);
    let rows = sqlx::query(
        "SELECT id, agent_id, role, summary, detail, priority, action_needed,
                suggested_replies, read_at, spoken_at, created_at
         FROM briefing_log
         ORDER BY read_at ASC, created_at DESC
         LIMIT ?"
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("briefing_list: {e}"))?;
    Ok(rows.iter().map(row_to_entry).collect())
}

/// Mark a briefing as read.
#[command]
pub async fn briefing_acknowledge(
    id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now  = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query("UPDATE briefing_log SET read_at=? WHERE id=?")
        .bind(&now)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("briefing_acknowledge: {e}"))?;
    Ok(())
}

/// Mark a briefing as spoken (voice delivery confirmed).
#[command]
pub async fn briefing_mark_spoken(
    id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now  = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query("UPDATE briefing_log SET spoken_at=? WHERE id=?")
        .bind(&now)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("briefing_mark_spoken: {e}"))?;
    Ok(())
}

/// Delete read briefings older than `days` days (default 7). Keeps unread forever.
#[command]
pub async fn briefing_clear_read(
    days: Option<i64>,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    let pool = &*state.pool;
    let d    = days.unwrap_or(7);
    let result = sqlx::query(
        "DELETE FROM briefing_log
         WHERE read_at IS NOT NULL
           AND created_at < datetime('now', ? || ' days')"
    )
    .bind(format!("-{d}"))
    .execute(pool)
    .await
    .map_err(|e| format!("briefing_clear_read: {e}"))?;
    Ok(result.rows_affected())
}

/// Fast count of unread briefings — for badge display.
#[command]
pub async fn briefing_unread_count(
    state: State<'_, AppState>,
) -> Result<i64, String> {
    let pool = &*state.pool;
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM briefing_log WHERE read_at IS NULL"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("briefing_unread_count: {e}"))?;
    Ok(count)
}

/// Replay unread briefings from DB into the conductor queue (startup hook).
/// Called from lib.rs after DB init.
#[command]
pub async fn briefing_load_startup(
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let pool = &*state.pool;
    let _ = MODULE_POOL.set(pool.clone()); // store for pool-free helpers
    let rows = sqlx::query(
        "SELECT id, agent_id, role, summary, detail, priority, action_needed,
                suggested_replies, read_at, spoken_at, created_at
         FROM briefing_log
         WHERE read_at IS NULL
         ORDER BY priority DESC, created_at ASC
         LIMIT 50"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("briefing_load_startup: {e}"))?;

    let count = rows.len();
    for row in &rows {
        let entry    = row_to_entry(row);
        let priority = parse_priority(&entry.priority);
        push_briefing_internal(
            &entry.agent_id,
            &entry.role,
            &entry.summary,
            priority,
            entry.action_needed,
            entry.suggested_replies,
        );
    }
    Ok(count)
}
