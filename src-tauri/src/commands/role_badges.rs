// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! role_badges.rs — Colosseum Role Badge Management
//! =================================================
//! Models earn role badges by passing automated Colosseum evaluation matches.
//! Badges are stored in `model_scores.db` (model_role_badges table) with a
//! composite score (0.0–1.0). A badge is "active" only when score ≥ the
//! current user-controlled threshold for that role (default 0.75).
//!
//! ROLES
//! -----
//!   conductor       — orchestrates multi-agent pipelines
//!   reviewer        — reliable final-pass quality review
//!   planner         — strategic planning / roadmap sessions
//!   code_specialist — high code accuracy, prefers code tasks
//!   adversary       — effective red-team / security probing
//!   synthesizer     — merges divergent agent outputs
//!
//! -- EXPORTS --
//!   award_role_badge(model_id, role, score, match_id)  -> Result<(), String>
//!   revoke_role_badge(model_id, role)                  -> Result<(), String>
//!   get_model_role_badges(model_id)                    -> Vec<EarnedBadge>
//!   get_role_thresholds()                              -> HashMap<String, f64>
//!   set_role_threshold(role, min_score)                -> Result<(), String>

use crate::score_store;
use std::collections::HashMap;

/// Award (or upgrade) a role badge for a model.
/// The score is only updated if the new value is higher than the existing one.
/// `match_id` is the Colosseum match that produced the result (optional).
#[tauri::command]
pub async fn award_role_badge(
    model_id: String,
    role: String,
    score: f64,
    match_id: Option<String>,
) -> Result<(), String> {
    score_store::award_role_badge(&model_id, &role, score, match_id.as_deref()).await
}

/// Permanently revoke a role badge (hard delete).
/// Use when a model is known to perform below par — the badge is gone until
/// it re-earns it in a new Colosseum match.
#[tauri::command]
pub async fn revoke_role_badge(model_id: String, role: String) -> Result<(), String> {
    score_store::revoke_role_badge(&model_id, &role).await
}

/// Return all earned badges for one model, including inactive ones
/// (where score < current threshold). Frontend uses `active` flag to decide
/// whether to show the badge icon.
#[tauri::command]
pub async fn get_model_role_badges(model_id: String) -> Vec<score_store::EarnedBadge> {
    score_store::get_badges_for_model(&model_id).await
}

/// Return the current pass threshold for every configured role.
/// Roles with no row default to 0.75 (75 %).
/// The frontend uses this to drive the threshold sliders in Settings.
#[tauri::command]
pub async fn get_role_thresholds() -> HashMap<String, f64> {
    score_store::get_role_thresholds().await
}

/// Set the pass threshold for a role (clamped to [0.50, 1.00]).
/// After this call the frontend should re-fetch `list_models` — badge
/// eligibility is recomputed against the new threshold on every call.
#[tauri::command]
pub async fn set_role_threshold(role: String, min_score: f64) -> Result<(), String> {
    score_store::set_role_threshold(&role, min_score).await
}
