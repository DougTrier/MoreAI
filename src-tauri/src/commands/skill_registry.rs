// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! skill_registry.rs — Phase 11G: Compiled Skill Registry Commands
//! =================================================================
//! Manages the skill_registry table — the catalog of sealed, validated
//! Compiled Skill artifacts that the Executor can run.
//!
//! These commands allow the Skill Builder UI (Phase 12) to register new
//! skills and the Executor to look them up by skill_id.
//!
//! Compiled Skill validation is done by the Skill Builder Compiler
//! (docs/contracts/skill-builder-compile-contract.md). The registry
//! only stores artifacts that have already passed all 11 compile checks.

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct SkillRegistryEntry {
    pub skill_id:                String,
    pub name:                    String,
    pub description:             Option<String>,
    pub version:                 String,
    pub status:                  String,
    pub compilation_hash:        String,
    pub policy_snapshot_id:      String,
    pub worker_registry_version: String,
    pub created_at:              String,
    pub deprecated_at:           Option<String>,
}

#[derive(Deserialize)]
pub struct RegisterSkillInput {
    pub name:                    String,
    pub description:             Option<String>,
    pub version:                 String,
    pub compiled_skill_json:     String,  // full sealed artifact JSON
    pub policy_snapshot_id:      String,
    pub worker_registry_version: String,
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Register a compiled skill artifact into the registry.
/// The compiled_skill_json must contain a valid `compilation_hash` field.
#[tauri::command]
pub async fn register_skill(
    state: State<'_, AppState>,
    input: RegisterSkillInput,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Extract and validate compilation_hash from the artifact
    let artifact: serde_json::Value = serde_json::from_str(&input.compiled_skill_json)
        .map_err(|e| format!("SKB-E-001: compiled_skill_json is not valid JSON: {e}"))?;

    let compilation_hash = artifact["compilation_hash"].as_str()
        .ok_or("SKB-E-001: compiled_skill_json missing compilation_hash field")?
        .to_string();

    if compilation_hash.len() != 64 {
        return Err("SKB-E-001: compilation_hash must be a 64-character SHA-256 hex string".to_string());
    }

    let skill_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO skill_registry
         (skill_id, name, description, version, status, compiled_skill_json, compilation_hash,
          policy_snapshot_id, worker_registry_version, created_at)
         VALUES (?, ?, ?, ?, 'registered', ?, ?, ?, ?, ?)"
    )
    .bind(&skill_id)
    .bind(&input.name)
    .bind(&input.description)
    .bind(&input.version)
    .bind(&input.compiled_skill_json)
    .bind(&compilation_hash)
    .bind(&input.policy_snapshot_id)
    .bind(&input.worker_registry_version)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE") {
            format!("SKB-E-002: a skill with compilation_hash '{}' is already registered", &compilation_hash[..8])
        } else {
            format!("DB error registering skill: {e}")
        }
    })?;

    Ok(skill_id)
}

/// List all registered skills (not deprecated).
#[tauri::command]
pub async fn list_skills(
    state: State<'_, AppState>,
    include_deprecated: Option<bool>,
) -> Result<Vec<SkillRegistryEntry>, String> {
    let pool = &*state.pool;
    let include_dep = include_deprecated.unwrap_or(false);

    let rows = if include_dep {
        sqlx::query(
            "SELECT skill_id, name, description, version, status, compilation_hash,
                    policy_snapshot_id, worker_registry_version, created_at, deprecated_at
             FROM skill_registry ORDER BY created_at DESC"
        )
        .fetch_all(pool).await
    } else {
        sqlx::query(
            "SELECT skill_id, name, description, version, status, compilation_hash,
                    policy_snapshot_id, worker_registry_version, created_at, deprecated_at
             FROM skill_registry WHERE status = 'registered' ORDER BY created_at DESC"
        )
        .fetch_all(pool).await
    }
    .map_err(|e| format!("DB error listing skills: {e}"))?;

    use sqlx::Row;
    Ok(rows.iter().map(|r| SkillRegistryEntry {
        skill_id:                r.try_get("skill_id").unwrap_or_default(),
        name:                    r.try_get("name").unwrap_or_default(),
        description:             r.try_get("description").ok().flatten(),
        version:                 r.try_get("version").unwrap_or_default(),
        status:                  r.try_get("status").unwrap_or_default(),
        compilation_hash:        r.try_get("compilation_hash").unwrap_or_default(),
        policy_snapshot_id:      r.try_get("policy_snapshot_id").unwrap_or_default(),
        worker_registry_version: r.try_get("worker_registry_version").unwrap_or_default(),
        created_at:              r.try_get("created_at").unwrap_or_default(),
        deprecated_at:           r.try_get("deprecated_at").ok().flatten(),
    }).collect())
}

/// Get a single skill by ID including its compiled artifact JSON.
#[tauri::command]
pub async fn get_skill(
    state: State<'_, AppState>,
    skill_id: String,
) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT skill_id, name, description, version, status, compiled_skill_json,
                compilation_hash, policy_snapshot_id, worker_registry_version, created_at, deprecated_at
         FROM skill_registry WHERE skill_id = ?"
    )
    .bind(&skill_id)
    .fetch_optional(pool).await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("skill '{}' not found", skill_id))?;

    Ok(serde_json::json!({
        "skill_id":                row.try_get::<String,_>("skill_id").unwrap_or_default(),
        "name":                    row.try_get::<String,_>("name").unwrap_or_default(),
        "description":             row.try_get::<Option<String>,_>("description").ok().flatten(),
        "version":                 row.try_get::<String,_>("version").unwrap_or_default(),
        "status":                  row.try_get::<String,_>("status").unwrap_or_default(),
        "compiled_skill_json":     row.try_get::<String,_>("compiled_skill_json").unwrap_or_default(),
        "compilation_hash":        row.try_get::<String,_>("compilation_hash").unwrap_or_default(),
        "policy_snapshot_id":      row.try_get::<String,_>("policy_snapshot_id").unwrap_or_default(),
        "worker_registry_version": row.try_get::<String,_>("worker_registry_version").unwrap_or_default(),
        "created_at":              row.try_get::<String,_>("created_at").unwrap_or_default(),
        "deprecated_at":           row.try_get::<Option<String>,_>("deprecated_at").ok().flatten(),
    }))
}

/// Deprecate a skill. Deprecated skills cannot be run by the Executor.
#[tauri::command]
pub async fn deprecate_skill(
    state: State<'_, AppState>,
    skill_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();

    let result = sqlx::query(
        "UPDATE skill_registry SET status = 'deprecated', deprecated_at = ? WHERE skill_id = ? AND status = 'registered'"
    )
    .bind(&now).bind(&skill_id)
    .execute(pool).await
    .map_err(|e| format!("DB error deprecating skill: {e}"))?;

    if result.rows_affected() == 0 {
        return Err(format!("skill '{}' not found or already deprecated", skill_id));
    }
    Ok(())
}
