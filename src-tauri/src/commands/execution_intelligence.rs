// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/execution_intelligence.rs — Phase 24: Execution Intelligence Layer
//! =============================================================================
//! Diff, Simulate, Provenance, Confidence — turns the State Store from a
//! write-only audit log into a queryable, comparable, provable record.

use crate::AppState;
use hex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

// ─── 24A: Run Diff ────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct FieldDiff {
    pub field: String,
    pub value_a: Option<String>,
    pub value_b: Option<String>,
    pub changed: bool,
}

#[derive(Serialize)]
pub struct StepDiff {
    pub step_id: String,
    pub only_in: String, // "a" | "b" | "both"
    pub status_a: Option<String>,
    pub status_b: Option<String>,
    pub status_changed: bool,
}

#[derive(Serialize)]
pub struct RunDiff {
    pub run_id_a: String,
    pub run_id_b: String,
    pub header_diffs: Vec<FieldDiff>,
    pub step_diffs: Vec<StepDiff>,
    pub identical: bool,
}

#[tauri::command]
pub async fn diff_workflow_runs(
    state: State<'_, AppState>,
    run_id_a: String,
    run_id_b: String,
) -> Result<RunDiff, String> {
    let pool = &*state.pool;

    let row_a = sqlx::query(
        "SELECT run_id, status, execution_profile, cost_cents_actual,
                compilation_hash, model_fingerprint_hash
         FROM workflow_runs WHERE run_id=?",
    )
    .bind(&run_id_a)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("run {run_id_a} not found"))?;

    let row_b = sqlx::query(
        "SELECT run_id, status, execution_profile, cost_cents_actual,
                compilation_hash, model_fingerprint_hash
         FROM workflow_runs WHERE run_id=?",
    )
    .bind(&run_id_b)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("run {run_id_b} not found"))?;

    use sqlx::Row;
    let get = |row: &sqlx::sqlite::SqliteRow, col: &str| -> Option<String> {
        row.try_get::<String, _>(col)
            .ok()
            .or_else(|| row.try_get::<Option<String>, _>(col).ok().flatten())
    };

    let compare = |field: &str, a: Option<String>, b: Option<String>| -> FieldDiff {
        let changed = a != b;
        FieldDiff {
            field: field.to_string(),
            value_a: a,
            value_b: b,
            changed,
        }
    };

    let header_diffs = vec![
        compare("status", get(&row_a, "status"), get(&row_b, "status")),
        compare(
            "execution_profile",
            get(&row_a, "execution_profile"),
            get(&row_b, "execution_profile"),
        ),
        compare(
            "cost_cents_actual",
            get(&row_a, "cost_cents_actual"),
            get(&row_b, "cost_cents_actual"),
        ),
        compare(
            "compilation_hash",
            get(&row_a, "compilation_hash"),
            get(&row_b, "compilation_hash"),
        ),
        compare(
            "model_fingerprint",
            get(&row_a, "model_fingerprint_hash"),
            get(&row_b, "model_fingerprint_hash"),
        ),
    ];

    // Fetch steps for both runs
    let steps_a: Vec<(String, String)> = sqlx::query(
        "SELECT step_id, status FROM workflow_steps WHERE run_id=? ORDER BY step_order",
    )
    .bind(&run_id_a)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?
    .into_iter()
    .map(|r| {
        (
            r.try_get::<String, _>("step_id").unwrap_or_default(),
            r.try_get::<String, _>("status").unwrap_or_default(),
        )
    })
    .collect();

    let steps_b: Vec<(String, String)> = sqlx::query(
        "SELECT step_id, status FROM workflow_steps WHERE run_id=? ORDER BY step_order",
    )
    .bind(&run_id_b)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?
    .into_iter()
    .map(|r| {
        (
            r.try_get::<String, _>("step_id").unwrap_or_default(),
            r.try_get::<String, _>("status").unwrap_or_default(),
        )
    })
    .collect();

    use std::collections::HashMap;
    let map_a: HashMap<String, String> = steps_a.into_iter().collect();
    let map_b: HashMap<String, String> = steps_b.into_iter().collect();

    let mut all_ids: Vec<String> = map_a.keys().chain(map_b.keys()).cloned().collect();
    all_ids.sort();
    all_ids.dedup();

    let step_diffs: Vec<StepDiff> = all_ids
        .into_iter()
        .map(|sid| {
            let sa = map_a.get(&sid).cloned();
            let sb = map_b.get(&sid).cloned();
            let only_in = match (&sa, &sb) {
                (Some(_), None) => "a",
                (None, Some(_)) => "b",
                _ => "both",
            };
            StepDiff {
                step_id: sid,
                status_changed: sa != sb,
                only_in: only_in.to_string(),
                status_a: sa,
                status_b: sb,
            }
        })
        .collect();

    let identical =
        header_diffs.iter().all(|d| !d.changed) && step_diffs.iter().all(|d| !d.status_changed);

    Ok(RunDiff {
        run_id_a,
        run_id_b,
        header_diffs,
        step_diffs,
        identical,
    })
}

