// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! commands/explainability.rs — Phase 6 Task 11: Operational Explainability
//! ==========================================================================
//! Prevents the system from becoming a dangerous black box. Every adaptive
//! governance decision must have a human-readable justification. If a justification
//! cannot be generated, the system defaults to the strictest governance tier.
//!
//! Components:
//!   • ExplainabilityLogger: records why every autonomic decision was made
//!   • Justification tags: deterministic reason strings for all state changes
//!   • Governance Audit Dashboard: "Why was replay skipped? Why was a branch throttled?"
//!   • Comprehensibility Gate: incomprehensible decision → strictest tier
//!
//! Feeds from: replay engine (Task 4), confidence scorer (Task 6),
//!             resource governor (Task 9), causal attribution (Task 10).
//! AI-11 compliance: system must explain every adaptive decision in plain language.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ExplainabilityEntry {
    pub id: String,
    pub decision_id: String,
    pub decision_type: String,
    pub actor: String,
    pub justification: String,
    pub evidence: serde_json::Value,
    pub governance_tier: String,
    pub comprehensible: bool,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct JustificationRequest {
    pub decision_id: String,
    pub decision_type: String,
    pub actor: Option<String>,
    pub evidence: serde_json::Value,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AuditDashboardData {
    pub total_decisions: i64,
    pub comprehensible: i64,
    pub incomprehensible: i64,
    pub comprehensibility_rate: f64,
    pub tier_distribution: std::collections::HashMap<String, i64>,
    pub top_decision_types: Vec<(String, i64)>,
    pub recent_incomprehensible: Vec<ExplainabilityEntry>,
}

/// Governance tier hierarchy — incomprehensible decisions escalate to maximum.
const TIER_ORDER: &[&str] = &["minimal", "standard", "elevated", "maximum"];

fn tier_index(tier: &str) -> usize {
    TIER_ORDER.iter().position(|&t| t == tier).unwrap_or(1)
}

/// Task 11.2: Generate a deterministic justification tag for a decision type + evidence.
/// Returns (justification_text, governance_tier, is_comprehensible).
pub fn generate_justification(
    decision_type: &str,
    evidence: &serde_json::Value,
) -> (String, String, bool) {
    let tier;
    let text;

    match decision_type {
        "replay_skip" => {
            let reason = evidence["reason"].as_str().unwrap_or("no pending traces");
            tier = "minimal";
            text = format!(
                "Replay skipped: {}. Background replay is deferred when no qualifying traces are available or resource pressure is high.",
                reason
            );
        }
        "branch_throttle" => {
            let vram = evidence["vram_pct"].as_f64().unwrap_or(0.0);
            let model = evidence["throttle_model"]
                .as_str()
                .unwrap_or("smaller model");
            tier = if vram > 90.0 { "elevated" } else { "standard" };
            text = format!(
                "Branch throttled: VRAM usage {:.1}% exceeded threshold. Rerouted to '{}' to prevent OOM. Low-priority swarm branches paused.",
                vram, model
            );
        }
        "confidence_decay" => {
            let trace_id = evidence["trace_id"].as_str().unwrap_or("unknown");
            let age_days = evidence["age_days"].as_f64().unwrap_or(0.0);
            let new_score = evidence["new_score"].as_f64().unwrap_or(0.0);
            tier = "minimal";
            text = format!(
                "Confidence decay applied to trace {}: {:.0} days old, new score {:.2}. Older traces lose weight unless replay-reinforced.",
                trace_id, age_days, new_score
            );
        }
        "governance_tier_change" => {
            let from = evidence["from_tier"].as_str().unwrap_or("standard");
            let to = evidence["to_tier"].as_str().unwrap_or("elevated");
            let trigger = evidence["trigger"]
                .as_str()
                .unwrap_or("risk threshold exceeded");
            tier = to;
            let from_idx = tier_index(from);
            let to_idx = tier_index(to);
            text = format!(
                "Governance tier {} from '{}' to '{}': {}. {} scrutiny applied to all execution decisions.",
                if to_idx > from_idx { "elevated" } else { "reduced" },
                from, to, trigger,
                if to_idx > from_idx { "Increased" } else { "Decreased" }
            );
        }
        "budget_extension" => {
            let session = evidence["session_id"].as_str().unwrap_or("unknown");
            let consumed = evidence["consumed_tokens"].as_i64().unwrap_or(0);
            let budget = evidence["budget_tokens"].as_i64().unwrap_or(0);
            let decision = evidence["decision"].as_str().unwrap_or("approved");
            tier = if decision == "denied" {
                "elevated"
            } else {
                "standard"
            };
            text = format!(
                "Budget extension {} for session {}: consumed {}/{} tokens. {}",
                decision,
                session,
                consumed,
                budget,
                if decision == "denied" {
                    "Session rolled back to last checkpoint."
                } else {
                    "Execution continues with extended budget."
                }
            );
        }
        "resource_block" => {
            let metric = evidence["metric"].as_str().unwrap_or("resource");
            let value = evidence["value"].as_f64().unwrap_or(0.0);
            let limit = evidence["limit"].as_f64().unwrap_or(0.0);
            tier = "maximum";
            text = format!(
                "Execution blocked: {} {:.1} exceeded hard limit {:.1}. No new agents dispatched until pressure subsides.",
                metric, value, limit
            );
        }
        "nondeterminism_flag" => {
            let step_type = evidence["step_type"].as_str().unwrap_or("unknown");
            let variance = evidence["variance_score"].as_f64().unwrap_or(0.0);
            tier = "standard";
            text = format!(
                "Non-determinism detected in step type '{}' (variance {:.2}). This pattern flagged in KG; optimizer will downweight fragile paths.",
                step_type, variance
            );
        }
        "security_block" => {
            let pattern = evidence["pattern_type"].as_str().unwrap_or("unknown");
            let severity = evidence["severity"].as_str().unwrap_or("error");
            tier = "maximum";
            text = format!(
                "Security pre-flight blocked execution: {} vulnerability pattern '{}' detected in output.",
                severity, pattern
            );
        }
        _ => {
            // Task 11.4: Comprehensibility Gate — unknown decision type → maximum tier.
            tier = "maximum";
            text = format!(
                "INCOMPREHENSIBLE DECISION: type '{}' has no registered justification template. \
                 Defaulting to maximum governance tier as per comprehensibility gate (AI-11).",
                decision_type
            );
            return (text, tier.to_string(), false);
        }
    }

    (text, tier.to_string(), true)
}

/// Task 11.1: Log an explainability entry for an adaptive decision.
/// Called by all other Phase 6 modules when making governance-relevant decisions.
#[tauri::command]
pub async fn log_decision(
    state: State<'_, AppState>,
    request: JustificationRequest,
) -> Result<ExplainabilityEntry, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let id = uuid::Uuid::new_v4().to_string();
    let actor = request.actor.unwrap_or_else(|| "system".to_string());

    let (justification, governance_tier, comprehensible) =
        generate_justification(&request.decision_type, &request.evidence);

    let evidence_json = serde_json::to_string(&request.evidence).map_err(|e| e.to_string())?;
    let comp_i64: i64 = if comprehensible { 1 } else { 0 };

    sqlx::query(
        r#"INSERT INTO explainability_log
           (id, decision_id, decision_type, actor, justification, evidence,
            governance_tier, comprehensible, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
    )
    .bind(&id)
    .bind(&request.decision_id)
    .bind(&request.decision_type)
    .bind(&actor)
    .bind(&justification)
    .bind(&evidence_json)
    .bind(&governance_tier)
    .bind(comp_i64)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ExplainabilityEntry {
        id,
        decision_id: request.decision_id,
        decision_type: request.decision_type,
        actor,
        justification,
        evidence: request.evidence,
        governance_tier,
        comprehensible,
        created_at: now,
    })
}

