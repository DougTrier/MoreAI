// COE-4: Spokesperson Session Persistence
// =========================================
// Stores DugBee conversation turns across tab switches so the brain always
// has context from earlier in the session.  Uses the MODULE_POOL pattern
// (same as ambient_context) so bee_get_response can call it without State.

use crate::AppState;
use regex::Regex;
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

fn replace_pattern(input: &str, pattern: &str, replacement: &str) -> String {
    Regex::new(pattern)
        .map(|re| re.replace_all(input, replacement).to_string())
        .unwrap_or_else(|_| input.to_string())
}

fn clip_chars(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        return input.to_string();
    }
    let mut out: String = input.chars().take(max_chars.saturating_sub(3)).collect();
    out.push_str("...");
    out
}

/// Redact secrets before COE session text is persisted or used for continuity.
pub fn redact_coe_memory_text(input: &str) -> String {
    let mut out = input.trim().to_string();
    let replacements = [
        (r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b", "[redacted-api-key]"),
        (r"\bsk-ant-[A-Za-z0-9_-]{20,}\b", "[redacted-api-key]"),
        (r"\bsk-or-[A-Za-z0-9_-]{20,}\b", "[redacted-api-key]"),
        (r"\bAIza[0-9A-Za-z_-]{20,}\b", "[redacted-api-key]"),
        (r"\bgh[pousr]_[A-Za-z0-9_]{20,}\b", "[redacted-api-key]"),
        (r"\bAKIA[0-9A-Z]{16}\b", "[redacted-api-key]"),
        (
            r"(?i)\b(?:Bearer|Token)\s+[A-Za-z0-9._~+/=-]{12,}\b",
            "Bearer [redacted-secret]",
        ),
        (r"\b(?:\d[ -]*?){13,19}\b", "[redacted-payment-data]"),
        (r"\b\d{3}-\d{2}-\d{4}\b", "[redacted-payment-data]"),
        (
            r"\b[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\s]+",
            "[redacted-local-path]",
        ),
        (
            r"\b-?\d{1,2}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}\b",
            "[redacted-location]",
        ),
        (
            r"(?i)\b(?:lat(?:itude)?|lon(?:gitude)?)\s*[:=]?\s*-?\d{1,3}\.\d{4,}\b",
            "[redacted-location]",
        ),
        (
            r"(?i)\b(?:my\s+home|home|my|current|saved)\s+(?:zip|zipcode|zip code|postal code)\s*(?:is|:|=)?\s*\d{5}(?:-\d{4})?\b",
            "[redacted-zip]",
        ),
        (
            r"(?i)\b\d{1,6}\s+[A-Za-z0-9.'-]+(?:\s+[A-Za-z0-9.'-]+){0,4}\s+(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|boulevard|blvd|circle|cir|way|parkway|pkwy)\b\.?",
            "[redacted-address]",
        ),
    ];
    for (pattern, replacement) in replacements {
        out = replace_pattern(&out, pattern, replacement);
    }
    out = replace_pattern(
        &out,
        r#"(?i)\b(?P<label>api[_\s-]?key|password|passcode|secret|token|authorization|auth[_\s-]?token|client[_\s-]?secret)\s*[:=]\s*["']?[^"'\s,;]{4,}"#,
        "${label}: [redacted-secret]",
    );
    out = replace_pattern(
        &out,
        r"(?i)\b(?P<label>cvv|cvc|card number|credit card|payment field)\s*[:=]\s*[^;\n]+",
        "${label}: [redacted-payment-data]",
    );
    out = replace_pattern(
        &out,
        r"(?i)\b(?P<label>private|hidden)\s+(?:field|input|form field)\s*[:=]\s*[^;\n]+",
        "${label} field: [redacted-private-field]",
    );
    clip_chars(&out.split_whitespace().collect::<Vec<_>>().join(" "), 1800)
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
    let safe_role = match role {
        "user" => "user",
        "assistant" | "bee" => "assistant",
        _ => "assistant",
    };
    let safe_content = redact_coe_memory_text(content);
    let safe_tab_context = redact_coe_memory_text(tab_context);
    let _ = sqlx::query(
        "INSERT INTO coe_turns (session_id, role, content, tab_context) VALUES (?, ?, ?, ?)",
    )
    .bind(session_id)
    .bind(safe_role)
    .bind(&safe_content)
    .bind(&safe_tab_context)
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
            content: redact_coe_memory_text(&r.get::<String, _>("content")),
            tab_context: r
                .try_get::<String, _>("tab_context")
                .ok()
                .map(|value| redact_coe_memory_text(&value)),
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

/// Append a frontend-routed COE turn to the same session store used by DugBee brains.
#[tauri::command]
pub async fn coe_log_turn(
    session_id: String,
    role: String,
    content: String,
    tab_context: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let normalized_role = match role.as_str() {
        "user" => "user".to_string(),
        "assistant" | "bee" => "assistant".to_string(),
        _ => "assistant".to_string(),
    };
    let tab = redact_coe_memory_text(&tab_context.unwrap_or_default());
    let safe_content = redact_coe_memory_text(&content);
    sqlx::query(
        "INSERT INTO coe_turns (session_id, role, content, tab_context) VALUES (?, ?, ?, ?)",
    )
    .bind(&session_id)
    .bind(&normalized_role)
    .bind(&safe_content)
    .bind(&tab)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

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
            content: redact_coe_memory_text(&r.get::<String, _>("content")),
            tab_context: r
                .try_get::<String, _>("tab_context")
                .ok()
                .map(|value| redact_coe_memory_text(&value)),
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
