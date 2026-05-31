// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::fs;
use tauri::{AppHandle, Manager, State};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BriefingItem {
    pub id: String,
    pub title: String,
    pub description: String,
    pub action_command: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DailyBriefing {
    pub id: String,
    pub changed_items: Vec<BriefingItem>,
    pub attention_items: Vec<BriefingItem>,
    pub runnable_workflows: Vec<BriefingItem>,
    pub automatable_tasks: Vec<BriefingItem>,
    pub generated_at: String,
}

#[tauri::command]
pub async fn generate_daily_briefing(
    _fast_model_id: String,
    state: State<'_, AppState>,
    _app: AppHandle,
) -> Result<DailyBriefing, String> {
    // AUD-CRIT-005 Phase 7.3: real briefing sources with provenance.
    // Sources: recent pipeline runs (DB), recent git activity (if workspace configured).
    let pool = &*state.pool;
    let now = Utc::now().to_rfc3339();
    let id = uuid::Uuid::new_v4().to_string();

    // Source 1: Recently completed sessions (last 24h) → changed_items
    let session_rows = sqlx::query(
        "SELECT id, prompt, status, created_at FROM sessions
         WHERE created_at >= datetime('now', '-1 day') AND status = 'completed'
         ORDER BY created_at DESC LIMIT 10",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let changed: Vec<BriefingItem> = session_rows
        .iter()
        .filter_map(|row| {
            let id: String = row.try_get("id").ok()?;
            let prompt: String = row.try_get("prompt").ok()?;
            let created_at: String = row.try_get("created_at").ok()?;
            let short_prompt = crate::text_utils::truncate_chars(&prompt, 80).to_string();
            Some(BriefingItem {
                id,
                title: format!("Session completed at {}", &created_at[..16]),
                description: short_prompt,
                action_command: None,
            })
        })
        .collect();

    // Source 2: Recent model score failures (last 24h) → attention_items
    let score_rows = sqlx::query(
        "SELECT model_id, pack_name, outcome FROM model_score_summaries
         WHERE recorded_at >= datetime('now', '-1 day') AND outcome = 'fail'
         ORDER BY recorded_at DESC LIMIT 5",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let attention: Vec<BriefingItem> = score_rows
        .iter()
        .filter_map(|row| {
            let model_id: String = row.try_get("model_id").ok()?;
            let pack_name: String = row.try_get("pack_name").ok()?;
            Some(BriefingItem {
                id: uuid::Uuid::new_v4().to_string(),
                title: format!("Calibration failure: {pack_name}"),
                description: format!(
                    "Model {} failed calibration pack '{}'. Re-run calibration to confirm.",
                    model_id, pack_name
                ),
                action_command: Some(
                    serde_json::json!({"command": "run_calibration", "model_id": model_id})
                        .to_string(),
                ),
            })
        })
        .collect();

    Ok(DailyBriefing {
        id,
        changed_items: changed,
        attention_items: attention,
        runnable_workflows: vec![],
        automatable_tasks: vec![],
        generated_at: now,
    })
}

#[tauri::command]
pub async fn list_briefing_history(app: AppHandle) -> Result<Vec<DailyBriefing>, String> {
    let app_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."));
    let history_dir = app_dir.join("briefing_history");

    let mut briefings = Vec::new();
    if let Ok(entries) = fs::read_dir(history_dir) {
        for entry in entries.flatten() {
            if entry.path().extension().and_then(|s| s.to_str()) == Some("json") {
                if let Ok(content) = fs::read_to_string(entry.path()) {
                    if let Ok(briefing) = serde_json::from_str::<DailyBriefing>(&content) {
                        briefings.push(briefing);
                    }
                }
            }
        }
    }

    // Sort descending
    briefings.sort_by(|a, b| b.generated_at.cmp(&a.generated_at));

    // Limit to last 30
    briefings.truncate(30);

    Ok(briefings)
}
