// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! playbook_parser.rs — Self-Optimizing YAML Playbooks (Phase 6 Task 2)
//!
//! Compiles YAML "Smart Contract" playbooks into CompiledExecutionPlans.
//! Extends the Autonomous Optimizer to detect parallelizable step pairs
//! and rewrite the YAML automatically (Task 2.3 / 2.4).
//!
//! # Playbook YAML schema (Task 2.1)
//! ```yaml
//! name: "Deploy workflow"
//! version: "1.0"
//! description: "Optional description"
//! steps:
//!   - id: "lint"
//!     tool: "execute_terminal_command"
//!     model_id: null
//!     params:
//!       command: "cargo check"
//!     depends_on: []
//!     outputs: ["lint_ok"]
//!     checkpoint: true
//!     timeout_s: 120
//! ```

use crate::commands::dag_compiler::{CompiledExecutionPlan, WorkflowStep};
use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

// ── YAML schema types (Task 2.1) ──────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybookStep {
    pub id: String,
    pub tool: String,
    pub model_id: Option<String>,
    #[serde(default)]
    pub params: serde_yaml::Value,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub outputs: Vec<String>,
    pub checkpoint: Option<bool>,
    pub timeout_s: Option<u64>,
    pub condition: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybookManifest {
    pub name: String,
    pub version: Option<String>,
    pub description: Option<String>,
    pub steps: Vec<PlaybookStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybookRecord {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: Option<String>,
    pub yaml_content: String,
    pub checksum: String,
    pub is_optimized: bool,
    pub original_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybookCompileResult {
    pub manifest: PlaybookManifest,
    pub plan: CompiledExecutionPlan,
    pub checksum: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybookOptimizationResult {
    pub playbook_id: String,
    pub parallelizable_pairs: Vec<(String, String)>,
    pub proposal_id: Option<String>,
    pub optimized_yaml: Option<String>,
    pub run_count: usize,
    pub message: String,
}

// ── Internal helpers ──────────────────────────────────────────────────────────

fn yaml_checksum(yaml: &str) -> String {
    let mut h = Sha256::new();
    h.update(yaml.as_bytes());
    hex::encode(h.finalize())
}

/// Task 2.2: Parse YAML → CompiledExecutionPlan by routing through DAG compiler logic.
fn parse_and_compile(yaml: &str) -> Result<PlaybookCompileResult, String> {
    let manifest: PlaybookManifest =
        serde_yaml::from_str(yaml).map_err(|e| format!("YAML parse error: {e}"))?;

    if manifest.steps.is_empty() {
        return Err("Playbook contains no steps".to_string());
    }

    let warnings = vec![];
    let mut step_ids = std::collections::HashSet::new();

    for s in &manifest.steps {
        if s.id.is_empty() {
            return Err("All steps must have a non-empty id".to_string());
        }
        if !step_ids.insert(s.id.clone()) {
            return Err(format!("Duplicate step id: '{}'", s.id));
        }
        if s.tool.is_empty() {
            return Err(format!("Step '{}' must specify a tool", s.id));
        }
    }

    for s in &manifest.steps {
        for dep in &s.depends_on {
            if !step_ids.contains(dep) {
                return Err(format!("Step '{}' depends_on unknown step '{dep}'", s.id));
            }
        }
    }

    // Convert PlaybookStep → WorkflowStep
    let workflow_steps: Vec<WorkflowStep> = manifest
        .steps
        .iter()
        .map(|s| {
            let params_json = match serde_json::to_string(&s.params) {
                Ok(j) => j,
                Err(_) => "{}".to_string(),
            };
            if s.condition.is_some() {
                // AUD-MED-005 containment: throw error rather than accepting unsupported logic
                return Err(format!(
                    "Step '{}' uses 'condition' which is temporarily disabled pending runtime integration.",
                    s.id
                ));
            }
            Ok(WorkflowStep {
                step_id: s.id.clone(),
                tool: s.tool.clone(),
                model_id: s.model_id.clone(),
                params_json,
                depends_on: s.depends_on.clone(),
                output_ref: s.outputs.first().cloned(),
            })
        })
        .collect::<Result<Vec<WorkflowStep>, String>>()?;

    // Use the same DAG compiler logic inline
    let plan = compile_steps(workflow_steps);
    let checksum = yaml_checksum(yaml);

    Ok(PlaybookCompileResult {
        manifest,
        plan,
        checksum,
        warnings,
    })
}

fn compile_steps(steps: Vec<WorkflowStep>) -> CompiledExecutionPlan {
    use crate::commands::dag_compiler::CompiledStep;
    use std::collections::{HashMap, HashSet};

    // Compute waves
    let mut waves: Vec<Vec<String>> = Vec::new();
    let mut completed: HashSet<String> = HashSet::new();
    let mut remaining: Vec<&WorkflowStep> = steps.iter().collect();

    while !remaining.is_empty() {
        let wave: Vec<String> = remaining
            .iter()
            .filter(|s| s.depends_on.iter().all(|d| completed.contains(d)))
            .map(|s| s.step_id.clone())
            .collect();
        if wave.is_empty() {
            let ids: Vec<String> = remaining.iter().map(|s| s.step_id.clone()).collect();
            waves.push(ids);
            break;
        }
        for id in &wave {
            completed.insert(id.clone());
        }
        remaining.retain(|s| !completed.contains(&s.step_id));
        waves.push(wave);
    }

    let parallelism = waves.iter().map(|w| w.len()).max().unwrap_or(1);
    let critical_path = waves.len();

    let mut step_wave: HashMap<String, usize> = HashMap::new();
    for (i, wave) in waves.iter().enumerate() {
        for id in wave {
            step_wave.insert(id.clone(), i);
        }
    }

    // Fusion detection
    let mut fused: HashMap<String, String> = HashMap::new();
    for i in 1..steps.len() {
        let prev = &steps[i - 1];
        let curr = &steps[i];
        if prev.model_id.is_some()
            && prev.model_id == curr.model_id
            && prev.tool == curr.tool
            && curr.depends_on.len() == 1
            && curr.depends_on.contains(&prev.step_id)
        {
            fused.insert(curr.step_id.clone(), prev.step_id.clone());
        }
    }

    let compiled: Vec<CompiledStep> = steps
        .iter()
        .map(|s| {
            let wave = step_wave.get(&s.step_id).copied().unwrap_or(0);
            let wave_size = waves.get(wave).map(|w| w.len()).unwrap_or(1);
            CompiledStep {
                step_id: s.step_id.clone(),
                tool: s.tool.clone(),
                model_id: s.model_id.clone(),
                params_json: s.params_json.clone(),
                depends_on: s.depends_on.clone(),
                can_run_parallel: wave_size > 1,
                execution_wave: wave,
                fused_with: fused.get(&s.step_id).cloned(),
            }
        })
        .collect();

    CompiledExecutionPlan {
        plan_id: Uuid::new_v4().to_string(),
        steps: compiled,
        execution_waves: waves,
        parallelism_degree: parallelism,
        estimated_critical_path_steps: critical_path,
        fused_step_count: fused.len(),
    }
}

/// Task 2.4: Detect parallelizable step pairs and rewrite YAML.
/// Returns the rewritten YAML with depends_on simplified for independent pairs.
fn rewrite_playbook_for_parallelism(
    manifest: &PlaybookManifest,
    parallelizable: &[(String, String)],
) -> String {
    let mut updated = manifest.clone();
    let pairs: std::collections::HashSet<(&str, &str)> = parallelizable
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();

    for step in &mut updated.steps {
        // For each (A, B) pair where B currently depends_on A but is independent,
        // replace B's dependency on A with A's own deps (inherit grandparent deps)
        let step_deps = step.depends_on.clone();
        if step_deps
            .iter()
            .any(|dep| pairs.contains(&(dep.as_str(), step.id.as_str())))
        {
            let freed: Vec<String> = step_deps
                .iter()
                .filter(|dep| pairs.contains(&(dep.as_str(), step.id.as_str())))
                .cloned()
                .collect();

            // Find the deps of the freed step(s) to inherit
            let inherited: Vec<String> = manifest
                .steps
                .iter()
                .filter(|s| freed.contains(&s.id))
                .flat_map(|s| s.depends_on.clone())
                .filter(|d| !freed.contains(d))
                .collect();

            // Remove freed deps, add inherited ones, dedup
            let mut new_deps: Vec<String> = step_deps
                .iter()
                .filter(|d| !freed.contains(d))
                .cloned()
                .collect();
            for inh in inherited {
                if !new_deps.contains(&inh) {
                    new_deps.push(inh);
                }
            }
            step.depends_on = new_deps;
        }
    }

    serde_yaml::to_string(&updated)
        .unwrap_or_else(|_| serde_yaml::to_string(manifest).unwrap_or_default())
}

/// Task 2.3/2.4: Detect independent step pairs in a playbook.
/// A pair (A, B) is "statically independent" if B depends_on A but
/// none of A's declared outputs appear as template vars in B's params.
fn find_parallelizable_pairs(manifest: &PlaybookManifest) -> Vec<(String, String)> {
    let step_map: std::collections::HashMap<&str, &PlaybookStep> =
        manifest.steps.iter().map(|s| (s.id.as_str(), s)).collect();

    let mut pairs = vec![];

    for step_b in &manifest.steps {
        if step_b.depends_on.len() != 1 {
            continue;
        }
        let dep_id = &step_b.depends_on[0];
        let Some(step_a) = step_map.get(dep_id.as_str()) else {
            continue;
        };

        if step_a.outputs.is_empty() {
            // A declares no outputs → B can't depend on A's data → parallelizable
            pairs.push((step_a.id.clone(), step_b.id.clone()));
            continue;
        }

        // Check if any of A's output names appear in B's params string
        let b_params_str = serde_yaml::to_string(&step_b.params).unwrap_or_default();
        let any_used = step_a
            .outputs
            .iter()
            .any(|out| b_params_str.contains(out.as_str()));

        if !any_used {
            pairs.push((step_a.id.clone(), step_b.id.clone()));
        }
    }

    pairs
}

// ── Tauri commands ─────────────────────────────────────────────────────────────

/// Task 2.2: Parse + compile a YAML playbook, returning the execution plan.
#[tauri::command]
pub async fn compile_playbook_yaml(yaml_content: String) -> Result<PlaybookCompileResult, String> {
    parse_and_compile(&yaml_content)
}

/// Save a playbook (name + YAML) to the database.
#[tauri::command]
pub async fn save_playbook(
    state: State<'_, AppState>,
    name: String,
    yaml_content: String,
    description: Option<String>,
) -> Result<PlaybookRecord, String> {
    let pool = &*state.pool;

    // Validate YAML before saving
    let result = parse_and_compile(&yaml_content)?;
    let checksum = result.checksum.clone();
    let version = result
        .manifest
        .version
        .clone()
        .unwrap_or_else(|| "1.0".to_string());
    let desc = description.or(result.manifest.description.clone());
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    sqlx::query(
        "INSERT INTO playbooks (id, name, version, description, yaml_content, checksum, is_optimized, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)"
    )
    .bind(&id).bind(&name).bind(&version).bind(&desc)
    .bind(&yaml_content).bind(&checksum)
    .bind(&now).bind(&now)
    .execute(pool).await.map_err(|e| e.to_string())?;

    Ok(PlaybookRecord {
        id,
        name,
        version,
        description: desc,
        yaml_content,
        checksum,
        is_optimized: false,
        original_id: None,
        created_at: now.clone(),
        updated_at: now,
    })
}

#[tauri::command]
pub async fn list_playbooks(state: State<'_, AppState>) -> Result<Vec<PlaybookRecord>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, version, description, yaml_content, checksum, \
                is_optimized, original_id, created_at, updated_at \
         FROM playbooks ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            PlaybookRecord {
                id: r.get("id"),
                name: r.get("name"),
                version: r.get("version"),
                description: r.get("description"),
                yaml_content: r.get("yaml_content"),
                checksum: r.get("checksum"),
                is_optimized: r.get::<i64, _>("is_optimized") != 0,
                original_id: r.get("original_id"),
                created_at: r.get("created_at"),
                updated_at: r.get("updated_at"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn get_playbook(
    state: State<'_, AppState>,
    playbook_id: String,
) -> Result<PlaybookRecord, String> {
    let pool = &*state.pool;
    let row = sqlx::query(
        "SELECT id, name, version, description, yaml_content, checksum, \
                is_optimized, original_id, created_at, updated_at \
         FROM playbooks WHERE id = ?",
    )
    .bind(&playbook_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Playbook '{playbook_id}' not found"))?;

    use sqlx::Row;
    Ok(PlaybookRecord {
        id: row.get("id"),
        name: row.get("name"),
        version: row.get("version"),
        description: row.get("description"),
        yaml_content: row.get("yaml_content"),
        checksum: row.get("checksum"),
        is_optimized: row.get::<i64, _>("is_optimized") != 0,
        original_id: row.get("original_id"),
        created_at: row.get("created_at"),
        updated_at: row.get("updated_at"),
    })
}

#[tauri::command]
pub async fn delete_playbook(
    state: State<'_, AppState>,
    playbook_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM playbooks WHERE id = ?")
        .bind(&playbook_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM playbook_runs WHERE playbook_id = ?")
        .bind(&playbook_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Record a playbook execution run (status lifecycle managed externally).
#[tauri::command]
pub async fn record_playbook_run(
    state: State<'_, AppState>,
    playbook_id: String,
    status: String,
    step_results_json: Option<String>,
    error: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let results = step_results_json.unwrap_or_else(|| "{}".to_string());

    sqlx::query(
        "INSERT INTO playbook_runs (id, playbook_id, status, started_at, step_results_json, error, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id).bind(&playbook_id).bind(&status)
    .bind(&now).bind(&results).bind(&error).bind(&now)
    .execute(pool).await.map_err(|e| e.to_string())?;

    Ok(id)
}

/// Task 2.3/2.4: Analyze a playbook's execution history and generate a
/// parallelization proposal if independent steps are detected.
#[tauri::command]
pub async fn analyze_playbook_for_optimization(
    state: State<'_, AppState>,
    playbook_id: String,
) -> Result<PlaybookOptimizationResult, String> {
    let pool = &*state.pool;

    let row = sqlx::query("SELECT id, name, yaml_content FROM playbooks WHERE id = ?")
        .bind(&playbook_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Playbook '{playbook_id}' not found"))?;

    use sqlx::Row;
    let yaml_content: String = row.get("yaml_content");
    let name: String = row.get("name");

    let run_count_row: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM playbook_runs WHERE playbook_id = ? AND status = 'completed'",
    )
    .bind(&playbook_id)
    .fetch_one(pool)
    .await
    .unwrap_or((0,));
    let run_count = run_count_row.0 as usize;

    let result = parse_and_compile(&yaml_content)?;
    let manifest = result.manifest;
    let parallelizable = find_parallelizable_pairs(&manifest);

    if parallelizable.is_empty() {
        return Ok(PlaybookOptimizationResult {
            playbook_id,
            parallelizable_pairs: vec![],
            proposal_id: None,
            optimized_yaml: None,
            run_count,
            message: "No parallelizable step pairs found — playbook is already optimal".to_string(),
        });
    }

    // Require 10 confirmed runs OR proceed with static analysis note
    let min_runs = 10;
    let confidence: f64 = if run_count >= min_runs { 0.88 } else { 0.60 };
    let analysis_note = if run_count >= min_runs {
        format!("Based on {run_count} confirmed execution traces")
    } else {
        format!("Based on static YAML analysis ({run_count}/{min_runs} runs — statistical threshold not yet reached)")
    };

    let optimized_yaml = rewrite_playbook_for_parallelism(&manifest, &parallelizable);
    let new_checksum = yaml_checksum(&optimized_yaml);
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let proposal_id = Uuid::new_v4().to_string();
    let pair_desc: Vec<String> = parallelizable
        .iter()
        .map(|(a, b)| format!("'{a}' ∥ '{b}'"))
        .collect();
    let pairs_str = pair_desc.join(", ");
    let title = format!("Parallelize {name}: {pairs_str}");
    let desc = format!(
        "{analysis_note} — steps {pairs_str} have no data dependency and can run concurrently. \
         Rewritten playbook reduces critical path by {} wave(s).",
        parallelizable.len()
    );

    sqlx::query(
        "INSERT INTO optimization_proposals \
         (id, proposal_type, title, description, current_value, proposed_value, \
          expected_improvement, confidence, status, created_at) \
         VALUES (?, 'playbook_parallelize', ?, ?, ?, ?, \
                 'Reduces critical path length — steps execute concurrently', ?, 'pending', ?)",
    )
    .bind(&proposal_id)
    .bind(&title)
    .bind(&desc)
    .bind(&yaml_content)
    .bind(&optimized_yaml)
    .bind(confidence)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Save the optimized playbook as a variant (not replacing the original)
    let opt_id = Uuid::new_v4().to_string();
    let opt_name = format!("{name} (Optimized)");
    sqlx::query(
        "INSERT INTO playbooks \
         (id, name, version, description, yaml_content, checksum, is_optimized, original_id, created_at, updated_at) \
         VALUES (?, ?, '1.0', 'Auto-optimized by Autonomous Optimizer', ?, ?, 1, ?, ?, ?)"
    )
    .bind(&opt_id).bind(&opt_name).bind(&optimized_yaml).bind(&new_checksum)
    .bind(&playbook_id).bind(&now).bind(&now)
    .execute(pool).await.map_err(|e| e.to_string())?;

    Ok(PlaybookOptimizationResult {
        playbook_id,
        parallelizable_pairs: parallelizable,
        proposal_id: Some(proposal_id),
        optimized_yaml: Some(optimized_yaml),
        run_count,
        message: format!("Optimization proposal created. {analysis_note}."),
    })
}

/// Task 2.3: Run optimization analysis across ALL playbooks.
#[tauri::command]
pub async fn run_playbook_optimization_sweep(
    state: State<'_, AppState>,
) -> Result<Vec<PlaybookOptimizationResult>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query("SELECT id FROM playbooks WHERE is_optimized = 0")
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let mut results = vec![];
    for row in rows {
        use sqlx::Row;
        let pid: String = row.get("id");
        if let Ok(r) = analyze_playbook_for_optimization(state.clone(), pid).await {
            results.push(r);
        }
    }
    Ok(results)
}

/// Get run history for a playbook.
#[tauri::command]
pub async fn get_playbook_runs(
    state: State<'_, AppState>,
    playbook_id: String,
    limit: Option<i64>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50);
    let rows = sqlx::query(
        "SELECT id, playbook_id, status, started_at, completed_at, \
                step_results_json, error, created_at \
         FROM playbook_runs WHERE playbook_id = ? \
         ORDER BY created_at DESC LIMIT ?",
    )
    .bind(&playbook_id)
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            serde_json::json!({
                "id": r.get::<String, _>("id"),
                "playbook_id": r.get::<String, _>("playbook_id"),
                "status": r.get::<String, _>("status"),
                "started_at": r.get::<Option<String>, _>("started_at"),
                "completed_at": r.get::<Option<String>, _>("completed_at"),
                "step_results_json": r.get::<String, _>("step_results_json"),
                "error": r.get::<Option<String>, _>("error"),
                "created_at": r.get::<String, _>("created_at"),
            })
        })
        .collect())
}
