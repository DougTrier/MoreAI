// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

const LOOP_THRESHOLD: usize = 3;

#[derive(Serialize, Deserialize, Clone)]
pub struct LoopStatus {
    pub session_id: String,
    pub loop_detected: bool,
    pub repeated_hash: Option<String>,
    pub repeat_count: usize,
    pub tool_name: Option<String>,
    pub message: String,
}

fn hash_call(tool_name: &str, args_json: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(tool_name.as_bytes());
    hasher.update(b"|");
    hasher.update(args_json.as_bytes());
    hex::encode(hasher.finalize())
}

#[tauri::command]
pub async fn record_tool_call(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    tool_name: String,
    args_json: String,
) -> Result<LoopStatus, String> {
    let pool = &*state.pool;
    let call_hash = hash_call(&tool_name, &args_json);

    sqlx::query!(
        "INSERT INTO tool_call_hashes (session_id, call_hash, tool_name, args_json) VALUES (?, ?, ?, ?)",
        session_id, call_hash, tool_name, args_json
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let status = check_loop_status(state, session_id).await?;

    // Emit Tauri event when loop detected so the frontend can surface a warning.
    if status.loop_detected {
        let _ = app.emit("loop_detector:loop_detected", &status);
    }

    Ok(status)
}

#[tauri::command]
pub async fn check_loop_status(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<LoopStatus, String> {
    let pool = &*state.pool;

    // Fetch last N+1 hashes in reverse chronological order
    let rows = sqlx::query!(
        "SELECT call_hash, tool_name FROM tool_call_hashes WHERE session_id = ? ORDER BY called_at DESC LIMIT ?",
        session_id, LOOP_THRESHOLD as i64
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    if rows.len() < LOOP_THRESHOLD {
        return Ok(LoopStatus {
            session_id,
            loop_detected: false,
            repeated_hash: None,
            repeat_count: rows.len(),
            tool_name: None,
            message: "No loop detected.".to_string(),
        });
    }

    let first_hash = &rows[0].call_hash;
    let all_same = rows.iter().all(|r| &r.call_hash == first_hash);

    if all_same {
        let tool = rows[0].tool_name.clone();
        Ok(LoopStatus {
            session_id,
            loop_detected: true,
            repeated_hash: Some(first_hash.clone()),
            repeat_count: rows.len(),
            tool_name: Some(tool.clone()),
            message: format!(
                "LOOP DETECTED: tool '{}' called with identical arguments {} times in a row. Try a different approach.",
                tool, rows.len()
            ),
        })
    } else {
        Ok(LoopStatus {
            session_id,
            loop_detected: false,
            repeated_hash: None,
            repeat_count: 0,
            tool_name: None,
            message: "No loop detected.".to_string(),
        })
    }
}

#[tauri::command]
pub async fn reset_loop_detector(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    sqlx::query!(
        "DELETE FROM tool_call_hashes WHERE session_id = ?",
        session_id
    )
    .execute(&*state.pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}
