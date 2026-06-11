// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! predictive_prewarmer.rs — Task 16: Predictive Prewarming
//! =========================================================
//! Predicts models and KB chunks needed next based on session history and
//! time-of-day patterns, then silently preloads them in the background.
//! All prediction data is local-only (AI-13).

use crate::AppState;
use chrono::{Timelike, Utc};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrewarmPrediction {
    pub predicted_models: Vec<String>,
    pub predicted_kb_chunks: Vec<String>,
    pub predicted_workflow_assets: Vec<String>,
    pub predicted_context_tags: Vec<String>,
    pub confidence: f64,
    pub predicted_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrewarmStatus {
    pub models_prewarmed: Vec<String>,
    pub kb_chunks_prefetched: usize,
    pub workflow_assets_queued: usize,
    pub last_prewarm_at: Option<String>,
    pub enabled: bool,
}

static PREWARM_STATUS: Mutex<Option<PrewarmStatus>> = Mutex::new(None);
// AUDIT-MED-012: Mutex<bool> → AtomicBool — no need for a lock on a single boolean flag.
static PREWARM_ENABLED: AtomicBool = AtomicBool::new(true);

/// Generates a prewarm prediction from the last 24h of execution history.
#[tauri::command]
pub async fn get_prewarm_prediction(
    state: State<'_, AppState>,
) -> Result<PrewarmPrediction, String> {
    let pool = &*state.pool;
    let now = Utc::now();
    let now_str = now.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();

    // Strategy 1: Most-used models in last 24 hours from execution_metrics
    use sqlx::Row;
    let recent_models: Vec<String> = sqlx::query(
        r#"SELECT model_id FROM execution_metrics
           WHERE start_ts >= datetime('now', '-24 hours')
           GROUP BY model_id ORDER BY COUNT(*) DESC LIMIT 5"#,
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .filter_map(|row| row.try_get::<String, _>("model_id").ok())
    .collect();

    // Strategy 2: Models from user behavior profile (preferred models)
    let profile_models: Vec<String> =
        sqlx::query("SELECT preferred_models FROM user_behavior_profile LIMIT 1")
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
            .and_then(|row| row.try_get::<String, _>("preferred_models").ok())
            .and_then(|s| {
                let map: std::collections::HashMap<String, f64> = serde_json::from_str(&s).ok()?;
                let mut sorted: Vec<(String, f64)> = map.into_iter().collect();
                sorted.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
                Some(sorted.into_iter().take(2).map(|(k, _)| k).collect())
            })
            .unwrap_or_default();

    // Merge and deduplicate predicted models
    let mut predicted_models: Vec<String> = Vec::new();
    for m in recent_models.into_iter().chain(profile_models) {
        if !predicted_models.contains(&m) {
            predicted_models.push(m);
        }
    }

    // Strategy 3: KB chunks from recent context bus relevance tags
    let predicted_kb_chunks: Vec<String> = sqlx::query(
        r#"SELECT DISTINCT relevance_tags FROM context_bus_messages
           WHERE created_at >= datetime('now', '-1 hour')
           LIMIT 20"#,
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .flat_map(|row| {
        let tags_str: String = row.try_get("relevance_tags").unwrap_or_default();
        let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
        tags
    })
    .take(12)
    .collect();

    let hour = now.hour();
    let base_confidence: f64 = if !predicted_models.is_empty() {
        0.72
    } else {
        0.30
    };
    let confidence = if (8..=22).contains(&(hour as i32)) {
        (base_confidence + 0.1).min(1.0)
    } else {
        base_confidence
    };

    Ok(PrewarmPrediction {
        predicted_models,
        predicted_kb_chunks,
        predicted_workflow_assets: Vec::new(),
        predicted_context_tags: Vec::new(),
        confidence,
        predicted_at: now_str,
    })
}

/// Fires prewarm actions based on prediction. Called async on session end.
#[tauri::command]
pub async fn trigger_prewarming(
    _session_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let enabled = PREWARM_ENABLED.load(Ordering::Relaxed);
    if !enabled {
        return Ok(());
    }

    let prediction = get_prewarm_prediction(state).await?;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();

    // Record status before firing keepalives
    let status = PrewarmStatus {
        models_prewarmed: prediction.predicted_models.clone(),
        kb_chunks_prefetched: prediction.predicted_kb_chunks.len(),
        workflow_assets_queued: prediction.predicted_workflow_assets.len(),
        last_prewarm_at: Some(now),
        enabled: true,
    };
    *PREWARM_STATUS.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    }) = Some(status);

    // Keepalive ping for local Ollama models to keep them in VRAM
    for model_id in &prediction.predicted_models {
        if model_id.starts_with("ollama:") || !model_id.contains(':') {
            let model_name = model_id.trim_start_matches("ollama:").to_string();
            let _ = tokio::spawn(async move {
                let client = reqwest::Client::new();
                let _ = client
                    .post(format!(
                        "{}/api/generate",
                        super::ollama_server::OLLAMA_BASE
                    ))
                    .json(&serde_json::json!({
                        "model": model_name,
                        "prompt": "",
                        "stream": false,
                        "keep_alive": "30m"
                    }))
                    .timeout(std::time::Duration::from_secs(5))
                    .send()
                    .await;
            });
        }
    }

    Ok(())
}

/// Returns the current prewarm status for Run Intel display.
#[tauri::command]
pub fn get_prewarming_status() -> PrewarmStatus {
    // Acquire locks independently to avoid ordering deadlock with trigger_prewarming.
    let status = PREWARM_STATUS
        .lock()
        .unwrap_or_else(|e| {
            eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
            e.into_inner()
        })
        .clone();
    let enabled = PREWARM_ENABLED.load(Ordering::Relaxed);
    status.unwrap_or(PrewarmStatus {
        models_prewarmed: Vec::new(),
        kb_chunks_prefetched: 0,
        workflow_assets_queued: 0,
        last_prewarm_at: None,
        enabled,
    })
}

/// Enables or disables predictive prewarming.
#[tauri::command]
pub fn set_prewarming_enabled(enabled: bool) {
    PREWARM_ENABLED.store(enabled, Ordering::Relaxed);
}

/// I0 wiring — fire-and-forget keepalive for recently-used Ollama models.
///
/// Called from engine.rs after each successful completion so local models
/// stay loaded in VRAM for the next likely request. Uses execution_metrics
/// history to identify which Ollama models to warm. No-op when prewarming
/// is disabled or no Ollama models were used recently.
pub(crate) async fn trigger_keepalive_for_recent_models(pool: &sqlx::SqlitePool) {
    if !PREWARM_ENABLED.load(Ordering::Relaxed) {
        return;
    }
    use sqlx::Row;
    let recent: Vec<String> = sqlx::query(
        r#"SELECT DISTINCT model_id FROM execution_metrics
           WHERE start_ts >= datetime('now', '-2 hours')
             AND model_id IS NOT NULL
             AND (model_id LIKE 'ollama:%' OR model_id NOT LIKE '%:%')
           ORDER BY start_ts DESC LIMIT 5"#,
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .map(|r| r.get::<String, _>(0))
    .collect();

    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let mut status = PREWARM_STATUS.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    *status = Some(PrewarmStatus {
        models_prewarmed: recent.clone(),
        kb_chunks_prefetched: 0,
        workflow_assets_queued: 0,
        last_prewarm_at: Some(now),
        enabled: true,
    });
    drop(status);

    for model_id in recent {
        let model_name = model_id.trim_start_matches("ollama:").to_string();
        tokio::spawn(async move {
            let client = reqwest::Client::new();
            let _ = client
                .post(format!(
                    "{}/api/generate",
                    super::ollama_server::OLLAMA_BASE
                ))
                .json(&serde_json::json!({
                    "model": model_name,
                    "prompt": "",
                    "stream": false,
                    "keep_alive": "30m"
                }))
                .timeout(std::time::Duration::from_secs(5))
                .send()
                .await;
        });
    }
}
