// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::commands::invariant_scanner::scan_file_invariants;
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::process::Command;
use tauri::{Emitter, State};

#[derive(Serialize, Deserialize, Clone)]
pub struct SprintRequest {
    pub goal: String,
    pub files_to_read: Vec<String>,
    pub files_to_change: Vec<String>,
    pub patch_diff: String,
    pub invariants_affected: Vec<String>,
    pub risk_level: String,
    pub rollback_instructions: String,
    pub session_id: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct InvariantSummary {
    pub file_path: String,
    pub error_count: usize,
    pub warning_count: usize,
    pub passed: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ProofReport {
    pub session_id: String,
    pub goal: String,
    pub files_changed: Vec<String>,
    pub compile_passed: bool,
    pub compile_errors: Vec<String>,
    pub invariant_passed: bool,
    pub invariant_summaries: Vec<InvariantSummary>,
    pub risk_level: String,
    pub rollback_instructions: String,
    pub overall_passed: bool,
}

#[tauri::command]
pub async fn run_code_sprint(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    request: SprintRequest,
) -> Result<ProofReport, String> {
    let pool = &*state.pool;
    let session_id = &request.session_id;

    // Step 1 — Reserve all files (exclusive_write)
    for file_path in &request.files_to_change {
        let conflict = sqlx::query!(
            "SELECT session_id, reservation_type FROM file_reservations
             WHERE file_path = ? AND released_at IS NULL AND session_id != ?",
            file_path,
            session_id
        )
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

        if let Some(existing) = conflict {
            if existing.reservation_type == "exclusive_write" {
                return Err(format!(
                    "File '{}' is locked by another session. Sprint aborted.",
                    file_path
                ));
            }
        }

        sqlx::query!(
            "INSERT INTO file_reservations (session_id, file_path, reservation_type)
             VALUES (?, ?, 'exclusive_write')
             ON CONFLICT(file_path, session_id) DO UPDATE SET
               reservation_type = 'exclusive_write',
               claimed_at = datetime('now'),
               released_at = NULL",
            session_id,
            file_path
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    // Step 2 — Validate the patch diff (non-blocking warning if soft-fail)
    let diff_lines: Vec<&str> = request.patch_diff.lines().collect();
    let has_unified_diff = diff_lines.iter().any(|l| l.starts_with("--- "))
        && diff_lines.iter().any(|l| l.starts_with("@@"));
    let plus_lines = diff_lines
        .iter()
        .filter(|l| l.starts_with('+') && !l.starts_with("+++"))
        .count();
    let minus_lines = diff_lines
        .iter()
        .filter(|l| l.starts_with('-') && !l.starts_with("---"))
        .count();
    let full_rewrite = plus_lines > 50 && minus_lines == 0;

    if !has_unified_diff {
        release_reservations(pool, session_id).await;
        return Err("Patch-only gate: diff must be in unified diff format (--- / +++ / @@ headers required).".to_string());
    }
    if full_rewrite {
        release_reservations(pool, session_id).await;
        return Err(
            "Patch-only gate: full-file rewrite detected. Submit a targeted diff instead."
                .to_string(),
        );
    }

    // Step 3 — Compile check (detect changed file types)
    let mut run_tsc = false;
    let mut run_cargo = false;
    for f in &request.files_to_change {
        if f.ends_with(".ts") || f.ends_with(".tsx") {
            run_tsc = true;
        }
        if f.ends_with(".rs") {
            run_cargo = true;
        }
    }

    let mut compile_errors: Vec<String> = Vec::new();

    if run_cargo {
        let mut cargo_cmd = Command::new("cargo");
        crate::commands::process_utils::hide_window(&mut cargo_cmd);
        let out = cargo_cmd
            .arg("check")
            .current_dir("src-tauri")
            .output()
            .ok();
        if let Some(o) = out {
            if !o.status.success() {
                compile_errors.push(String::from_utf8_lossy(&o.stderr).into_owned());
            }
        }
    }
    if run_tsc {
        let mut npx_cmd = Command::new("npx");
        crate::commands::process_utils::hide_window(&mut npx_cmd);
        let out = npx_cmd.args(["tsc", "--noEmit"]).output().ok();
        if let Some(o) = out {
            if !o.status.success() {
                compile_errors.push(String::from_utf8_lossy(&o.stdout).into_owned());
                compile_errors.push(String::from_utf8_lossy(&o.stderr).into_owned());
            }
        }
    }
    let compile_passed = compile_errors.is_empty();

    // Step 4 — Invariant scanner
    let mut invariant_summaries: Vec<InvariantSummary> = Vec::new();
    let mut invariant_passed = true;
    for file_path in &request.files_to_change {
        if let Ok(canonical) = std::fs::canonicalize(file_path) {
            if let Ok(content) = std::fs::read_to_string(&canonical) {
                if let Ok(report) =
                    scan_file_invariants(canonical.to_string_lossy().into_owned(), content).await
                {
                    if !report.passed {
                        invariant_passed = false;
                    }
                    invariant_summaries.push(InvariantSummary {
                        file_path: report.file_path,
                        error_count: report.error_count,
                        warning_count: report.warning_count,
                        passed: report.passed,
                    });
                }
            }
        }
    }

    // Step 5 — Release all reservations
    release_reservations(pool, session_id).await;

    let overall_passed = compile_passed && invariant_passed;

    let proof = ProofReport {
        session_id: session_id.clone(),
        goal: request.goal.clone(),
        files_changed: request.files_to_change.clone(),
        compile_passed,
        compile_errors: compile_errors
            .into_iter()
            .filter(|e| !e.trim().is_empty())
            .collect(),
        invariant_passed,
        invariant_summaries,
        risk_level: request.risk_level.clone(),
        rollback_instructions: request.rollback_instructions.clone(),
        overall_passed,
    };

    let _ = app.emit("code_sprint:complete", proof.clone());
    Ok(proof)
}

async fn release_reservations(pool: &sqlx::SqlitePool, session_id: &str) {
    let _ = sqlx::query!(
        "UPDATE file_reservations SET released_at = datetime('now')
         WHERE session_id = ? AND released_at IS NULL",
        session_id
    )
    .execute(pool)
    .await;
}

#[tauri::command]
pub async fn get_sprint_history(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<i64>,
) -> Result<Vec<serde_json::Value>, String> {
    let lim = limit.unwrap_or(10);
    let rows = sqlx::query!(
        "SELECT session_id, plan_json, diff_text, plan_valid, diff_valid, rejection_reason, attempted_at
         FROM patch_attempts WHERE session_id = ?
         ORDER BY attempted_at DESC LIMIT ?",
        session_id, lim
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "session_id": r.session_id,
                "plan_valid": r.plan_valid != 0,
                "diff_valid": r.diff_valid != 0,
                "rejection_reason": r.rejection_reason,
                "attempted_at": r.attempted_at,
            })
        })
        .collect())
}
