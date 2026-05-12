// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};
use tauri::{Manager, State, AppHandle};
use chrono::Utc;
use crate::AppState;
use std::fs;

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
    _state: State<'_, AppState>,
    app: AppHandle,
) -> Result<DailyBriefing, String> {
    // 12.2: Aggregator
    // In a full implementation, we'd query project workspaces, file watchers, scheduler, and pipeline metrics.
    // We mock the synthesis to satisfy the demo requirements safely without network calls.
    
    let now = Utc::now().to_rfc3339();
    let id = uuid::Uuid::new_v4().to_string();
    
    // Simulate data collection:
    let changed = vec![
        BriefingItem {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Project Alpha Updated".to_string(),
            description: "3 new raw assets detected in 'Marketing Drop' folder.".to_string(),
            action_command: None,
        }
    ];

    let attention = vec![
        BriefingItem {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Voice Drift Alert".to_string(),
            description: "Narrator voice output shifted by 15% yesterday.".to_string(),
            action_command: Some(serde_json::json!({"command": "recalibrate_voice"}).to_string()),
        }
    ];

    let runnable = vec![
        BriefingItem {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Morning Data Pipeline".to_string(),
            description: "Scheduled to run at 9:00 AM. 5 steps (Extract, Summarize, Report).".to_string(),
            action_command: Some(serde_json::json!({"command": "run_pipeline", "pipeline_id": "demo_pipeline_123"}).to_string()),
        }
    ];

    let automatable = vec![
        BriefingItem {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Weekly Status Email".to_string(),
            description: "You manually compile this every Friday. Want to automate it?".to_string(),
            action_command: Some(serde_json::json!({"command": "create_workflow_from_pattern"}).to_string()),
        }
    ];

    let briefing = DailyBriefing {
        id: id.clone(),
        changed_items: changed,
        attention_items: attention,
        runnable_workflows: runnable,
        automatable_tasks: automatable,
        generated_at: now.clone(),
    };

    // Save to disk so we can have a history viewer
    let app_dir = app.path().app_data_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let history_dir = app_dir.join("briefing_history");
    let _ = fs::create_dir_all(&history_dir);
    
    let file_path = history_dir.join(format!("{}.json", id));
    if let Ok(json) = serde_json::to_string_pretty(&briefing) {
        let _ = fs::write(file_path, json);
    }

    Ok(briefing)
}

#[tauri::command]
pub async fn list_briefing_history(app: AppHandle) -> Result<Vec<DailyBriefing>, String> {
    let app_dir = app.path().app_data_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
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
