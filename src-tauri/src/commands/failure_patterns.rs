// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O2 — Failure Pattern Memory
// ============================
// Learns why agent outputs fail and pre-applies corrections before future runs.
//
// Analysis reads from:
//   execution_traces   — output_accepted, model_id, task_type, tokens_out, retries, error_message
//   alignment_mirror   — signal_type (rejected/edited/model_changed/approval_denied), preference_key
//
// Five detectors:
//   format      — edited signals with format_* or output_* preference keys
//   depth       — rejected runs where tokens_out ratio deviates >40% from accepted median
//   context     — 3+ rejections sharing the same error_message prefix (≤60 chars)
//   model       — model_changed signals following rejections for the same task_type
//   ambiguity   — approval_denied signals; rejected runs with tokens_in < 80
//
// Corrections stored as JSON:
//   { "action": "prepend_instruction"|"swap_model"|"adjust_depth"|"request_clarification"|"add_context",
//     "detail": "<human-readable>",
//     "model_suggestion": "<model_id>"  (model failures only),
//     "depth_multiplier": 0.7           (depth failures only) }
//
// Tauri commands:
//   analyze_failure_patterns(days?)               → FailurePatternReport
//   get_failure_patterns()                        → Vec<FailurePattern>
//   get_corrections_for_context(intent_type)      → Vec<FailureCorrection>
//   record_pattern_application(pattern_id,run_id) → ()
//   record_pattern_outcome(run_id, accepted)      → ()
//   dismiss_failure_pattern(id)                   → ()
//   delete_failure_pattern(id)                    → ()

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Public types

