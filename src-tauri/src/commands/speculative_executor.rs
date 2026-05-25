// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O6 — Speculative Execution Pipeline
// =====================================
// Based on Execution DNA (I1) confidence predictions, likely next actions are
// pre-executed in the background while the user is still reviewing the current
// result. If the prediction is correct the result is instant. If wrong, the
// pre-computed result is silently discarded — no side effects beyond the API call.
//
// Flow
// -----
//   1. After completing any execution, call `trigger_speculative_execution`
//      with the trigger_type + context_fingerprint.
//   2. The command queries `dna_sequences` for the top predicted action.
//   3. If confidence ≥ threshold AND skill is in the allowed list AND not
//      destructive → inserts a 'running' row and spawns a background Ollama call.
//   4. The background task updates status to 'ready' when the result is available.
//   5. When the user takes the predicted action, call `claim_speculative_result`.
//      If status='ready' and not expired → returns the pre-computed result (hit).
//      Otherwise → returns None so the caller proceeds with normal execution.
//
// Safety invariants (never relax):
//   - Only 'internal' skill tier actions (ReadOnly / Interactive) are eligible.
//   - Skills in BLOCKED_SKILLS_SPECULATIVE are unconditionally excluded.
//   - The user-configurable confidence_threshold defaults to 0.85.
//   - Max 2 concurrent speculative executions (configurable).
//   - TTL defaults to 120 seconds; expired rows are lazily cleaned up.
//   - Speculative prompts are NEVER forwarded to external APIs — Ollama local only.
//
// Migration: 0280_speculative_executions.sql
//
// Tauri commands:
//   get_speculative_config()                              → SpeculativeConfig
//   set_speculative_config(config)                        → ()
//   trigger_speculative_execution(trigger_type, fingerprint, session_id?)
//                                                         → Option<SpeculativeExecution>
//   claim_speculative_result(predicted_action, fingerprint) → Option<SpeculativeExecution>
//   get_speculative_stats()                               → SpeculativeStats
//   list_speculative_executions(limit?, status?)          → Vec<SpeculativeExecution>

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT-HIGH-004 — In-flight cancellation registry
//
// Maps `spec_id → CancellationToken` for every background speculative task
// currently calling the local Ollama inference endpoint.  When a row is
// expired (TTL exceeded), marked as a miss, or the app shuts down, the
// corresponding token is cancelled — `tokio::select!` in the background task
// catches the cancellation and returns early, aborting the HTTP request.
//
// Token is inserted before the task is spawned and removed on any exit path
// (success, failure, cancellation, or early return).

static SPEC_CANCEL_TOKENS: std::sync::OnceLock<
    tokio::sync::Mutex<std::collections::HashMap<String, CancellationToken>>,
> = std::sync::OnceLock::new();

