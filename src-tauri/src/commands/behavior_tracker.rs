// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/behavior_tracker.rs — User Behavior Profile Tracker
//! =============================================================
//! Reads and updates the singleton user_behavior_profile table.
//! The profile accumulates session patterns: preferred models, task types,
//! peak usage times, quality thresholds. Feeds routing and coaching systems.
//! Local-first — no cloud dependency.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct UserBehaviorProfile {
    pub id: String,
    pub preferred_models: String,
    pub preferred_task_types: String,
    pub peak_usage_hours: String,
    pub avg_session_length_mins: f64,
    pub quality_threshold: f64,
    pub cost_sensitivity: String,
    pub total_sessions: i64,
    pub total_tokens_used: i64,
    pub last_updated: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct BehaviorUpdateInput {
    pub session_id: Option<String>,
    pub task_type: Option<String>,
    pub models_used: Vec<String>,
    pub quality_score: Option<f64>,
    pub tokens_used: Option<i64>,
    pub session_length_mins: Option<f64>,
}

#[tauri::command]
pub async fn get_user_behavior_profile(
    state: State<'_, AppState>,
) -> Result<UserBehaviorProfile, String> {
    let pool = &*state.pool;
    let r = sqlx::query!(
        r#"SELECT id, preferred_models, preferred_task_types, peak_usage_hours,
                  avg_session_length_mins, quality_threshold, cost_sensitivity,
                  total_sessions, total_tokens_used, last_updated
           FROM user_behavior_profile LIMIT 1"#
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(UserBehaviorProfile {
        id: r.id.unwrap_or_else(|| "singleton".to_string()),
        preferred_models: r.preferred_models,
        preferred_task_types: r.preferred_task_types,
        peak_usage_hours: r.peak_usage_hours,
        avg_session_length_mins: r.avg_session_length_mins,
        quality_threshold: r.quality_threshold,
        cost_sensitivity: r.cost_sensitivity,
        total_sessions: r.total_sessions,
        total_tokens_used: r.total_tokens_used,
        last_updated: r.last_updated,
    })
}

/// Inner version — takes `&SqlitePool` directly so engine.rs can call it
/// without Tauri `State<>`. Full EMA-based profile merge.
pub(crate) async fn update_behavior_from_session_inner(
    pool: &sqlx::SqlitePool,
    models_used: &[String],
    task_type: Option<&str>,
    tokens_used: Option<i64>,
    session_length_mins: Option<f64>,
    quality_score: Option<f64>,
) {
    // Fetch current profile (fail silently — profile may not exist yet)
    let cr = sqlx::query!(
        r#"SELECT id, preferred_models, preferred_task_types, peak_usage_hours,
                  avg_session_length_mins, quality_threshold, total_sessions, total_tokens_used
           FROM user_behavior_profile LIMIT 1"#
    )
    .fetch_one(pool)
    .await;
    let cr = match cr {
        Ok(r) => r,
        Err(_) => return,
    };

    let mut model_freq: std::collections::HashMap<String, u32> =
        serde_json::from_str(&cr.preferred_models).unwrap_or_default();
    for m in models_used {
        *model_freq.entry(m.clone()).or_insert(0) += 1;
    }
    let preferred_models = serde_json::to_string(&model_freq).unwrap_or_default();

    let mut task_freq: std::collections::HashMap<String, u32> =
        serde_json::from_str(&cr.preferred_task_types).unwrap_or_default();
    if let Some(tt) = task_type {
        *task_freq.entry(tt.to_string()).or_insert(0) += 1;
    }
    let preferred_task_types = serde_json::to_string(&task_freq).unwrap_or_default();

    let hour = chrono::Utc::now().format("%H").to_string();
    let mut hour_freq: std::collections::HashMap<String, u32> =
        serde_json::from_str(&cr.peak_usage_hours).unwrap_or_default();
    *hour_freq.entry(hour).or_insert(0) += 1;
    let peak_usage_hours = serde_json::to_string(&hour_freq).unwrap_or_default();

    let alpha = 0.1_f64;
    let avg_session_length_mins = if let Some(slen) = session_length_mins {
        cr.avg_session_length_mins * (1.0 - alpha) + slen * alpha
    } else {
        cr.avg_session_length_mins
    };
    let quality_threshold = if let Some(qs) = quality_score {
        cr.quality_threshold * (1.0 - alpha) + qs * alpha
    } else {
        cr.quality_threshold
    };

    let new_sessions = cr.total_sessions + 1;
    let new_tokens = cr.total_tokens_used + tokens_used.unwrap_or(0);
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    let _ = sqlx::query!(
        r#"UPDATE user_behavior_profile
           SET preferred_models = ?, preferred_task_types = ?, peak_usage_hours = ?,
               avg_session_length_mins = ?, quality_threshold = ?,
               total_sessions = ?, total_tokens_used = ?, last_updated = ?
           WHERE id = ?"#,
        preferred_models,
        preferred_task_types,
        peak_usage_hours,
        avg_session_length_mins,
        quality_threshold,
        new_sessions,
        new_tokens,
        now,
        cr.id
    )
    .execute(pool)
    .await;
}

/// Update the behavior profile from a completed session's data.
/// Merges new signals into existing preferences using exponential moving averages.
#[tauri::command]
pub async fn update_behavior_from_session(
    state: State<'_, AppState>,
    input: BehaviorUpdateInput,
) -> Result<UserBehaviorProfile, String> {
    let pool = &*state.pool;

    // Fetch current profile
    let cr = sqlx::query!(
        r#"SELECT id, preferred_models, preferred_task_types, peak_usage_hours,
                  avg_session_length_mins, quality_threshold, cost_sensitivity,
                  total_sessions, total_tokens_used, last_updated
           FROM user_behavior_profile LIMIT 1"#
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;
    let current = UserBehaviorProfile {
        id: cr.id.unwrap_or_else(|| "singleton".to_string()),
        preferred_models: cr.preferred_models,
        preferred_task_types: cr.preferred_task_types,
        peak_usage_hours: cr.peak_usage_hours,
        avg_session_length_mins: cr.avg_session_length_mins,
        quality_threshold: cr.quality_threshold,
        cost_sensitivity: cr.cost_sensitivity,
        total_sessions: cr.total_sessions,
        total_tokens_used: cr.total_tokens_used,
        last_updated: cr.last_updated,
    };

    // Merge preferred models — track frequency
    let mut model_freq: std::collections::HashMap<String, u32> =
        serde_json::from_str(&current.preferred_models).unwrap_or_default();
    for m in &input.models_used {
        *model_freq.entry(m.clone()).or_insert(0) += 1;
    }
    let preferred_models = serde_json::to_string(&model_freq).unwrap_or_default();

    // Merge task types
    let mut task_freq: std::collections::HashMap<String, u32> =
        serde_json::from_str(&current.preferred_task_types).unwrap_or_default();
    if let Some(ref tt) = input.task_type {
        *task_freq.entry(tt.clone()).or_insert(0) += 1;
    }
    let preferred_task_types = serde_json::to_string(&task_freq).unwrap_or_default();

    // Peak usage hours — record current hour of day
    let hour = chrono::Utc::now().format("%H").to_string();
    let mut hour_freq: std::collections::HashMap<String, u32> =
        serde_json::from_str(&current.peak_usage_hours).unwrap_or_default();
    *hour_freq.entry(hour).or_insert(0) += 1;
    let peak_usage_hours = serde_json::to_string(&hour_freq).unwrap_or_default();

    // EMA for session length (alpha = 0.1)
    let alpha = 0.1_f64;
    let avg_session_length_mins = if let Some(slen) = input.session_length_mins {
        current.avg_session_length_mins * (1.0 - alpha) + slen * alpha
    } else {
        current.avg_session_length_mins
    };

    // EMA for quality threshold
    let quality_threshold = if let Some(qs) = input.quality_score {
        current.quality_threshold * (1.0 - alpha) + qs * alpha
    } else {
        current.quality_threshold
    };

    let new_sessions = current.total_sessions + 1;
    let new_tokens = current.total_tokens_used + input.tokens_used.unwrap_or(0);
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    sqlx::query!(
        r#"UPDATE user_behavior_profile
           SET preferred_models = ?, preferred_task_types = ?, peak_usage_hours = ?,
               avg_session_length_mins = ?, quality_threshold = ?,
               total_sessions = ?, total_tokens_used = ?, last_updated = ?
           WHERE id = ?"#,
        preferred_models,
        preferred_task_types,
        peak_usage_hours,
        avg_session_length_mins,
        quality_threshold,
        new_sessions,
        new_tokens,
        now,
        current.id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(UserBehaviorProfile {
        id: current.id,
        preferred_models,
        preferred_task_types,
        peak_usage_hours,
        avg_session_length_mins,
        quality_threshold,
        cost_sensitivity: current.cost_sensitivity,
        total_sessions: new_sessions,
        total_tokens_used: new_tokens,
        last_updated: Some(now),
    })
}

/// Set a specific preference directly (for user overrides in settings).
#[tauri::command]
pub async fn set_behavior_preference(
    state: State<'_, AppState>,
    quality_threshold: Option<f64>,
    cost_sensitivity: Option<String>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    if let Some(qt) = quality_threshold {
        sqlx::query!(
            "UPDATE user_behavior_profile SET quality_threshold = ?, last_updated = ?",
            qt,
            now
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }
    if let Some(cs) = cost_sensitivity {
        sqlx::query!(
            "UPDATE user_behavior_profile SET cost_sensitivity = ?, last_updated = ?",
            cs,
            now
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn reset_behavior_profile(state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query!(
        r#"UPDATE user_behavior_profile SET
             preferred_models = '{}', preferred_task_types = '{}', peak_usage_hours = '{}',
             avg_session_length_mins = 5.0, quality_threshold = 0.7, cost_sensitivity = 'balanced',
             total_sessions = 0, total_tokens_used = 0, last_updated = ?"#,
        now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}