#[derive(Debug, Serialize, Clone)]
pub struct FailurePattern {
    pub id: String,
    pub pattern_hash: String,
    pub intent_type: String,
    pub failure_type: String,
    pub correction: String, // JSON string
    pub confidence: f64,
    pub hit_count: i64,
    pub success_count: i64,
    pub last_seen: String,
    pub dismissed: bool,
    pub created_at: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct FailureCorrection {
    pub pattern_id: String,
    pub failure_type: String,
    pub confidence: f64,
    pub action: String,
    pub detail: String,
    pub model_suggestion: Option<String>,
    pub depth_multiplier: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct FailurePatternReport {
    pub patterns_found: usize,
    pub patterns_new: usize,
    pub window_days: i64,
    pub rejections_analyzed: i64,
    pub model_changes_analyzed: i64,
    pub approval_denials_analyzed: i64,
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal

struct NewPattern {
    pattern_hash: String,
    intent_type: String,
    failure_type: String,
    correction_json: String,
    confidence: f64,
}

fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    hex::encode(h.finalize())
}

fn pattern_hash(intent_type: &str, bucket: &str) -> String {
    sha256_hex(&format!("{intent_type}|{bucket}"))
}

fn model_bucket(model_id: &str) -> &'static str {
    let id = model_id.to_ascii_lowercase();
    if id.contains("claude") {
        return "anthropic";
    }
    if id.contains("gpt") || id.contains("openai") {
        return "openai";
    }
    if id.contains("gemini") {
        return "google";
    }
    if id.contains("qwen") {
        return "qwen";
    }
    if id.contains("llama") {
        return "llama";
    }
    if id.contains("mistral") || id.contains("mixtral") {
        return "mistral";
    }
    "local"
}

fn make_correction(
    action: &str,
    detail: &str,
    model_suggestion: Option<&str>,
    depth_multiplier: Option<f64>,
) -> String {
    let action_j = serde_json::to_string(action).unwrap_or_default();
    let detail_j = serde_json::to_string(detail).unwrap_or_default();
    if let Some(ms) = model_suggestion {
        let ms_j = serde_json::to_string(ms).unwrap_or_default();
        return format!(r#"{{"action":{action_j},"detail":{detail_j},"model_suggestion":{ms_j}}}"#);
    }
    if let Some(dm) = depth_multiplier {
        return format!(
            r#"{{"action":{action_j},"detail":{detail_j},"depth_multiplier":{dm:.2}}}"#
        );
    }
    format!(r#"{{"action":{action_j},"detail":{detail_j}}}"#)
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Run the full failure pattern analysis over the last `days` days.
#[tauri::command]
pub async fn analyze_failure_patterns(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<FailurePatternReport, String> {
    let pool = &*state.pool;
    let window = days.unwrap_or(30).max(1);

    let mut patterns: Vec<NewPattern> = Vec::new();

    // ── A: Format failures ──────────────────────────────────────────────────
    // edited signals with format_* or output_* preference keys
    {
        #[derive(sqlx::FromRow)]
        struct EditRow {
            task_type: String,
            preference_key: String,
            preference_value: String,
            cnt: i64,
        }

        let q = format!(
            "SELECT et.task_type, am.preference_key, am.preference_value, COUNT(*) AS cnt
             FROM alignment_mirror am
             JOIN execution_traces et ON et.session_id = am.intent_hash
             WHERE am.signal_type = 'edited'
               AND (am.preference_key LIKE 'format_%' OR am.preference_key LIKE 'output_%')
               AND am.observed_at > datetime('now', '-{window} days')
               AND am.dismissed   = 0
             GROUP BY et.task_type, am.preference_key, am.preference_value
             HAVING cnt >= 2"
        );
        if let Ok(rows) = sqlx::query_as::<_, EditRow>(&q).fetch_all(pool).await {
            for row in &rows {
                let detail = format!(
                    "User repeatedly restructured '{}' outputs — apply format preference: {} = {}",
                    row.task_type, row.preference_key, row.preference_value
                );
                patterns.push(NewPattern {
                    pattern_hash: pattern_hash(&row.task_type, "any"),
                    intent_type: row.task_type.clone(),
                    failure_type: "format".to_string(),
                    correction_json: make_correction("prepend_instruction", &detail, None, None),
                    confidence: (row.cnt as f64 / 10.0).min(0.9).max(0.3),
                });
            }
        }
    }

    // ── B: Depth failures ────────────────────────────────────────────────────
    // rejected runs where tokens_out deviates >40% from accepted median
    {
        #[derive(sqlx::FromRow)]
        struct DepthRow {
            task_type: String,
            model_id: String,
            accepted_avg: f64,
            rejected_avg: f64,
            reject_count: i64,
        }

        let q = format!(
            "SELECT task_type, model_id,
                    AVG(CASE WHEN output_accepted = 1 THEN CAST(tokens_out AS REAL) END) AS accepted_avg,
                    AVG(CASE WHEN output_accepted = 0 THEN CAST(tokens_out AS REAL) END) AS rejected_avg,
                    SUM(CASE WHEN output_accepted = 0 THEN 1 ELSE 0 END)               AS reject_count
             FROM execution_traces
             WHERE created_at > datetime('now', '-{window} days')
               AND tokens_out  > 0
             GROUP BY task_type, model_id
             HAVING reject_count >= 3
                AND accepted_avg  IS NOT NULL
                AND rejected_avg  IS NOT NULL"
        );
        if let Ok(rows) = sqlx::query_as::<_, DepthRow>(&q).fetch_all(pool).await {
            for row in &rows {
                if row.accepted_avg < 1.0 {
                    continue;
                }
                let ratio = row.rejected_avg / row.accepted_avg;
                let (detail, dm) = if ratio > 1.4 {
                    (format!(
                        "Rejected '{}' outputs average {:.0} tokens vs accepted {:.0} — reduce verbosity",
                        row.task_type, row.rejected_avg, row.accepted_avg
                    ), 0.7_f64)
                } else if ratio < 0.6 {
                    (format!(
                        "Rejected '{}' outputs average {:.0} tokens vs accepted {:.0} — increase detail",
                        row.task_type, row.rejected_avg, row.accepted_avg
                    ), 1.5_f64)
                } else {
                    continue;
                };
                patterns.push(NewPattern {
                    pattern_hash: pattern_hash(&row.task_type, model_bucket(&row.model_id)),
                    intent_type: row.task_type.clone(),
                    failure_type: "depth".to_string(),
                    correction_json: make_correction("adjust_depth", &detail, None, Some(dm)),
                    confidence: (row.reject_count as f64 / 15.0).min(0.85).max(0.35),
                });
            }
        }
    }

    // ── C: Context failures ──────────────────────────────────────────────────
    // 3+ rejections sharing the same error_message prefix (≤60 chars)
    {
        #[derive(sqlx::FromRow)]
        struct CtxRow {
            task_type: String,
            error_prefix: String,
            cnt: i64,
        }

        let q = format!(
            "SELECT task_type,
                    SUBSTR(COALESCE(error_message,''), 1, 60) AS error_prefix,
                    COUNT(*) AS cnt
             FROM execution_traces
             WHERE output_accepted  = 0
               AND error_message   IS NOT NULL
               AND LENGTH(error_message) > 10
               AND created_at > datetime('now', '-{window} days')
             GROUP BY task_type, error_prefix
             HAVING cnt >= 3"
        );
        if let Ok(rows) = sqlx::query_as::<_, CtxRow>(&q).fetch_all(pool).await {
            for row in &rows {
                let detail = format!(
                    "'{}' tasks fail repeatedly with: \"{}…\" — add missing context before dispatch",
                    row.task_type, row.error_prefix.trim()
                );
                patterns.push(NewPattern {
                    pattern_hash: sha256_hex(&format!(
                        "context|{}|{}",
                        row.task_type, row.error_prefix
                    )),
                    intent_type: row.task_type.clone(),
                    failure_type: "context".to_string(),
                    correction_json: make_correction("add_context", &detail, None, None),
                    confidence: (row.cnt as f64 / 10.0).min(0.85).max(0.3),
                });
            }
        }
    }

    // ── D: Model mismatch ────────────────────────────────────────────────────
    // model_changed signals: user switched model after a rejection
    {
        #[derive(sqlx::FromRow)]
        struct ModelRow {
            task_type: String,
            preferred_model: String,
            cnt: i64,
        }

        let q = format!(
            "SELECT et.task_type, am.preference_value AS preferred_model, COUNT(*) AS cnt
             FROM alignment_mirror am
             JOIN execution_traces et ON et.session_id = am.intent_hash
             WHERE am.signal_type = 'model_changed'
               AND am.observed_at > datetime('now', '-{window} days')
               AND am.dismissed   = 0
             GROUP BY et.task_type, am.preference_value
             HAVING cnt >= 2"
        );
        if let Ok(rows) = sqlx::query_as::<_, ModelRow>(&q).fetch_all(pool).await {
            for row in &rows {
                let detail = format!(
                    "User switches to '{}' for '{}' tasks after initial model fails — pre-select preferred model",
                    row.preferred_model, row.task_type
                );
                patterns.push(NewPattern {
                    pattern_hash: sha256_hex(&format!(
                        "model|{}|{}",
                        row.task_type, row.preferred_model
                    )),
                    intent_type: row.task_type.clone(),
                    failure_type: "model".to_string(),
                    correction_json: make_correction(
                        "swap_model",
                        &detail,
                        Some(&row.preferred_model),
                        None,
                    ),
                    confidence: (row.cnt as f64 / 8.0).min(0.90).max(0.40),
                });
            }
        }
    }

    // ── E: Ambiguity failures ────────────────────────────────────────────────
    // approval_denied signals OR rejected runs with tokens_in < 80
    {
        #[derive(sqlx::FromRow)]
        struct AmbigRow {
            task_type: String,
            cnt: i64,
        }

        let q_denied = format!(
            "SELECT et.task_type, COUNT(*) AS cnt
             FROM alignment_mirror am
             JOIN execution_traces et ON et.session_id = am.intent_hash
             WHERE am.signal_type = 'approval_denied'
               AND am.observed_at > datetime('now', '-{window} days')
               AND am.dismissed   = 0
             GROUP BY et.task_type
             HAVING cnt >= 3"
        );
        let q_short = format!(
            "SELECT task_type, COUNT(*) AS cnt
             FROM execution_traces
             WHERE output_accepted = 0
               AND tokens_in < 80
               AND created_at > datetime('now', '-{window} days')
             GROUP BY task_type
             HAVING cnt >= 3"
        );

        for q in &[q_denied, q_short] {
            if let Ok(rows) = sqlx::query_as::<_, AmbigRow>(q).fetch_all(pool).await {
                for row in &rows {
                    let detail = format!(
                        "'{}' tasks frequently lack sufficient context — prompt user for clarification before dispatch",
                        row.task_type
                    );
                    patterns.push(NewPattern {
                        pattern_hash: sha256_hex(&format!("ambiguity|{}", row.task_type)),
                        intent_type: row.task_type.clone(),
                        failure_type: "ambiguity".to_string(),
                        correction_json: make_correction(
                            "request_clarification",
                            &detail,
                            None,
                            None,
                        ),
                        confidence: (row.cnt as f64 / 12.0).min(0.80).max(0.30),
                    });
                }
            }
        }
    }

    // ── Upsert patterns ───────────────────────────────────────────────────────
    let mut patterns_new = 0usize;
    let patterns_found = patterns.len();

    for p in &patterns {
        let existing: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM failure_patterns WHERE pattern_hash = ? AND failure_type = ?",
        )
        .bind(&p.pattern_hash)
        .bind(&p.failure_type)
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        if let Some((eid,)) = existing {
            let _ = sqlx::query(
                "UPDATE failure_patterns
                 SET hit_count  = hit_count + 1,
                     confidence = MAX(confidence, ?),
                     last_seen  = datetime('now')
                 WHERE id = ?",
            )
            .bind(p.confidence)
            .bind(&eid)
            .execute(pool)
            .await;
        } else {
            patterns_new += 1;
            let id = Uuid::new_v4().to_string();
            let _ = sqlx::query(
                "INSERT INTO failure_patterns
                     (id, pattern_hash, intent_type, failure_type, correction,
                      confidence, hit_count, success_count, last_seen, dismissed)
                 VALUES (?, ?, ?, ?, ?, ?, 1, 0, datetime('now'), 0)",
            )
            .bind(&id)
            .bind(&p.pattern_hash)
            .bind(&p.intent_type)
            .bind(&p.failure_type)
            .bind(&p.correction_json)
            .bind(p.confidence)
            .execute(pool)
            .await;
        }
    }

    // ── Summary counts ────────────────────────────────────────────────────────
    let rejections_analyzed: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM execution_traces
         WHERE output_accepted = 0 AND created_at > datetime('now', '-{window} days')"
    ))
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let model_changes_analyzed: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM alignment_mirror
         WHERE signal_type = 'model_changed' AND observed_at > datetime('now', '-{window} days')"
    ))
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let approval_denials_analyzed: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM alignment_mirror
         WHERE signal_type = 'approval_denied' AND observed_at > datetime('now', '-{window} days')"
    ))
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    Ok(FailurePatternReport {
        patterns_found,
        patterns_new,
        window_days: window,
        rejections_analyzed,
        model_changes_analyzed,
        approval_denials_analyzed,
    })
}

