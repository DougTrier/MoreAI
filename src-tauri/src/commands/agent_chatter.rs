// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_chatter.rs — Phase 23B Agent Chatter Protocol
//! =========================================================
//! Exposes Tauri commands for agent chatter policies, roles, and sessions.
//! Follows the architecture defined in PLAN_AGENT_CHATTER.md.

use serde::{Deserialize, Serialize};
use tauri::State;
use crate::AppState;
use std::fs;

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
        session_id, user_prompt, policy_id, started_at
    ).execute(&pool).await.map_err(|e| format!("Failed to create chatter session: {}", e))?;

    // Spawn the background orchestrator task
    let user_prompt_bg = user_prompt.clone();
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
            ).fetch_optional(&pool).await;

            match policy_row {
                Ok(Some(row)) => {
                    serde_json::from_str::<Vec<ChatterStep>>(&row.steps_json).unwrap_or_default()
                }
                _ => vec![]
            }
        };

        if steps.is_empty() {
            let _ = sqlx::query!("UPDATE chatter_sessions SET status = 'failed' WHERE session_id = ?1", session_id_bg).execute(&pool).await;
            return;
        }

        // We will execute sequentially for now
        let mut previous_output = String::new();
        let mut prev_msg_hash = "GENESIS".to_string();

        for (turn_index, step) in steps.into_iter().enumerate() {
            let msg_id = uuid::Uuid::new_v4().to_string();
            let started_turn = chrono::Utc::now().to_rfc3339();

            let _ = tauri::Emitter::emit(&app, "chatter:turn_started", serde_json::json!({
                "session_id": session_id_bg,
                "turn_index": turn_index,
                "role": step.role,
                "model": "Mock Model"
            }));

            // TODO: Actually call OpenAIAdapter/AgentRouter. For now, simulate streaming.
            tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;

            let simulated_output = format!("Output from role {} (turn {}) based on: {}", step.role, turn_index, if turn_index == 0 { &user_prompt_bg } else { &previous_output });
            let _ = tauri::Emitter::emit(&app, "chatter:turn_chunk", serde_json::json!({
                "session_id": session_id_bg,
                "turn_index": turn_index,
                "chunk": simulated_output
            }));

            // Hash chain
            use sha2::{Sha256, Digest};
            let mut hasher = Sha256::new();
            hasher.update(prev_msg_hash.as_bytes());
            hasher.update(simulated_output.as_bytes());
            let msg_hash = hex::encode(hasher.finalize());

            // Save chatter_messages
            let ti = turn_index as u32;
            let _ = sqlx::query!(
                r#"
                INSERT INTO chatter_messages 
                (message_id, session_id, turn_index, from_role, to_role, from_model, to_model, provider, user_prompt, previous_output, handoff_reason, system_prompt, output, started_at, completed_at, status, prev_message_hash, message_hash)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'completed', ?16, ?17)
                "#,
                msg_id, session_id_bg, ti, Option::<String>::None, step.role, Option::<String>::None, "mock_model", "mock_provider", user_prompt_bg, previous_output, "handoff", "system prompt", simulated_output, started_turn, started_turn, prev_msg_hash, msg_hash
            ).execute(&pool).await;

            prev_msg_hash = msg_hash;
            previous_output = simulated_output.clone();
            
            let _ = tauri::Emitter::emit(&app, "chatter:turn_completed", serde_json::json!({
                "session_id": session_id_bg,
                "turn_index": turn_index,
                "output": simulated_output,
                "latency_ms": 500,
                "cost_usd": 0.001
            }));
        }

        // Finish session
        let completed_at = chrono::Utc::now().to_rfc3339();
        let _ = sqlx::query!(
            "UPDATE chatter_sessions SET status = 'completed', final_output = ?1, completed_at = ?2 WHERE session_id = ?3",
            previous_output, completed_at, session_id_bg
        ).execute(&pool).await;

        let _ = tauri::Emitter::emit(&app, "chatter:session_completed", serde_json::json!({
            "session_id": session_id_bg,
            "final_output": previous_output,
            "total_cost_usd": 0.001
        }));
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
    ).execute(pool).await.map_err(|e| e.to_string())?;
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
    ).fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(|row| ChatterPolicy {
        policy_id: row.policy_id,
        name: row.name,
        description: row.description,
        steps_json: row.steps_json,
        user_authored: row.user_authored as u32,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }).collect())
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

    Ok(rows.into_iter().map(|row| ChatterSession {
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
    }).collect())
}

#[tauri::command]
pub async fn get_role_catalog(app: tauri::AppHandle) -> Result<RoleCatalog, String> {
    use tauri::Manager;
    let roles_path = app.path().app_data_dir()
        .map_err(|e| format!("Cannot resolve app data dir: {e}"))?.join("provider_configs/_roles.json");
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
