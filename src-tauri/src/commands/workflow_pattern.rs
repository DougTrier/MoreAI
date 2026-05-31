// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SessionPattern {
    pub id: String,
    pub sequence_hash: String,
    pub step_count: i32,
    pub occurrence_count: i32,
    pub last_seen_at: String,
    pub suggested_pipeline_json: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[allow(dead_code)]
struct SimplifiedSession {
    pub id: String,
    pub prompt: String,
}

#[tauri::command]
pub async fn get_pattern_suggestions(
    state: State<'_, AppState>,
) -> Result<Vec<SessionPattern>, String> {
    let pool = &*state.pool;

    // Auto-detect patterns right before returning suggestions for simplicity
    detect_patterns_now(pool).await?;

    let rows = sqlx::query!("SELECT id, sequence_hash, step_count, occurrence_count, last_seen_at, suggested_pipeline_json FROM session_patterns ORDER BY last_seen_at DESC")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| SessionPattern {
            id: r.id.unwrap_or_default(),
            sequence_hash: r.sequence_hash,
            step_count: r.step_count as i32,
            occurrence_count: r.occurrence_count as i32,
            last_seen_at: r.last_seen_at,
            suggested_pipeline_json: r.suggested_pipeline_json,
        })
        .collect())
}

async fn detect_patterns_now(pool: &sqlx::SqlitePool) -> Result<(), String> {
    // We grab the last 15 completed chat sessions to look for repeats
    let recent_sessions = sqlx::query!(
        "SELECT id, prompt FROM sessions WHERE status = 'completed' ORDER BY created_at DESC LIMIT 15"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    if recent_sessions.len() < 3 {
        return Ok(());
    }

    // A simple heuristic: check sliding windows of 3
    for window in recent_sessions.windows(3) {
        let mut hasher = Sha256::new();
        let mut pipeline_steps = Vec::new();

        for s in window {
            let p = s.prompt.trim();
            // Just hash the first 10 characters or whole string if shorter to catch similar prompts
            let signature = if p.len() > 10 { &p[0..10] } else { p };
            hasher.update(signature.as_bytes());

            pipeline_steps.push(serde_json::json!({
                "type": "prompt",
                "content": p
            }));
        }

        let hash_result = hex::encode(hasher.finalize());
        let suggested_json = serde_json::to_string(&pipeline_steps)
            .map_err(|e| format!("Failed to serialize pipeline steps: {e}"))?;
        let now = Utc::now().to_rfc3339();

        // Upsert the pattern
        let existing = sqlx::query!(
            "SELECT id, occurrence_count FROM session_patterns WHERE sequence_hash = ?",
            hash_result
        )
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

        if let Some(row) = existing {
            let new_count = row.occurrence_count + 1;
            sqlx::query!("UPDATE session_patterns SET occurrence_count = ?, last_seen_at = ? WHERE sequence_hash = ?", new_count, now, hash_result)
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
        } else {
            let id = Uuid::new_v4().to_string();
            sqlx::query!(
                "INSERT INTO session_patterns (id, sequence_hash, step_count, occurrence_count, last_seen_at, suggested_pipeline_json) VALUES (?, ?, ?, ?, ?, ?)",
                id, hash_result, 3, 1, now, suggested_json
            )
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn dismiss_pattern(id: String, state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query!("DELETE FROM session_patterns WHERE id = ?", id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn turn_pattern_into_pipeline(
    id: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;

    let pattern = sqlx::query!(
        "SELECT suggested_pipeline_json FROM session_patterns WHERE id = ?",
        id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "Pattern not found".to_string())?;

    let pipeline_id = Uuid::new_v4().to_string();
    let name = format!(
        "Auto-Pipeline {}",
        Uuid::new_v4()
            .to_string()
            .chars()
            .take(4)
            .collect::<String>()
    );
    let now = Utc::now().to_rfc3339();

    // Insert into multi_app_pipelines (assuming that table exists per phase 31)
    sqlx::query!(
        "INSERT INTO multi_app_pipelines (id, name, description, trigger_type, nodes_json, edges_json, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        pipeline_id,
        name,
        "Auto-generated from session pattern",
        "manual",
        pattern.suggested_pipeline_json,
        "[]",
        true,
        now,
        now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Delete pattern now that it is a pipeline
    sqlx::query!("DELETE FROM session_patterns WHERE id = ?", id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(pipeline_id)
}