/// Return all failure patterns, undismissed first, then by confidence descending.
#[tauri::command]
pub async fn get_failure_patterns(
    state: State<'_, AppState>,
) -> Result<Vec<FailurePattern>, String> {
    let pool = &*state.pool;

    #[derive(sqlx::FromRow)]
    struct Row {
        id: String,
        pattern_hash: String,
        intent_type: String,
        failure_type: String,
        correction: String,
        confidence: f64,
        hit_count: i64,
        success_count: i64,
        last_seen: String,
        dismissed: i64,
        created_at: String,
    }

    let rows = sqlx::query_as::<_, Row>(
        "SELECT id, pattern_hash, intent_type, failure_type, correction,
                confidence, hit_count, success_count, last_seen, dismissed, created_at
         FROM failure_patterns
         ORDER BY dismissed ASC, confidence DESC, hit_count DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to load failure patterns: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| FailurePattern {
            id: r.id,
            pattern_hash: r.pattern_hash,
            intent_type: r.intent_type,
            failure_type: r.failure_type,
            correction: r.correction,
            confidence: r.confidence,
            hit_count: r.hit_count,
            success_count: r.success_count,
            last_seen: r.last_seen,
            dismissed: r.dismissed != 0,
            created_at: r.created_at,
        })
        .collect())
}

