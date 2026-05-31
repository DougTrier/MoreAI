// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! goal_drift.rs — Phase 8: Goal Drift Detector
//! ===============================================
//! Declares execution goals and checks ongoing output against declared intent.
//! A goal declaration records: what we're trying to do, what counts as done,
//! and what is explicitly out of scope. At each checkpoint the detector
//! compares the current output against those criteria.
//!
//! Table: goal_declarations (migration 0035)
//!
//! Drift detection logic:
//!   - Keyword coverage: are goal keywords present in the current output?
//!   - Out-of-scope detection: are any forbidden strings present?
//!   - Acceptance criteria: has each criterion been mentioned/satisfied?
//! Drift is heuristic — callers use it as an advisory signal, not a hard block.

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct GoalDeclaration {
    pub goal_id: String,
    pub run_id: Option<String>,
    pub session_id: Option<String>,
    pub goal_text: String,
    pub acceptance_criteria: Vec<String>,
    pub out_of_scope: Vec<String>,
    pub keywords: Vec<String>,
    pub status: String,
    pub created_at: String,
    pub checked_at: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct DriftSignal {
    pub kind: String, // "keyword_missing" | "out_of_scope_found" | "criterion_unmet"
    pub detail: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct DriftCheckResult {
    pub goal_id: String,
    pub status: String, // "on_track" | "drifted" | "completed"
    pub drift_signals: Vec<DriftSignal>,
    pub checked_at: String,
}

#[derive(Deserialize)]
pub struct DeclareGoalInput {
    pub run_id: Option<String>,
    pub session_id: Option<String>,
    pub goal_text: String,
    pub acceptance_criteria: Option<Vec<String>>,
    pub out_of_scope: Option<Vec<String>>,
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn extract_keywords(text: &str) -> Vec<String> {
    // Simple extraction: unique words >4 chars, skip stopwords, lowercased
    const STOP: &[&str] = &[
        "this", "that", "with", "from", "have", "will", "should", "would", "could", "about",
        "there", "their", "where", "which", "these", "those", "when", "then", "than", "your",
        "been", "they", "what", "also",
    ];

    let mut seen = std::collections::HashSet::new();
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() > 4)
        .map(|w| w.to_lowercase())
        .filter(|w| !STOP.contains(&w.as_str()))
        .filter(|w| seen.insert(w.clone()))
        .take(30)
        .collect()
}

fn run_drift_check(
    goal_text: &str,
    keywords: &[String],
    acceptance_criteria: &[String],
    out_of_scope: &[String],
    current_output: &str,
) -> (String, Vec<DriftSignal>) {
    let lower_output = current_output.to_lowercase();
    let mut signals: Vec<DriftSignal> = vec![];

    // 1. Check if key goal keywords appear in output
    let missing_kws: Vec<_> = keywords
        .iter()
        .filter(|kw| !lower_output.contains(kw.as_str()))
        .take(5)
        .cloned()
        .collect();
    if !missing_kws.is_empty() {
        signals.push(DriftSignal {
            kind: "keyword_missing".to_string(),
            detail: format!("Keywords not in output: {}", missing_kws.join(", ")),
        });
    }

    // 2. Out-of-scope detection
    for oos in out_of_scope {
        if lower_output.contains(&oos.to_lowercase()) {
            signals.push(DriftSignal {
                kind: "out_of_scope_found".to_string(),
                detail: format!("Out-of-scope content found: \"{}\"", oos),
            });
        }
    }

    // 3. Acceptance criteria coverage
    for criterion in acceptance_criteria {
        let key_words: Vec<_> = criterion
            .split_whitespace()
            .filter(|w| w.len() > 3)
            .map(|w| w.to_lowercase())
            .collect();
        let covered = key_words.iter().any(|w| lower_output.contains(w.as_str()));
        if !covered {
            signals.push(DriftSignal {
                kind: "criterion_unmet".to_string(),
                detail: format!("Acceptance criterion not yet met: \"{}\"", criterion),
            });
        }
    }

    let _ = goal_text; // reserved for future semantic similarity check

    let status = if signals.is_empty() {
        "on_track"
    } else {
        "drifted"
    }
    .to_string();
    (status, signals)
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Declare a goal for a run or session before execution begins.
/// Auto-extracts keywords from goal_text for drift detection.
#[tauri::command]
pub async fn declare_goal(
    state: State<'_, AppState>,
    input: DeclareGoalInput,
) -> Result<GoalDeclaration, String> {
    let pool = &*state.pool;

    let goal_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let keywords = extract_keywords(&input.goal_text);
    let criteria = input.acceptance_criteria.unwrap_or_default();
    let oos = input.out_of_scope.unwrap_or_default();

    let keywords_json = serde_json::to_string(&keywords).unwrap_or_default();
    let criteria_json = serde_json::to_string(&criteria).unwrap_or_default();
    let oos_json = serde_json::to_string(&oos).unwrap_or_default();

    sqlx::query(
        "INSERT INTO goal_declarations
         (goal_id, run_id, session_id, goal_text, acceptance_criteria, out_of_scope,
          keywords, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)",
    )
    .bind(&goal_id)
    .bind(&input.run_id)
    .bind(&input.session_id)
    .bind(&input.goal_text)
    .bind(&criteria_json)
    .bind(&oos_json)
    .bind(&keywords_json)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error declaring goal: {e}"))?;

    Ok(GoalDeclaration {
        goal_id,
        run_id: input.run_id,
        session_id: input.session_id,
        goal_text: input.goal_text,
        acceptance_criteria: criteria,
        out_of_scope: oos,
        keywords,
        status: "active".to_string(),
        created_at: now,
        checked_at: None,
        completed_at: None,
    })
}

/// Run a drift check against the current output.
/// Updates goal status to 'on_track' | 'drifted' and stores drift signals.
#[tauri::command]
pub async fn check_goal_drift(
    state: State<'_, AppState>,
    goal_id: String,
    current_output: String,
) -> Result<DriftCheckResult, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let row = sqlx::query(
        "SELECT goal_text, acceptance_criteria, out_of_scope, keywords, status
         FROM goal_declarations WHERE goal_id=?",
    )
    .bind(&goal_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Goal not found: {goal_id}"))?;

    let goal_text: String = row.try_get("goal_text").unwrap_or_default();
    let status_now: String = row.try_get("status").unwrap_or_default();

    // Already completed or cancelled — no-op
    if matches!(status_now.as_str(), "completed" | "cancelled") {
        return Ok(DriftCheckResult {
            goal_id,
            status: status_now,
            drift_signals: vec![],
            checked_at: chrono::Utc::now().to_rfc3339(),
        });
    }

    let criteria_str: String = row.try_get("acceptance_criteria").unwrap_or_default();
    let oos_str: String = row.try_get("out_of_scope").unwrap_or_default();
    let kw_str: String = row.try_get("keywords").unwrap_or_default();

    let criteria: Vec<String> = serde_json::from_str(&criteria_str).unwrap_or_default();
    let oos: Vec<String> = serde_json::from_str(&oos_str).unwrap_or_default();
    let keywords: Vec<String> = serde_json::from_str(&kw_str).unwrap_or_default();

    let (new_status, signals) =
        run_drift_check(&goal_text, &keywords, &criteria, &oos, &current_output);

    let now = chrono::Utc::now().to_rfc3339();
    let signals_json = serde_json::to_string(&signals).unwrap_or_default();

    sqlx::query(
        "UPDATE goal_declarations SET status=?, drift_signals_json=?, checked_at=? WHERE goal_id=?",
    )
    .bind(&new_status)
    .bind(&signals_json)
    .bind(&now)
    .bind(&goal_id)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error updating drift: {e}"))?;

    Ok(DriftCheckResult {
        goal_id,
        status: new_status,
        drift_signals: signals,
        checked_at: now,
    })
}

/// Mark a goal as completed (or cancelled).
#[tauri::command]
pub async fn complete_goal(
    state: State<'_, AppState>,
    goal_id: String,
    final_status: Option<String>, // "completed" | "cancelled" — defaults to "completed"
) -> Result<(), String> {
    let pool = &*state.pool;

    let status = final_status.unwrap_or_else(|| "completed".to_string());
    if !matches!(status.as_str(), "completed" | "cancelled") {
        return Err(format!(
            "final_status must be 'completed' or 'cancelled', got '{status}'"
        ));
    }

    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("UPDATE goal_declarations SET status=?, completed_at=? WHERE goal_id=?")
        .bind(&status)
        .bind(&now)
        .bind(&goal_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Get the current state of a goal declaration.
#[tauri::command]
pub async fn get_goal_status(
    state: State<'_, AppState>,
    goal_id: String,
) -> Result<GoalDeclaration, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let row = sqlx::query(
        "SELECT goal_id, run_id, session_id, goal_text, acceptance_criteria, out_of_scope,
                keywords, status, created_at, checked_at, completed_at
         FROM goal_declarations WHERE goal_id=?",
    )
    .bind(&goal_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Goal not found: {goal_id}"))?;

    let criteria_str: String = row.try_get("acceptance_criteria").unwrap_or_default();
    let oos_str: String = row.try_get("out_of_scope").unwrap_or_default();
    let kw_str: String = row.try_get("keywords").unwrap_or_default();

    Ok(GoalDeclaration {
        goal_id: row.try_get("goal_id").unwrap_or_default(),
        run_id: row.try_get::<Option<String>, _>("run_id").unwrap_or(None),
        session_id: row
            .try_get::<Option<String>, _>("session_id")
            .unwrap_or(None),
        goal_text: row.try_get("goal_text").unwrap_or_default(),
        acceptance_criteria: serde_json::from_str(&criteria_str).unwrap_or_default(),
        out_of_scope: serde_json::from_str(&oos_str).unwrap_or_default(),
        keywords: serde_json::from_str(&kw_str).unwrap_or_default(),
        status: row.try_get("status").unwrap_or_default(),
        created_at: row.try_get("created_at").unwrap_or_default(),
        checked_at: row
            .try_get::<Option<String>, _>("checked_at")
            .unwrap_or(None),
        completed_at: row
            .try_get::<Option<String>, _>("completed_at")
            .unwrap_or(None),
    })
}

/// List active goal declarations for a run or session.
#[tauri::command]
pub async fn list_goals(
    state: State<'_, AppState>,
    run_id: Option<String>,
    session_id: Option<String>,
    status_filter: Option<String>,
) -> Result<Vec<GoalDeclaration>, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    // Build query dynamically based on provided filters
    let rows =
        match (&run_id, &session_id, &status_filter) {
            (Some(rid), _, _) => sqlx::query(
                "SELECT goal_id, run_id, session_id, goal_text, acceptance_criteria, out_of_scope,
                    keywords, status, created_at, checked_at, completed_at
             FROM goal_declarations WHERE run_id=? ORDER BY created_at DESC",
            )
            .bind(rid)
            .fetch_all(pool)
            .await,
            (_, Some(sid), _) => sqlx::query(
                "SELECT goal_id, run_id, session_id, goal_text, acceptance_criteria, out_of_scope,
                    keywords, status, created_at, checked_at, completed_at
             FROM goal_declarations WHERE session_id=? ORDER BY created_at DESC",
            )
            .bind(sid)
            .fetch_all(pool)
            .await,
            (_, _, Some(sf)) => sqlx::query(
                "SELECT goal_id, run_id, session_id, goal_text, acceptance_criteria, out_of_scope,
                    keywords, status, created_at, checked_at, completed_at
             FROM goal_declarations WHERE status=? ORDER BY created_at DESC LIMIT 100",
            )
            .bind(sf)
            .fetch_all(pool)
            .await,
            _ => sqlx::query(
                "SELECT goal_id, run_id, session_id, goal_text, acceptance_criteria, out_of_scope,
                    keywords, status, created_at, checked_at, completed_at
             FROM goal_declarations WHERE status='active' ORDER BY created_at DESC LIMIT 100",
            )
            .fetch_all(pool)
            .await,
        }
        .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .iter()
        .map(|r| {
            let criteria_str: String = r.try_get("acceptance_criteria").unwrap_or_default();
            let oos_str: String = r.try_get("out_of_scope").unwrap_or_default();
            let kw_str: String = r.try_get("keywords").unwrap_or_default();
            GoalDeclaration {
                goal_id: r.try_get("goal_id").unwrap_or_default(),
                run_id: r.try_get::<Option<String>, _>("run_id").unwrap_or(None),
                session_id: r.try_get::<Option<String>, _>("session_id").unwrap_or(None),
                goal_text: r.try_get("goal_text").unwrap_or_default(),
                acceptance_criteria: serde_json::from_str(&criteria_str).unwrap_or_default(),
                out_of_scope: serde_json::from_str(&oos_str).unwrap_or_default(),
                keywords: serde_json::from_str(&kw_str).unwrap_or_default(),
                status: r.try_get("status").unwrap_or_default(),
                created_at: r.try_get("created_at").unwrap_or_default(),
                checked_at: r.try_get::<Option<String>, _>("checked_at").unwrap_or(None),
                completed_at: r
                    .try_get::<Option<String>, _>("completed_at")
                    .unwrap_or(None),
            }
        })
        .collect())
}
