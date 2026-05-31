// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! swarm_gate.rs — Swarm Project Gate
//! ====================================
//! Configures and enforces a locked working directory for agent swarms.
//! Agents operating on an external project copy are scope-locked to that
//! directory. All file writes, reads, and compile checks are validated
//! against this root before execution.
//!
//! Stored in app_config:
//!   swarm_project_root         → absolute path to the target project directory
//!   swarm_gate_compile_check   → "true"/"false"
//!   swarm_gate_patch_only      → "true"/"false"
//!   swarm_gate_block_migrations→ "true"/"false"
//!   swarm_gate_require_approval→ "true"/"false"  (on destructive ops)
//!   swarm_gate_active          → "true"/"false"

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone)]
pub struct SwarmGateConfig {
    pub project_root: Option<String>,
    pub active: bool,
    pub require_compile_check: bool,
    pub patch_only: bool,
    pub block_migration_edits: bool,
    pub require_human_approval_on_delete: bool,
}

impl Default for SwarmGateConfig {
    fn default() -> Self {
        Self {
            project_root: None,
            active: false,
            require_compile_check: true,
            patch_only: true,
            block_migration_edits: true,
            require_human_approval_on_delete: true,
        }
    }
}

async fn get_config_value(pool: &sqlx::SqlitePool, key: &str) -> Option<String> {
    sqlx::query_scalar!("SELECT value FROM app_config WHERE key = ?", key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
}

async fn set_config_value(pool: &sqlx::SqlitePool, key: &str, value: &str) -> Result<(), String> {
    sqlx::query!(
        "INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key, value
    )
    .execute(pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_swarm_gate_config(state: State<'_, AppState>) -> Result<SwarmGateConfig, String> {
    let pool = &*state.pool;
    Ok(SwarmGateConfig {
        project_root: get_config_value(pool, "swarm_project_root").await,
        active: get_config_value(pool, "swarm_gate_active").await.as_deref() == Some("true"),
        require_compile_check: get_config_value(pool, "swarm_gate_compile_check")
            .await
            .as_deref()
            != Some("false"),
        patch_only: get_config_value(pool, "swarm_gate_patch_only")
            .await
            .as_deref()
            != Some("false"),
        block_migration_edits: get_config_value(pool, "swarm_gate_block_migrations")
            .await
            .as_deref()
            != Some("false"),
        require_human_approval_on_delete: get_config_value(pool, "swarm_gate_require_approval")
            .await
            .as_deref()
            != Some("false"),
    })
}

#[tauri::command]
pub async fn set_swarm_project_root(
    state: State<'_, AppState>,
    path: String,
) -> Result<SwarmGateConfig, String> {
    let pool = &*state.pool;

    // Validate the path exists and is a directory
    let canonical = std::fs::canonicalize(&path)
        .map_err(|_| format!("Path does not exist or cannot be accessed: {}", path))?;
    if !canonical.is_dir() {
        return Err(format!("Path is not a directory: {}", path));
    }

    // Refuse to set the path to the running app's own source — agents must
    // work in the COPY, never in the live production source.
    let canonical_str = canonical.to_string_lossy().to_string();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_string_lossy().to_string()))
        .unwrap_or_default();
    if exe_dir.starts_with(&canonical_str) || canonical_str.starts_with(&exe_dir) {
        return Err(
            "Cannot set swarm project root to the running application directory. Use a copy."
                .to_string(),
        );
    }

    set_config_value(pool, "swarm_project_root", &canonical_str).await?;
    set_config_value(pool, "swarm_gate_active", "true").await?;

    get_swarm_gate_config(state).await
}

#[tauri::command]
pub async fn update_swarm_gate_flags(
    state: State<'_, AppState>,
    require_compile_check: bool,
    patch_only: bool,
    block_migration_edits: bool,
    require_human_approval_on_delete: bool,
) -> Result<SwarmGateConfig, String> {
    let pool = &*state.pool;
    set_config_value(
        pool,
        "swarm_gate_compile_check",
        if require_compile_check {
            "true"
        } else {
            "false"
        },
    )
    .await?;
    set_config_value(
        pool,
        "swarm_gate_patch_only",
        if patch_only { "true" } else { "false" },
    )
    .await?;
    set_config_value(
        pool,
        "swarm_gate_block_migrations",
        if block_migration_edits {
            "true"
        } else {
            "false"
        },
    )
    .await?;
    set_config_value(
        pool,
        "swarm_gate_require_approval",
        if require_human_approval_on_delete {
            "true"
        } else {
            "false"
        },
    )
    .await?;
    get_swarm_gate_config(state).await
}

#[tauri::command]
pub async fn deactivate_swarm_gate(state: State<'_, AppState>) -> Result<(), String> {
    set_config_value(&*state.pool, "swarm_gate_active", "false").await
}

/// Called by any agent file-write command to enforce the scope gate.
/// Returns Ok(canonical_path) if write is permitted, Err with reason if blocked.
#[tauri::command]
pub async fn validate_swarm_path(
    state: State<'_, AppState>,
    target_path: String,
) -> Result<String, String> {
    let pool = &*state.pool;
    let active = get_config_value(pool, "swarm_gate_active").await.as_deref() == Some("true");
    if !active {
        return Ok(target_path); // gate is off — passthrough
    }

    let root = get_config_value(pool, "swarm_project_root")
        .await
        .ok_or("Swarm gate is active but no project root is configured.")?;

    let root_path = std::fs::canonicalize(&root)
        .map_err(|_| format!("Swarm project root no longer exists: {}", root))?;
    let target = std::fs::canonicalize(&target_path)
        .map_err(|_| format!("Target path does not exist: {}", target_path))?;

    if !target.starts_with(&root_path) {
        return Err(format!(
            "SWARM GATE BLOCKED: path '{}' is outside the configured project root '{}'.",
            target_path, root
        ));
    }

    // Block migration edits if configured
    let block_migrations = get_config_value(pool, "swarm_gate_block_migrations")
        .await
        .as_deref()
        != Some("false");
    if block_migrations {
        let path_str = target.to_string_lossy().to_lowercase();
        if path_str.contains("migrations") && path_str.ends_with(".sql") {
            return Err("SWARM GATE BLOCKED: editing applied migration files is prohibited. Create a new migration instead.".to_string());
        }
    }

    Ok(target.to_string_lossy().to_string())
}

/// Returns a plain-English summary of the current gate status for display in the UI.
#[tauri::command]
pub async fn get_swarm_gate_status(state: State<'_, AppState>) -> Result<String, String> {
    let config = get_swarm_gate_config(state).await?;
    if !config.active {
        return Ok("Swarm gate inactive — agents have no directory restriction.".to_string());
    }
    let root = config
        .project_root
        .unwrap_or_else(|| "(not set)".to_string());
    Ok(format!(
        "ACTIVE → {root} | compile-check:{} | patch-only:{} | block-migrations:{} | approval-on-delete:{}",
        config.require_compile_check,
        config.patch_only,
        config.block_migration_edits,
        config.require_human_approval_on_delete,
    ))
}