/// Return applicable corrections for `intent_type` before launching a run.
#[tauri::command]
pub async fn get_corrections_for_context(
    state: State<'_, AppState>,
    intent_type: String,
) -> Result<Vec<FailureCorrection>, String> {
    let pool = &*state.pool;

    #[derive(sqlx::FromRow)]
    struct Row {
        id: String,
        failure_type: String,
        correction: String,
        confidence: f64,
    }

    let rows = sqlx::query_as::<_, Row>(
        "SELECT id, failure_type, correction, confidence
         FROM failure_patterns
         WHERE intent_type = ?
           AND dismissed   = 0
           AND confidence >= 0.4
         ORDER BY confidence DESC
         LIMIT 5",
    )
    .bind(&intent_type)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to load corrections: {e}"))?;

    let mut out = Vec::new();
    for r in rows {
        let v: serde_json::Value =
            serde_json::from_str(&r.correction).unwrap_or(serde_json::Value::Null);
        out.push(FailureCorrection {
            pattern_id: r.id,
            failure_type: r.failure_type,
            confidence: r.confidence,
            action: v
                .get("action")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            detail: v
                .get("detail")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            model_suggestion: v
                .get("model_suggestion")
                .and_then(|x| x.as_str())
                .map(String::from),
            depth_multiplier: v.get("depth_multiplier").and_then(|x| x.as_f64()),
        });
    }
    Ok(out)
}

