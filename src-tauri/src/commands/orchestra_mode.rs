// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/orchestra_mode.rs — Phase 22D Agent Orchestration Mode
//! ================================================================
//! Role-based multi-agent coordination. Four fixed roles (Researcher,
//! Writer, Critic, Publisher) pass structured outputs sequentially.
//! The frontend drives execution (calls execute_prompt per role); this
//! module manages role config, run records, and step history.

use crate::AppState;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone)]
pub struct OrchestraRole {
    pub role: String,
    pub model_id: Option<String>,
    pub model_name: Option<String>,
}

#[derive(Serialize)]
pub struct OrchestraRun {
    pub id: String,
    pub goal: String,
    pub status: String,
    pub step_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct OrchestraStep {
    pub id: String,
    pub run_id: String,
    pub role: String,
    pub step_index: i64,
    pub output_summary: String,
    pub created_at: String,
}

// ── Commands ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_orchestra_roles(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<OrchestraRole>, String> {
    use sqlx::Row;
    let pool = &*state.pool;

    // Join with models table to get display name
    let rows = sqlx::query(
        "SELECT r.role, r.model_id, m.display_name
         FROM orchestra_roles r
         LEFT JOIN models m ON m.id = r.model_id
         ORDER BY CASE r.role
             WHEN 'researcher' THEN 1
             WHEN 'writer'     THEN 2
             WHEN 'critic'     THEN 3
             WHEN 'publisher'  THEN 4
             ELSE 5 END",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| OrchestraRole {
            role: r.get("role"),
            model_id: r.get("model_id"),
            model_name: r.get("display_name"),
        })
        .collect())
}

#[tauri::command]
pub async fn set_orchestra_role(
    state: tauri::State<'_, AppState>,
    role: String,
    model_id: Option<String>,
) -> Result<(), String> {
    let valid = ["researcher", "writer", "critic", "publisher"];
    if !valid.contains(&role.as_str()) {
        return Err(format!(
            "Unknown role '{role}'. Must be one of: {}",
            valid.join(", ")
        ));
    }
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query("UPDATE orchestra_roles SET model_id = ?, updated_at = ? WHERE role = ?")
        .bind(model_id)
        .bind(&now)
        .bind(&role)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn create_orchestra_run(
    state: tauri::State<'_, AppState>,
    goal: String,
) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query(
        "INSERT INTO orchestra_runs (id, goal, status, created_at, updated_at) VALUES (?, ?, 'running', ?, ?)"
    )
    .bind(&id).bind(&goal).bind(&now).bind(&now)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub async fn add_orchestra_step(
    state: tauri::State<'_, AppState>,
    run_id: String,
    role: String,
    step_index: i64,
    output_summary: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    sqlx::query(
        "INSERT INTO orchestra_steps (id, run_id, role, step_index, output_summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&run_id)
    .bind(&role)
    .bind(step_index)
    .bind(&output_summary)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Update run timestamp
    sqlx::query("UPDATE orchestra_runs SET updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&run_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn complete_orchestra_run(
    state: tauri::State<'_, AppState>,
    run_id: String,
    status: String, // "complete" | "aborted"
) -> Result<(), String> {
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query("UPDATE orchestra_runs SET status = ?, updated_at = ? WHERE id = ?")
        .bind(&status)
        .bind(&now)
        .bind(&run_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn list_orchestra_runs(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<OrchestraRun>, String> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT r.id, r.goal, r.status, r.created_at, r.updated_at,
                COUNT(s.id) as step_count
         FROM orchestra_runs r
         LEFT JOIN orchestra_steps s ON s.run_id = r.id
         GROUP BY r.id
         ORDER BY r.created_at DESC
         LIMIT 20",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| OrchestraRun {
            id: r.get("id"),
            goal: r.get("goal"),
            status: r.get("status"),
            step_count: r.get("step_count"),
            created_at: r.get("created_at"),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

#[tauri::command]
pub async fn get_orchestra_steps(
    state: tauri::State<'_, AppState>,
    run_id: String,
) -> Result<Vec<OrchestraStep>, String> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, run_id, role, step_index, output_summary, created_at
         FROM orchestra_steps WHERE run_id = ? ORDER BY step_index ASC",
    )
    .bind(&run_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| OrchestraStep {
            id: r.get("id"),
            run_id: r.get("run_id"),
            role: r.get("role"),
            step_index: r.get("step_index"),
            output_summary: r.get("output_summary"),
            created_at: r.get("created_at"),
        })
        .collect())
}
