// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/convergence_verification.rs — I11: Convergence Verification Layer
//! ===========================================================================
//! Multiple agents work independently. Before a major execution commits,
//! ask: did they arrive at the same place? Agreement amplifies confidence.
//! Divergence is the signal to stop.
//!
//! Verdict thresholds (from spec):
//!   ≥ 85   — Strong convergence  → proceed
//!   60–84  — Partial convergence → surface divergences, request confirmation
//!   < 60   — Divergence detected → halt, trigger Verifier Swarm
//!
//! Analysis is fully local — no LLM call required:
//!   1. Word-level Jaccard similarity across all agent output pairs
//!   2. Technical token extraction (file paths, db names, identifiers)
//!      to surface concrete conflicting choices as divergence points
//!
//! Governance rules (never break):
//!   - Convergence check is BLOCKING by default for migration and auth paths.
//!   - User can override with explicit acknowledgement — never silently bypassed.
//!   - Verifier swarm runs through the same governance gates as any other swarm.
//!
//! Registered Tauri commands:
//!   analyze_convergence(...)               → ConvergenceAnalysis
//!   update_convergence_user_action(...)    → ()
//!   set_verifier_result(...)               → ()
//!   get_convergence_check(id)              → ConvergenceCheck
//!   list_convergence_checks(limit)         → Vec<ConvergenceCheck>
//!   get_convergence_summary()              → ConvergenceSummary

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ─── Return types ─────────────────────────────────────────────────────────────

/// One agent's output submitted for convergence analysis.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentOutput {
    pub agent: String,
    pub output: String,
}

/// A specific point where agents disagree.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DivergencePoint {
    /// Short category: "database_choice" | "file_path" | "function_name" | "approach"
    pub category: String,
    /// Human-readable description of the conflict.
    pub description: String,
    /// Which agents said what — "agent: value" pairs.
    pub positions: Vec<String>,
    /// Estimated severity: "critical" | "significant" | "minor"
    pub severity: String,
}

/// Full result of a convergence analysis pass.
#[derive(Debug, Serialize, Deserialize)]
pub struct ConvergenceAnalysis {
    /// Row ID stored in convergence_checks.
    pub check_id: String,
    pub trace_id: String,
    pub task_intent: String,
    pub agent_count: i64,
    /// 0–100 structural agreement score.
    pub agreement_score: f64,
    /// "converged" | "partial" | "diverged"
    pub verdict: String,
    pub divergence_points: Vec<DivergencePoint>,
    /// True when verdict is "diverged" — frontend should offer Verifier Swarm.
    pub should_trigger_verifier: bool,
    /// One-sentence human-readable explanation of the verdict.
    pub analysis_note: String,
    pub checked_at: String,
}

/// A single convergence_checks row — returned by get/list commands.
#[derive(Debug, Serialize, Deserialize)]
pub struct ConvergenceCheck {
    pub id: String,
    pub trace_id: String,
    pub task_intent: String,
    pub agent_count: i64,
    pub agreement_score: f64,
    pub verdict: String,
    pub divergence_points: Vec<DivergencePoint>,
    pub verifier_run_id: Option<String>,
    pub verifier_verdict: Option<String>,
    pub user_action: Option<String>,
    pub checked_at: String,
}

/// High-level stats for the Settings / Intelligence panel.
#[derive(Debug, Serialize, Deserialize)]
pub struct ConvergenceSummary {
    pub total_checks: i64,
    pub converged_count: i64,
    pub partial_count: i64,
    pub diverged_count: i64,
    pub override_count: i64,
    pub avg_agreement_score: f64,
    pub verifier_triggered: i64,
    pub generated_at: String,
}

// ─── Analysis engine ──────────────────────────────────────────────────────────

/// Tokenise text into a set of lowercase alphanumeric words (≥3 chars).
/// Stop-words are removed so common English words don't inflate similarity.
fn tokenise(text: &str) -> std::collections::HashSet<String> {
    const STOP: &[&str] = &[
        "the", "and", "for", "this", "that", "with", "are", "was", "has", "have", "will", "not",
        "but", "can", "from", "into", "its", "all", "also", "any", "more", "use", "used", "one",
        "each", "both", "which", "when", "then", "than", "out", "it", "is", "be", "to", "of", "in",
        "a", "an",
    ];
    text.split(|c: char| !c.is_alphanumeric())
        .map(|w| w.to_lowercase())
        .filter(|w| w.len() >= 3 && !STOP.contains(&w.as_str()))
        .collect()
}

