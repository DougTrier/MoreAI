// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! plan_simulation.rs — Phase 33: Pre-Execution Plan Simulation
//! =============================================================
//! Purely deterministic simulation engine — zero LLM calls.
//! Runs a pre-flight check suite before any multi-step execution begins.
//!
//! Checks performed per run:
//!   1. Cycle detection     — topological sort of `depends_on` edges
//!   2. Missing inputs      — dependency referenced before it is produced
//!   3. Resource pressure   — VRAM estimate vs. available headroom
//!   4. Policy gate         — action × params against known destructive patterns
//!   5. Pattern advisories  — pull confirmed/auto reasoning-memory patterns by tag
//!   6. Cost estimate       — token sum × per-model rate, compared against preference threshold
//!   7. Time estimate       — per-step base + token time

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ── Input Types ────────────────────────────────────────────────────────────────

#[derive(Deserialize, Clone)]
pub struct PlanStep {
    pub step_id: String,
    pub action: String,
    pub worker: Option<String>,
    pub params: serde_json::Value,
    pub depends_on: Vec<String>,
    pub estimated_tokens: Option<i64>,
    pub model_id: Option<String>,
}

#[derive(Deserialize, Clone)]
pub struct PlanContext {
    pub run_type: String,
    pub tags: Vec<String>,
    pub vram_available_mb: Option<i64>,
    pub active_policies: Vec<String>,
}

