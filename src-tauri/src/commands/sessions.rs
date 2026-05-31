// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! sessions.rs — Session History API
//! ==================================
//! Commands to read past sessions, responses, and errors from SQLite.

use crate::AppState;
use sqlx::Row;
use tauri::State;

#[derive(serde::Serialize)]
pub struct SessionRecord {
    pub id: String,
    pub prompt: String,
    pub selected_models: String, // JSON array string
    pub context_files: String,   // JSON array string
    pub status: String,
    pub created_at: String,
    pub governance_hash: Option<String>,
    pub governance_files: Option<String>,
    pub boundary_decision: Option<String>,
}

#[derive(serde::Serialize)]
pub struct SessionResponseRecord {
    pub id: String,
    pub session_id: String,
    pub model_id: String,
    pub content: String,
    pub chunks_received: i64,
    pub status: String,
    pub error_message: Option<String>,
    pub started_at: String,
    pub completed_at: Option<String>,
}

#[tauri::command]
pub async fn list_sessions(
    state: State<'_, AppState>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<SessionRecord>, String> {
    let limit = limit.unwrap_or(200).clamp(1, 500);
    let offset = offset.unwrap_or(0).max(0);
    let rows = sqlx::query!(
        "SELECT id, prompt, selected_models, context_files, status,
                created_at, governance_hash, governance_files, boundary_decision
         FROM sessions
         ORDER BY created_at DESC
         LIMIT ? OFFSET ?",
        limit,
        offset
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to fetch sessions: {}", e))?;

    let sessions = rows
        .into_iter()
        .map(|r| SessionRecord {
            id: r.id,
            prompt: r.prompt,
            selected_models: r.selected_models,
            context_files: r.context_files,
            status: r.status,
            created_at: r.created_at,
            governance_hash: r.governance_hash,
            governance_files: r.governance_files,
            boundary_decision: r.boundary_decision,
        })
        .collect();

    Ok(sessions)
}

#[tauri::command]
pub async fn get_session_responses(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<SessionResponseRecord>, String> {
    // CAT-12-003: Load only the most recent 200 messages to bound RAM usage on long sessions
    let rows = sqlx::query!(
        "SELECT id, session_id, model_id, content, chunks_received, status, error_message, started_at, completed_at
         FROM session_responses
         WHERE session_id = ?
         ORDER BY started_at DESC LIMIT 200",
        session_id
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to fetch responses: {}", e))?;

    let responses = rows
        .into_iter()
        .map(|r| SessionResponseRecord {
            id: r.id,
            session_id: r.session_id,
            model_id: r.model_id,
            content: r.content,
            chunks_received: r.chunks_received,
            status: r.status,
            error_message: r.error_message,
            started_at: r.started_at,
            completed_at: r.completed_at,
        })
        .collect();

    Ok(responses)
}

#[tauri::command]
pub async fn delete_session(
    session_id: String,
    state: State<'_, AppState>,
    engine_state: State<'_, crate::commands::engine::EngineState>,
) -> Result<(), String> {
    // Attempt to cancel any active background tokio tasks for this session before deleting
    let mut tokens = engine_state.cancel_tokens.lock().await;
    if let Some(token) = tokens.remove(&session_id) {
        token.cancel();
    }

    sqlx::query!("DELETE FROM sessions WHERE id = ?", session_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("Failed to delete session: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn clear_all_sessions(
    state: State<'_, AppState>,
    engine_state: State<'_, crate::commands::engine::EngineState>,
) -> Result<(), String> {
    // Cancel ALL active tokens
    let mut tokens = engine_state.cancel_tokens.lock().await;
    for (_, token) in tokens.drain() {
        token.cancel();
    }

    sqlx::query!("DELETE FROM sessions")
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("Failed to clear all sessions: {}", e))?;
    let _ = sqlx::query("DELETE FROM swarm_messages")
        .execute(&*state.pool)
        .await;
    Ok(())
}

// ── Conversation-level commands ────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct ConversationRecord {
    pub conversation_id: String,
    pub first_prompt: String,
    pub last_updated: String,
    pub session_count: i64,
    pub total_cost_usd: f64,
    pub total_corrections: i64,
    pub all_first_pass: bool,
}

#[tauri::command]
pub async fn list_conversations(
    state: State<'_, AppState>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<ConversationRecord>, String> {
    let limit = limit.unwrap_or(100).clamp(1, 500);
    let offset = offset.unwrap_or(0).max(0);
    let rows = sqlx::query(
        "SELECT
            COALESCE(s.conversation_id, s.id) AS conv_id,
            (SELECT s2.prompt FROM sessions s2
             WHERE COALESCE(s2.conversation_id, s2.id) = COALESCE(s.conversation_id, s.id)
             ORDER BY s2.created_at ASC LIMIT 1) AS first_prompt,
            MAX(s.created_at) AS last_updated,
            COUNT(*) AS session_count,
            SUM(COALESCE(s.session_cost_usd, 0.0)) AS total_cost_usd,
            SUM(COALESCE(s.correction_count, 0)) AS total_corrections,
            MIN(COALESCE(s.first_pass, 1)) AS all_first_pass
         FROM sessions s
         GROUP BY COALESCE(s.conversation_id, s.id)
         ORDER BY last_updated DESC
         LIMIT ? OFFSET ?",
    )
    .bind(limit)
    .bind(offset)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to fetch conversations: {}", e))?;

    let conversations = rows
        .iter()
        .map(|row| ConversationRecord {
            conversation_id: row.get("conv_id"),
            first_prompt: row
                .get::<Option<String>, _>("first_prompt")
                .unwrap_or_default(),
            last_updated: row.get("last_updated"),
            session_count: row.get("session_count"),
            total_cost_usd: row.get::<Option<f64>, _>("total_cost_usd").unwrap_or(0.0),
            total_corrections: row.get::<Option<i64>, _>("total_corrections").unwrap_or(0),
            all_first_pass: row.get::<Option<i64>, _>("all_first_pass").unwrap_or(1) != 0,
        })
        .collect();

    Ok(conversations)
}

#[tauri::command]
pub async fn get_conversation_sessions(
    conversation_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<SessionRecord>, String> {
    let rows = sqlx::query(
        "SELECT s.id, s.prompt, s.selected_models,
         COALESCE(s.context_files, '[]') AS context_files,
         s.status,
         s.created_at, s.governance_hash, s.governance_files, s.boundary_decision
         FROM sessions s
         WHERE COALESCE(s.conversation_id, s.id) = ?
         ORDER BY s.created_at ASC",
    )
    .bind(&conversation_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to fetch conversation sessions: {}", e))?;

    let sessions = rows
        .iter()
        .map(|row| SessionRecord {
            id: row.get("id"),
            prompt: row.get("prompt"),
            selected_models: row.get("selected_models"),
            context_files: row.get("context_files"),
            status: row.get("status"),
            created_at: row.get("created_at"),
            governance_hash: row.get("governance_hash"),
            governance_files: row.get("governance_files"),
            boundary_decision: row.get("boundary_decision"),
        })
        .collect();

    Ok(sessions)
}

#[tauri::command]
pub async fn delete_conversation(
    conversation_id: String,
    state: State<'_, AppState>,
    engine_state: State<'_, crate::commands::engine::EngineState>,
) -> Result<(), String> {
    let rows = sqlx::query("SELECT id FROM sessions WHERE COALESCE(conversation_id, id) = ?")
        .bind(&conversation_id)
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| format!("Failed to fetch sessions for conversation: {}", e))?;

    let mut tokens = engine_state.cancel_tokens.lock().await;
    for row in &rows {
        let sid: String = row.get("id");
        if let Some(token) = tokens.remove(&sid) {
            token.cancel();
        }
    }
    drop(tokens);

    sqlx::query("DELETE FROM sessions WHERE COALESCE(conversation_id, id) = ?")
        .bind(&conversation_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("Failed to delete conversation: {}", e))?;

    // Also purge swarm_messages so no orphaned context remains
    let _ = sqlx::query("DELETE FROM swarm_messages WHERE conversation_id = ?")
        .bind(&conversation_id)
        .execute(&*state.pool)
        .await;

    Ok(())
}

// ── Model instance count persistence ──────────────────────────────────────────

#[tauri::command]
pub async fn get_model_instance_count(
    feature: String,
    model_id: String,
    state: State<'_, AppState>,
) -> Result<u8, String> {
    let row = sqlx::query(
        "SELECT instance_count FROM model_instance_counts WHERE feature = ? AND model_id = ?",
    )
    .bind(&feature)
    .bind(&model_id)
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(row
        .map(|r| {
            let n: i64 = r.get("instance_count");
            n.clamp(1, 8) as u8
        })
        .unwrap_or(1))
}

#[tauri::command]
pub async fn set_model_instance_count(
    feature: String,
    model_id: String,
    count: u8,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let count = count.clamp(1, 8) as i64;
    sqlx::query(
        "INSERT INTO model_instance_counts (feature, model_id, instance_count)
         VALUES (?, ?, ?)
         ON CONFLICT(feature, model_id) DO UPDATE SET instance_count = excluded.instance_count",
    )
    .bind(&feature)
    .bind(&model_id)
    .bind(count)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("Failed to save instance count: {}", e))?;
    Ok(())
}

// ── Conversation export ────────────────────────────────────────────────────────

#[tauri::command]
pub async fn export_conversation_md(
    conversation_id: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let rows = sqlx::query(
        "SELECT turn, role, model_label, content FROM swarm_messages
         WHERE conversation_id = ?
         ORDER BY turn ASC, id ASC",
    )
    .bind(&conversation_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    let date = chrono::Utc::now()
        .format("%Y-%m-%d %H:%M:%S UTC")
        .to_string();
    let mut lines: Vec<String> = vec![format!("# Conversation\n\n_Exported: {}_\n", date)];

    let mut current_turn: i64 = -1;
    let mut turn_num = 0;
    let mut turn_lines: Vec<String> = Vec::new();

    for row in &rows {
        let t: i64 = row.get("turn");
        let role: String = row.get("role");
        let label: String = row.get("model_label");
        let content: String = row.get("content");

        if t != current_turn {
            if current_turn >= 0 && !turn_lines.is_empty() {
                lines.push(format!("\n## Turn {}\n", turn_num));
                lines.extend(turn_lines.drain(..));
                lines.push("\n---".to_string());
            }
            current_turn = t;
            turn_num += 1;
        }

        if role == "user" {
            turn_lines.push(format!("\n**You:** {}\n", content));
        } else {
            turn_lines.push(format!("\n**{}:**\n\n{}\n", label, content));
        }
    }

    if !turn_lines.is_empty() {
        lines.push(format!("\n## Turn {}\n", turn_num));
        lines.extend(turn_lines);
        lines.push("\n---".to_string());
    }

    Ok(lines.join("\n"))
}

// ── Cross-chat context retrieval ───────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct ConversationPreview {
    pub conversation_id: String,
    pub first_prompt: String,
    pub last_updated: String,
    pub message_count: i64,
}

#[tauri::command]
pub async fn list_conversations_with_preview(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<ConversationPreview>, String> {
    let limit = limit.unwrap_or(50).clamp(1, 200);
    let rows = sqlx::query(
        "SELECT conversation_id,
                MIN(CASE WHEN role = 'user' THEN content END) AS first_prompt,
                MAX(created_at) AS last_updated,
                COUNT(*) AS message_count
         FROM swarm_messages
         GROUP BY conversation_id
         ORDER BY last_updated DESC
         LIMIT ?",
    )
    .bind(limit)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;

    Ok(rows
        .iter()
        .map(|r| ConversationPreview {
            conversation_id: r.get("conversation_id"),
            first_prompt: r
                .get::<Option<String>, _>("first_prompt")
                .unwrap_or_default(),
            last_updated: r.get::<i64, _>("last_updated").to_string(),
            message_count: r.get("message_count"),
        })
        .collect())
}
#[derive(serde::Serialize, sqlx::FromRow)]
pub struct SessionStateRow {
    pub id: String,
    pub title: Option<String>,
    pub session_state: String,
    pub last_activity_at: Option<String>,
    pub closed_at: Option<String>,
    pub session_cost_usd: f64,
    pub correction_count: i64,
    pub first_pass: Option<i64>,
    pub gate_passed: Option<i64>,
    pub created_at: String,
}

#[tauri::command]
pub async fn get_sessions_by_state(
    session_state: Option<String>,
    limit: Option<i64>,
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<SessionStateRow>, String> {
    let rows = sqlx::query_as::<_, SessionStateRow>(
        "SELECT id, prompt as title, session_state, last_activity_at, closed_at,
                session_cost_usd, correction_count, first_pass, gate_passed, created_at
         FROM sessions
         WHERE (?1 IS NULL OR session_state = ?1)
         ORDER BY last_activity_at DESC
         LIMIT COALESCE(?2, 100)",
    )
    .bind(session_state)
    .bind(limit)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("Failed to fetch sessions by state: {}", e))?;

    Ok(rows)
}
