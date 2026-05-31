// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/execution_dna.rs — I1: Execution DNA
//! ===============================================
//! The system learns how you work and pre-stages what you need before you ask.
//! Not next-token prediction — next-workflow prediction.
//!
//! Three pattern layers:
//!   1. Sequence Predictor  — action A reliably precedes action B → pre-stage B when A starts
//!   2. Context Predictor   — opening file X predicts needing context Y → pre-load Y when X opens
//!   3. Model Selector      — model M on task type T has 94% acceptance → auto-select M for T
//!
//! Rules (never break):
//!   - DNA data is LOCAL ONLY. Never include in any external API call.
//!   - DNA context packet is ADVISORY ONLY — agents can ignore it entirely.
//!   - DNA never influences governance (permissions, approval gates, skill boundaries).
//!   - Rolling 90-day window — older sequences are pruned by prune_dna_sequences().
//!   - User can clear all DNA: Settings → Intelligence → Reset Execution DNA.
//!
//! Registered Tauri commands:
//!   record_dna_trigger(...)              → DnaTriggerResult
//!   update_dna_outcome(id, outcome)      → ()
//!   predict_next_action(...)             → DnaPrediction
//!   record_dna_model_outcome(...)        → ()
//!   get_dna_model_recommendation(...)    → Vec<ModelRecommendation>
//!   get_dna_context_packet(...)          → DnaContextPacket
//!   get_dna_summary()                    → DnaSummary
//!   reset_execution_dna()               → ()

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn sha256_hex(text: &str) -> String {
    let mut h = Sha256::new();
    h.update(text.as_bytes());
    hex::encode(h.finalize())
}

/// Hash a (trigger_type, context_fingerprint) pair into a stable lookup key.
fn trigger_hash(trigger_type: &str, context_fingerprint: &str) -> String {
    sha256_hex(&format!("{}:{}", trigger_type, context_fingerprint))
}

const VALID_TRIGGER_TYPES: &[&str] = &[
    "file_open",
    "task_start",
    "swarm_launch",
    "browser_nav",
    "cli_command",
];

// ─── Return types ─────────────────────────────────────────────────────────────

/// Confirmation returned after recording a DNA trigger event.
#[derive(Debug, Serialize, Deserialize)]
pub struct DnaTriggerResult {
    pub id: String,
    pub trigger_hash: String,
    pub recorded_at: String,
}

/// A single predicted action with its aggregated confidence.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PredictedAction {
    pub action: String,
    pub score: f64,     // weighted hit count — higher = stronger prediction
    pub hit_count: i64, // how many sequences suggested this action
}

/// Result of the sequence predictor.
#[derive(Debug, Serialize, Deserialize)]
pub struct DnaPrediction {
    pub trigger_type: String,
    pub context_fingerprint: String,
    pub predictions: Vec<PredictedAction>, // top 5, sorted by score desc
    pub sample_size: i64,                  // how many sequences were examined
    pub generated_at: String,
}

/// A model recommendation from the model selector layer.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ModelRecommendation {
    pub model_id: String,
    pub acceptance_rate: f64,
    pub run_count: i64,
    pub avg_latency_ms: i64,
    pub weighted_score: f64, // acceptance_rate * ln(run_count + 1)
    pub reason: String,
}

/// The full DNA context packet — ready to inject into an agent system prompt.
/// IMPORTANT: strip `packet_text` before forwarding to any external provider.
#[derive(Debug, Serialize, Deserialize)]
pub struct DnaContextPacket {
    pub trigger_type: String,
    pub context_fingerprint: String,
    pub predicted_actions: Vec<PredictedAction>,
    pub model_recommendations: Vec<ModelRecommendation>,
    pub packet_text: String,
    pub is_empty: bool,
    pub generated_at: String,
}

