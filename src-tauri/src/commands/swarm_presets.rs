// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/swarm_presets.rs — Named Swarm Preset CRUD
//! =====================================================
//! Users build a model lineup in the IDE or Chat pill bar, hit "Create Swarm",
//! name it, and the configuration is persisted here.  Any workspace in the
//! application can load a preset to instantly restore that lineup.
//!
//! Uses sqlx::query() (runtime) rather than sqlx::query!() (compile-time)
//! because the migration runs after the binary is compiled.
//!
//! -- COMMANDS --
//!   list_swarm_presets()                     -> Vec<SwarmPresetSummary>
//!   get_swarm_preset(id)                     -> SwarmPresetDetail
//!   save_swarm_preset(name, members)         -> SwarmPresetSummary
//!   update_swarm_preset(id, members)         -> SwarmPresetSummary
//!   rename_swarm_preset(id, name)            -> ()
//!   delete_swarm_preset(id)                  -> ()

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use tauri::{Emitter, State};

// ── Public return types ──────────────────────────────────────────────────────

#[derive(Debug, Serialize, Clone)]
pub struct SwarmTemplate {
    pub id: String,
    pub name: String,
    pub description: String,
    pub lanes_json: String,
    pub created_at: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct SwarmPresetSummary {
    pub id: String,
    pub name: String,
    pub member_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct SwarmPresetMember {
    pub model_id: String,
    pub display_name: String,
    pub provider_type: String,
    pub source_class: String,
    pub instance_count: i64,
    pub sort_order: i64,
    pub missing: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct SwarmPresetDetail {
    pub id: String,
    pub name: String,
    pub members: Vec<SwarmPresetMember>,
    pub created_at: String,
    pub updated_at: String,
}

// ── Input types ──────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct PresetMemberInput {
    pub model_id: String,
    pub instance_count: i64,
    pub sort_order: i64,
}

// ── Commands ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_swarm_presets(
    state: State<'_, AppState>,
) -> Result<Vec<SwarmPresetSummary>, String> {
    let rows = sqlx::query(
        r#"SELECT p.id, p.name, p.created_at, p.updated_at,
                  COUNT(m.model_id) AS member_count
           FROM named_swarm_presets p
           LEFT JOIN named_swarm_preset_members m ON m.preset_id = p.id
           GROUP BY p.id
           ORDER BY p.updated_at DESC"#,
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("list_swarm_presets failed: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| SwarmPresetSummary {
            id: r.get("id"),
            name: r.get("name"),
            member_count: r.get::<i64, _>("member_count"),
            created_at: r.get("created_at"),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

#[tauri::command]
pub async fn get_swarm_preset(
    id: String,
    state: State<'_, AppState>,
) -> Result<SwarmPresetDetail, String> {
    let preset = sqlx::query(
        "SELECT id, name, created_at, updated_at FROM named_swarm_presets WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("get_swarm_preset fetch failed: {e}"))?
    .ok_or_else(|| format!("Swarm preset not found: {id}"))?;

    let members = sqlx::query(
        r#"SELECT m.model_id, m.instance_count, m.sort_order,
                  mo.display_name, mo.provider_type, mo.source_class
           FROM named_swarm_preset_members m
           LEFT JOIN models mo ON mo.id = m.model_id
           WHERE m.preset_id = ?
           ORDER BY m.sort_order ASC"#,
    )
    .bind(&id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("get_swarm_preset members failed: {e}"))?;

    Ok(SwarmPresetDetail {
        id: preset.get("id"),
        name: preset.get("name"),
        created_at: preset.get("created_at"),
        updated_at: preset.get("updated_at"),
        members: members
            .into_iter()
            .map(|r| {
                let display_name: Option<String> = r.get("display_name");
                SwarmPresetMember {
                    model_id: r.get("model_id"),
                    missing: display_name.is_none(),
                    display_name: display_name.unwrap_or_else(|| "(deleted model)".into()),
                    provider_type: r
                        .get::<Option<String>, _>("provider_type")
                        .unwrap_or_default(),
                    source_class: r
                        .get::<Option<String>, _>("source_class")
                        .unwrap_or_default(),
                    instance_count: r.get("instance_count"),
                    sort_order: r.get("sort_order"),
                }
            })
            .collect(),
    })
}

#[tauri::command]
pub async fn save_swarm_preset(
    name: String,
    members: Vec<PresetMemberInput>,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<SwarmPresetSummary, String> {
    if name.trim().is_empty() {
        return Err("Swarm name cannot be empty".into());
    }
    if members.is_empty() {
        return Err("A swarm must have at least one model".into());
    }

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO named_swarm_presets (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&now)
    .bind(&now)
    .execute(&*state.pool)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE") {
            format!("A swarm named \"{name}\" already exists")
        } else {
            format!("save_swarm_preset failed: {e}")
        }
    })?;

    insert_members(&state, &id, &members).await?;

    let _ = app.emit("swarms:updated", ());

    Ok(SwarmPresetSummary {
        id,
        name,
        member_count: members.len() as i64,
        created_at: now.clone(),
        updated_at: now,
    })
}

#[tauri::command]
pub async fn update_swarm_preset(
    id: String,
    members: Vec<PresetMemberInput>,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<SwarmPresetSummary, String> {
    if members.is_empty() {
        return Err("A swarm must have at least one model".into());
    }

    let now = chrono::Utc::now().to_rfc3339();

    let rows = sqlx::query("UPDATE named_swarm_presets SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("update_swarm_preset failed: {e}"))?
        .rows_affected();

    if rows == 0 {
        return Err(format!("Swarm preset not found: {id}"));
    }

    sqlx::query("DELETE FROM named_swarm_preset_members WHERE preset_id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("update_swarm_preset clear failed: {e}"))?;

    insert_members(&state, &id, &members).await?;

    let name: String = sqlx::query("SELECT name FROM named_swarm_presets WHERE id = ?")
        .bind(&id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|e| format!("update_swarm_preset name fetch failed: {e}"))?
        .get("name");

    let _ = app.emit("swarms:updated", ());

    Ok(SwarmPresetSummary {
        id,
        name,
        member_count: members.len() as i64,
        created_at: String::new(),
        updated_at: now,
    })
}

#[tauri::command]
pub async fn rename_swarm_preset(
    id: String,
    name: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("Swarm name cannot be empty".into());
    }

    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query("UPDATE named_swarm_presets SET name = ?, updated_at = ? WHERE id = ?")
        .bind(&name)
        .bind(&now)
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| {
            if e.to_string().contains("UNIQUE") {
                format!("A swarm named \"{name}\" already exists")
            } else {
                format!("rename_swarm_preset failed: {e}")
            }
        })?;

    let _ = app.emit("swarms:updated", ());
    Ok(())
}

#[tauri::command]
pub async fn delete_swarm_preset(
    id: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    // ON DELETE CASCADE on named_swarm_preset_members handles member cleanup.
    let rows = sqlx::query("DELETE FROM named_swarm_presets WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("delete_swarm_preset failed: {e}"))?
        .rows_affected();

    if rows == 0 {
        return Err(format!("Swarm preset not found: {id}"));
    }

    let _ = app.emit("swarms:updated", ());
    Ok(())
}

// ── Internal helpers ─────────────────────────────────────────────────────────

async fn insert_members(
    state: &State<'_, AppState>,
    preset_id: &str,
    members: &[PresetMemberInput],
) -> Result<(), String> {
    for m in members {
        sqlx::query(
            r#"INSERT INTO named_swarm_preset_members
               (preset_id, model_id, instance_count, sort_order)
               VALUES (?, ?, ?, ?)"#,
        )
        .bind(preset_id)
        .bind(&m.model_id)
        .bind(m.instance_count)
        .bind(m.sort_order)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("insert_members failed for {}: {e}", m.model_id))?;
    }
    Ok(())
}

pub async fn ensure_swarm_templates_seeded(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    let count: i64 =
        sqlx::query("SELECT COUNT(*) as count FROM swarm_configurations WHERE is_template = 1")
            .fetch_one(pool)
            .await?
            .get("count");

    if count == 0 {
        let seed_sql = include_str!("../../migrations/0210_swarm_template_seeds.sql");
        let statements: Vec<&str> = seed_sql.split(';').collect();
        for statement in statements {
            let stmt = statement.trim();
            if !stmt.is_empty() {
                sqlx::query(stmt).execute(pool).await?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn get_swarm_templates(state: State<'_, AppState>) -> Result<Vec<SwarmTemplate>, String> {
    let rows = sqlx::query(
        r#"SELECT id, name, description, lanes_json, created_at
           FROM swarm_configurations
           WHERE is_template = 1
           ORDER BY created_at ASC"#,
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("get_swarm_templates failed: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| SwarmTemplate {
            id: r.get("id"),
            name: r.get("name"),
            description: r.get("description"),
            lanes_json: r.get("lanes_json"),
            created_at: r.get("created_at"),
        })
        .collect())
}
