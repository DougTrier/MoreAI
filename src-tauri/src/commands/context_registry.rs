// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! context_registry.rs — Phase 11F/11H/11I: Context Registry Commands
//! ====================================================================
//! CRUD operations for the context_registry table. Supports the three
//! built-in context types for V1:
//!   - brand_profile      — persistent brand identity (colors, tone, voice)
//!   - session_summary    — auto-written after workflow run completion (11H)
//!   - audience_profile   — tone/complexity targeting per segment (11I)
//!
//! A fourth type, performance_signal, is reserved for Phase 20.
//! Skills declare context access in their compiled permission manifest:
//!   "permissions": { "reads_context": ["brand_profile:example_orchard"],
//!                    "writes_context": ["session_summary"] }
//!
//! Rows are upserted in-place — history is not tracked here (see intent_log
//! for execution-time context snapshots).

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct ContextObject {
    pub context_id: String,
    pub context_type: String,
    pub name: String,
    pub data_json: String,
    pub session_id: Option<String>,
    pub created_at: String,
    pub updated_at: Option<String>,
}

#[derive(Deserialize)]
pub struct SaveContextInput {
    /// Existing context_id for updates; omit or pass "" to create new.
    pub context_id: Option<String>,
    pub context_type: String, // brand_profile | session_summary | audience_profile
    pub name: String,
    pub data_json: String, // validated as JSON but stored as TEXT
    pub session_id: Option<String>,
}

const VALID_TYPES: &[&str] = &[
    "brand_profile",
    "session_summary",
    "audience_profile",
    "performance_signal",
];

fn validate_type(t: &str) -> Result<(), String> {
    if VALID_TYPES.contains(&t) {
        Ok(())
    } else {
        Err(format!(
            "CTX-E-001: unknown context_type '{}'. Valid types: {}",
            t,
            VALID_TYPES.join(", ")
        ))
    }
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Create or update a context object.
/// If input.context_id is provided and exists, the row is updated in-place.
/// Otherwise a new UUID is assigned.
#[tauri::command]
pub async fn save_context_object(
    state: State<'_, AppState>,
    input: SaveContextInput,
) -> Result<String, String> {
    let pool = &*state.pool;

    validate_type(&input.context_type)?;

    // Validate data_json is parseable JSON
    serde_json::from_str::<serde_json::Value>(&input.data_json)
        .map_err(|e| format!("CTX-E-002: data_json is not valid JSON: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();

    // Determine if this is an update or insert
    let id_to_use = match &input.context_id {
        Some(id) if !id.is_empty() => {
            let exists = sqlx::query("SELECT 1 FROM context_registry WHERE context_id=?")
                .bind(id)
                .fetch_optional(pool)
                .await
                .map_err(|e| format!("DB error: {e}"))?
                .is_some();
            if exists {
                // Update existing row
                sqlx::query(
                    "UPDATE context_registry SET name=?, data_json=?, updated_at=? WHERE context_id=?"
                )
                .bind(&input.name).bind(&input.data_json).bind(&now).bind(id)
                .execute(pool).await
                .map_err(|e| format!("DB error updating context: {e}"))?;
                return Ok(id.clone());
            }
            id.clone()
        }
        _ => Uuid::new_v4().to_string(),
    };

    sqlx::query(
        "INSERT INTO context_registry (context_id, context_type, name, data_json, session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id_to_use)
    .bind(&input.context_type)
    .bind(&input.name)
    .bind(&input.data_json)
    .bind(&input.session_id)
    .bind(&now)
    .bind(&now)
    .execute(pool).await
    .map_err(|e| format!("DB error saving context: {e}"))?;

    Ok(id_to_use)
}

/// List context objects, optionally filtered by type.
#[tauri::command]
pub async fn list_context_objects(
    state: State<'_, AppState>,
    context_type: Option<String>,
) -> Result<Vec<ContextObject>, String> {
    let pool = &*state.pool;

    if let Some(ref t) = context_type {
        validate_type(t)?;
    }

    let rows = match &context_type {
        Some(t) => sqlx::query(
            "SELECT context_id, context_type, name, data_json, session_id, created_at, updated_at
             FROM context_registry WHERE context_type=? ORDER BY created_at DESC",
        )
        .bind(t)
        .fetch_all(pool)
        .await,
        None => sqlx::query(
            "SELECT context_id, context_type, name, data_json, session_id, created_at, updated_at
             FROM context_registry ORDER BY created_at DESC",
        )
        .fetch_all(pool)
        .await,
    }
    .map_err(|e| format!("DB error listing context: {e}"))?;

    use sqlx::Row;
    Ok(rows
        .iter()
        .map(|r| ContextObject {
            context_id: r.try_get("context_id").unwrap_or_default(),
            context_type: r.try_get("context_type").unwrap_or_default(),
            name: r.try_get("name").unwrap_or_default(),
            data_json: r.try_get("data_json").unwrap_or_default(),
            session_id: r.try_get("session_id").ok().flatten(),
            created_at: r.try_get("created_at").unwrap_or_default(),
            updated_at: r.try_get("updated_at").ok().flatten(),
        })
        .collect())
}

/// Get a single context object by ID.
#[tauri::command]
pub async fn get_context_object(
    state: State<'_, AppState>,
    context_id: String,
) -> Result<ContextObject, String> {
    let pool = &*state.pool;
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT context_id, context_type, name, data_json, session_id, created_at, updated_at
         FROM context_registry WHERE context_id=?",
    )
    .bind(&context_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("context '{}' not found", context_id))?;

    Ok(ContextObject {
        context_id: row.try_get("context_id").unwrap_or_default(),
        context_type: row.try_get("context_type").unwrap_or_default(),
        name: row.try_get("name").unwrap_or_default(),
        data_json: row.try_get("data_json").unwrap_or_default(),
        session_id: row.try_get("session_id").ok().flatten(),
        created_at: row.try_get("created_at").unwrap_or_default(),
        updated_at: row.try_get("updated_at").ok().flatten(),
    })
}

/// Delete a context object by ID.
#[tauri::command]
pub async fn delete_context_object(
    state: State<'_, AppState>,
    context_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let result = sqlx::query("DELETE FROM context_registry WHERE context_id=?")
        .bind(&context_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

    if result.rows_affected() == 0 {
        return Err(format!("context '{}' not found", context_id));
    }
    Ok(())
}

/// Write a session summary after a completed workflow run (Phase 11H convenience wrapper).
/// Upserts a session_summary context object linked to the given run and session.
#[tauri::command]
pub async fn save_session_summary(
    state: State<'_, AppState>,
    run_id: String,
    session_id: Option<String>,
    name: String,
    summary_json: String,
) -> Result<String, String> {
    // Validate JSON
    serde_json::from_str::<serde_json::Value>(&summary_json)
        .map_err(|e| format!("CTX-E-002: summary_json is not valid JSON: {e}"))?;

    let input = SaveContextInput {
        context_id: Some(format!("summary_{}", run_id)),
        context_type: "session_summary".to_string(),
        name,
        data_json: summary_json,
        session_id,
    };
    save_context_object(state, input).await
}

/// List audience profiles (Phase 11I convenience wrapper).
#[tauri::command]
pub async fn list_audience_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<ContextObject>, String> {
    list_context_objects(state, Some("audience_profile".to_string())).await
}