/// Jaccard similarity between two token sets — returns 0.0–1.0.
fn jaccard(a: &std::collections::HashSet<String>, b: &std::collections::HashSet<String>) -> f64 {
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    let intersection = a.intersection(b).count() as f64;
    let union = a.union(b).count() as f64;
    if union == 0.0 {
        1.0
    } else {
        intersection / union
    }
}

/// Extract "technical identifiers" that are concrete and architecture-relevant:
/// database filenames (.db), Rust source files (.rs), SQL tables, known paths.
fn extract_technical_tokens(text: &str) -> std::collections::HashSet<String> {
    let mut tokens = std::collections::HashSet::new();

    for word in text.split(|c: char| c.is_whitespace() || "\"'(),;:[]{}".contains(c)) {
        let w =
            word.trim_matches(|c: char| !c.is_alphanumeric() && c != '.' && c != '_' && c != '/');
        if w.is_empty() {
            continue;
        }

        // .db file references (e.g. keys.db, more_ai.db)
        if w.ends_with(".db") {
            tokens.insert(w.to_lowercase());
        }
        // .rs file references
        if w.ends_with(".rs") {
            tokens.insert(w.to_lowercase());
        }
        // .sql migration files
        if w.ends_with(".sql") {
            tokens.insert(w.to_lowercase());
        }
        // snake_case identifiers ≥ 6 chars (function names, table names)
        if w.contains('_') && w.len() >= 6 && w.chars().all(|c| c.is_alphanumeric() || c == '_') {
            tokens.insert(w.to_lowercase());
        }
    }
    tokens
}

