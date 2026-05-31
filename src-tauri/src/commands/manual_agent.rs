// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use super::engine::APP_CONTEXT_BLOCK;
use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TabContextSummary {
    pub active_tab: String,
    pub relevant_state: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AgentResponse {
    pub text: String,
    pub actions: Vec<AgentAction>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AgentAction {
    pub action_type: String, // BUILD_PIPELINE, OPEN_TAB, RUN_PIPELINE
    pub payload: String,
}

#[tauri::command]
pub async fn get_current_tab_context(tab_id: String) -> Result<TabContextSummary, String> {
    Ok(TabContextSummary {
        active_tab: tab_id.clone(),
        relevant_state: format!("User is viewing the {} section of More AI.", tab_id),
    })
}

#[tauri::command]
pub async fn chat_with_manual(
    query: String,
    tab_context: TabContextSummary,
    _state: State<'_, AppState>,
) -> Result<AgentResponse, String> {
    let system_prompt = format!(
        "{}\nYou are the More AI Manual Assistant — a concise, authoritative guide to every \
         feature in the platform. The user is currently viewing the '{}' section. Context: {}.\n\
         Use the platform context above to give accurate, specific answers. Reference real tab names, \
         button labels, and workflows. If you can suggest a next action (like opening a specific tab), \
         include it. Keep answers under 4 sentences unless a step-by-step is needed.",
        APP_CONTEXT_BLOCK, tab_context.active_tab, tab_context.relevant_state
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    // Pick whichever model Ollama has installed; fall back to llama3.2:latest if tags unreachable.
    let model = async {
        let resp = client
            .get(&format!("{}/api/tags", super::ollama_server::OLLAMA_BASE))
            .send()
            .await
            .ok()?;
        let v = resp.json::<serde_json::Value>().await.ok()?;
        v["models"]
            .as_array()?
            .first()?
            .get("name")?
            .as_str()
            .map(String::from)
    }
    .await
    .unwrap_or_else(|| "llama3.2:latest".to_string());

    let payload = serde_json::json!({
        "model": model,
        "prompt": query,
        "system": system_prompt,
        "stream": false
    });

    let resp = client
        .post(&format!(
            "{}/api/generate",
            super::ollama_server::OLLAMA_BASE
        ))
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            format!("Ollama unavailable — start Ollama to use the manual assistant: {e}")
        })?;

    if !resp.status().is_success() {
        return Err(format!("Ollama returned status {}", resp.status()));
    }

    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Ollama response: {e}"))?;

    let text = body["response"]
        .as_str()
        .unwrap_or("No response from model.")
        .to_string();

    Ok(AgentResponse {
        text,
        actions: vec![],
    })
}

/// Input section for seeding the manual FTS table from the frontend.
#[derive(Deserialize, Clone, Debug)]
pub struct ManualSection {
    pub section_id: String,
    pub title: String,
    pub body: String, // plain text — HTML stripped by caller
}

/// SearchManualResult — one ranked FTS hit returned to the caller.
#[derive(Serialize, Clone, Debug)]
pub struct SearchManualResult {
    pub section_id: String,
    pub title: String,
    pub snippet: String,
}

/// Seed `bee_manual_fts` with the manual's sections.
/// Called once from ManualWorkspace after the i18n body JSON loads.
/// Replaces all existing rows so re-seeding on language change is safe.
#[tauri::command]
pub async fn seed_manual_fts(
    sections: Vec<ManualSection>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query("DELETE FROM bee_manual_fts")
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    for s in sections {
        sqlx::query("INSERT INTO bee_manual_fts(section_id, title, body) VALUES (?, ?, ?)")
            .bind(&s.section_id)
            .bind(&s.title)
            .bind(&s.body)
            .execute(&*state.pool)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Search `bee_manual_fts` for the top 3 sections matching the query.
/// Returns section_id, title, and a 200-char snippet of body text.
#[tauri::command]
pub async fn search_manual(
    query: String,
    state: State<'_, AppState>,
) -> Result<Vec<SearchManualResult>, String> {
    let rows = sqlx::query(
        "SELECT section_id, title, snippet(bee_manual_fts, 2, '', '', '…', 32) AS snip \
         FROM bee_manual_fts \
         WHERE bee_manual_fts MATCH ? \
         ORDER BY rank \
         LIMIT 3",
    )
    .bind(&query)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let results = rows
        .iter()
        .map(|r| SearchManualResult {
            section_id: r.try_get("section_id").unwrap_or_default(),
            title: r.try_get("title").unwrap_or_default(),
            snippet: r.try_get("snip").unwrap_or_default(),
        })
        .collect();
    Ok(results)
}

#[tauri::command]
pub async fn emit_proactive_suggestion(tab_id: String, app: AppHandle) -> Result<(), String> {
    let suggestion = match tab_id.as_str() {
        "chat" => "I see you're in the Chat tab. Did you know you can chat with multiple models simultaneously?",
        "contentpipeline" => "Welcome to Content Pipeline! Want me to scaffold a video-generation pipeline for you?",
        "scheduler" => "In Scheduler, you can automate workflows using cron syntax. Need help setting one up?",
        _ => "I'm the Manual Agent. I'm here if you have questions about this screen.",
    };

    let _ = app.emit(
        "manual:suggestion",
        serde_json::json!({
            "tab": tab_id,
            "suggestion": suggestion
        }),
    );

    Ok(())
}