/// Task 11.3: Build the Governance Audit Dashboard data.
/// Answers: Why was replay skipped? Why was a branch throttled? Why did confidence decay?
#[tauri::command]
pub async fn get_governance_audit_dashboard(
    state: State<'_, AppState>,
    period_hours: Option<i64>,
) -> Result<AuditDashboardData, String> {
    let pool = &*state.pool;
    let hours = period_hours.unwrap_or(24_i64);

    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM explainability_log WHERE created_at > datetime('now', ? || ' hours')",
    )
    .bind(format!("-{}", hours))
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let comprehensible: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM explainability_log WHERE comprehensible=1 AND created_at > datetime('now', ? || ' hours')",
    )
    .bind(format!("-{}", hours))
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let incomprehensible = total - comprehensible;

    // Tier distribution.
    let tier_rows = sqlx::query(
        r#"SELECT governance_tier, COUNT(*) as n
           FROM explainability_log
           WHERE created_at > datetime('now', ? || ' hours')
           GROUP BY governance_tier"#,
    )
    .bind(format!("-{}", hours))
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    use sqlx::Row;
    let mut tier_dist: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for r in &tier_rows {
        let tier: String = r.try_get("governance_tier").unwrap_or_default();
        let n: i64 = r.try_get("n").unwrap_or(0);
        tier_dist.insert(tier, n);
    }

    // Top decision types.
    let type_rows = sqlx::query(
        r#"SELECT decision_type, COUNT(*) as n
           FROM explainability_log
           WHERE created_at > datetime('now', ? || ' hours')
           GROUP BY decision_type ORDER BY n DESC LIMIT 5"#,
    )
    .bind(format!("-{}", hours))
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let top_types: Vec<(String, i64)> = type_rows
        .into_iter()
        .map(|r| {
            let t: String = r.try_get("decision_type").unwrap_or_default();
            let n: i64 = r.try_get("n").unwrap_or(0);
            (t, n)
        })
        .collect();

    // Recent incomprehensible entries.
    let incomp_rows = sqlx::query(
        r#"SELECT id, decision_id, decision_type, actor, justification, evidence,
                  governance_tier, comprehensible, created_at
           FROM explainability_log
           WHERE comprehensible=0 AND created_at > datetime('now', ? || ' hours')
           ORDER BY created_at DESC LIMIT 10"#,
    )
    .bind(format!("-{}", hours))
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let recent_incomprehensible: Vec<ExplainabilityEntry> = incomp_rows
        .into_iter()
        .map(|r| {
            let ev_str: String = r.try_get("evidence").unwrap_or_else(|_| "{}".to_string());
            ExplainabilityEntry {
                id: r.try_get("id").unwrap_or_default(),
                decision_id: r.try_get("decision_id").unwrap_or_default(),
                decision_type: r.try_get("decision_type").unwrap_or_default(),
                actor: r.try_get("actor").unwrap_or_default(),
                justification: r.try_get("justification").unwrap_or_default(),
                evidence: serde_json::from_str(&ev_str).unwrap_or_default(),
                governance_tier: r.try_get("governance_tier").unwrap_or_default(),
                comprehensible: r.try_get::<i64, _>("comprehensible").unwrap_or(1) == 1,
                created_at: r.try_get("created_at").unwrap_or_default(),
            }
        })
        .collect();

    Ok(AuditDashboardData {
        total_decisions: total,
        comprehensible,
        incomprehensible,
        comprehensibility_rate: if total > 0 {
            comprehensible as f64 / total as f64 * 100.0
        } else {
            100.0
        },
        tier_distribution: tier_dist,
        top_decision_types: top_types,
        recent_incomprehensible,
    })
}

