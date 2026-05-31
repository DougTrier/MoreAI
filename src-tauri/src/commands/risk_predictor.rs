// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/risk_predictor.rs — Pre-Execution Risk Predictor
//! ==========================================================
//! Assesses risk before multi-step or high-cost workflow execution.
//! Checks VRAM headroom, model availability, policy gates, historical
//! failure rates, and cost estimates. Returns a risk score + mitigation list.
//! Stores each assessment in risk_assessment_history for trend analysis.
//! Local-first — all risk signals come from local state.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RiskFactor {
    pub category: String,
    pub severity: String, // low | medium | high | critical
    pub description: String,
    pub mitigation: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct RiskAssessment {
    pub id: String,
    pub workflow_id: Option<String>,
    pub plan_json: Option<String>,
    pub overall_risk_score: f64, // 0.0 = safe, 1.0 = critical
    pub risk_level: String,      // low | medium | high | critical
    pub factors: Vec<RiskFactor>,
    pub recommended_action: String,
    pub estimated_cost_usd: f64,
    pub estimated_duration_secs: u64,
    pub assessed_at: String,
    pub outcome: Option<String>, // null until run completes
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RiskAssessmentInput {
    pub workflow_id: Option<String>,
    pub plan_json: Option<String>,
    pub model_ids: Vec<String>,
    pub estimated_steps: Option<u32>,
    pub estimated_tokens: Option<u64>,
    pub task_type: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct RiskHistoryRow {
    pub id: Option<String>,
    pub workflow_id: Option<String>,
    pub overall_risk_score: f64,
    pub risk_level: String,
    pub factors_json: String,
    pub recommended_action: String,
    pub estimated_cost_usd: f64,
    pub estimated_duration_secs: i64,
    pub assessed_at: String,
    pub outcome: Option<String>,
}

fn score_to_level(score: f64) -> &'static str {
    if score < 0.25 {
        "low"
    } else if score < 0.55 {
        "medium"
    } else if score < 0.80 {
        "high"
    } else {
        "critical"
    }
}

/// Run a risk assessment before executing a workflow plan.
#[tauri::command]
pub async fn assess_pre_execution_risk(
    state: State<'_, AppState>,
    input: RiskAssessmentInput,
) -> Result<RiskAssessment, String> {
    let pool = &*state.pool;
    let mut factors: Vec<RiskFactor> = Vec::new();
    let mut risk_score = 0.0_f64;

    // Signal 1: Model availability — are all requested models registered and enabled?
    let model_count = input.model_ids.len();
    if model_count == 0 {
        factors.push(RiskFactor {
            category: "model_availability".to_string(),
            severity: "critical".to_string(),
            description: "No models specified for this workflow.".to_string(),
            mitigation: Some("Add at least one model in the AI tab.".to_string()),
        });
        risk_score += 0.6;
    } else {
        for mid in &input.model_ids {
            let enabled: Option<bool> =
                sqlx::query_scalar!("SELECT enabled FROM models WHERE id = ?", mid)
                    .fetch_optional(pool)
                    .await
                    .map_err(|e| e.to_string())?
                    .map(|v: i64| v != 0);

            match enabled {
                None => {
                    factors.push(RiskFactor {
                        category: "model_availability".to_string(),
                        severity: "high".to_string(),
                        description: format!(
                            "Model '{mid}' is not registered in the Model Registry."
                        ),
                        mitigation: Some("Add the model in the AI tab before running.".to_string()),
                    });
                    risk_score += 0.3;
                }
                Some(false) => {
                    factors.push(RiskFactor {
                        category: "model_availability".to_string(),
                        severity: "medium".to_string(),
                        description: format!("Model '{mid}' is disabled. It will be skipped."),
                        mitigation: Some("Enable the model in the AI tab.".to_string()),
                    });
                    risk_score += 0.1;
                }
                Some(true) => {}
            }
        }
    }

    // Signal 2: Historical failure rate for these models
    for mid in &input.model_ids {
        let row = sqlx::query!(
            r#"SELECT
                 CAST(COUNT(*) AS REAL) as total,
                 CAST(SUM(CASE WHEN status = 'error' THEN 1.0 ELSE 0.0 END) AS REAL) as errors
               FROM execution_metrics
               WHERE model_id = ? AND start_ts > datetime('now', '-7 days')"#,
            mid
        )
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

        if let Some(r) = row {
            let total: f64 = r.total;
            let errors: f64 = r.errors.unwrap_or(0.0);
            if total >= 5.0 {
                let failure_rate = errors / total;
                if failure_rate > 0.3 {
                    factors.push(RiskFactor {
                        category: "historical_reliability".to_string(),
                        severity: if failure_rate > 0.6 { "high" } else { "medium" }.to_string(),
                        description: format!("Model '{mid}' has a {:.0}% error rate over the last 7 days ({} of {total:.0} runs).", failure_rate * 100.0, errors as u32),
                        mitigation: Some("Consider a backup model or increase retry count.".to_string()),
                    });
                    risk_score += failure_rate * 0.4;
                }
            }
        }
    }

    // Signal 3: Cost estimate
    let estimated_tokens = input.estimated_tokens.unwrap_or(2000);
    let estimated_steps = input.estimated_steps.unwrap_or(1) as u64;
    let cost_per_1k = 0.002_f64; // conservative default
    let estimated_cost = (estimated_tokens as f64 / 1000.0) * cost_per_1k * estimated_steps as f64;
    if estimated_cost > 2.0 {
        factors.push(RiskFactor {
            category: "cost".to_string(),
            severity: "medium".to_string(),
            description: format!("Estimated cost is ${estimated_cost:.2}. Review before running."),
            mitigation: Some("Use a cheaper model or reduce context window size.".to_string()),
        });
        risk_score += 0.1;
    }

    // Signal 4: Active policy blocks
    let blocked_policies: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM governance_policies WHERE is_active = 1 AND action = 'block'"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .unwrap_or(0);

    if blocked_policies > 0 {
        factors.push(RiskFactor {
            category: "policy".to_string(),
            severity: "low".to_string(),
            description: format!("{blocked_policies} block-level governance policies are active and will be enforced."),
            mitigation: None,
        });
    }

    // Clamp and derive level
    let final_score = risk_score.clamp(0.0, 1.0);
    let risk_level = score_to_level(final_score).to_string();

    let recommended_action = match risk_level.as_str() {
        "critical" => "Do not run. Resolve all critical issues first.".to_string(),
        "high" => {
            "Review warnings before running. Consider a test run with a single step.".to_string()
        }
        "medium" => "Proceed with caution. Monitor the first few steps.".to_string(),
        _ => "Safe to run.".to_string(),
    };

    let estimated_duration_secs = estimated_steps * 15;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let id = uuid::Uuid::new_v4().to_string();

    let factors_json = serde_json::to_string(&factors).unwrap_or_else(|_| "[]".to_string());
    let duration_secs_i64 = estimated_duration_secs as i64;
    sqlx::query!(
        r#"INSERT INTO risk_assessment_history
           (id, workflow_id, overall_risk_score, risk_level, factors_json, recommended_action,
            estimated_cost_usd, estimated_duration_secs, assessed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
        id,
        input.workflow_id,
        final_score,
        risk_level,
        factors_json,
        recommended_action,
        estimated_cost,
        duration_secs_i64,
        now
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(RiskAssessment {
        id,
        workflow_id: input.workflow_id,
        plan_json: input.plan_json,
        overall_risk_score: final_score,
        risk_level,
        factors,
        recommended_action,
        estimated_cost_usd: estimated_cost,
        estimated_duration_secs,
        assessed_at: now,
        outcome: None,
    })
}

#[tauri::command]
pub async fn get_risk_history(
    state: State<'_, AppState>,
    workflow_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<RiskAssessment>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50).min(200);

    let rows: Vec<RiskHistoryRow> = if let Some(ref wid) = workflow_id {
        sqlx::query_as!(RiskHistoryRow,
            r#"SELECT id, workflow_id, overall_risk_score, risk_level, factors_json,
                      recommended_action, estimated_cost_usd, estimated_duration_secs,
                      assessed_at, outcome
               FROM risk_assessment_history WHERE workflow_id = ? ORDER BY assessed_at DESC LIMIT ?"#,
            wid, lim)
        .fetch_all(pool).await.map_err(|e| e.to_string())?
    } else {
        sqlx::query_as!(
            RiskHistoryRow,
            r#"SELECT id, workflow_id, overall_risk_score, risk_level, factors_json,
                      recommended_action, estimated_cost_usd, estimated_duration_secs,
                      assessed_at, outcome
               FROM risk_assessment_history ORDER BY assessed_at DESC LIMIT ?"#,
            lim
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    rows.iter()
        .map(|r| {
            let factors: Vec<RiskFactor> =
                serde_json::from_str(&r.factors_json).unwrap_or_default();
            Ok(RiskAssessment {
                id: r.id.clone().unwrap_or_default(),
                workflow_id: r.workflow_id.clone(),
                plan_json: None,
                overall_risk_score: r.overall_risk_score,
                risk_level: r.risk_level.clone(),
                factors,
                recommended_action: r.recommended_action.clone(),
                estimated_cost_usd: r.estimated_cost_usd,
                estimated_duration_secs: r.estimated_duration_secs as u64,
                assessed_at: r.assessed_at.clone(),
                outcome: r.outcome.clone(),
            })
        })
        .collect()
}

/// Record the actual outcome of a run so the predictor can calibrate accuracy.
#[tauri::command]
pub async fn record_risk_outcome(
    state: State<'_, AppState>,
    assessment_id: String,
    outcome: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!(
        "UPDATE risk_assessment_history SET outcome = ? WHERE id = ?",
        outcome,
        assessment_id
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ─── I0 Wiring: CLI Bus Stage 5 ──────────────────────────────────────────────

/// Lightweight synchronous CLI command risk scorer for the governance pipeline.
/// Replaces the inline `score_risk()` heuristic in `cli_bus::run_governance_pipeline()`
/// Stage 5 so this module is the single source of truth for both CLI-level and
/// workflow-level risk assessment.
///
/// Returns a string level so this function has no dependency on cli_bus types.
/// The caller (cli_bus Stage 5) converts the string back to `RiskLevel`.
///
/// `trust_domain` is the lowercase snake_case domain: "internal" | "operator" |
/// "external" | "p2p" | "federated".
///
/// Rules (in priority order):
/// 1. `shell:exec` → "high"
/// 2. `fs:delete` → "high"
/// 3. external/p2p/federated + `fs:write` → "high" (untrusted write)
/// 4. `net:*` → "medium"
/// 5. `fs:write` → "medium"
/// 6. Otherwise → "low"
pub fn score_cli_command(permissions: &[String], trust_domain: &str) -> &'static str {
    if permissions.iter().any(|p| p == "shell:exec") {
        return "high";
    }
    if permissions.iter().any(|p| p.starts_with("fs:delete")) {
        return "high";
    }
    if matches!(trust_domain, "external" | "p2p" | "federated")
        && permissions.iter().any(|p| p.starts_with("fs:write"))
    {
        return "high";
    }
    if permissions.iter().any(|p| p.starts_with("net:")) {
        return "medium";
    }
    if permissions.iter().any(|p| p.starts_with("fs:write")) {
        return "medium";
    }
    "low"
}