fn spec_cancel_registry(
) -> &'static tokio::sync::Mutex<std::collections::HashMap<String, CancellationToken>> {
    SPEC_CANCEL_TOKENS
        .get_or_init(|| tokio::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Cancel all tokens registered for the given IDs and remove them from the registry.
async fn cancel_spec_tokens(ids: &[String]) {
    if ids.is_empty() {
        return;
    }
    let mut registry = spec_cancel_registry().lock().await;
    for id in ids {
        if let Some(token) = registry.remove(id) {
            token.cancel();
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants

/// Skills that may NEVER be executed speculatively, regardless of config.
const BLOCKED_SKILLS_SPECULATIVE: &[&str] = &[
    "shell_exec", "destructive_write", "git_force_push", "drop_database",
    "delete_all", "file_write", "publish", "deploy", "send_email",
];

/// Default set of allowed skills (read-only / analysis tier).
const DEFAULT_ALLOWED_SKILLS: &[&str] = &[
    "code_review", "analysis", "documentation", "summarize",
    "explain", "read_file", "search",
];

const DEFAULT_CONFIDENCE_THRESHOLD: f64 = 0.85;
const DEFAULT_TTL_SECS: i64 = 120;
const DEFAULT_MAX_CONCURRENT: i64 = 2;

// ─────────────────────────────────────────────────────────────────────────────
// Types

/// User-configurable speculative execution settings.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SpeculativeConfig {
    pub enabled:              bool,
    pub confidence_threshold: f64,
    pub max_concurrent:       i64,
    pub ttl_secs:             i64,
    pub allowed_skills:       Vec<String>,
}

impl Default for SpeculativeConfig {
    fn default() -> Self {
        Self {
            enabled:              true,
            confidence_threshold: DEFAULT_CONFIDENCE_THRESHOLD,
            max_concurrent:       DEFAULT_MAX_CONCURRENT,
            ttl_secs:             DEFAULT_TTL_SECS,
            allowed_skills:       DEFAULT_ALLOWED_SKILLS.iter().map(|s| s.to_string()).collect(),
        }
    }
}

/// A single speculative execution record.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SpeculativeExecution {
    pub id:                  String,
    pub trigger_id:          String,
    pub trigger_type:        String,
    pub context_fingerprint: String,
    pub predicted_action:    String,
    pub skill:               String,
    pub model_id:            String,
    pub confidence:          f64,
    pub status:              String,
    pub result_text:         Option<String>,
    pub started_at:          String,
    pub completed_at:        Option<String>,
    pub hit_at:              Option<String>,
    pub latency_ms:          Option<i64>,
    pub created_at:          String,
}

/// Aggregate stats for the panel header.
#[derive(Debug, Serialize)]
pub struct SpeculativeStats {
    pub total:           i64,
    pub running:         i64,
    pub ready:           i64,
    pub hits:            i64,
    pub misses:          i64,
    pub expired:         i64,
    pub hit_rate_pct:    f64,
    pub avg_latency_ms:  Option<i64>,
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers

fn sha256_hex(text: &str) -> String {
    let mut h = Sha256::new();
    h.update(text.as_bytes());
    hex::encode(h.finalize())
}

fn trigger_hash(trigger_type: &str, context_fingerprint: &str) -> String {
    sha256_hex(&format!("{}:{}", trigger_type, context_fingerprint))
}

/// Load config from app_config table; returns Default if not stored.
async fn load_config(pool: &sqlx::SqlitePool) -> SpeculativeConfig {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT value FROM app_config WHERE key = 'speculative_execution_config'",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    if let Some(r) = row {
        let v: String = r.try_get("value").unwrap_or_default();
        serde_json::from_str(&v).unwrap_or_default()
    } else {
        SpeculativeConfig::default()
    }
}

/// Pick the best model for a given skill from execution_traces (same
/// algorithm as intent_decomposer.rs).
async fn best_model_for_skill(pool: &sqlx::SqlitePool, skill: &str) -> Option<String> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT model_id,
                AVG(output_accepted) * (COUNT(*) + 1) AS score
         FROM execution_traces
         WHERE task_type = ?
         GROUP BY model_id
         HAVING COUNT(*) >= 3
         ORDER BY score DESC
         LIMIT 1",
    )
    .bind(skill)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    row.and_then(|r| r.try_get::<String, _>("model_id").ok())
}

/// Pick any available fast local model from Ollama /api/tags.
async fn pick_fast_ollama_model() -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .ok()?;
    let resp = client
        .get("http://127.0.0.1:11434/api/tags")
        .send()
        .await
        .ok()?;
    let body: serde_json::Value = resp.json().await.ok()?;
    let models = body["models"].as_array()?;

    // Preference order: small fast models first
    let preferred = [
        "gemma3:1b", "qwen2.5:1.5b", "qwen2.5:0.5b",
        "tinyllama", "phi3:mini", "llama3.2:1b",
        "qwen2.5:3b", "phi3.5", "gemma3:4b",
    ];

    let names: Vec<String> = models
        .iter()
        .filter_map(|m| m["name"].as_str().map(|s| s.to_string()))
        .collect();

    for &pref in &preferred {
        if let Some(name) = names.iter().find(|n| n.starts_with(pref)) {
            return Some(name.clone());
        }
    }

    // Fall back to whatever Ollama has loaded
    names.into_iter().next()
}