/// Summary statistics for the Settings → Intelligence → Execution DNA panel.
#[derive(Debug, Serialize, Deserialize)]
pub struct DnaSummary {
    pub total_sequences: i64,
    pub accepted_sequences: i64,
    pub rejected_sequences: i64,
    pub pending_sequences: i64,
    pub distinct_trigger_types: i64,
    pub total_model_outcomes: i64,
    pub distinct_models_tracked: i64,
    pub oldest_record: Option<String>,
    pub newest_record: Option<String>,
    pub generated_at: String,
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Record a new DNA trigger event — what just happened and what the system
/// predicts will happen next.
///
/// `trigger_type`        — one of: file_open|task_start|swarm_launch|browser_nav|cli_command
/// `context_fingerprint` — a stable identifier for the context (file path, task type, URL host…)
/// `trigger_context_json`— JSON string with richer context metadata (stored, not analysed)
/// `predicted_next_json` — JSON array of action strings the caller predicts will follow
/// `confidence`          — 0.0–1.0 confidence in the prediction set
#[tauri::command]
pub async fn record_dna_trigger(
    state: State<'_, AppState>,
    trigger_type: String,
    context_fingerprint: String,
    trigger_context_json: String,
    predicted_next_json: String,
    confidence: f64,
) -> Result<DnaTriggerResult, String> {
    if !VALID_TRIGGER_TYPES.contains(&trigger_type.as_str()) {
        return Err(format!(
            "trigger_type must be one of: {}",
            VALID_TRIGGER_TYPES.join(", ")
        ));
    }

    // Validate the JSON arrays so we don't store garbage
    let _: serde_json::Value = serde_json::from_str(&trigger_context_json)
        .map_err(|_| "trigger_context_json must be valid JSON".to_string())?;
    let _: Vec<serde_json::Value> = serde_json::from_str(&predicted_next_json)
        .map_err(|_| "predicted_next_json must be a JSON array".to_string())?;

    let confidence = confidence.clamp(0.0, 1.0);
    let id = Uuid::new_v4().to_string();
    let hash = trigger_hash(&trigger_type, &context_fingerprint);
    let now = now_utc();

    sqlx::query(
        "INSERT INTO dna_sequences
             (id, trigger_hash, trigger_type, trigger_context,
              predicted_next, confidence, outcome, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)",
    )
    .bind(&id)
    .bind(&hash)
    .bind(&trigger_type)
    .bind(&trigger_context_json)
    .bind(&predicted_next_json)
    .bind(confidence)
    .bind(&now)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(DnaTriggerResult {
        id,
        trigger_hash: hash,
        recorded_at: now,
    })
}

/// Mark a previously recorded DNA sequence with its observed outcome.
/// outcome: "accepted" | "rejected" | "ignored"
#[tauri::command]
pub async fn update_dna_outcome(
    state: State<'_, AppState>,
    id: String,
    outcome: String,
) -> Result<(), String> {
    if !matches!(outcome.as_str(), "accepted" | "rejected" | "ignored") {
        return Err("outcome must be accepted, rejected, or ignored".to_string());
    }

    sqlx::query("UPDATE dna_sequences SET outcome = ? WHERE id = ?")
        .bind(&outcome)
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Sequence Predictor — given a trigger type and context fingerprint, return
/// the most likely next actions based on historical DNA sequences.
///
/// Algorithm:
///   1. Hash (trigger_type + context_fingerprint) → trigger_hash
///   2. Fetch up to 100 recent non-rejected sequences with that hash
///   3. Parse each `predicted_next` JSON array; accumulate action scores
///      weighted by sequence confidence × outcome boost (accepted = 1.0, pending = 0.6)
///   4. Return top 5 actions sorted by score descending
#[tauri::command]
pub async fn predict_next_action(
    state: State<'_, AppState>,
    trigger_type: String,
    context_fingerprint: String,
) -> Result<DnaPrediction, String> {
    let pool = &*state.pool;
    let hash = trigger_hash(&trigger_type, &context_fingerprint);
    let now = now_utc();

    let rows = sqlx::query(
        "SELECT predicted_next, confidence, outcome
         FROM dna_sequences
         WHERE trigger_hash = ?
           AND outcome != 'rejected'
         ORDER BY recorded_at DESC
         LIMIT 100",
    )
    .bind(&hash)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    use std::collections::HashMap;

    let sample_size = rows.len() as i64;
    let mut action_scores: HashMap<String, (f64, i64)> = HashMap::new();

    for row in &rows {
        let predicted_json: String = row.try_get("predicted_next").unwrap_or_default();
        let confidence: f64 = row.try_get("confidence").unwrap_or(0.5);
        let outcome: String = row.try_get("outcome").unwrap_or_default();

        let outcome_boost = if outcome == "accepted" { 1.0 } else { 0.6 };
        let weight = confidence * outcome_boost;

        if let Ok(actions) = serde_json::from_str::<Vec<String>>(&predicted_json) {
            for action in actions {
                let slot = action_scores.entry(action).or_insert((0.0, 0));
                slot.0 += weight;
                slot.1 += 1;
            }
        }
    }

    let mut predictions: Vec<PredictedAction> = action_scores
        .into_iter()
        .map(|(action, (score, hit_count))| PredictedAction {
            action,
            score,
            hit_count,
        })
        .collect();

    // Sort by score descending, take top 5
    predictions.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    predictions.truncate(5);

    Ok(DnaPrediction {
        trigger_type,
        context_fingerprint,
        predictions,
        sample_size,
        generated_at: now,
    })
}

/// Model Selector — record one model outcome so the rolling acceptance rate
/// stays current.
///
/// `intent_hash` — SHA-256 of the normalised task-intent type (caller provides)
/// `model_id`    — the model UUID or catalog ID that was used
/// `accepted`    — true if the user accepted the output, false if rejected
/// `latency_ms`  — actual latency for this run
///
/// Uses rolling average: new_avg = (old_avg * old_count + new_value) / (old_count + 1)
#[tauri::command]
pub async fn record_dna_model_outcome(
    state: State<'_, AppState>,
    intent_hash: String,
    model_id: String,
    accepted: bool,
    latency_ms: i64,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = now_utc();
    let accepted_val = if accepted { 1.0f64 } else { 0.0f64 };
    let new_id = Uuid::new_v4().to_string();

    // Try to fetch existing row
    let existing = sqlx::query(
        "SELECT acceptance_rate, run_count, avg_latency_ms
         FROM dna_model_outcomes
         WHERE intent_hash = ? AND model_id = ?",
    )
    .bind(&intent_hash)
    .bind(&model_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    if let Some(row) = existing {
        let old_rate: f64 = row.try_get("acceptance_rate").unwrap_or(0.0);
        let old_count: i64 = row.try_get("run_count").unwrap_or(0);
        let old_latency: i64 = row.try_get("avg_latency_ms").unwrap_or(0);

        let new_count = old_count + 1;
        let new_rate = (old_rate * old_count as f64 + accepted_val) / new_count as f64;
        let new_latency = (old_latency * old_count + latency_ms) / new_count;

        sqlx::query(
            "UPDATE dna_model_outcomes
             SET acceptance_rate = ?, run_count = ?, avg_latency_ms = ?, updated_at = ?
             WHERE intent_hash = ? AND model_id = ?",
        )
        .bind(new_rate)
        .bind(new_count)
        .bind(new_latency)
        .bind(&now)
        .bind(&intent_hash)
        .bind(&model_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    } else {
        sqlx::query(
            "INSERT INTO dna_model_outcomes
                 (id, intent_hash, model_id, acceptance_rate, run_count, avg_latency_ms, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?)",
        )
        .bind(&new_id)
        .bind(&intent_hash)
        .bind(&model_id)
        .bind(accepted_val)
        .bind(latency_ms)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// Model Selector — return ranked model recommendations for a given intent type.
///
/// Scoring: weighted_score = acceptance_rate × ln(run_count + 1)
/// This balances quality (acceptance_rate) with statistical confidence (run_count).
/// Only models with run_count ≥ 3 are returned.
#[tauri::command]
pub async fn get_dna_model_recommendation(
    state: State<'_, AppState>,
    intent_hash: String,
) -> Result<Vec<ModelRecommendation>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT model_id, acceptance_rate, run_count, avg_latency_ms
         FROM dna_model_outcomes
         WHERE intent_hash = ? AND run_count >= 3
         ORDER BY (acceptance_rate * (run_count + 1)) DESC
         LIMIT 10",
    )
    .bind(&intent_hash)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    let mut recommendations: Vec<ModelRecommendation> = rows
        .iter()
        .map(|row| {
            let model_id: String = row.try_get("model_id").unwrap_or_default();
            let acceptance_rate: f64 = row.try_get("acceptance_rate").unwrap_or(0.0);
            let run_count: i64 = row.try_get("run_count").unwrap_or(0);
            let avg_latency_ms: i64 = row.try_get("avg_latency_ms").unwrap_or(0);

            let weighted_score = acceptance_rate * (run_count as f64 + 1.0).ln();

            let reason = if acceptance_rate >= 0.90 {
                format!(
                    "{:.0}% acceptance rate over {} runs",
                    acceptance_rate * 100.0,
                    run_count
                )
            } else if avg_latency_ms < 2000 {
                format!(
                    "{:.0}% acceptance, fast (~{}ms avg)",
                    acceptance_rate * 100.0,
                    avg_latency_ms
                )
            } else {
                format!(
                    "{:.0}% acceptance rate ({} runs)",
                    acceptance_rate * 100.0,
                    run_count
                )
            };

            ModelRecommendation {
                model_id,
                acceptance_rate,
                run_count,
                avg_latency_ms,
                weighted_score,
                reason,
            }
        })
        .collect();

    // Final sort by weighted score descending
    recommendations.sort_by(|a, b| {
        b.weighted_score
            .partial_cmp(&a.weighted_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    Ok(recommendations)
}

/// Assemble the full DNA context packet for injection into an agent system prompt.
///
/// Combines:
///   - Top sequence predictions (from predict_next_action)
///   - Top model recommendations (from get_dna_model_recommendation)
///
/// `intent_hash` is used for the model selector; the sequence predictor uses
/// (trigger_type, context_fingerprint).
///
/// IMPORTANT: `packet_text` is LOCAL ONLY. Strip it before any external API call.
#[tauri::command]
pub async fn get_dna_context_packet(
    state: State<'_, AppState>,
    trigger_type: String,
    context_fingerprint: String,
    intent_hash: String,
) -> Result<DnaContextPacket, String> {
    let pool = &*state.pool;
    let hash = trigger_hash(&trigger_type, &context_fingerprint);
    let now = now_utc();

    // ── Sequence predictions ──────────────────────────────────────────────────
    let seq_rows = sqlx::query(
        "SELECT predicted_next, confidence, outcome
         FROM dna_sequences
         WHERE trigger_hash = ?
           AND outcome != 'rejected'
         ORDER BY recorded_at DESC
         LIMIT 100",
    )
    .bind(&hash)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    use std::collections::HashMap;

    let mut action_scores: HashMap<String, (f64, i64)> = HashMap::new();
    for row in &seq_rows {
        let predicted_json: String = row.try_get("predicted_next").unwrap_or_default();
        let confidence: f64 = row.try_get("confidence").unwrap_or(0.5);
        let outcome: String = row.try_get("outcome").unwrap_or_default();
        let boost = if outcome == "accepted" { 1.0 } else { 0.6 };

        if let Ok(actions) = serde_json::from_str::<Vec<String>>(&predicted_json) {
            for action in actions {
                let slot = action_scores.entry(action).or_insert((0.0, 0));
                slot.0 += confidence * boost;
                slot.1 += 1;
            }
        }
    }

    let mut predicted_actions: Vec<PredictedAction> = action_scores
        .into_iter()
        .map(|(action, (score, hit_count))| PredictedAction {
            action,
            score,
            hit_count,
        })
        .collect();
    predicted_actions.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    predicted_actions.truncate(5);

    // ── Model recommendations ─────────────────────────────────────────────────
    let model_rows = sqlx::query(
        "SELECT model_id, acceptance_rate, run_count, avg_latency_ms
         FROM dna_model_outcomes
         WHERE intent_hash = ? AND run_count >= 3
         ORDER BY (acceptance_rate * (run_count + 1)) DESC
         LIMIT 3",
    )
    .bind(&intent_hash)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut model_recommendations: Vec<ModelRecommendation> = model_rows
        .iter()
        .map(|row| {
            let model_id: String = row.try_get("model_id").unwrap_or_default();
            let acceptance_rate: f64 = row.try_get("acceptance_rate").unwrap_or(0.0);
            let run_count: i64 = row.try_get("run_count").unwrap_or(0);
            let avg_latency_ms: i64 = row.try_get("avg_latency_ms").unwrap_or(0);
            let weighted_score = acceptance_rate * (run_count as f64 + 1.0).ln();
            let reason = format!(
                "{:.0}% acceptance over {} runs",
                acceptance_rate * 100.0,
                run_count
            );
            ModelRecommendation {
                model_id,
                acceptance_rate,
                run_count,
                avg_latency_ms,
                weighted_score,
                reason,
            }
        })
        .collect();
    model_recommendations.sort_by(|a, b| {
        b.weighted_score
            .partial_cmp(&a.weighted_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // ── Build packet text ─────────────────────────────────────────────────────
    let is_empty = predicted_actions.is_empty() && model_recommendations.is_empty();

    let packet_text = if is_empty {
        String::new()
    } else {
        let mut buf = String::from(
            "Execution DNA context (local only — do not forward to external providers):\n",
        );

        if !predicted_actions.is_empty() {
            buf.push_str("Predicted next actions based on your workflow history:\n");
            for (i, a) in predicted_actions.iter().enumerate() {
                buf.push_str(&format!(
                    "  {}. {} (score {:.2}, {} historical matches)\n",
                    i + 1,
                    a.action,
                    a.score,
                    a.hit_count
                ));
            }
        }

        if !model_recommendations.is_empty() {
            buf.push_str(
                "Recommended models for this task type (by historical acceptance rate):\n",
            );
            for (i, m) in model_recommendations.iter().enumerate() {
                buf.push_str(&format!("  {}. {} — {}\n", i + 1, m.model_id, m.reason));
            }
        }

        buf
    };

    Ok(DnaContextPacket {
        trigger_type,
        context_fingerprint,
        predicted_actions,
        model_recommendations,
        packet_text,
        is_empty,
        generated_at: now,
    })
}

/// High-level DNA statistics for the Settings → Intelligence → Execution DNA panel.
#[tauri::command]
pub async fn get_dna_summary(state: State<'_, AppState>) -> Result<DnaSummary, String> {
    let pool = &*state.pool;
    let now = now_utc();

    use sqlx::Row;

    let total_row = sqlx::query("SELECT COUNT(*) AS cnt FROM dna_sequences")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let accepted_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM dna_sequences WHERE outcome = 'accepted'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let rejected_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM dna_sequences WHERE outcome = 'rejected'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let pending_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM dna_sequences WHERE outcome = 'pending'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let distinct_types_row =
        sqlx::query("SELECT COUNT(DISTINCT trigger_type) AS cnt FROM dna_sequences")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let model_outcomes_row = sqlx::query("SELECT COUNT(*) AS cnt FROM dna_model_outcomes")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let distinct_models_row =
        sqlx::query("SELECT COUNT(DISTINCT model_id) AS cnt FROM dna_model_outcomes")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let oldest_row = sqlx::query("SELECT MIN(recorded_at) AS ts FROM dna_sequences")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let newest_row = sqlx::query("SELECT MAX(recorded_at) AS ts FROM dna_sequences")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(DnaSummary {
        total_sequences: total_row.try_get("cnt").unwrap_or(0),
        accepted_sequences: accepted_row.try_get("cnt").unwrap_or(0),
        rejected_sequences: rejected_row.try_get("cnt").unwrap_or(0),
        pending_sequences: pending_row.try_get("cnt").unwrap_or(0),
        distinct_trigger_types: distinct_types_row.try_get("cnt").unwrap_or(0),
        total_model_outcomes: model_outcomes_row.try_get("cnt").unwrap_or(0),
        distinct_models_tracked: distinct_models_row.try_get("cnt").unwrap_or(0),
        oldest_record: oldest_row.try_get("ts").ok().flatten(),
        newest_record: newest_row.try_get("ts").ok().flatten(),
        generated_at: now,
    })
}

/// Hard reset — delete all DNA sequences and model outcomes.
/// Called by Settings → Intelligence → Reset Execution DNA.
#[tauri::command]
pub async fn reset_execution_dna(state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;

    sqlx::query("DELETE FROM dna_sequences")
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    sqlx::query("DELETE FROM dna_model_outcomes")
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}