/// Task 11.4: Comprehensibility gate check for a proposed decision.
/// If the decision type is unknown, returns the maximum governance tier.
#[tauri::command]
pub async fn comprehensibility_gate(
    decision_type: String,
    evidence: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let (justification, tier, comprehensible) = generate_justification(&decision_type, &evidence);

    Ok(serde_json::json!({
        "decision_type": decision_type,
        "justification": justification,
        "governance_tier": tier,
        "comprehensible": comprehensible,
        "tier_index": tier_index(&tier),
    }))
}

/// Get recent explainability log entries, optionally filtered by decision type.
#[tauri::command]
pub async fn get_explainability_log(
    state: State<'_, AppState>,
    decision_type: Option<String>,
    comprehensible_only: Option<bool>,
    limit: Option<i64>,
) -> Result<Vec<ExplainabilityEntry>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50_i64);

    let rows = sqlx::query(
        r#"SELECT id, decision_id, decision_type, actor, justification, evidence,
                  governance_tier, comprehensible, created_at
           FROM explainability_log
           ORDER BY created_at DESC LIMIT ?"#,
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let results: Vec<ExplainabilityEntry> = rows
        .into_iter()
        .filter_map(|r| {
            let dt: String = r.try_get("decision_type").ok()?;
            let comp: bool = r.try_get::<i64, _>("comprehensible").unwrap_or(1) == 1;

            if let Some(ref filter_dt) = decision_type {
                if &dt != filter_dt {
                    return None;
                }
            }
            if comprehensible_only.unwrap_or(false) && !comp {
                return None;
            }

            let ev_str: String = r.try_get("evidence").unwrap_or_else(|_| "{}".to_string());
            Some(ExplainabilityEntry {
                id: r.try_get("id").unwrap_or_default(),
                decision_id: r.try_get("decision_id").unwrap_or_default(),
                decision_type: dt,
                actor: r.try_get("actor").unwrap_or_default(),
                justification: r.try_get("justification").unwrap_or_default(),
                evidence: serde_json::from_str(&ev_str).unwrap_or_default(),
                governance_tier: r.try_get("governance_tier").unwrap_or_default(),
                comprehensible: comp,
                created_at: r.try_get("created_at").unwrap_or_default(),
            })
        })
        .collect();

    Ok(results)
}
