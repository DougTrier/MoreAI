use crate::AppState;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, Emitter, State};
// Use tokio::process::Command so compile checks don't block the async executor.
use tokio::process::Command;

const DEFAULT_MAX_RETRIES: usize = 3;

#[derive(Serialize, Deserialize, Clone)]
pub struct CompileResult {
    pub passed: bool,
    pub rounds: usize,
    pub max_rounds: usize,
    pub errors: Vec<String>,
    pub final_diff: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CompileLoopStatus {
    pub session_id: String,
    pub is_running: bool,
    pub current_round: usize,
    pub max_rounds: usize,
}

#[tauri::command]
pub async fn run_compile_loop(
    changed_files: Vec<String>,
    _agent_session_id: String,
    max_retries: Option<usize>,
    app: AppHandle,
    _state: State<'_, AppState>,
) -> Result<CompileResult, String> {
    let max_rounds = max_retries.unwrap_or(DEFAULT_MAX_RETRIES).max(1);

    // Determine which checks to run
    let mut run_tsc = false;
    let mut run_cargo = false;
    let mut run_sqlx = false;
    let mut run_playwright = false;

    for f in &changed_files {
        let p = Path::new(f);
        let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");

        if ext == "ts" || ext == "tsx" {
            run_tsc = true;
        } else if ext == "rs" {
            run_cargo = true;
        } else if ext == "sql" && f.contains("migrations") {
            run_sqlx = true;
        } else if f.contains("e2e") {
            run_playwright = true;
        }
    }

    let mut all_passed = true;
    let mut errors = Vec::new();

    // 1. Run tsc
    if run_tsc {
        let mut npx_cmd = Command::new("npx");
        crate::commands::process_utils::hide_window_tokio(&mut npx_cmd);
        let output = npx_cmd
            .arg("tsc")
            .arg("--noEmit")
            .output()
            .await
            .map_err(|e| e.to_string())?;

        if !output.status.success() {
            all_passed = false;
            errors.push(String::from_utf8_lossy(&output.stdout).into_owned());
            errors.push(String::from_utf8_lossy(&output.stderr).into_owned());
        }
    }

    // 2. Run cargo check
    if run_cargo {
        let mut cargo_cmd = Command::new("cargo");
        crate::commands::process_utils::hide_window_tokio(&mut cargo_cmd);
        let output = cargo_cmd
            .arg("check")
            .current_dir("src-tauri") // run in tauri dir
            .output()
            .await
            .map_err(|e| e.to_string())?;

        if !output.status.success() {
            all_passed = false;
            errors.push(String::from_utf8_lossy(&output.stderr).into_owned());
        }
    }

    // 3. Run sqlx prepare check
    if run_sqlx {
        let mut sqlx_cmd = Command::new("cargo");
        crate::commands::process_utils::hide_window_tokio(&mut sqlx_cmd);
        let output = sqlx_cmd
            .arg("sqlx")
            .arg("prepare")
            .arg("--check")
            .current_dir("src-tauri")
            .output()
            .await
            .map_err(|e| e.to_string())?;

        if !output.status.success() {
            all_passed = false;
            errors.push(String::from_utf8_lossy(&output.stderr).into_owned());
        }
    }

    // 4. Run playwright
    if run_playwright {
        let mut playwright_cmd = Command::new("npx");
        crate::commands::process_utils::hide_window_tokio(&mut playwright_cmd);
        let output = playwright_cmd
            .arg("playwright")
            .arg("test")
            .arg("--project=chromium")
            .output()
            .await
            .map_err(|e| e.to_string())?;

        if !output.status.success() {
            all_passed = false;
            errors.push(String::from_utf8_lossy(&output.stdout).into_owned());
            errors.push(String::from_utf8_lossy(&output.stderr).into_owned());
        }
    }

    let mut final_diff = String::new();
    if !all_passed {
        // Get diff for changed files
        for f in &changed_files {
            let mut git_diff = Command::new("git");
            crate::commands::process_utils::hide_window_tokio(&mut git_diff);
            let diff_out = git_diff
                .arg("diff")
                .arg("--")
                .arg(f)
                .output()
                .await
                .ok();

            if let Some(out) = diff_out {
                final_diff.push_str(&String::from_utf8_lossy(&out.stdout));
                final_diff.push_str("\n");
            }
        }
    }

    let result = CompileResult {
        passed: all_passed,
        rounds: 1, // single check pass; agent calls again if repairs needed (max_rounds enforced by caller)
        max_rounds,
        errors: errors
            .into_iter()
            .filter(|e| !e.trim().is_empty())
            .collect(),
        final_diff,
    };

    // Emit Tauri event
    let _ = app.emit("compile_loop:result", result.clone());

    Ok(result)
}

#[tauri::command]
pub async fn get_compile_loop_status(session_id: String) -> Result<CompileLoopStatus, String> {
    Ok(CompileLoopStatus {
        session_id,
        is_running: false,
        current_round: 1,
        max_rounds: DEFAULT_MAX_RETRIES,
    })
}
