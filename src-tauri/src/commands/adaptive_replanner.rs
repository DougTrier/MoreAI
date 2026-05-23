// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O5 — Adaptive Replanning
// =========================
// When a step in a multi-step task fails, the Adaptive Planner generates a
// revised plan for the remaining steps.  Completed work is preserved — only the
// path forward changes.
//
// Flow
// -----
//   1. Caller creates a session via `create_replan_session` (status = 'pending').
//   2. Caller calls `generate_replan`, which:
//        a. Tries the fastest available local Ollama model for LLM-based generation.
//        b. Falls back to rule-based synthesis if no model is available.
//        c. Runs a lightweight governance check (expanded permissions?).
//        d. Persists the replanned steps and sets status back to 'pending'
//           (awaiting user decision).
//   3. User approves (`approve_replan`) or rejects (`reject_replan`).
//
// Governance rules
// -----------------
//   - If any new step introduces a `skill` not present in the original plan,
//     governance_check is set to 'expanded_scope' and the session is blocked
//     until the user explicitly approves.
//   - Hardcoded blocked skills (destructive actions) are always 'blocked'.
//
// Migration: 0279_replan_sessions.sql
//
// Tauri commands:
//   create_replan_session(payload)        → ReplanSession
//   generate_replan(session_id)           → ReplanSession
//   approve_replan(session_id)            → ReplanSession
//   reject_replan(session_id)             → ReplanSession
//   list_replan_sessions(limit?, status?) → Vec<ReplanSession>
//   get_replan_session(session_id)        → ReplanSession

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Types

/// A single step in a multi-step execution plan.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PlanStep {
    pub id:         String,
    pub label:      String,
    pub action:     String,
    pub purpose:    String,
    pub skill:      Option<String>,
    /// original | new | replanned | kept
    pub step_type:  String,
    /// pending | running | completed | failed
    pub status:     String,
    pub sort_order: i64,
}

/// Payload sent when creating a new replan session.
#[derive(Debug, Deserialize)]
pub struct CreateReplanPayload {
    pub trace_session_id:     String,
    pub original_steps:       Vec<PlanStep>,
    pub completed_step_count: i64,
    pub failed_step_id:       String,
    pub failed_step_label:    String,
    pub failure_reason:       String,
}

/// A full replan session record returned to the frontend.
#[derive(Debug, Serialize)]
pub struct ReplanSession {
    pub id:                   String,
    pub trace_session_id:     String,
    pub original_steps:       Vec<PlanStep>,
    pub completed_step_count: i64,
    pub failed_step_id:       String,
    pub failed_step_label:    String,
    pub failure_reason:       String,
    pub replanned_steps:      Option<Vec<PlanStep>>,
    pub replan_model:         Option<String>,
    pub status:               String,
    pub governance_check:     String,
    pub approved_at:          Option<String>,
    pub created_at:           String,
    pub updated_at:           String,
}

