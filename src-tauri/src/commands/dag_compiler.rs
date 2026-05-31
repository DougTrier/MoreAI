// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! dag_compiler.rs — Execution DAG Compiler
//! ==========================================
//! Compiles ordered workflow steps into an optimized execution graph.
//! Identifies independent (parallel) steps, fuses single-model sequences,
//! and builds a priority-scheduled dispatch queue.

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct WorkflowStep {
    pub step_id: String,
    pub tool: String,
    pub model_id: Option<String>,
    pub params_json: String,
    pub depends_on: Vec<String>, // step_ids this step waits for
    pub output_ref: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CompiledStep {
    pub step_id: String,
    pub tool: String,
    pub model_id: Option<String>,
    pub params_json: String,
    pub depends_on: Vec<String>,
    pub can_run_parallel: bool,
    pub execution_wave: usize, // Steps in the same wave run concurrently
    pub fused_with: Option<String>, // If fused into a prior step
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CompiledExecutionPlan {
    pub plan_id: String,
    pub steps: Vec<CompiledStep>,
    pub execution_waves: Vec<Vec<String>>, // step_ids per wave
    pub parallelism_degree: usize,
    pub estimated_critical_path_steps: usize,
    pub fused_step_count: usize,
}

fn compute_waves(steps: &[WorkflowStep]) -> Vec<Vec<String>> {
    let mut waves: Vec<Vec<String>> = Vec::new();
    let mut completed: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut remaining: Vec<&WorkflowStep> = steps.iter().collect();

    while !remaining.is_empty() {
        let wave: Vec<String> = remaining
            .iter()
            .filter(|s| s.depends_on.iter().all(|dep| completed.contains(dep)))
            .map(|s| s.step_id.clone())
            .collect();

        if wave.is_empty() {
            // Circular dependency or missing dep — break remaining into final wave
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

    waves
}

/// Compile a list of workflow steps into an optimized parallel execution plan.
#[tauri::command]
pub async fn compile_execution_dag(
    steps_json: String,
    _state: State<'_, AppState>,
) -> Result<CompiledExecutionPlan, String> {
    let steps: Vec<WorkflowStep> = serde_json::from_str(&steps_json).map_err(|e| e.to_string())?;

    if steps.is_empty() {
        return Err("No steps provided".to_string());
    }

    let waves = compute_waves(&steps);
    let parallelism = waves.iter().map(|w| w.len()).max().unwrap_or(1);
    let critical_path = waves.len();

    // Build step_id → wave index map
    let mut step_wave: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (i, wave) in waves.iter().enumerate() {
        for id in wave {
            step_wave.insert(id.clone(), i);
        }
    }

    // Detect fusion candidates: sequential single-model steps in same tool chain
    let mut fused: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    for i in 1..steps.len() {
        let prev = &steps[i - 1];
        let curr = &steps[i];
        let same_model = prev.model_id.is_some() && prev.model_id == curr.model_id;
        let same_tool = prev.tool == curr.tool;
        let curr_depends_only_on_prev =
            curr.depends_on.len() == 1 && curr.depends_on.contains(&prev.step_id);
        if same_model && same_tool && curr_depends_only_on_prev {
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

    Ok(CompiledExecutionPlan {
        plan_id: uuid::Uuid::new_v4().to_string(),
        fused_step_count: fused.len(),
        parallelism_degree: parallelism,
        estimated_critical_path_steps: critical_path,
        execution_waves: waves,
        steps: compiled,
    })
}
