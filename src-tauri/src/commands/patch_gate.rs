// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone)]
pub struct SprintPlan {
    pub goal: String,
    pub files_to_read: Vec<String>,
    pub files_to_change: Vec<String>,
    pub invariants_affected: Vec<String>,
    pub risk_level: String,
    pub rollback_instructions: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PlanValidation {
    pub valid: bool,
    pub missing_fields: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct DiffValidation {
    pub valid: bool,
    pub is_unified_diff: bool,
    pub hunks_found: usize,
    pub full_file_rewrite_detected: bool,
    pub rejection_reason: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PatchAttemptRecord {
    pub id: i64,
    pub session_id: String,
    pub plan_valid: bool,
    pub diff_valid: bool,
    pub rejection_reason: Option<String>,
    pub attempted_at: String,
}

#[tauri::command]
pub async fn validate_sprint_plan(plan_json: String) -> Result<PlanValidation, String> {
    let plan: serde_json::Value =
        serde_json::from_str(&plan_json).map_err(|e| format!("Invalid JSON: {}", e))?;

    let mut missing = Vec::new();
    let mut warnings = Vec::new();

    let required = [
        "goal",
        "files_to_read",
        "files_to_change",
        "invariants_affected",
        "risk_level",
        "rollback_instructions",
    ];
    for field in &required {
        if plan.get(field).is_none() {
            missing.push(field.to_string());
        }
    }

    if let Some(risk) = plan.get("risk_level").and_then(|v| v.as_str()) {
        if !["low", "medium", "high", "critical"].contains(&risk) {
            warnings.push(format!(
                "risk_level '{}' is not one of: low, medium, high, critical",
                risk
            ));
        }
    }

    if let Some(files) = plan.get("files_to_change").and_then(|v| v.as_array()) {
        if files.is_empty() {
            warnings.push(
                "files_to_change is empty — did you forget to list what will be modified?"
                    .to_string(),
            );
        }
    }

    Ok(PlanValidation {
        valid: missing.is_empty(),
        missing_fields: missing,
        warnings,
    })
}

#[tauri::command]
pub async fn validate_patch_diff(diff_text: String) -> Result<DiffValidation, String> {
    let lines: Vec<&str> = diff_text.lines().collect();

    // Detect unified diff markers
    let has_diff_header = lines
        .iter()
        .any(|l| l.starts_with("--- ") || l.starts_with("+++ "));
    let has_hunk_header = lines.iter().any(|l| l.starts_with("@@"));
    let hunk_count = lines.iter().filter(|l| l.starts_with("@@")).count();

    // Full-file rewrite: if >80% of lines are additions with no removals and >50 lines
    let plus_lines = lines
        .iter()
        .filter(|l| l.starts_with('+') && !l.starts_with("+++"))
        .count();
    let minus_lines = lines
        .iter()
        .filter(|l| l.starts_with('-') && !l.starts_with("---"))
        .count();
    let total_changed = plus_lines + minus_lines;
    let full_rewrite = total_changed > 50 && minus_lines == 0 && plus_lines > 50;

    let is_unified = has_diff_header && has_hunk_header;

    let rejection = if !is_unified {
        Some("Diff must be in unified diff format (--- / +++ / @@ headers required).".to_string())
    } else if full_rewrite {
        Some("Full-file rewrite detected (50+ additions, no removals). Patch-only mode requires targeted diffs.".to_string())
    } else {
        None
    };

    Ok(DiffValidation {
        valid: rejection.is_none(),
        is_unified_diff: is_unified,
        hunks_found: hunk_count,
        full_file_rewrite_detected: full_rewrite,
        rejection_reason: rejection,
    })
}

#[tauri::command]
pub async fn record_patch_attempt(
    state: State<'_, AppState>,
    session_id: String,
    plan_json: String,
    diff_text: String,
) -> Result<PatchAttemptRecord, String> {
    let plan_result = validate_sprint_plan(plan_json.clone()).await?;
    let diff_result = validate_patch_diff(diff_text.clone()).await?;

    let rejection = diff_result.rejection_reason.clone().or_else(|| {
        if !plan_result.valid {
            Some(format!(
                "Plan missing fields: {}",
                plan_result.missing_fields.join(", ")
            ))
        } else {
            None
        }
    });

    let plan_valid = plan_result.valid as i64;
    let diff_valid = diff_result.valid as i64;
    let row = sqlx::query!(
        "INSERT INTO patch_attempts (session_id, plan_json, diff_text, plan_valid, diff_valid, rejection_reason)
         VALUES (?, ?, ?, ?, ?, ?)
         RETURNING id, session_id, plan_valid, diff_valid, rejection_reason, attempted_at",
        session_id,
        plan_json,
        diff_text,
        plan_valid,
        diff_valid,
        rejection
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(PatchAttemptRecord {
        id: row.id,
        session_id: row.session_id,
        plan_valid: row.plan_valid != 0,
        diff_valid: row.diff_valid != 0,
        rejection_reason: row.rejection_reason,
        attempted_at: row.attempted_at,
    })
}

#[tauri::command]
pub async fn get_patch_history(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<i64>,
) -> Result<Vec<PatchAttemptRecord>, String> {
    let lim = limit.unwrap_or(20);
    let rows = sqlx::query!(
        "SELECT id, session_id, plan_valid, diff_valid, rejection_reason, attempted_at
         FROM patch_attempts WHERE session_id = ?
         ORDER BY attempted_at DESC LIMIT ?",
        session_id,
        lim
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| PatchAttemptRecord {
            id: r.id.unwrap_or(0),
            session_id: r.session_id,
            plan_valid: r.plan_valid != 0,
            diff_valid: r.diff_valid != 0,
            rejection_reason: r.rejection_reason,
            attempted_at: r.attempted_at,
        })
        .collect())
}
