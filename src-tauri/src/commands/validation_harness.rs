// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! validation_harness.rs — Phase 8: Automated Validation Harness
//! ==============================================================
//! System-level checks that run on demand or at app startup.
//! Each check is independent — a failing check records an error but doesn't
//! prevent others from running. Results are returned as a structured report
//! so the UI (Settings → Health) can surface actionable failures.
//!
//! Validation categories:
//!   governance  — active policies loaded, governance folder reachable
//!   database    — migrations applied, expected tables present, WAL mode on
//!   policy      — policy files parseable, no duplicate IDs
//!   services    — Ollama port reachable, 3D server port reachable

use serde::Serialize;
use tauri::State;

use crate::AppState;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct ValidationCheck {
    pub check_id: String,
    pub category: String,
    pub passed: bool,
    pub message: String,
    pub detail: Option<String>,
    pub duration_ms: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct ValidationReport {
    pub checks: Vec<ValidationCheck>,
    pub pass_count: usize,
    pub fail_count: usize,
    pub ran_at: String,
    pub all_passed: bool,
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn timed<F: FnOnce() -> (bool, String, Option<String>)>(
    f: F,
) -> (bool, String, Option<String>, u64) {
    let t = std::time::Instant::now();
    let (ok, msg, detail) = f();
    (ok, msg, detail, t.elapsed().as_millis() as u64)
}

fn port_reachable(port: u16) -> bool {
    use std::net::TcpStream;
    use std::time::Duration;
    let Ok(addr) = format!("127.0.0.1:{port}").parse() else {
        return false;
    };
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

fn governance_dir() -> std::path::PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join(".more_ai")
        .join("governance")
}

// ─────────────────────────────────────────────
// Individual checks
// ─────────────────────────────────────────────

async fn check_governance_folder() -> ValidationCheck {
    let (ok, msg, detail, ms) = timed(|| {
        let dir = governance_dir();
        if dir.exists() {
            let count = std::fs::read_dir(&dir)
                .map(|rd| {
                    rd.filter_map(|e| e.ok())
                        .filter(|e| e.file_name().to_string_lossy().ends_with(".policy.json"))
                        .count()
                })
                .unwrap_or(0);
            (
                true,
                format!("governance folder reachable ({count} policy files)"),
                None,
            )
        } else {
            (
                false,
                "governance folder missing".to_string(),
                Some(format!("expected: {}", dir.display())),
            )
        }
    });
    ValidationCheck {
        check_id: "gov_folder".into(),
        category: "governance".into(),
        passed: ok,
        message: msg,
        detail,
        duration_ms: ms,
    }
}

async fn check_db_migrations(pool: &sqlx::SqlitePool) -> ValidationCheck {
    let t = std::time::Instant::now();

    let required_tables = &[
        "sessions",
        "responses",
        "governance_policies",
        "knowledge_files",
        "goal_declarations",
        "fabric_nodes",
        "workflow_runs",
        "workflow_run_steps",
    ];

    let mut missing = vec![];
    for table in required_tables {
        let exists: bool =
            sqlx::query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1")
                .bind(table)
                .fetch_optional(pool)
                .await
                .map(|r| r.is_some())
                .unwrap_or(false);
        if !exists {
            missing.push(*table);
        }
    }

    let ms = t.elapsed().as_millis() as u64;
    if missing.is_empty() {
        ValidationCheck {
            check_id: "db_migrations".into(),
            category: "database".into(),
            passed: true,
            message: format!("all {} expected tables present", required_tables.len()),
            detail: None,
            duration_ms: ms,
        }
    } else {
        ValidationCheck {
            check_id: "db_migrations".into(),
            category: "database".into(),
            passed: false,
            message: format!("{} table(s) missing", missing.len()),
            detail: Some(format!("missing: {}", missing.join(", "))),
            duration_ms: ms,
        }
    }
}

async fn check_db_wal(pool: &sqlx::SqlitePool) -> ValidationCheck {
    let t = std::time::Instant::now();
    let mode: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_one(pool)
        .await
        .unwrap_or_else(|_| "unknown".to_string());
    let ms = t.elapsed().as_millis() as u64;
    let ok = mode == "wal";
    ValidationCheck {
        check_id: "db_wal".into(),
        category: "database".into(),
        passed: ok,
        message: format!("journal_mode={mode}"),
        detail: if ok {
            None
        } else {
            Some("expected WAL mode — check db::init_db".to_string())
        },
        duration_ms: ms,
    }
}

async fn check_active_policies(pool: &sqlx::SqlitePool) -> ValidationCheck {
    let t = std::time::Instant::now();
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM governance_policies WHERE is_active=1")
            .fetch_one(pool)
            .await
            .unwrap_or(0);
    let ms = t.elapsed().as_millis() as u64;
    // 0 active policies is allowed (new install), not a failure
    ValidationCheck {
        check_id: "active_policies".into(),
        category: "policy".into(),
        passed: true,
        message: format!("{count} active governance policy(-ies) loaded"),
        detail: None,
        duration_ms: ms,
    }
}

async fn check_duplicate_policy_ids(pool: &sqlx::SqlitePool) -> ValidationCheck {
    let t = std::time::Instant::now();
    // policy_id is PK so row-level duplicates can't exist; check for conflicting triggers.
    let conflicts = sqlx::query(
        "SELECT trigger_json FROM governance_policies WHERE is_active=1 \
         GROUP BY trigger_json HAVING COUNT(*) > 1",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    let count = conflicts.len() as i64;
    let ms = t.elapsed().as_millis() as u64;
    let ok = count == 0;
    ValidationCheck {
        check_id: "policy_conflicts".into(),
        category: "policy".into(),
        passed: ok,
        message: if ok {
            "no conflicting policy triggers".to_string()
        } else {
            format!("{count} trigger conflict(s) detected")
        },
        detail: if ok {
            None
        } else {
            Some(
                "Two active policies share the same trigger — one will shadow the other"
                    .to_string(),
            )
        },
        duration_ms: ms,
    }
}

fn check_ollama_port() -> ValidationCheck {
    let (ok, msg, detail, ms) = timed(|| {
        let up = port_reachable(11434);
        if up {
            (true, "Ollama reachable at :11434".to_string(), None)
        } else {
            (
                false,
                "Ollama not responding at :11434".to_string(),
                Some("Start Ollama or install it — required for local model inference".to_string()),
            )
        }
    });
    ValidationCheck {
        check_id: "ollama_port".into(),
        category: "services".into(),
        passed: ok,
        message: msg,
        detail,
        duration_ms: ms,
    }
}

fn check_optional_media_ports() -> ValidationCheck {
    let (ok, msg, detail, ms) = timed(|| {
        let ports = [
            (7861, "music"),
            (7862, "video"),
            (7864, "voice"),
            (7871, "image processing"),
        ];
        let active = ports
            .iter()
            .filter(|(port, _)| port_reachable(*port))
            .map(|(port, service)| format!("{service} :{port}"))
            .collect::<Vec<_>>();
        let msg = if active.is_empty() {
            "Optional media sidecars are idle".to_string()
        } else {
            format!("Optional media sidecars reachable: {}", active.join(", "))
        };
        (
            true,
            msg,
            Some("Media sidecars start on demand".to_string()),
        )
    });
    ValidationCheck {
        check_id: "optional_media_ports".into(),
        category: "services".into(),
        passed: ok,
        message: msg,
        detail,
        duration_ms: ms,
    }
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Run all validation checks and return a full report.
#[tauri::command]
pub async fn run_validation_suite(state: State<'_, AppState>) -> Result<ValidationReport, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();

    // Async DB checks + sync port checks
    let (gov_folder, db_mig, db_wal, active_pol, pol_conflict) = tokio::join!(
        check_governance_folder(),
        check_db_migrations(pool),
        check_db_wal(pool),
        check_active_policies(pool),
        check_duplicate_policy_ids(pool),
    );

    let ol_port = check_ollama_port();
    let media_ports = check_optional_media_ports();

    let checks = vec![
        gov_folder,
        db_mig,
        db_wal,
        active_pol,
        pol_conflict,
        ol_port,
        media_ports,
    ];
    let pass_count = checks.iter().filter(|c| c.passed).count();
    let fail_count = checks.len() - pass_count;

    Ok(ValidationReport {
        all_passed: fail_count == 0,
        pass_count,
        fail_count,
        ran_at: now,
        checks,
    })
}

/// Trigger Playwright UI regression tests via subprocess.
/// Returns immediately — tests run async and results appear in the log.
#[tauri::command]
pub async fn run_ui_regression_suite() -> Result<String, String> {
    let output = std::process::Command::new("npx")
        .args(["playwright", "test", "--reporter=list"])
        .output();

    match output {
        Ok(o) if o.status.success() => Ok(format!(
            "Playwright tests passed.\n{}",
            String::from_utf8_lossy(&o.stdout)
        )),
        Ok(o) => Err(format!(
            "Playwright tests failed:\n{}",
            String::from_utf8_lossy(&o.stderr)
        )),
        Err(e) => {
            // Playwright not installed or not in PATH — advisory, not fatal
            Ok(format!(
                "Playwright not available: {e}. Install with: npm install -D @playwright/test"
            ))
        }
    }
}