/// Record that a correction was applied to a specific run.
#[tauri::command]
pub async fn record_pattern_application(
    state: State<'_, AppState>,
    pattern_id: String,
    run_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT OR IGNORE INTO failure_pattern_applications (id, pattern_id, run_id)
         VALUES (?, ?, ?)",
    )
    .bind(&id)
    .bind(&pattern_id)
    .bind(&run_id)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to record application: {e}"))?;
    Ok(())
}

/// Update the outcome for all pending applications tied to `run_id`.
#[tauri::command]
pub async fn record_pattern_outcome(
    state: State<'_, AppState>,
    run_id: String,
    accepted: bool,
) -> Result<(), String> {
    let pool = &*state.pool;
    let outcome = if accepted { "accepted" } else { "rejected" };

    sqlx::query(
        "UPDATE failure_pattern_applications
         SET outcome = ?
         WHERE run_id = ? AND outcome IS NULL",
    )
    .bind(outcome)
    .bind(&run_id)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to update application outcome: {e}"))?;

    if accepted {
        sqlx::query(
            "UPDATE failure_patterns
             SET success_count = success_count + 1,
                 confidence    = MIN(confidence + 0.05, 0.95)
             WHERE id IN (
                 SELECT pattern_id FROM failure_pattern_applications
                 WHERE run_id = ? AND outcome = 'accepted'
             )",
        )
        .bind(&run_id)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to update pattern success_count: {e}"))?;
    }
    Ok(())
}

/// Dismiss a failure pattern — no longer surfaces in corrections.
#[tauri::command]
pub async fn dismiss_failure_pattern(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE failure_patterns SET dismissed = 1 WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to dismiss pattern: {e}"))?;
    Ok(())
}

/// Permanently delete a failure pattern and all linked application records.
#[tauri::command]
pub async fn delete_failure_pattern(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM failure_patterns WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to delete pattern: {e}"))?;
    Ok(())
}