// ─── 24B: Simulation ─────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct SimulationResult {
    pub simulation_id: String,
    pub est_cost_cents: f64,
    pub est_vram_mb: i64,
    pub est_duration_secs: i64,
    pub policy_violations: Vec<String>,
    pub approved: bool,
    pub notes: String,
}

#[tauri::command]
pub async fn simulate_execution(
    state: State<'_, AppState>,
    workflow_id: String,
    goal: String,
    model_ids: Vec<String>,
    branch_count: i64,
) -> Result<SimulationResult, String> {
    let pool = &*state.pool;

    // Estimate cost: look up pricing_prompt per model, assume 1000 tokens/branch
    const TOKENS_PER_BRANCH: f64 = 1000.0;
    let mut est_cost_cents: f64 = 0.0;
    let mut vram_total: i64 = 0;
    let mut policy_violations: Vec<String> = Vec::new();

    for model_id in &model_ids {
        let row = sqlx::query(
            "SELECT pricing_prompt, pricing_completion FROM openrouter_catalog WHERE id=?",
        )
        .bind(model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

        if let Some(r) = row {
            use sqlx::Row;
            let prompt_price: f64 = r
                .try_get::<Option<String>, _>("pricing_prompt")
                .ok()
                .flatten()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0.0);
            let compl_price: f64 = r
                .try_get::<Option<String>, _>("pricing_completion")
                .ok()
                .flatten()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0.0);
            // pricing is per-token; multiply by tokens and convert to cents
            est_cost_cents +=
                (prompt_price + compl_price) * TOKENS_PER_BRANCH * branch_count as f64 * 100.0;
        } else {
            // Local/Ollama model: estimate ~4 GB VRAM per model
            vram_total += 4096;
        }
    }

    // Rough duration: 30s per branch, sequential estimate (actual = parallel / max_concurrent)
    let est_duration_secs = branch_count * 30;

    // Policy check: cost ceiling from governance_policies
    let ceiling_row =
        sqlx::query("SELECT value FROM governance_policies WHERE key='cost_ceiling_cents' LIMIT 1")
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;

    if let Some(r) = ceiling_row {
        use sqlx::Row;
        let ceiling: f64 = r
            .try_get::<String, _>("value")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0.0);
        if ceiling > 0.0 && est_cost_cents > ceiling {
            policy_violations.push(format!(
                "Estimated cost {:.2}¢ exceeds ceiling {:.2}¢",
                est_cost_cents, ceiling
            ));
        }
    }

    if model_ids.len() > 10 {
        policy_violations.push(format!(
            "Requested {} models; recommended max is 10 for policy compliance",
            model_ids.len()
        ));
    }

    let approved = policy_violations.is_empty();
    let notes = if approved {
        "All pre-flight checks passed.".to_string()
    } else {
        format!("{} policy violation(s) detected.", policy_violations.len())
    };

    // Persist simulation record
    let sim_id = Uuid::new_v4().to_string();
    let model_ids_json = serde_json::to_string(&model_ids).unwrap_or_default();
    let violations_json = serde_json::to_string(&policy_violations).unwrap_or_default();
    let status = if approved { "approved" } else { "blocked" };

    sqlx::query(
        "INSERT INTO simulation_runs
         (id, workflow_id, goal, status, est_cost_cents, est_vram_mb,
          est_duration_secs, policy_violations, branch_count, model_ids, notes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(&sim_id)
    .bind(&workflow_id)
    .bind(&goal)
    .bind(status)
    .bind(est_cost_cents)
    .bind(vram_total)
    .bind(est_duration_secs)
    .bind(&violations_json)
    .bind(branch_count)
    .bind(&model_ids_json)
    .bind(&notes)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(SimulationResult {
        simulation_id: sim_id,
        est_cost_cents,
        est_vram_mb: vram_total,
        est_duration_secs,
        policy_violations,
        approved,
        notes,
    })
}

// ─── 24C: Provenance ─────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct ProvenanceNode {
    pub id: String,
    pub run_id: String,
    pub parent_id: Option<String>,
    pub node_type: String,
    pub label: String,
    pub model_id: Option<String>,
    pub model_name: Option<String>,
    pub input_hash: Option<String>,
    pub output_hash: Option<String>,
    pub created_at: String,
}

