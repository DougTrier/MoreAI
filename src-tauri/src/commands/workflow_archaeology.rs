// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, State};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct OutcomeMetrics {
    pub latency_ms: i64,
    pub cost_cents: f64,
    pub quality_score: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct JournalEntry {
    pub id: String,
    pub session_id: String,
    pub intent_summary: String,
    pub pipeline_id: Option<String>,
    pub models_used_json: String,
    pub outcome_metrics_json: String,
    pub user_annotation: Option<String>,
    pub output_sample_refs_json: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct JournalFilter {
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub model_id: Option<String>,
    pub pipeline_id: Option<String>,
    pub min_quality_score: Option<f64>,
}

#[tauri::command]
pub async fn log_journal_entry(
    session_id: String,
    intent_summary: String,
    pipeline_id: Option<String>,
    models_used: Vec<String>,
    outcome: OutcomeMetrics,
    output_samples: Vec<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let models_json = serde_json::to_string(&models_used).unwrap_or_else(|_| "[]".to_string());
    let outcome_json = serde_json::to_string(&outcome).unwrap_or_else(|_| "{}".to_string());
    let samples_json = serde_json::to_string(&output_samples).ok();

    sqlx::query!(
        "INSERT INTO journal_entries (id, session_id, intent_summary, pipeline_id, models_used_json, outcome_metrics_json, user_annotation, output_sample_refs_json, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)",
        id, session_id, intent_summary, pipeline_id, models_json, outcome_json, samples_json, now
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn get_journal_entries(
    filter: JournalFilter,
    state: State<'_, AppState>,
) -> Result<Vec<JournalEntry>, String> {
    // For simplicity in SQLite with dynamic filters, we will fetch all and filter in Rust.
    // In production, we'd build a dynamic query.
    let rows = sqlx::query!(
        "SELECT id, session_id, intent_summary, pipeline_id, models_used_json, outcome_metrics_json, user_annotation, output_sample_refs_json, created_at FROM journal_entries ORDER BY created_at DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut entries = Vec::new();
    for row in rows {
        let mut keep = true;

        if let Some(ref start) = filter.start_date {
            if row.created_at < *start {
                keep = false;
            }
        }
        if let Some(ref end) = filter.end_date {
            if row.created_at > *end {
                keep = false;
            }
        }
        if let Some(ref model_id) = filter.model_id {
            if !row.models_used_json.contains(model_id) {
                keep = false;
            }
        }
        if let Some(ref pipe) = filter.pipeline_id {
            if row.pipeline_id.as_ref() != Some(pipe) {
                keep = false;
            }
        }
        if let Some(min_score) = filter.min_quality_score {
            if let Ok(outcome) = serde_json::from_str::<OutcomeMetrics>(&row.outcome_metrics_json) {
                if let Some(score) = outcome.quality_score {
                    if score < min_score {
                        keep = false;
                    }
                } else {
                    keep = false;
                }
            } else {
                keep = false;
            }
        }

        if keep {
            entries.push(JournalEntry {
                id: row.id.unwrap_or_default(),
                session_id: row.session_id,
                intent_summary: row.intent_summary,
                pipeline_id: row.pipeline_id,
                models_used_json: row.models_used_json,
                outcome_metrics_json: row.outcome_metrics_json,
                user_annotation: row.user_annotation,
                output_sample_refs_json: row.output_sample_refs_json,
                created_at: row.created_at,
            });
        }
    }

    Ok(entries)
}

#[tauri::command]
pub async fn annotate_journal_entry(
    id: String,
    annotation: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query!(
        "UPDATE journal_entries SET user_annotation = ? WHERE id = ?",
        annotation,
        id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(not(test))]
fn pick_journal_export_path(
    app: &AppHandle,
    title: &str,
    filter_name: &str,
    extensions: &[&str],
) -> Result<Option<PathBuf>, String> {
    use tauri_plugin_dialog::DialogExt;

    app.dialog()
        .file()
        .set_title(title)
        .add_filter(filter_name, extensions)
        .blocking_save_file()
        .map(|path| {
            path.into_path()
                .map_err(|_| "Selected export path is not a filesystem path".to_string())
        })
        .transpose()
}

#[cfg(test)]
fn pick_journal_export_path(
    _app: &AppHandle,
    _title: &str,
    _filter_name: &str,
    _extensions: &[&str],
) -> Result<Option<PathBuf>, String> {
    Err("Journal export dialog is unavailable in unit tests".to_string())
}

#[tauri::command]
pub async fn export_journal_as_intent_training_data(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, String> {
    let rows = sqlx::query!("SELECT intent_summary, pipeline_id, outcome_metrics_json FROM journal_entries WHERE pipeline_id IS NOT NULL")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut jsonl = String::new();
    for row in rows {
        let entry = serde_json::json!({
            "prompt": row.intent_summary,
            "completion": format!("ROUTE_PIPELINE {}", row.pipeline_id.unwrap_or_default()),
            "metadata": row.outcome_metrics_json
        });
        jsonl.push_str(&entry.to_string());
        jsonl.push('\n');
    }

    if let Some(file_path) =
        pick_journal_export_path(&app, "Export Intent Training Data", "JSONL", &["jsonl"])?
    {
        fs::write(&file_path, jsonl).map_err(|e| e.to_string())?;
        Ok(file_path.to_string_lossy().to_string())
    } else {
        Err("Export cancelled".to_string())
    }
}

#[tauri::command]
pub async fn export_journal(state: State<'_, AppState>, app: AppHandle) -> Result<String, String> {
    let filter = JournalFilter {
        start_date: None,
        end_date: None,
        model_id: None,
        pipeline_id: None,
        min_quality_score: None,
    };
    let entries = get_journal_entries(filter, state).await?;

    let mut md = String::from("# Decision Journal Export\n\n");
    for entry in entries {
        md.push_str(&format!("## {}\n", entry.created_at));
        md.push_str(&format!("**Intent:** {}\n", entry.intent_summary));
        md.push_str(&format!("**Session:** {}\n", entry.session_id));
        if let Some(p) = entry.pipeline_id {
            md.push_str(&format!("**Pipeline:** {}\n", p));
        }
        md.push_str(&format!("**Models:** {}\n", entry.models_used_json));
        md.push_str(&format!("**Metrics:** {}\n", entry.outcome_metrics_json));
        if let Some(a) = entry.user_annotation {
            md.push_str(&format!("**Annotation:** {}\n", a));
        }
        md.push_str("\n---\n\n");
    }

    if let Some(file_path) =
        pick_journal_export_path(&app, "Export Decision Journal", "Markdown", &["md"])?
    {
        fs::write(&file_path, md).map_err(|e| e.to_string())?;
        Ok(file_path.to_string_lossy().to_string())
    } else {
        Err("Export cancelled".to_string())
    }
}