// ── Output Types ───────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct SimIssue {
    pub severity: String,
    pub code: String,
    pub message: String,
    pub step_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct StepSimResult {
    pub step_id: String,
    pub status: String,
    pub issues: Vec<SimIssue>,
    pub estimated_cost_usd: f64,
    pub estimated_time_s: f64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PatternMatch {
    pub pattern_id: String,
    pub pattern_type: String,
    pub observation: String,
    pub recommended_action: String,
    pub confidence: f64,
    pub source: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SimulationReport {
    pub plan_hash: String,
    pub risk_level: String,
    pub can_proceed: bool,
    pub blocking_issues: Vec<SimIssue>,
    pub warnings: Vec<SimIssue>,
    pub step_results: Vec<StepSimResult>,
    pub cost_estimate_usd: f64,
    pub time_estimate_s: f64,
    pub pattern_matches: Vec<PatternMatch>,
}

#[derive(Serialize, Deserialize)]
pub struct SimulationPreference {
    pub trigger_level: String,
    pub min_cost_threshold_usd: f64,
    pub updated_at: String,
}

// ── Helpers ────────────────────────────────────────────────────────────────────

fn compute_plan_hash(steps: &[PlanStep], context: &PlanContext) -> String {
    let steps_json = serde_json::to_string(
        &steps
            .iter()
            .map(|s| {
                serde_json::json!({
                    "step_id": s.step_id,
                    "action": s.action,
                    "worker": s.worker,
                    "params": s.params,
                    "depends_on": s.depends_on,
                })
            })
            .collect::<Vec<_>>(),
    )
    .unwrap_or_default();
    let ctx_json = serde_json::to_string(&serde_json::json!({
        "run_type": context.run_type,
        "tags": context.tags,
        "active_policies": context.active_policies,
    }))
    .unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(steps_json.as_bytes());
    hasher.update(ctx_json.as_bytes());
    hex::encode(hasher.finalize())
}

// Cost per 1K tokens in USD (fallback rate used when model pricing is unknown)
const FALLBACK_RATE_PER_1K: f64 = 0.002;
const BASE_TIME_PER_STEP_S: f64 = 1.5;
const TIME_PER_1K_TOKENS_S: f64 = 0.8;

fn tokens_to_cost(tokens: i64) -> f64 {
    (tokens as f64 / 1000.0) * FALLBACK_RATE_PER_1K
}

fn tokens_to_time(tokens: i64) -> f64 {
    (tokens as f64 / 1000.0) * TIME_PER_1K_TOKENS_S
}

// Destructive action patterns that trigger policy checks
const DESTRUCTIVE_ACTIONS: &[&str] = &[
    "delete",
    "drop",
    "truncate",
    "wipe",
    "purge",
    "rm",
    "uninstall",
    "revoke",
];

fn is_destructive(step: &PlanStep) -> bool {
    let action_lc = step.action.to_lowercase();
    if DESTRUCTIVE_ACTIONS.iter().any(|d| action_lc.contains(d)) {
        return true;
    }
    // Check params string representation too
    let params_str = step.params.to_string().to_lowercase();
    DESTRUCTIVE_ACTIONS.iter().any(|d| params_str.contains(d))
}

// Topological sort to detect cycles — returns Err(cycle_nodes) if cycle found
fn detect_cycles(steps: &[PlanStep]) -> Result<Vec<String>, Vec<String>> {
    use std::collections::{HashMap, HashSet};

    let ids: HashSet<&str> = steps.iter().map(|s| s.step_id.as_str()).collect();
    let mut in_degree: HashMap<&str, usize> =
        steps.iter().map(|s| (s.step_id.as_str(), 0)).collect();
    let mut adj: HashMap<&str, Vec<&str>> = HashMap::new();

    for step in steps {
        for dep in &step.depends_on {
            if ids.contains(dep.as_str()) {
                *in_degree.entry(step.step_id.as_str()).or_insert(0) += 1;
                adj.entry(dep.as_str())
                    .or_default()
                    .push(step.step_id.as_str());
            }
        }
    }

    let mut queue: Vec<&str> = in_degree
        .iter()
        .filter(|(_, &d)| d == 0)
        .map(|(&id, _)| id)
        .collect();
    let mut visited = 0usize;
    let mut order = Vec::new();

    while let Some(node) = queue.pop() {
        visited += 1;
        order.push(node.to_string());
        if let Some(nexts) = adj.get(node) {
            for &next in nexts {
                let deg = in_degree.get_mut(next).unwrap();
                *deg -= 1;
                if *deg == 0 {
                    queue.push(next);
                }
            }
        }
    }

    if visited < steps.len() {
        // Nodes not in `order` are in the cycle
        let cycle_nodes: Vec<String> = steps
            .iter()
            .map(|s| s.step_id.as_str())
            .filter(|id| !order.iter().any(|o| o == id))
            .map(String::from)
            .collect();
        Err(cycle_nodes)
    } else {
        Ok(order)
    }
}

// ── Core Simulation ────────────────────────────────────────────────────────────

async fn run_simulation(
    steps: &[PlanStep],
    context: &PlanContext,
    pool: &sqlx::SqlitePool,
) -> SimulationReport {
    let plan_hash = compute_plan_hash(steps, context);
    let mut all_issues: Vec<SimIssue> = Vec::new();
    let mut step_results: Vec<StepSimResult> = Vec::new();
    let mut total_cost = 0.0f64;
    let mut total_time = 0.0f64;

    // Check 1 — Cycle detection
    let cycle_check = detect_cycles(steps);
    if let Err(ref cycle_nodes) = cycle_check {
        all_issues.push(SimIssue {
            severity: "error".into(),
            code: "cycle_detected".into(),
            message: format!(
                "Dependency cycle detected involving steps: {}",
                cycle_nodes.join(", ")
            ),
            step_id: cycle_nodes.first().cloned(),
        });
    }

    let known_ids: std::collections::HashSet<&str> =
        steps.iter().map(|s| s.step_id.as_str()).collect();

    for step in steps {
        let mut step_issues: Vec<SimIssue> = Vec::new();
        let tokens = step.estimated_tokens.unwrap_or(0);
        let step_cost = tokens_to_cost(tokens);
        let step_time = BASE_TIME_PER_STEP_S + tokens_to_time(tokens);
        total_cost += step_cost;
        total_time += step_time;

        // Check 2 — Missing / unknown dependency references
        for dep in &step.depends_on {
            if !known_ids.contains(dep.as_str()) {
                step_issues.push(SimIssue {
                    severity: "warning".into(),
                    code: "unknown_dependency".into(),
                    message: format!(
                        "Step '{}' depends on '{}' which is not in this plan.",
                        step.step_id, dep
                    ),
                    step_id: Some(step.step_id.clone()),
                });
            }
        }

        // Check 3 — VRAM pressure (only for LLM steps)
        if let Some(vram_mb) = context.vram_available_mb {
            if step.worker.as_deref() == Some("llm") || step.model_id.is_some() {
                let token_vram_mb = (tokens as f64 * 0.002) as i64; // ~2KB per token at fp16
                if token_vram_mb > vram_mb {
                    step_issues.push(SimIssue {
                        severity: "error".into(),
                        code: "resource_overload".into(),
                        message: format!(
                            "Step '{}' may require ~{}MB VRAM but only {}MB is available.",
                            step.step_id, token_vram_mb, vram_mb
                        ),
                        step_id: Some(step.step_id.clone()),
                    });
                } else if token_vram_mb > vram_mb * 3 / 4 {
                    step_issues.push(SimIssue {
                        severity: "warning".into(),
                        code: "resource_pressure".into(),
                        message: format!(
                            "Step '{}' may use ~{}MB of {}MB available VRAM (>75%).",
                            step.step_id, token_vram_mb, vram_mb
                        ),
                        step_id: Some(step.step_id.clone()),
                    });
                }
            }
        }

        // Check 4 — Policy / destructive action gate
        if is_destructive(step) {
            step_issues.push(SimIssue {
                severity: "warning".into(),
                code: "destructive_action".into(),
                message: format!(
                    "Step '{}' contains a potentially destructive action: '{}'.",
                    step.step_id, step.action
                ),
                step_id: Some(step.step_id.clone()),
            });
        }

        // Governance policy name checks
        for policy in &context.active_policies {
            let policy_lc = policy.to_lowercase();
            if policy_lc.contains("readonly") || policy_lc.contains("read_only") {
                if is_destructive(step) {
                    step_issues.push(SimIssue {
                        severity: "error".into(),
                        code: "policy_violation".into(),
                        message: format!(
                            "Step '{}' violates active policy '{}': destructive actions are not permitted.",
                            step.step_id, policy
                        ),
                        step_id: Some(step.step_id.clone()),
                    });
                }
            }
        }

        let worst = step_issues
            .iter()
            .map(|i| i.severity.as_str())
            .max_by_key(|&s| match s {
                "error" => 2,
                "warning" => 1,
                _ => 0,
            })
            .unwrap_or("ok");
        let status = if worst == "error" {
            "blocked"
        } else if worst == "warning" {
            "warning"
        } else {
            "ok"
        };

        all_issues.extend(step_issues.clone());
        step_results.push(StepSimResult {
            step_id: step.step_id.clone(),
            status: status.to_string(),
            issues: step_issues,
            estimated_cost_usd: step_cost,
            estimated_time_s: step_time,
        });
    }

    // Check 5 — Pattern advisories from reasoning_memory
    let mut pattern_matches: Vec<PatternMatch> = Vec::new();
    if !context.tags.is_empty() {
        let rows = sqlx::query(
            "SELECT id, pattern_type, observation, recommended_action, confidence, source, applies_to
             FROM reasoning_memory
             WHERE suppressed = 0 AND confidence >= 0.4
             ORDER BY confidence DESC
             LIMIT 20"
        )
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        for row in rows {
            let applies_to_json: String = row.try_get("applies_to").unwrap_or_default();
            let applies_to: Vec<String> =
                serde_json::from_str(&applies_to_json).unwrap_or_default();
            let overlap = applies_to.iter().any(|t| context.tags.contains(t));
            if overlap || applies_to.is_empty() {
                let confidence: f64 = row.try_get("confidence").unwrap_or(0.0);
                let source: String = row.try_get("source").unwrap_or_default();
                let pattern_type: String = row.try_get("pattern_type").unwrap_or_default();
                let observation: String = row.try_get("observation").unwrap_or_default();
                let recommended_action: String =
                    row.try_get("recommended_action").unwrap_or_default();
                let id: String = row.try_get("id").unwrap_or_default();

                if confidence >= 0.6 {
                    let severity = if source == "user_confirmed" && confidence >= 0.8 {
                        "warning"
                    } else {
                        "info"
                    };
                    all_issues.push(SimIssue {
                        severity: severity.to_string(),
                        code: format!("pattern_{}", pattern_type),
                        message: format!("[Pattern] {}", observation),
                        step_id: None,
                    });
                }

                pattern_matches.push(PatternMatch {
                    pattern_id: id,
                    pattern_type,
                    observation,
                    recommended_action,
                    confidence,
                    source,
                });
            }
        }
    }

    // Cost threshold warning
    let pref = get_pref_raw(pool).await;
    if total_cost > pref.min_cost_threshold_usd {
        all_issues.push(SimIssue {
            severity: "warning".into(),
            code: "cost_threshold_exceeded".into(),
            message: format!(
                "Estimated cost ${:.4} exceeds threshold ${:.4}.",
                total_cost, pref.min_cost_threshold_usd
            ),
            step_id: None,
        });
    }

    // Determine risk level
    let has_blocking = all_issues.iter().any(|i| i.severity == "error");
    let has_warnings = all_issues.iter().any(|i| i.severity == "warning");
    let high_conf_pattern = pattern_matches
        .iter()
        .any(|p| p.confidence >= 0.8 && p.source == "user_confirmed");

    let risk_level = if has_blocking {
        "high"
    } else if has_warnings || high_conf_pattern {
        "medium"
    } else {
        "low"
    };

    let blocking_issues: Vec<SimIssue> = all_issues
        .iter()
        .filter(|i| i.severity == "error")
        .cloned()
        .collect();
    let warnings: Vec<SimIssue> = all_issues
        .iter()
        .filter(|i| i.severity == "warning")
        .cloned()
        .collect();

    SimulationReport {
        plan_hash,
        risk_level: risk_level.to_string(),
        can_proceed: !has_blocking,
        blocking_issues,
        warnings,
        step_results,
        cost_estimate_usd: total_cost,
        time_estimate_s: total_time,
        pattern_matches,
    }
}

async fn get_pref_raw(pool: &sqlx::SqlitePool) -> SimulationPreference {
    let row = sqlx::query(
        "SELECT trigger_level, min_cost_threshold_usd, updated_at FROM simulation_preferences WHERE id = 1"
    )
    .fetch_one(pool)
    .await;

    match row {
        Ok(r) => SimulationPreference {
            trigger_level: r
                .try_get("trigger_level")
                .unwrap_or_else(|_| "always".into()),
            min_cost_threshold_usd: r.try_get("min_cost_threshold_usd").unwrap_or(0.10),
            updated_at: r.try_get("updated_at").unwrap_or_default(),
        },
        Err(_) => SimulationPreference {
            trigger_level: "always".into(),
            min_cost_threshold_usd: 0.10,
            updated_at: String::new(),
        },
    }
}

// ── Commands ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn simulate_plan(
    state: State<'_, AppState>,
    steps: Vec<PlanStep>,
    context: PlanContext,
) -> Result<SimulationReport, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    Ok(run_simulation(&steps, &context, pool).await)
}