#[tauri::command]
pub async fn record_provenance_node(
    state: State<'_, AppState>,
    run_id: String,
    parent_id: Option<String>,
    node_type: String,
    label: String,
    model_id: Option<String>,
    model_name: Option<String>,
    input_hash: Option<String>,
    output_hash: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let node_id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO provenance_nodes
         (id, run_id, parent_id, node_type, label, model_id, model_name, input_hash, output_hash)
         VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .bind(&node_id)
    .bind(&run_id)
    .bind(&parent_id)
    .bind(&node_type)
    .bind(&label)
    .bind(&model_id)
    .bind(&model_name)
    .bind(&input_hash)
    .bind(&output_hash)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(node_id)
}

#[tauri::command]
pub async fn get_provenance_tree(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<Vec<ProvenanceNode>, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let rows = sqlx::query(
        "SELECT id, run_id, parent_id, node_type, label,
                model_id, model_name, input_hash, output_hash, created_at
         FROM provenance_nodes WHERE run_id=? ORDER BY created_at",
    )
    .bind(&run_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| ProvenanceNode {
            id: r.try_get("id").unwrap_or_default(),
            run_id: r.try_get("run_id").unwrap_or_default(),
            parent_id: r.try_get("parent_id").ok().flatten(),
            node_type: r.try_get("node_type").unwrap_or_default(),
            label: r.try_get("label").unwrap_or_default(),
            model_id: r.try_get("model_id").ok().flatten(),
            model_name: r.try_get("model_name").ok().flatten(),
            input_hash: r.try_get("input_hash").ok().flatten(),
            output_hash: r.try_get("output_hash").ok().flatten(),
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect())
}

// ─── 24D: Confidence Score ────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct ConfidenceScore {
    pub id: String,
    pub run_id: String,
    pub validation_pass_rate: f64,
    pub quality_gate_score: f64,
    pub model_agreement: f64,
    pub retry_penalty: f64,
    pub policy_violations: i64,
    pub final_score: f64,
    pub computation_hash: String,
    pub created_at: String,
}

