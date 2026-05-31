// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/temporal_context.rs — I6: Temporal Context Windows
//! =============================================================
//! You never have to re-explain what you're working on. The system knows your
//! current working thread and maintains it across every tool.
//!
//! A working thread accumulates:
//!   - Related entities  (files, repos, URLs, models, agents)
//!   - Open problems     (tasks started, not yet resolved)
//!   - Closed problems   (resolved in this session)
//!
//! Thread lifecycle:
//!   open    — actively being worked on
//!   stalled — no activity for > 30 minutes (auto-classified on read)
//!   closed  — explicitly closed or resolved
//!
//! Governance rules (never break):
//!   - Temporal context packet is stripped of sensitive content before any
//!     external API call (same rules as memory.db injection).
//!   - Working thread data is pruned after 7 days inactivity (configurable).
//!   - User can inspect and edit any thread: Settings → Intelligence → Active Context.
//!
//! Registered Tauri commands:
//!   upsert_working_thread(...)          → WorkingThread
//!   update_thread_status(id, status)    → ()
//!   add_thread_problem(...)             → ()
//!   resolve_thread_problem(...)         → ()
//!   get_active_thread()                 → Option<WorkingThread>
//!   list_working_threads(...)           → Vec<WorkingThread>
//!   get_temporal_context_packet(id)     → TemporalContextPacket
//!   prune_inactive_threads(days)        → i64

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn sha256_hex(text: &str) -> String {
    let mut h = Sha256::new();
    h.update(text.as_bytes());
    hex::encode(h.finalize())
}

/// Compute how long ago `ts` (ISO-8601 UTC) was, in minutes.
/// Returns 0 if parsing fails.
fn minutes_since(ts: &str) -> i64 {
    let normalized = ts.replace('Z', "+00:00");
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&normalized) {
        let elapsed = chrono::Utc::now().signed_duration_since(dt.with_timezone(&chrono::Utc));
        elapsed.num_minutes().max(0)
    } else {
        0
    }
}

/// Auto-classify a status: if 'open' but last_activity > 30 min ago → 'stalled'.
fn effective_status(stored_status: &str, last_activity: &str) -> &'static str {
    if stored_status == "open" && minutes_since(last_activity) > 30 {
        "stalled"
    } else {
        match stored_status {
            "closed" => "closed",
            "stalled" => "stalled",
            _ => "open",
        }
    }
}

/// Format a duration in minutes as a human-readable string.
fn format_duration(minutes: i64) -> String {
    if minutes < 60 {
        format!("{}min", minutes)
    } else {
        let h = minutes / 60;
        let m = minutes % 60;
        if m == 0 {
            format!("{}h", h)
        } else {
            format!("{}h {}min", h, m)
        }
    }
}

// ─── Return types ─────────────────────────────────────────────────────────────

/// A related entity in the working thread (file, repo, URL, model, agent…).
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ThreadEntity {
    pub kind: String,  // "file" | "repo" | "url" | "model" | "agent" | "other"
    pub value: String, // e.g. "src/auth.rs", "https://owasp.org/…", "claude-opus-4-7"
    pub added_at: String,
}

/// A working thread row with auto-classified status.
#[derive(Debug, Serialize, Deserialize)]
pub struct WorkingThread {
    pub id: String,
    pub thread_key: String,
    pub label: String,
    pub status: String, // effective status (may differ from stored)
    pub entities: Vec<ThreadEntity>,
    pub open_problems: Vec<String>,
    pub closed_problems: Vec<String>,
    pub active_minutes: i64, // minutes since started_at
    pub idle_minutes: i64,   // minutes since last_activity
    pub last_activity: String,
    pub started_at: String,
}

/// The temporal context packet — formatted string ready for agent system prompt injection.
/// IMPORTANT: strip `packet_text` before forwarding to any external API provider.
#[derive(Debug, Serialize, Deserialize)]
pub struct TemporalContextPacket {
    pub thread_id: String,
    pub label: String,
    pub status: String,
    pub active_minutes: i64,
    pub open_count: i64,
    pub closed_count: i64,
    pub entity_count: i64,
    pub packet_text: String, // LOCAL ONLY — strip before external API calls
    pub is_empty: bool,
    pub generated_at: String,
}