/// Detect divergence points by finding technical tokens present in some but
/// not all agent outputs — these are places agents made different concrete choices.
fn detect_divergence_points(outputs: &[AgentOutput]) -> Vec<DivergencePoint> {
    if outputs.len() < 2 {
        return vec![];
    }

    // Collect technical tokens per agent
    let agent_tokens: Vec<std::collections::HashSet<String>> = outputs
        .iter()
        .map(|o| extract_technical_tokens(&o.output))
        .collect();

    // Union of all tokens
    let all_tokens: std::collections::HashSet<String> = agent_tokens
        .iter()
        .flat_map(|s| s.iter().cloned())
        .collect();

    let mut points: Vec<DivergencePoint> = Vec::new();

    for token in &all_tokens {
        // Which agents mention this token?
        let mentioners: Vec<&str> = outputs
            .iter()
            .zip(&agent_tokens)
            .filter(|(_, tokens)| tokens.contains(token))
            .map(|(o, _)| o.agent.as_str())
            .collect();

        // Divergence = token appears in some but not all agents
        if mentioners.len() > 0 && mentioners.len() < outputs.len() {
            let absent: Vec<&str> = outputs
                .iter()
                .filter(|o| !mentioners.contains(&o.agent.as_str()))
                .map(|o| o.agent.as_str())
                .collect();

            let category = if token.ends_with(".db") {
                "database_choice"
            } else if token.ends_with(".rs") || token.ends_with(".sql") {
                "file_reference"
            } else {
                "implementation_detail"
            };

            let severity = if token.ends_with(".db") {
                "critical"
            } else if token.ends_with(".rs") || token.ends_with(".sql") {
                "significant"
            } else {
                "minor"
            };

            let positions = mentioners
                .iter()
                .map(|a| format!("{}: references `{}`", a, token))
                .chain(
                    absent
                        .iter()
                        .map(|a| format!("{}: does not reference `{}`", a, token)),
                )
                .collect();

            points.push(DivergencePoint {
                category: category.to_string(),
                description: format!(
                    "Agents disagree on `{}`: mentioned by {} but not {}",
                    token,
                    mentioners.join(", "),
                    absent.join(", ")
                ),
                positions,
                severity: severity.to_string(),
            });
        }
    }

    // Sort critical first, then significant, then minor — cap at 10 points
    points.sort_by_key(|p| match p.severity.as_str() {
        "critical" => 0,
        "significant" => 1,
        _ => 2,
    });
    points.truncate(10);
    points
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Analyse convergence across multiple agent outputs.
///
/// `outputs_json` — JSON array of {"agent": "...", "output": "..."} objects.
///   Minimum 2 agents required.
///
/// Returns a ConvergenceAnalysis with agreement_score, verdict, divergence
/// points, and a recommendation on whether to trigger the Verifier Swarm.
/// The check is persisted to `convergence_checks`.
#[tauri::command]
pub async fn analyze_convergence(
    state: State<'_, AppState>,
    trace_id: String,
    task_intent: String,
    outputs_json: String,
) -> Result<ConvergenceAnalysis, String> {
    let outputs: Vec<AgentOutput> = serde_json::from_str(&outputs_json)
        .map_err(|e| format!("outputs_json parse error: {}", e))?;

    if outputs.len() < 2 {
        return Err("At least 2 agent outputs are required for convergence analysis".to_string());
    }

    // ── Compute pairwise Jaccard similarity ───────────────────────────────────
    let token_sets: Vec<std::collections::HashSet<String>> =
        outputs.iter().map(|o| tokenise(&o.output)).collect();

    let mut pair_scores: Vec<f64> = Vec::new();
    for i in 0..token_sets.len() {
        for j in (i + 1)..token_sets.len() {
            pair_scores.push(jaccard(&token_sets[i], &token_sets[j]));
        }
    }

    let avg_jaccard = if pair_scores.is_empty() {
        0.0
    } else {
        pair_scores.iter().sum::<f64>() / pair_scores.len() as f64
    };

    // Scale to 0–100; Jaccard on filtered technical prose typically sits 0.1–0.6
    // Map linearly: 0.0 → 0, 0.6 → 100 (capped)
    let agreement_score = (avg_jaccard / 0.6 * 100.0).min(100.0).round();

    // ── Detect divergence points ──────────────────────────────────────────────
    let divergence_points = detect_divergence_points(&outputs);

    // Penalise score by critical divergence count (each critical = -8 pts)
    let critical_count = divergence_points
        .iter()
        .filter(|p| p.severity == "critical")
        .count() as f64;
    let adjusted_score = (agreement_score - critical_count * 8.0).max(0.0);

    // ── Verdict ───────────────────────────────────────────────────────────────
    let verdict = if adjusted_score >= 85.0 {
        "converged"
    } else if adjusted_score >= 60.0 {
        "partial"
    } else {
        "diverged"
    };

    let should_trigger_verifier = verdict == "diverged";

    let analysis_note = match verdict {
        "converged" => format!(
            "Strong convergence ({:.0}/100) across {} agents — safe to proceed.",
            adjusted_score,
            outputs.len()
        ),
        "partial" => format!(
            "Partial convergence ({:.0}/100) — {} divergence point(s) surfaced. \
             Review before committing.",
            adjusted_score,
            divergence_points.len()
        ),
        _ => format!(
            "Divergence detected ({:.0}/100) — {} critical conflict(s). \
             Verifier Swarm recommended before proceeding.",
            adjusted_score,
            divergence_points
                .iter()
                .filter(|p| p.severity == "critical")
                .count()
        ),
    }
    .to_string();

    // ── Persist ───────────────────────────────────────────────────────────────
    let id = Uuid::new_v4().to_string();
    let now = now_utc();
    let divergence_json =
        serde_json::to_string(&divergence_points).unwrap_or_else(|_| "[]".to_string());
    let agent_count = outputs.len() as i64;

    sqlx::query(
        "INSERT INTO convergence_checks
             (id, trace_id, task_intent, agent_count, agreement_score,
              verdict, divergence_points, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&trace_id)
    .bind(&task_intent)
    .bind(agent_count)
    .bind(adjusted_score)
    .bind(verdict)
    .bind(&divergence_json)
    .bind(&now)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ConvergenceAnalysis {
        check_id: id,
        trace_id,
        task_intent,
        agent_count,
        agreement_score: adjusted_score,
        verdict: verdict.to_string(),
        divergence_points,
        should_trigger_verifier,
        analysis_note,
        checked_at: now,
    })
}

/// Record the user's response to a convergence check.
/// user_action: "accepted" | "overridden" | "dismissed"
#[tauri::command]
pub async fn update_convergence_user_action(
    state: State<'_, AppState>,
    id: String,
    user_action: String,
) -> Result<(), String> {
    if !matches!(
        user_action.as_str(),
        "accepted" | "overridden" | "dismissed"
    ) {
        return Err("user_action must be accepted, overridden, or dismissed".to_string());
    }

    sqlx::query("UPDATE convergence_checks SET user_action = ? WHERE id = ?")
        .bind(&user_action)
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Attach verifier swarm results to a convergence check once the verifier run completes.
#[tauri::command]
pub async fn set_verifier_result(
    state: State<'_, AppState>,
    id: String,
    verifier_run_id: String,
    verifier_verdict: String,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE convergence_checks
         SET verifier_run_id = ?, verifier_verdict = ?
         WHERE id = ?",
    )
    .bind(&verifier_run_id)
    .bind(&verifier_verdict)
    .bind(&id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Fetch a single convergence check by ID.
#[tauri::command]
pub async fn get_convergence_check(
    state: State<'_, AppState>,
    id: String,
) -> Result<ConvergenceCheck, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT id, trace_id, task_intent, agent_count, agreement_score,
                verdict, divergence_points, verifier_run_id, verifier_verdict,
                user_action, checked_at
         FROM convergence_checks WHERE id = ?",
    )
    .bind(&id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    parse_convergence_row(&row)
}

/// List recent convergence checks, newest first.
#[tauri::command]
pub async fn list_convergence_checks(
    state: State<'_, AppState>,
    limit: i64,
) -> Result<Vec<ConvergenceCheck>, String> {
    let limit = limit.clamp(1, 200);
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT id, trace_id, task_intent, agent_count, agreement_score,
                verdict, divergence_points, verifier_run_id, verifier_verdict,
                user_action, checked_at
         FROM convergence_checks
         ORDER BY checked_at DESC
         LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    rows.iter().map(|r| parse_convergence_row(r)).collect()
}

fn parse_convergence_row(row: &sqlx::sqlite::SqliteRow) -> Result<ConvergenceCheck, String> {
    use sqlx::Row;

    let divergence_json: String = row.try_get("divergence_points").unwrap_or_default();
    let divergence_points: Vec<DivergencePoint> =
        serde_json::from_str(&divergence_json).unwrap_or_default();

    Ok(ConvergenceCheck {
        id: row.try_get("id").unwrap_or_default(),
        trace_id: row.try_get("trace_id").unwrap_or_default(),
        task_intent: row.try_get("task_intent").unwrap_or_default(),
        agent_count: row.try_get("agent_count").unwrap_or(0),
        agreement_score: row.try_get("agreement_score").unwrap_or(0.0),
        verdict: row.try_get("verdict").unwrap_or_default(),
        divergence_points,
        verifier_run_id: row.try_get("verifier_run_id").ok().flatten(),
        verifier_verdict: row.try_get("verifier_verdict").ok().flatten(),
        user_action: row.try_get("user_action").ok().flatten(),
        checked_at: row.try_get("checked_at").unwrap_or_default(),
    })
}

/// Summary statistics for the Intelligence panel header.
#[tauri::command]
pub async fn get_convergence_summary(
    state: State<'_, AppState>,
) -> Result<ConvergenceSummary, String> {
    let pool = &*state.pool;
    let now = now_utc();

    use sqlx::Row;

    let total_row = sqlx::query("SELECT COUNT(*) AS cnt FROM convergence_checks")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let converged_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM convergence_checks WHERE verdict = 'converged'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let partial_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM convergence_checks WHERE verdict = 'partial'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let diverged_row =
        sqlx::query("SELECT COUNT(*) AS cnt FROM convergence_checks WHERE verdict = 'diverged'")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;

    let override_row = sqlx::query(
        "SELECT COUNT(*) AS cnt FROM convergence_checks WHERE user_action = 'overridden'",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let avg_row = sqlx::query("SELECT AVG(agreement_score) AS avg FROM convergence_checks")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let verifier_row = sqlx::query(
        "SELECT COUNT(*) AS cnt FROM convergence_checks WHERE verifier_run_id IS NOT NULL",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ConvergenceSummary {
        total_checks: total_row.try_get("cnt").unwrap_or(0),
        converged_count: converged_row.try_get("cnt").unwrap_or(0),
        partial_count: partial_row.try_get("cnt").unwrap_or(0),
        diverged_count: diverged_row.try_get("cnt").unwrap_or(0),
        override_count: override_row.try_get("cnt").unwrap_or(0),
        avg_agreement_score: avg_row.try_get::<f64, _>("avg").unwrap_or(0.0),
        verifier_triggered: verifier_row.try_get("cnt").unwrap_or(0),
        generated_at: now,
    })
}