/// Deterministic confidence score — derived purely from execution evidence,
/// never from model-generated text.
///
/// Formula:
///   score = (validation_pass_rate * 0.35 + quality_gate_score * 0.30
///            + model_agreement * 0.20 + retry_health * 0.10
///            + policy_health * 0.05) * 100
///
/// computation_hash = SHA-256 of all inputs, so the result is reproducible.
#[tauri::command]
pub async fn compute_confidence_score(
    state: State<'_, AppState>,
    run_id: String,
    validation_pass_rate: f64,
    quality_gate_score: f64,
    model_agreement: f64,
    retry_count: i64,
    policy_violations: i64,
) -> Result<ConfidenceScore, String> {
    let pool = &*state.pool;

    let retry_health = 1.0_f64 - (retry_count as f64 / 5.0_f64).min(1.0);
    let policy_health = 1.0_f64 - (policy_violations as f64 / 3.0_f64).min(1.0);

    let final_score = (validation_pass_rate * 0.35
        + quality_gate_score * 0.30
        + model_agreement * 0.20
        + retry_health * 0.10
        + policy_health * 0.05)
        * 100.0;

    let retry_penalty = 1.0 - retry_health;

    // Deterministic hash of all inputs
    let hash_input = format!(
        "{}:{}:{}:{}:{}:{}",
        run_id,
        validation_pass_rate,
        quality_gate_score,
        model_agreement,
        retry_count,
        policy_violations
    );
    let mut hasher = Sha256::new();
    hasher.update(hash_input.as_bytes());
    let computation_hash = hex::encode(hasher.finalize());

    let score_id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT OR REPLACE INTO confidence_scores
         (id, run_id, validation_pass_rate, quality_gate_score, model_agreement,
          retry_penalty, policy_violations, final_score, computation_hash)
         VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .bind(&score_id)
    .bind(&run_id)
    .bind(validation_pass_rate)
    .bind(quality_gate_score)
    .bind(model_agreement)
    .bind(retry_penalty)
    .bind(policy_violations)
    .bind(final_score)
    .bind(&computation_hash)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    let row = sqlx::query(
        "SELECT id, run_id, validation_pass_rate, quality_gate_score, model_agreement,
                retry_penalty, policy_violations, final_score, computation_hash, created_at
         FROM confidence_scores WHERE id=?",
    )
    .bind(&score_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(ConfidenceScore {
        id: row.try_get("id").unwrap_or_default(),
        run_id: row.try_get("run_id").unwrap_or_default(),
        validation_pass_rate: row.try_get("validation_pass_rate").unwrap_or(0.0),
        quality_gate_score: row.try_get("quality_gate_score").unwrap_or(0.0),
        model_agreement: row.try_get("model_agreement").unwrap_or(0.0),
        retry_penalty: row.try_get("retry_penalty").unwrap_or(0.0),
        policy_violations: row.try_get("policy_violations").unwrap_or(0),
        final_score: row.try_get("final_score").unwrap_or(0.0),
        computation_hash: row.try_get("computation_hash").unwrap_or_default(),
        created_at: row.try_get("created_at").unwrap_or_default(),
    })
}

#[tauri::command]
pub async fn get_confidence_score(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<Option<ConfidenceScore>, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT id, run_id, validation_pass_rate, quality_gate_score, model_agreement,
                retry_penalty, policy_violations, final_score, computation_hash, created_at
         FROM confidence_scores WHERE run_id=?",
    )
    .bind(&run_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(row.map(|r| ConfidenceScore {
        id: r.try_get("id").unwrap_or_default(),
        run_id: r.try_get("run_id").unwrap_or_default(),
        validation_pass_rate: r.try_get("validation_pass_rate").unwrap_or(0.0),
        quality_gate_score: r.try_get("quality_gate_score").unwrap_or(0.0),
        model_agreement: r.try_get("model_agreement").unwrap_or(0.0),
        retry_penalty: r.try_get("retry_penalty").unwrap_or(0.0),
        policy_violations: r.try_get("policy_violations").unwrap_or(0),
        final_score: r.try_get("final_score").unwrap_or(0.0),
        computation_hash: r.try_get("computation_hash").unwrap_or_default(),
        created_at: r.try_get("created_at").unwrap_or_default(),
    }))
}