/// Execute the speculative inference call against Ollama.
/// Returns (result_text, latency_ms) on success.
async fn call_ollama_speculative(
    model_id: &str,
    predicted_action: &str,
    skill: &str,
    context_fingerprint: &str,
) -> Option<(String, i64)> {
    let t0 = std::time::Instant::now();

    let system = "You are a proactive AI assistant. Prepare a concise, \
        actionable preliminary result for the predicted next user action. \
        Be brief and focused — the user will review and can request more detail.";

    let user = format!(
        "Context: {context_fingerprint}\n\
         Predicted next action: {predicted_action}\n\
         Skill: {skill}\n\
         \n\
         Prepare a preliminary result for this action. Be concise (3–8 sentences max)."
    );

    let body = serde_json::json!({
        "model": model_id,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user",   "content": user   },
        ],
        "stream": false,
        "options": { "num_predict": 256, "temperature": 0.3 }
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .ok()?;

    let resp = client
        .post("http://127.0.0.1:11434/api/chat")
        .json(&body)
        .send()
        .await
        .ok()?;

    let parsed: serde_json::Value = resp.json().await.ok()?;
    let text = parsed["message"]["content"].as_str()?.trim().to_string();
    if text.is_empty() {
        return None;
    }

    let latency_ms = t0.elapsed().as_millis() as i64;
    Some((text, latency_ms))
}

/// Lazily expire any 'running' or 'ready' rows that have exceeded TTL.
/// AUDIT-HIGH-004: cancels in-flight Ollama tasks before marking rows expired.
async fn expire_stale(pool: &sqlx::SqlitePool, ttl_secs: i64) {
    let now = chrono::Utc::now().to_rfc3339();

    // Find which IDs are about to be expired so we can cancel their tasks first.
    let expiring_ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM speculative_executions
         WHERE status IN ('running','ready')
           AND CAST(strftime('%s', 'now') AS INTEGER)
               - CAST(strftime('%s', created_at) AS INTEGER) > ?",
    )
    .bind(ttl_secs)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    // Cancel in-flight Ollama requests for these rows.
    cancel_spec_tokens(&expiring_ids).await;

    // Now update their status in the DB.
    let _ = sqlx::query(
        "UPDATE speculative_executions
         SET status = 'expired', completed_at = ?
         WHERE status IN ('running','ready')
           AND CAST(strftime('%s', 'now') AS INTEGER)
               - CAST(strftime('%s', created_at) AS INTEGER) > ?",
    )
    .bind(&now)
    .bind(ttl_secs)
    .execute(pool)
    .await;
}