/// Summary stats for the panel header.
#[derive(Debug, Serialize)]
pub struct ReplanStats {
    pub total_sessions:     i64,
    pub pending_approval:   i64,
    pub approved:           i64,
    pub rejected:           i64,
    pub llm_generated:      i64,
    pub rule_based:         i64,
    pub expanded_scope:     i64,
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers

/// Skills that are unconditionally blocked from replan injection.
const BLOCKED_SKILLS: &[&str] = &[
    "shell_exec", "destructive_write", "git_force_push",
    "drop_database", "delete_all",
];

/// Derive the governance check status for a proposed set of replanned steps
/// given the original step skills.
fn check_governance(original_steps: &[PlanStep], replanned_steps: &[PlanStep]) -> String {
    let original_skills: std::collections::HashSet<&str> = original_steps
        .iter()
        .filter_map(|s| s.skill.as_deref())
        .collect();

    for step in replanned_steps {
        if let Some(skill) = &step.skill {
            if BLOCKED_SKILLS.contains(&skill.as_str()) {
                return "blocked".to_string();
            }
            if !original_skills.contains(skill.as_str()) {
                return "expanded_scope".to_string();
            }
        }
    }
    "pass".to_string()
}

/// Rule-based fallback when no LLM is available.
/// Generates a minimal fix-and-retry plan:
///   • Two new steps: "Diagnose failure" + "Retry with adjusted approach"
///   • Then keeps the remaining original steps (step_type = 'kept')
fn rule_based_replan(
    original_steps: &[PlanStep],
    completed_count: i64,
    failed_step_id: &str,
    failed_step_label: &str,
    failure_reason: &str,
) -> Vec<PlanStep> {
    let mut result: Vec<PlanStep> = Vec::new();

    // Step A: diagnose the failure
    result.push(PlanStep {
        id:         format!("{}_diag", Uuid::new_v4()),
        label:      format!("Diagnose: {failed_step_label}"),
        action:     format!(
            "Investigate why '{failed_step_label}' failed. Error: {failure_reason}"
        ),
        purpose:    "Understand root cause before retrying".to_string(),
        skill:      Some("analysis".to_string()),
        step_type:  "new".to_string(),
        status:     "pending".to_string(),
        sort_order: (completed_count * 10) + 1,
    });

    // Step B: retry with adjusted approach
    result.push(PlanStep {
        id:         format!("{}_retry", Uuid::new_v4()),
        label:      format!("Retry: {failed_step_label} (adjusted)"),
        action:     format!(
            "Retry '{failed_step_label}' using the diagnosis from the previous step."
        ),
        purpose:    "Complete the failed step with corrected approach".to_string(),
        skill:      original_steps
            .iter()
            .find(|s| s.id == failed_step_id)
            .and_then(|s| s.skill.clone()),
        step_type:  "replanned".to_string(),
        status:     "pending".to_string(),
        sort_order: (completed_count * 10) + 2,
    });

    // Keep remaining steps (those after the failed step, not already completed)
    let failed_pos = original_steps
        .iter()
        .position(|s| s.id == failed_step_id)
        .unwrap_or(completed_count as usize);

    for (offset, step) in original_steps
        .iter()
        .skip(failed_pos + 1)
        .enumerate()
    {
        result.push(PlanStep {
            id:         step.id.clone(),
            label:      step.label.clone(),
            action:     step.action.clone(),
            purpose:    step.purpose.clone(),
            skill:      step.skill.clone(),
            step_type:  "kept".to_string(),
            status:     "pending".to_string(),
            sort_order: (completed_count * 10) + 3 + offset as i64,
        });
    }

    result
}

/// Try to call the fastest available Ollama model to generate a replan.
/// Returns (steps, model_name) on success, or None if Ollama is unavailable.
async fn llm_replan(
    original_steps: &[PlanStep],
    completed_count: i64,
    failed_step_label: &str,
    failure_reason: &str,
) -> Option<(Vec<PlanStep>, String)> {
    // Candidate models in preference order (fast reasoning models)
    let candidates = [
        "gemma3:1b", "qwen2.5:1.5b", "qwen2.5:0.5b",
        "tinyllama:latest", "phi3:mini", "llama3.2:1b",
    ];

    // Check which models are available via Ollama /api/tags
    let available_model = {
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
        let names: Vec<String> = models
            .iter()
            .filter_map(|m| m["name"].as_str().map(|s| s.to_string()))
            .collect();

        candidates
            .iter()
            .find(|&&c| names.iter().any(|n| n.starts_with(c)))
            .map(|&s| s.to_string())
    }?;

    // Build the replan prompt
    let remaining_steps: Vec<_> = original_steps
        .iter()
        .skip(completed_count as usize)
        .collect();

    let completed_summary: Vec<String> = original_steps
        .iter()
        .take(completed_count as usize)
        .map(|s| format!("  ✓  {}. {}", s.sort_order, s.label))
        .collect();

    let remaining_summary: Vec<String> = remaining_steps
        .iter()
        .map(|s| format!("  ?  {}. {}", s.sort_order, s.label))
        .collect();

    let system_prompt = "You are a task replanning assistant. \
        Respond with a JSON array of step objects only — no prose, no markdown, no code fences. \
        Each object must have these fields: \
        id (string), label (string), action (string), purpose (string), \
        skill (string or null), step_type ('new'|'replanned'|'kept'), \
        status ('pending'), sort_order (integer).";

    let user_prompt = format!(
        "A multi-step task has partially failed.\n\
         \n\
         Completed steps:\n{}\n\
         \n\
         Failed step: {failed_step_label}\n\
         Failure reason: {failure_reason}\n\
         \n\
         Remaining original steps:\n{}\n\
         \n\
         Generate a revised plan for the remaining steps that recovers from the failure. \
         Add new diagnostic or repair steps as needed. \
         Keep steps that are still valid. \
         Respond with a JSON array only.",
        completed_summary.join("\n"),
        remaining_summary.join("\n"),
    );

    let request_body = serde_json::json!({
        "model": available_model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user",   "content": user_prompt},
        ],
        "stream": false,
        "options": { "num_predict": 512, "temperature": 0.2 }
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .ok()?;

    let resp = client
        .post("http://127.0.0.1:11434/api/chat")
        .json(&request_body)
        .send()
        .await
        .ok()?;

    let body: serde_json::Value = resp.json().await.ok()?;
    let content = body["message"]["content"].as_str()?.trim().to_string();

    // Strip markdown fences if present
    let json_str = content
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();

    let steps: Vec<PlanStep> = serde_json::from_str(json_str).ok()?;
    if steps.is_empty() {
        return None;
    }

    Some((steps, available_model))
}

/// Load a session row from DB and deserialize into ReplanSession.
async fn load_session(pool: &sqlx::SqlitePool, id: &str) -> Result<ReplanSession, String> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT id, trace_session_id, original_steps_json, completed_step_count,
                failed_step_id, failed_step_label, failure_reason,
                replanned_steps_json, replan_model, status, governance_check,
                approved_at, created_at, updated_at
         FROM replan_sessions WHERE id = ?",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("Session not found: {e}"))?;

    let original_steps: Vec<PlanStep> = serde_json::from_str(
        row.get::<Option<&str>, _>("original_steps_json")
            .unwrap_or("[]"),
    )
    .unwrap_or_default();

    let replanned_steps: Option<Vec<PlanStep>> = row
        .get::<Option<&str>, _>("replanned_steps_json")
        .and_then(|s| serde_json::from_str(s).ok());

    Ok(ReplanSession {
        id:                   row.get("id"),
        trace_session_id:     row.get::<Option<String>, _>("trace_session_id")
                                  .unwrap_or_default(),
        original_steps,
        completed_step_count: row.get::<i64, _>("completed_step_count"),
        failed_step_id:       row.get::<Option<String>, _>("failed_step_id")
                                  .unwrap_or_default(),
        failed_step_label:    row.get::<Option<String>, _>("failed_step_label")
                                  .unwrap_or_default(),
        failure_reason:       row.get::<Option<String>, _>("failure_reason")
                                  .unwrap_or_default(),
        replanned_steps,
        replan_model:         row.get("replan_model"),
        status:               row.get("status"),
        governance_check:     row.get("governance_check"),
        approved_at:          row.get("approved_at"),
        created_at:           row.get("created_at"),
        updated_at:           row.get("updated_at"),
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Create a new replan session for a failed multi-step task.
/// Returns status='pending' immediately; call generate_replan next.
#[tauri::command]
pub async fn create_replan_session(
    payload: CreateReplanPayload,
    state: State<'_, AppState>,
) -> Result<ReplanSession, String> {
    let pool = &*state.pool;
    let id   = Uuid::new_v4().to_string();
    let now  = chrono::Utc::now().to_rfc3339();

    let original_json = serde_json::to_string(&payload.original_steps)
        .map_err(|e| e.to_string())?;

    sqlx::query(
        "INSERT INTO replan_sessions
             (id, trace_session_id, original_steps_json, completed_step_count,
              failed_step_id, failed_step_label, failure_reason,
              status, governance_check, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 'pass', ?, ?)",
    )
    .bind(&id)
    .bind(&payload.trace_session_id)
    .bind(&original_json)
    .bind(payload.completed_step_count)
    .bind(&payload.failed_step_id)
    .bind(&payload.failed_step_label)
    .bind(&payload.failure_reason)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    load_session(pool, &id).await
}

/// Generate (or regenerate) the replan for an existing session.
/// Tries a fast Ollama model first; falls back to rule-based synthesis.
/// Updates status to 'pending' (awaiting user approval).
#[tauri::command]
pub async fn generate_replan(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<ReplanSession, String> {
    let pool = &*state.pool;

    // Mark as generating
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE replan_sessions SET status = 'generating', updated_at = ? WHERE id = ?",
    )
    .bind(&now)
    .bind(&session_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Load full session data
    let session = load_session(pool, &session_id).await?;

    // Try LLM, fall back to rule-based
    let (replanned_steps, model_name) = match llm_replan(
        &session.original_steps,
        session.completed_step_count,
        &session.failed_step_label,
        &session.failure_reason,
    )
    .await
    {
        Some((steps, model)) => (steps, model),
        None => {
            let steps = rule_based_replan(
                &session.original_steps,
                session.completed_step_count,
                &session.failed_step_id,
                &session.failed_step_label,
                &session.failure_reason,
            );
            (steps, "rule-based".to_string())
        }
    };

    // Governance check
    let gov_check = check_governance(&session.original_steps, &replanned_steps);

    let replanned_json = serde_json::to_string(&replanned_steps)
        .map_err(|e| e.to_string())?;

    let updated_at = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE replan_sessions
         SET replanned_steps_json = ?,
             replan_model         = ?,
             governance_check     = ?,
             status               = 'pending',
             updated_at           = ?
         WHERE id = ?",
    )
    .bind(&replanned_json)
    .bind(&model_name)
    .bind(&gov_check)
    .bind(&updated_at)
    .bind(&session_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    load_session(pool, &session_id).await
}

/// User approves the generated replan.
/// Only allowed when status = 'pending' and governance_check != 'blocked'.
#[tauri::command]
pub async fn approve_replan(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<ReplanSession, String> {
    let pool = &*state.pool;
    let now  = chrono::Utc::now().to_rfc3339();

    // Verify the session can be approved
    let session = load_session(pool, &session_id).await?;
    if session.governance_check == "blocked" {
        return Err("Cannot approve: replan is blocked due to elevated permission requirements. Review the governance check before proceeding.".to_string());
    }
    if session.status != "pending" {
        return Err(format!(
            "Cannot approve: session status is '{}' (expected 'pending').",
            session.status
        ));
    }

    sqlx::query(
        "UPDATE replan_sessions
         SET status = 'approved', approved_at = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(&now)
    .bind(&now)
    .bind(&session_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    load_session(pool, &session_id).await
}

/// User rejects the generated replan. The original task is aborted.
#[tauri::command]
pub async fn reject_replan(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<ReplanSession, String> {
    let pool = &*state.pool;
    let now  = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE replan_sessions SET status = 'rejected', updated_at = ? WHERE id = ?",
    )
    .bind(&now)
    .bind(&session_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    load_session(pool, &session_id).await
}

/// List replan sessions, optionally filtered by status.
#[tauri::command]
pub async fn list_replan_sessions(
    limit:  Option<i64>,
    status: Option<String>,
    state:  State<'_, AppState>,
) -> Result<Vec<ReplanSession>, String> {
    let pool  = &*state.pool;
    let limit = limit.unwrap_or(50).max(1).min(500);

    use sqlx::Row;

    let rows = if let Some(ref s) = status {
        sqlx::query(
            "SELECT id, trace_session_id, original_steps_json, completed_step_count,
                    failed_step_id, failed_step_label, failure_reason,
                    replanned_steps_json, replan_model, status, governance_check,
                    approved_at, created_at, updated_at
             FROM replan_sessions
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
            "SELECT id, trace_session_id, original_steps_json, completed_step_count,
                    failed_step_id, failed_step_label, failure_reason,
                    replanned_steps_json, replan_model, status, governance_check,
                    approved_at, created_at, updated_at
             FROM replan_sessions
             ORDER BY created_at DESC LIMIT ?",
        )
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    let sessions = rows
        .into_iter()
        .map(|row| {
            let original_steps: Vec<PlanStep> = serde_json::from_str(
                row.get::<Option<&str>, _>("original_steps_json").unwrap_or("[]"),
            )
            .unwrap_or_default();

            let replanned_steps: Option<Vec<PlanStep>> = row
                .get::<Option<&str>, _>("replanned_steps_json")
                .and_then(|s| serde_json::from_str(s).ok());

            ReplanSession {
                id:                   row.get("id"),
                trace_session_id:     row.get::<Option<String>, _>("trace_session_id")
                                          .unwrap_or_default(),
                original_steps,
                completed_step_count: row.get("completed_step_count"),
                failed_step_id:       row.get::<Option<String>, _>("failed_step_id")
                                          .unwrap_or_default(),
                failed_step_label:    row.get::<Option<String>, _>("failed_step_label")
                                          .unwrap_or_default(),
                failure_reason:       row.get::<Option<String>, _>("failure_reason")
                                          .unwrap_or_default(),
                replanned_steps,
                replan_model:         row.get("replan_model"),
                status:               row.get("status"),
                governance_check:     row.get("governance_check"),
                approved_at:          row.get("approved_at"),
                created_at:           row.get("created_at"),
                updated_at:           row.get("updated_at"),
            }
        })
        .collect();

    Ok(sessions)
}

/// Get a single replan session by ID.
#[tauri::command]
pub async fn get_replan_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<ReplanSession, String> {
    let pool = &*state.pool;
    load_session(pool, &session_id).await
}

/// Aggregate stats for the panel header.
#[tauri::command]
pub async fn get_replan_stats(
    state: State<'_, AppState>,
) -> Result<ReplanStats, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let row = sqlx::query(
        "SELECT
            COUNT(*)                                                     AS total,
            SUM(CASE WHEN status = 'pending'   THEN 1 ELSE 0 END)       AS pending,
            SUM(CASE WHEN status = 'approved'  THEN 1 ELSE 0 END)       AS approved,
            SUM(CASE WHEN status = 'rejected'  THEN 1 ELSE 0 END)       AS rejected,
            SUM(CASE WHEN replan_model != 'rule-based'
                          AND replan_model IS NOT NULL
                     THEN 1 ELSE 0 END)                                  AS llm_gen,
            SUM(CASE WHEN replan_model = 'rule-based' THEN 1 ELSE 0 END) AS rule_based,
            SUM(CASE WHEN governance_check = 'expanded_scope'
                          OR governance_check = 'blocked'
                     THEN 1 ELSE 0 END)                                  AS expanded
         FROM replan_sessions",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ReplanStats {
        total_sessions:   row.get::<i64, _>("total"),
        pending_approval: row.get::<i64, _>("pending"),
        approved:         row.get::<i64, _>("approved"),
        rejected:         row.get::<i64, _>("rejected"),
        llm_generated:    row.get::<i64, _>("llm_gen"),
        rule_based:       row.get::<i64, _>("rule_based"),
        expanded_scope:   row.get::<i64, _>("expanded"),
    })
}