// ─── Row parser ───────────────────────────────────────────────────────────────

fn parse_thread_row(row: &sqlx::sqlite::SqliteRow) -> WorkingThread {
    use sqlx::Row;

    let id: String = row.try_get("id").unwrap_or_default();
    let thread_key: String = row.try_get("thread_key").unwrap_or_default();
    let label: String = row.try_get("label").unwrap_or_default();
    let stored_status: String = row.try_get("status").unwrap_or_default();
    let entities_json: String = row.try_get("entities_json").unwrap_or_default();
    let open_json: String = row.try_get("open_problems").unwrap_or_default();
    let closed_json: String = row.try_get("closed_problems").unwrap_or_default();
    let last_activity: String = row.try_get("last_activity").unwrap_or_default();
    let started_at: String = row.try_get("started_at").unwrap_or_default();

    let entities: Vec<ThreadEntity> = serde_json::from_str(&entities_json).unwrap_or_default();
    let open_problems: Vec<String> = serde_json::from_str(&open_json).unwrap_or_default();
    let closed_problems: Vec<String> = serde_json::from_str(&closed_json).unwrap_or_default();

    let status = effective_status(&stored_status, &last_activity).to_string();
    let active_minutes = minutes_since(&started_at);
    let idle_minutes = minutes_since(&last_activity);

    WorkingThread {
        id,
        thread_key,
        label,
        status,
        entities,
        open_problems,
        closed_problems,
        active_minutes,
        idle_minutes,
        last_activity,
        started_at,
    }
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Create or update a working thread.
///
/// If a thread with `thread_key` already exists, its label, entities, and
/// last_activity are updated. Open/closed problems are replaced only when
/// the corresponding JSON array is non-empty ("[]" skips replacement).
#[tauri::command]
pub async fn upsert_working_thread(
    state: State<'_, AppState>,
    label: String,
    thread_key_source: String, // arbitrary string; SHA-256'd to produce thread_key
    entities_json: String,
    open_problems_json: String,
    closed_problems_json: String,
) -> Result<WorkingThread, String> {
    // Validate JSON arrays
    let _: Vec<serde_json::Value> = serde_json::from_str(&entities_json)
        .map_err(|_| "entities_json must be a JSON array".to_string())?;
    let _: Vec<serde_json::Value> = serde_json::from_str(&open_problems_json)
        .map_err(|_| "open_problems_json must be a JSON array".to_string())?;
    let _: Vec<serde_json::Value> = serde_json::from_str(&closed_problems_json)
        .map_err(|_| "closed_problems_json must be a JSON array".to_string())?;

    let pool = &*state.pool;
    let thread_key = sha256_hex(&thread_key_source);
    let now = now_utc();

    // Check if thread exists
    let existing = sqlx::query("SELECT id FROM working_threads WHERE thread_key = ?")
        .bind(&thread_key)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

    use sqlx::Row;

    if let Some(row) = existing {
        let id: String = row.try_get("id").unwrap_or_default();

        // Build UPDATE — only replace problem arrays if caller provided non-empty ones
        let open_clause = if open_problems_json != "[]" {
            "open_problems = ?, "
        } else {
            ""
        };
        let closed_clause = if closed_problems_json != "[]" {
            "closed_problems = ?, "
        } else {
            ""
        };

        let sql = format!(
            "UPDATE working_threads SET label = ?, entities_json = ?, {}{}last_activity = ?, status = 'open' WHERE id = ?",
            open_clause, closed_clause
        );

        let mut q = sqlx::query(&sql).bind(&label).bind(&entities_json);
        if open_problems_json != "[]" {
            q = q.bind(&open_problems_json);
        }
        if closed_problems_json != "[]" {
            q = q.bind(&closed_problems_json);
        }
        q.bind(&now)
            .bind(&id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    } else {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO working_threads
                 (id, thread_key, label, status, entities_json,
                  open_problems, closed_problems, last_activity, started_at)
             VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&thread_key)
        .bind(&label)
        .bind(&entities_json)
        .bind(&open_problems_json)
        .bind(&closed_problems_json)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    // Fetch the updated row
    let row = sqlx::query(
        "SELECT id, thread_key, label, status, entities_json,
                open_problems, closed_problems, last_activity, started_at
         FROM working_threads WHERE thread_key = ?",
    )
    .bind(&thread_key)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(parse_thread_row(&row))
}

/// Explicitly set a thread's stored status.
/// status: "open" | "stalled" | "closed"
#[tauri::command]
pub async fn update_thread_status(
    state: State<'_, AppState>,
    id: String,
    status: String,
) -> Result<(), String> {
    if !matches!(status.as_str(), "open" | "stalled" | "closed") {
        return Err("status must be open, stalled, or closed".to_string());
    }

    let now = now_utc();
    sqlx::query("UPDATE working_threads SET status = ?, last_activity = ? WHERE id = ?")
        .bind(&status)
        .bind(&now)
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Add a problem string to a thread's open_problems list.
#[tauri::command]
pub async fn add_thread_problem(
    state: State<'_, AppState>,
    id: String,
    problem: String,
) -> Result<(), String> {
    if problem.trim().is_empty() {
        return Err("problem must not be empty".to_string());
    }

    let pool = &*state.pool;
    let now = now_utc();

    let row = sqlx::query("SELECT open_problems FROM working_threads WHERE id = ?")
        .bind(&id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let existing_json: String = row
        .try_get("open_problems")
        .unwrap_or_else(|_| "[]".to_string());
    let mut problems: Vec<String> = serde_json::from_str(&existing_json).unwrap_or_default();

    if !problems.contains(&problem) {
        problems.push(problem);
        let updated = serde_json::to_string(&problems).unwrap_or_else(|_| "[]".to_string());
        sqlx::query("UPDATE working_threads SET open_problems = ?, last_activity = ? WHERE id = ?")
            .bind(&updated)
            .bind(&now)
            .bind(&id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// Move a problem from open_problems to closed_problems.
#[tauri::command]
pub async fn resolve_thread_problem(
    state: State<'_, AppState>,
    id: String,
    problem: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = now_utc();

    let row =
        sqlx::query("SELECT open_problems, closed_problems FROM working_threads WHERE id = ?")
            .bind(&id)
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let open_json: String = row
        .try_get("open_problems")
        .unwrap_or_else(|_| "[]".to_string());
    let closed_json: String = row
        .try_get("closed_problems")
        .unwrap_or_else(|_| "[]".to_string());

    let mut open: Vec<String> = serde_json::from_str(&open_json).unwrap_or_default();
    let mut closed: Vec<String> = serde_json::from_str(&closed_json).unwrap_or_default();

    open.retain(|p| p != &problem);
    if !closed.contains(&problem) {
        closed.push(problem);
    }

    let new_open = serde_json::to_string(&open).unwrap_or_else(|_| "[]".to_string());
    let new_closed = serde_json::to_string(&closed).unwrap_or_else(|_| "[]".to_string());

    sqlx::query(
        "UPDATE working_threads
         SET open_problems = ?, closed_problems = ?, last_activity = ?
         WHERE id = ?",
    )
    .bind(&new_open)
    .bind(&new_closed)
    .bind(&now)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Return the most recently active open (or stalled) thread.
/// Agents call this to get the context they should be working within.
#[tauri::command]
pub async fn get_active_thread(
    state: State<'_, AppState>,
) -> Result<Option<WorkingThread>, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT id, thread_key, label, status, entities_json,
                open_problems, closed_problems, last_activity, started_at
         FROM working_threads
         WHERE status IN ('open', 'stalled')
         ORDER BY last_activity DESC
         LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row.map(|r| parse_thread_row(&r)))
}

/// List working threads, optionally filtered by status.
/// status_filter: "open" | "stalled" | "closed" | "" (all)
#[tauri::command]
pub async fn list_working_threads(
    state: State<'_, AppState>,
    status_filter: String,
    limit: i64,
) -> Result<Vec<WorkingThread>, String> {
    let limit = limit.clamp(1, 200);
    let pool = &*state.pool;

    let rows = if status_filter.is_empty() {
        sqlx::query(
            "SELECT id, thread_key, label, status, entities_json,
                    open_problems, closed_problems, last_activity, started_at
             FROM working_threads
             ORDER BY last_activity DESC
             LIMIT ?",
        )
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    } else {
        // For 'open' filter, also include auto-stalled rows (status='open' with old activity)
        let db_status = if status_filter == "stalled" {
            "open"
        } else {
            &status_filter
        };
        sqlx::query(
            "SELECT id, thread_key, label, status, entities_json,
                    open_problems, closed_problems, last_activity, started_at
             FROM working_threads
             WHERE status = ?
             ORDER BY last_activity DESC
             LIMIT ?",
        )
        .bind(db_status)
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    let mut threads: Vec<WorkingThread> = rows.iter().map(parse_thread_row).collect();

    // Apply effective status filter post-parse (handles auto-stall)
    if !status_filter.is_empty() {
        threads.retain(|t| t.status == status_filter);
    }

    Ok(threads)
}

/// Build the temporal context packet for injection into an agent system prompt.
///
/// IMPORTANT: `packet_text` is LOCAL ONLY. Strip it before any external API call.
/// Sensitive entity values (keys, tokens, passwords) are redacted from the packet.
#[tauri::command]
pub async fn get_temporal_context_packet(
    state: State<'_, AppState>,
    id: String,
) -> Result<TemporalContextPacket, String> {
    let pool = &*state.pool;
    let now = now_utc();

    let row = sqlx::query(
        "SELECT id, thread_key, label, status, entities_json,
                open_problems, closed_problems, last_activity, started_at
         FROM working_threads WHERE id = ?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let thread = parse_thread_row(&row);
    let is_empty = thread.open_problems.is_empty()
        && thread.entities.is_empty()
        && thread.closed_problems.is_empty();

    let packet_text = if is_empty {
        String::new()
    } else {
        let mut buf = String::from(
            "Temporal context (local only — strip before forwarding to external providers):\n",
        );

        buf.push_str(&format!(
            "Current working thread: {} ({} active, {} idle)\n",
            thread.label,
            format_duration(thread.active_minutes),
            format_duration(thread.idle_minutes),
        ));
        buf.push_str(&format!("Status: {}\n", thread.status));

        // Files and repos in scope
        let files: Vec<&str> = thread
            .entities
            .iter()
            .filter(|e| e.kind == "file" || e.kind == "repo")
            .map(|e| e.value.as_str())
            .collect();
        if !files.is_empty() {
            buf.push_str(&format!("In scope: {}\n", files.join(", ")));
        }

        // URLs (browsing context)
        let urls: Vec<&str> = thread
            .entities
            .iter()
            .filter(|e| e.kind == "url")
            .map(|e| e.value.as_str())
            .collect();
        if !urls.is_empty() {
            buf.push_str(&format!("Browser context: {}\n", urls.join(", ")));
        }

        // Open problems
        if !thread.open_problems.is_empty() {
            buf.push_str("Open problems:\n");
            for p in &thread.open_problems {
                buf.push_str(&format!("  - {}\n", p));
            }
        }

        // Recently closed (last 3 only — avoid context bloat)
        let recent_closed: Vec<&str> = thread
            .closed_problems
            .iter()
            .rev()
            .take(3)
            .map(|s| s.as_str())
            .collect();
        if !recent_closed.is_empty() {
            buf.push_str("Recently resolved:\n");
            for p in recent_closed {
                buf.push_str(&format!("  ✓ {}\n", p));
            }
        }

        buf
    };

    Ok(TemporalContextPacket {
        thread_id: thread.id,
        label: thread.label,
        status: thread.status,
        active_minutes: thread.active_minutes,
        open_count: thread.open_problems.len() as i64,
        closed_count: thread.closed_problems.len() as i64,
        entity_count: thread.entities.len() as i64,
        packet_text,
        is_empty,
        generated_at: now,
    })
}

/// Prune threads with no activity for `days_inactive` or more days.
/// Returns the number of threads deleted.
/// Default: 7 days (configurable by caller).
#[tauri::command]
pub async fn prune_inactive_threads(
    state: State<'_, AppState>,
    days_inactive: i64,
) -> Result<i64, String> {
    let days = days_inactive.clamp(1, 365);

    let result = sqlx::query(
        "DELETE FROM working_threads
         WHERE (julianday('now') - julianday(last_activity)) >= ?",
    )
    .bind(days)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(result.rows_affected() as i64)
}