/// Deserialise a row into SpeculativeExecution.
fn row_to_spec(row: &sqlx::sqlite::SqliteRow) -> SpeculativeExecution {
    use sqlx::Row;
    SpeculativeExecution {
        id:                  row.try_get("id").unwrap_or_default(),
        trigger_id:          row.try_get::<Option<String>, _>("trigger_id").ok().flatten().unwrap_or_default(),
        trigger_type:        row.try_get::<Option<String>, _>("trigger_type").ok().flatten().unwrap_or_default(),
        context_fingerprint: row.try_get::<Option<String>, _>("context_fingerprint").ok().flatten().unwrap_or_default(),
        predicted_action:    row.try_get("predicted_action").unwrap_or_default(),
        skill:               row.try_get::<Option<String>, _>("skill").ok().flatten().unwrap_or_default(),
        model_id:            row.try_get::<Option<String>, _>("model_id").ok().flatten().unwrap_or_default(),
        confidence:          row.try_get("confidence").unwrap_or(0.0),
        status:              row.try_get("status").unwrap_or_default(),
        result_text:         row.try_get("result_text").ok().flatten(),
        started_at:          row.try_get("started_at").unwrap_or_default(),
        completed_at:        row.try_get("completed_at").ok().flatten(),
        hit_at:              row.try_get("hit_at").ok().flatten(),
        latency_ms:          row.try_get("latency_ms").ok().flatten(),
        created_at:          row.try_get("created_at").unwrap_or_default(),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Get the current speculative execution configuration.
/// Returns defaults if no config has been saved.
#[tauri::command]
pub async fn get_speculative_config(
    state: State<'_, AppState>,
) -> Result<SpeculativeConfig, String> {
    Ok(load_config(&*state.pool).await)
}

/// Persist the speculative execution configuration.
#[tauri::command]
pub async fn set_speculative_config(
    config: SpeculativeConfig,
    state:  State<'_, AppState>,
) -> Result<(), String> {
    let json = serde_json::to_string(&config).map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO app_config (key, value) VALUES ('speculative_execution_config', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(&json)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Check DNA predictions and, if a high-confidence safe action is found,
/// start a background Ollama call to pre-compute the result.
///
/// Returns the SpeculativeExecution record that was started, or None if:
///   - Speculative execution is disabled in config
///   - No prediction exceeds the confidence threshold
///   - The predicted skill is blocked
///   - Max concurrent speculative executions already running
#[tauri::command]
pub async fn trigger_speculative_execution(
    trigger_type:        String,
    context_fingerprint: String,
    _session_id:         Option<String>,
    state:               State<'_, AppState>,
) -> Result<Option<SpeculativeExecution>, String> {
    let pool   = &*state.pool;
    let config = load_config(pool).await;

    if !config.enabled {
        return Ok(None);
    }

    // Expire any stale rows first
    expire_stale(pool, config.ttl_secs).await;

    // Concurrency limit check — retained for early bail-out (non-atomic read is OK here;
    // the authoritative atomic gate is the INSERT...SELECT below).
    use sqlx::Row;
    let running_count: i64 = sqlx::query(
        "SELECT COUNT(*) AS cnt FROM speculative_executions WHERE status IN ('running','ready')",
    )
    .fetch_one(pool)
    .await
    .map(|r| r.try_get("cnt").unwrap_or(0))
    .unwrap_or(0);

    if running_count >= config.max_concurrent {
        return Ok(None);
    }

    // Query DNA predictions for this trigger
    let hash = trigger_hash(&trigger_type, &context_fingerprint);

    let rows = sqlx::query(
        "SELECT predicted_next, confidence, outcome
         FROM dna_sequences
         WHERE trigger_hash = ?
           AND outcome != 'rejected'
           AND recorded_at > datetime('now', '-90 days')
         ORDER BY recorded_at DESC
         LIMIT 100",
    )
    .bind(&hash)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    if rows.is_empty() {
        return Ok(None);
    }

    // Aggregate action scores (same algorithm as predict_next_action in execution_dna.rs)
    use std::collections::HashMap;
    let mut action_scores: HashMap<String, (f64, i64)> = HashMap::new();

    for row in &rows {
        let predicted_json: String = row.try_get("predicted_next").unwrap_or_default();
        let confidence:     f64    = row.try_get("confidence").unwrap_or(0.5);
        let outcome:        String = row.try_get("outcome").unwrap_or_default();
        let outcome_boost = if outcome == "accepted" { 1.0_f64 } else { 0.6_f64 };
        let weight = confidence * outcome_boost;

        if let Ok(actions) = serde_json::from_str::<Vec<String>>(&predicted_json) {
            for action in actions {
                let slot = action_scores.entry(action).or_insert((0.0, 0));
                slot.0 += weight;
                slot.1 += 1;
            }
        }
    }

    // Find the top prediction
    let top = action_scores
        .iter()
        .max_by(|a, b| a.1.0.partial_cmp(&b.1.0).unwrap_or(std::cmp::Ordering::Equal));

    let (predicted_action, (score, _hit_count)) = match top {
        Some(t) => (t.0.clone(), *t.1),
        None => return Ok(None),
    };

    // Normalise score to a rough 0–1 confidence (capped at sequence count)
    let sample_count = rows.len() as f64;
    let normalised_confidence = (score / sample_count).min(1.0);

    if normalised_confidence < config.confidence_threshold {
        return Ok(None);
    }

    // Determine skill from predicted action string (action often contains skill hint)
    // Simple heuristic: use the first word of the action, check against allowed list.
    let skill = {
        let first_word = predicted_action
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_lowercase();

        if config.allowed_skills.contains(&first_word) {
            first_word
        } else if config.allowed_skills.contains(&predicted_action.to_lowercase()) {
            predicted_action.to_lowercase()
        } else {
            // Default to 'analysis' if the action name doesn't directly match a skill
            "analysis".to_string()
        }
    };

    // Safety gate: block destructive skills
    if BLOCKED_SKILLS_SPECULATIVE.contains(&skill.as_str()) {
        return Ok(None);
    }

    // Check the skill is in the allowed list
    if !config.allowed_skills.contains(&skill) && skill != "analysis" {
        return Ok(None);
    }

    // Pick the model
    let model_id = best_model_for_skill(pool, &skill)
        .await
        .or_else(|| {
            // Sync-in-async workaround: return None and let background task pick
            None
        });

    let now         = chrono::Utc::now().to_rfc3339();
    let spec_id     = Uuid::new_v4().to_string();
    let prompt      = format!(
        "Context: {context_fingerprint}\nPredicted action: {predicted_action}\nSkill: {skill}"
    );

    // AUDIT-CRIT-015 fix: Atomic INSERT...SELECT with embedded count guard.
    // Two concurrent callers both passing the early bail-out above cannot both
    // insert: the WHERE clause re-checks the count inside the same SQLite write
    // transaction, which SQLite serializes. If rows_affected == 0, another caller
    // already filled the slot — bail out without spawning.
    let inserted = sqlx::query(
        "INSERT INTO speculative_executions
             (id, trigger_id, trigger_type, context_fingerprint, predicted_action,
              skill, prompt, model_id, confidence, status, started_at, created_at)
         SELECT ?, '', ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?
         WHERE (SELECT COUNT(*) FROM speculative_executions
                WHERE status IN ('running','ready')) < ?",
    )
    .bind(&spec_id)
    .bind(&trigger_type)
    .bind(&context_fingerprint)
    .bind(&predicted_action)
    .bind(&skill)
    .bind(&prompt)
    .bind(model_id.as_deref().unwrap_or(""))
    .bind(normalised_confidence)
    .bind(&now)
    .bind(&now)
    .bind(config.max_concurrent)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    if inserted.rows_affected() == 0 {
        // Concurrent caller already filled the slot — abort silently
        return Ok(None);
    }

    // AUDIT-HIGH-004: Create a per-execution cancellation token and register it.
    // The token is cancelled if the row is expired (TTL) or marked as a miss
    // (user acted before result was ready) or the app shuts down.
    let cancel_token = CancellationToken::new();
    let cancel_for_task = cancel_token.clone();
    spec_cancel_registry().lock().await.insert(spec_id.clone(), cancel_token);

    // Spawn the background inference
    let pool_bg      = (*pool).clone();
    let spec_id_bg   = spec_id.clone();
    let action_bg    = predicted_action.clone();
    let skill_bg     = skill.clone();
    let fp_bg        = context_fingerprint.clone();
    let model_bg     = model_id.unwrap_or_default();

    tauri::async_runtime::spawn(async move {
        // Helper: remove this execution's token from registry on any exit path.
        // Called in every return branch to ensure the map stays bounded.
        let cleanup = || async {
            spec_cancel_registry().lock().await.remove(&spec_id_bg);
        };

        // Pick a model if we didn't have one from DNA
        let model = if model_bg.is_empty() {
            pick_fast_ollama_model().await.unwrap_or_default()
        } else {
            model_bg.clone()
        };

        if model.is_empty() {
            // No Ollama model available — mark expired so it doesn't hang as 'running'
            let now2 = chrono::Utc::now().to_rfc3339();
            let _ = sqlx::query(
                "UPDATE speculative_executions SET status = 'expired', completed_at = ? WHERE id = ?",
            )
            .bind(&now2)
            .bind(&spec_id_bg)
            .execute(&pool_bg)
            .await;
            cleanup().await;
            return;
        }

        // Update model_id if we resolved it dynamically
        if model_bg.is_empty() {
            let _ = sqlx::query(
                "UPDATE speculative_executions SET model_id = ? WHERE id = ?",
            )
            .bind(&model)
            .bind(&spec_id_bg)
            .execute(&pool_bg)
            .await;
        }

        // AUDIT-HIGH-004: wrap the Ollama HTTP call in select! — if the token is
        // cancelled (TTL expired, user acted before ready, or app shutdown), return
        // None and let the None branch mark the row as expired below.
        let result = tokio::select! {
            _ = cancel_for_task.cancelled() => None,
            r = call_ollama_speculative(&model, &action_bg, &skill_bg, &fp_bg) => r,
        };
        let now3 = chrono::Utc::now().to_rfc3339();

        match result {
            Some((text, latency_ms)) => {
                let _ = sqlx::query(
                    "UPDATE speculative_executions
                     SET status = 'ready', result_text = ?, completed_at = ?,
                         latency_ms = ?, model_id = ?
                     WHERE id = ? AND status = 'running'",
                )
                .bind(&text)
                .bind(&now3)
                .bind(latency_ms)
                .bind(&model)
                .bind(&spec_id_bg)
                .execute(&pool_bg)
                .await;
            }
            None => {
                // Inference failed or was cancelled — expire the row if still 'running'.
                // If it was already marked 'expired' or 'miss' by the cancellation path,
                // this WHERE clause will no-op safely.
                let _ = sqlx::query(
                    "UPDATE speculative_executions
                     SET status = 'expired', completed_at = ?
                     WHERE id = ? AND status = 'running'",
                )
                .bind(&now3)
                .bind(&spec_id_bg)
                .execute(&pool_bg)
                .await;
            }
        }

        cleanup().await;
    });

    // Return the record as it stands now (status='running')
    let row = sqlx::query(
        "SELECT id, trigger_id, trigger_type, context_fingerprint, predicted_action,
                skill, model_id, confidence, status, result_text,
                started_at, completed_at, hit_at, latency_ms, created_at
         FROM speculative_executions WHERE id = ?",
    )
    .bind(&spec_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(Some(row_to_spec(&row)))
}

/// Called when the user actually takes the predicted action.
/// If a 'ready' speculative result exists for this (predicted_action,
/// context_fingerprint) pair and it has not expired, return it (hit).
/// Otherwise return None — the caller proceeds with normal execution.
#[tauri::command]
pub async fn claim_speculative_result(
    predicted_action:    String,
    context_fingerprint: String,
    state:               State<'_, AppState>,
) -> Result<Option<SpeculativeExecution>, String> {
    let pool   = &*state.pool;
    let config = load_config(pool).await;

    // Expire stale rows lazily
    expire_stale(pool, config.ttl_secs).await;

    use sqlx::Row;

    // Find the best ready result for this (action, fingerprint) — most recent first
    let row = sqlx::query(
        "SELECT id, trigger_id, trigger_type, context_fingerprint, predicted_action,
                skill, model_id, confidence, status, result_text,
                started_at, completed_at, hit_at, latency_ms, created_at
         FROM speculative_executions
         WHERE predicted_action = ?
           AND context_fingerprint = ?
           AND status = 'ready'
         ORDER BY created_at DESC
         LIMIT 1",
    )
    .bind(&predicted_action)
    .bind(&context_fingerprint)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        let spec_id = r.try_get::<String, _>("id").unwrap_or_default();
        let now     = chrono::Utc::now().to_rfc3339();

        // Mark as hit
        sqlx::query(
            "UPDATE speculative_executions SET status = 'hit', hit_at = ? WHERE id = ?",
        )
        .bind(&now)
        .bind(&spec_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

        // Re-fetch the updated row
        let updated = sqlx::query(
            "SELECT id, trigger_id, trigger_type, context_fingerprint, predicted_action,
                    skill, model_id, confidence, status, result_text,
                    started_at, completed_at, hit_at, latency_ms, created_at
             FROM speculative_executions WHERE id = ?",
        )
        .bind(&spec_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

        Ok(Some(row_to_spec(&updated)))
    } else {
        // Mark any 'running' rows for this action as miss (user acted before result ready).
        // AUDIT-HIGH-004: cancel in-flight Ollama requests before marking as miss.
        let now = chrono::Utc::now().to_rfc3339();
        let miss_ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM speculative_executions
             WHERE predicted_action = ?
               AND context_fingerprint = ?
               AND status = 'running'",
        )
        .bind(&predicted_action)
        .bind(&context_fingerprint)
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        cancel_spec_tokens(&miss_ids).await;

        let _ = sqlx::query(
            "UPDATE speculative_executions
             SET status = 'miss', completed_at = ?
             WHERE predicted_action = ?
               AND context_fingerprint = ?
               AND status = 'running'",
        )
        .bind(&now)
        .bind(&predicted_action)
        .bind(&context_fingerprint)
        .execute(pool)
        .await;

        Ok(None)
    }
}

/// Aggregate statistics for the panel header.
#[tauri::command]
pub async fn get_speculative_stats(
    state: State<'_, AppState>,
) -> Result<SpeculativeStats, String> {
    let pool   = &*state.pool;
    let config = load_config(pool).await;
    expire_stale(pool, config.ttl_secs).await;

    use sqlx::Row;

    let row = sqlx::query(
        "SELECT
            COUNT(*)                                                AS total,
            SUM(CASE WHEN status = 'running'  THEN 1 ELSE 0 END)  AS running,
            SUM(CASE WHEN status = 'ready'    THEN 1 ELSE 0 END)  AS ready,
            SUM(CASE WHEN status = 'hit'      THEN 1 ELSE 0 END)  AS hits,
            SUM(CASE WHEN status = 'miss'     THEN 1 ELSE 0 END)  AS misses,
            SUM(CASE WHEN status = 'expired'  THEN 1 ELSE 0 END)  AS expired,
            AVG(CASE WHEN status = 'hit' THEN latency_ms END)      AS avg_latency
         FROM speculative_executions",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let total:   i64 = row.try_get("total").unwrap_or(0);
    let hits:    i64 = row.try_get("hits").unwrap_or(0);
    let misses:  i64 = row.try_get("misses").unwrap_or(0);
    let settled  = hits + misses;
    let hit_rate = if settled > 0 { hits as f64 / settled as f64 * 100.0 } else { 0.0 };

    Ok(SpeculativeStats {
        total,
        running:        row.try_get("running").unwrap_or(0),
        ready:          row.try_get("ready").unwrap_or(0),
        hits,
        misses,
        expired:        row.try_get("expired").unwrap_or(0),
        hit_rate_pct:   hit_rate,
        avg_latency_ms: row.try_get::<Option<f64>, _>("avg_latency")
                            .ok()
                            .flatten()
                            .map(|v| v as i64),
    })
}

/// List speculative executions, optionally filtered by status.
#[tauri::command]
pub async fn list_speculative_executions(
    limit:  Option<i64>,
    status: Option<String>,
    state:  State<'_, AppState>,
) -> Result<Vec<SpeculativeExecution>, String> {
    let pool  = &*state.pool;
    let limit = limit.unwrap_or(50).max(1).min(200);

    let rows = if let Some(ref s) = status {
        sqlx::query(
            "SELECT id, trigger_id, trigger_type, context_fingerprint, predicted_action,
                    skill, model_id, confidence, status, result_text,
                    started_at, completed_at, hit_at, latency_ms, created_at
             FROM speculative_executions
             WHERE status = ?
             ORDER BY created_at DESC LIMIT ?",
        )
        .bind(s)
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    } else {
        sqlx::query(
            "SELECT id, trigger_id, trigger_type, context_fingerprint, predicted_action,
                    skill, model_id, confidence, status, result_text,
                    started_at, completed_at, hit_at, latency_ms, created_at
             FROM speculative_executions
             ORDER BY created_at DESC LIMIT ?",
        )
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    Ok(rows.iter().map(row_to_spec).collect())
}