#[tauri::command]
pub async fn save_simulation_report(
    state: State<'_, AppState>,
    run_id: Option<String>,
    report: SimulationReport,
) -> Result<String, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let report_json = serde_json::to_string(&report).map_err(|e| e.to_string())?;
    let can_proceed: i64 = if report.can_proceed { 1 } else { 0 };

    sqlx::query(
        "INSERT INTO simulation_reports (id, run_id, plan_hash, report_json, risk_level, can_proceed)
         VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(&run_id)
    .bind(&report.plan_hash)
    .bind(&report_json)
    .bind(&report.risk_level)
    .bind(can_proceed)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn get_simulation_report(
    state: State<'_, AppState>,
    report_id: String,
) -> Result<SimulationReport, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let row = sqlx::query("SELECT report_json FROM simulation_reports WHERE id = ?")
        .bind(&report_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let json: String = row.try_get("report_json").map_err(|e| e.to_string())?;
    serde_json::from_str(&json).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_simulation_reports(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let limit = limit.unwrap_or(50);

    let rows = sqlx::query(
        "SELECT id, run_id, plan_hash, risk_level, can_proceed, simulated_at
         FROM simulation_reports ORDER BY simulated_at DESC LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let items: Vec<serde_json::Value> = rows
        .iter()
        .map(|r| {
            let can_proceed: i64 = r.try_get("can_proceed").unwrap_or(1);
            serde_json::json!({
                "id": r.try_get::<String, _>("id").unwrap_or_default(),
                "run_id": r.try_get::<Option<String>, _>("run_id").unwrap_or_default(),
                "plan_hash": r.try_get::<String, _>("plan_hash").unwrap_or_default(),
                "risk_level": r.try_get::<String, _>("risk_level").unwrap_or_default(),
                "can_proceed": can_proceed == 1,
                "simulated_at": r.try_get::<String, _>("simulated_at").unwrap_or_default(),
            })
        })
        .collect();

    Ok(items)
}

#[tauri::command]
pub async fn get_simulation_preference(
    state: State<'_, AppState>,
) -> Result<SimulationPreference, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    Ok(get_pref_raw(pool).await)
}

#[tauri::command]
pub async fn set_simulation_preference(
    state: State<'_, AppState>,
    trigger_level: String,
    min_cost_threshold_usd: f64,
) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let valid_levels = ["always", "medium_risk", "high_cost", "never"];
    if !valid_levels.contains(&trigger_level.as_str()) {
        return Err(format!(
            "trigger_level must be one of: {}",
            valid_levels.join(", ")
        ));
    }

    sqlx::query(
        "UPDATE simulation_preferences
         SET trigger_level = ?, min_cost_threshold_usd = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = 1",
    )
    .bind(&trigger_level)
    .bind(min_cost_threshold_usd)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}
