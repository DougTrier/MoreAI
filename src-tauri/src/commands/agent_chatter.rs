// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_chatter.rs — Phase 23B Agent Chatter Protocol
//! =========================================================
//! Exposes Tauri commands for agent chatter policies, roles, and sessions.
//! Follows the architecture defined in PLAN_AGENT_CHATTER.md.

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::fs;
use tauri::State;

#[derive(Serialize, Deserialize, Clone)]
pub struct ChatterStep {
    pub role: String,
    pub prefer: String,
    pub fanout: Option<u32>,
    pub synthesize_with: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ChatterSession {
    pub session_id: String,
    pub user_prompt: String,
    pub policy: String,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub status: String,
    pub final_output: Option<String>,
    pub total_turns: u32,
    pub total_cost_usd: f64,
    pub user_rating: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ChatterPolicy {
    pub policy_id: String,
    pub name: String,
    pub description: String,
    pub steps_json: String,
    pub user_authored: u32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct RoleCatalog {
    pub version: String,
    pub roles: serde_json::Value,
}

#[tauri::command]
pub async fn start_chatter_session(
    user_prompt: String,
    policy_id: String,
    custom_steps: Option<Vec<ChatterStep>>,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    let session_id = uuid::Uuid::new_v4().to_string();
    let started_at = chrono::Utc::now().to_rfc3339();
    let pool = state.pool.clone();

    // Insert the session row
    sqlx::query!(
        r#"
        INSERT INTO chatter_sessions (session_id, user_prompt, policy, started_at, status)
        VALUES (?1, ?2, ?3, ?4, 'running')
        "#,
        session_id,
        user_prompt,
        policy_id,
        started_at
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Failed to create chatter session: {}", e))?;

    // Spawn the background orchestrator task
    let policy_id_bg = policy_id.clone();
    let session_id_bg = session_id.clone();

    tokio::spawn(async move {
        // Fetch steps
        let steps = if let Some(cs) = custom_steps {
            cs
        } else {
            let policy_row = sqlx::query!(
                "SELECT steps_json FROM chatter_policies WHERE policy_id = ?1",
                policy_id_bg
            )
            .fetch_optional(&pool)
            .await;

            match policy_row {
                Ok(Some(row)) => {
                    serde_json::from_str::<Vec<ChatterStep>>(&row.steps_json).unwrap_or_default()
                }
                _ => vec![],
            }
        };

        if steps.is_empty() {
            let _ = sqlx::query!(
                "UPDATE chatter_sessions SET status = 'failed' WHERE session_id = ?1",
                session_id_bg
            )
            .execute(&pool)
            .await;
            let _ = tauri::Emitter::emit(
                &app,
                "chatter:error",
                serde_json::json!({
                    "session_id": session_id_bg,
                    "error": "No chatter steps found for this policy."
                }),
            );
            return;
        }

        // Agent Chatter requires real model adapter integration.
        // Wire calls to the engine/AgentRouter here before enabling this feature.
        // Until then, surface a real error rather than simulating fake output.
        let error_msg = "Agent Chatter is not yet connected to a real model adapter. \
                         Configure model integration in agent_chatter.rs before use.";

        let completed_at = chrono::Utc::now().to_rfc3339();
        let _ = sqlx::query!(
            "UPDATE chatter_sessions SET status = 'failed', completed_at = ?1 WHERE session_id = ?2",
            completed_at,
            session_id_bg
        ).execute(&pool).await;

        let _ = tauri::Emitter::emit(
            &app,
            "chatter:error",
            serde_json::json!({
                "session_id": session_id_bg,
                "error": error_msg
            }),
        );
    });

    Ok(session_id)
}

#[tauri::command]
pub async fn cancel_chatter_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let _ = sqlx::query!(
        "UPDATE chatter_sessions SET status = 'cancelled' WHERE session_id = ?1",
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_chatter_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<ChatterSession, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        r#"
        SELECT session_id, user_prompt, policy, started_at, completed_at, status, final_output, total_turns, total_cost_usd, user_rating
        FROM chatter_sessions
        WHERE session_id = ?1
        "#,
        session_id
    ).fetch_one(pool).await.map_err(|e| e.to_string())?;

    Ok(ChatterSession {
        session_id: row.session_id,
        user_prompt: row.user_prompt,
        policy: row.policy,
        started_at: row.started_at,
        completed_at: row.completed_at,
        status: row.status,
        final_output: row.final_output,
        total_turns: row.total_turns as u32,
        total_cost_usd: row.total_cost_usd.unwrap_or(0.0) as f64,
        user_rating: row.user_rating.map(|v| v as u32),
    })
}

#[tauri::command]
pub async fn list_chatter_policies(
    state: State<'_, AppState>,
) -> Result<Vec<ChatterPolicy>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query!(
        r#"
        SELECT policy_id, name, description, steps_json, user_authored, created_at, updated_at
        FROM chatter_policies
        ORDER BY user_authored ASC, name ASC
        "#
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|row| ChatterPolicy {
            policy_id: row.policy_id,
            name: row.name,
            description: row.description,
            steps_json: row.steps_json,
            user_authored: row.user_authored as u32,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
        .collect())
}

#[tauri::command]
pub async fn save_chatter_policy(
    name: String,
    description: String,
    steps: Vec<ChatterStep>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let policy_id = uuid::Uuid::new_v4().to_string();
    let steps_json = serde_json::to_string(&steps).map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    let pool = &*state.pool;

    sqlx::query!(
        r#"
        INSERT INTO chatter_policies (policy_id, name, description, steps_json, user_authored, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)
        "#,
        policy_id, name, description, steps_json, now, now
    ).execute(pool).await.map_err(|e| e.to_string())?;

    Ok(policy_id)
}

#[tauri::command]
pub async fn list_chatter_history(
    limit: u32,
    state: State<'_, AppState>,
) -> Result<Vec<ChatterSession>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query!(
        r#"
        SELECT session_id, user_prompt, policy, started_at, completed_at, status, final_output, total_turns, total_cost_usd, user_rating
        FROM chatter_sessions
        ORDER BY started_at DESC
        LIMIT ?1
        "#,
        limit
    ).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|row| ChatterSession {
            session_id: row.session_id,
            user_prompt: row.user_prompt,
            policy: row.policy,
            started_at: row.started_at,
            completed_at: row.completed_at,
            status: row.status,
            final_output: row.final_output,
            total_turns: row.total_turns as u32,
            total_cost_usd: row.total_cost_usd.unwrap_or(0.0) as f64,
            user_rating: row.user_rating.map(|v| v as u32),
        })
        .collect())
}

#[tauri::command]
pub async fn get_role_catalog(app: tauri::AppHandle) -> Result<RoleCatalog, String> {
    use tauri::Manager;
    let roles_path = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Cannot resolve app data dir: {e}"))?
        .join("provider_configs/_roles.json");
    if roles_path.exists() {
        if let Ok(content) = fs::read_to_string(&roles_path) {
            if let Ok(catalog) = serde_json::from_str::<RoleCatalog>(&content) {
                return Ok(catalog);
            }
        }
    }

    // Fallback reading directly relative to current dir in dev
    let fallback_path = std::path::PathBuf::from("src/provider_configs/_roles.json");
    if fallback_path.exists() {
        if let Ok(content) = fs::read_to_string(&fallback_path) {
            if let Ok(catalog) = serde_json::from_str::<RoleCatalog>(&content) {
                return Ok(catalog);
            }
        }
    }

    Ok(RoleCatalog {
        version: "2026.05.06".to_string(),
        roles: serde_json::json!({}),
    })
}
