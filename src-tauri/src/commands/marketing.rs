// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! Marketing & Campaign Center — plan schema, validator, DAG compiler, stub workers.
//!
//! Pipeline: Planner (LLM) → JSON plan → `validate_plan` → `compile_plan` → `execute_campaign`
//! Natural language never reaches a worker directly; every execution is driven by a
//! validated, compiled `ExecutionPlan` produced from a structured `CampaignPlan`.

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use tauri::State;

// ─── Plan Schema ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CampaignPlan {
    pub version: String,
    pub name: String,
    pub objective: String,
    pub budget_cents: u32,
    pub assets: Vec<Asset>,
    pub jobs: Vec<Job>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Asset {
    pub id: String,
    pub kind: AssetKind,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    Image,
    Video,
    Audio,
    Text,
    Model3d,
    Data,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub label: String,
    pub action: JobAction,
    pub depends_on: Vec<Dependency>,
    pub timeout_secs: u32,
    pub outputs: Vec<Output>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobAction {
    GenerateText,
    GenerateImage,
    GenerateVideo,
    GenerateAudio,
    Generate3d,
    ResearchWeb,
    SummarizeContent,
    PublishPost,
    SendEmail,
    Noop,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Dependency {
    pub job_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Output {
    pub asset_id: String,
}

// ─── Execution Plan ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionPlan {
    pub campaign_id: String,
    pub ordered_jobs: Vec<ExecutableJob>,
    pub estimated_cost_cents: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutableJob {
    pub job_id: String,
    pub label: String,
    pub worker: WorkerKind,
    pub timeout_secs: u32,
    pub output_asset_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerKind {
    TextWorker,
    ImageWorker,
    VideoWorker,
    AudioWorker,
    Worker3d,
    ResearchWorker,
    SummaryWorker,
    PublishWorker,
    EmailWorker,
    NoopWorker,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerResult {
    pub job_id: String,
    pub status: WorkerStatus,
    pub message: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerStatus {
    Success,
    Failed,
    Skipped,
}

// ─── Validation ───────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct ValidationResult {
    pub valid: bool,
    pub errors: Vec<String>,
}

pub fn validate_plan(plan: &CampaignPlan) -> ValidationResult {
    let mut errors: Vec<String> = Vec::new();

    // 1. Version
    if plan.version != "1.0" {
        errors.push(format!(
            "unsupported plan version '{}'; expected '1.0'",
            plan.version
        ));
    }

    // 2. Non-empty required fields
    if plan.name.trim().is_empty() {
        errors.push("plan.name is required".into());
    }
    if plan.objective.trim().is_empty() {
        errors.push("plan.objective is required".into());
    }

    // 3. Budget > 0
    if plan.budget_cents == 0 {
        errors.push("plan.budget_cents must be > 0".into());
    }

    // 4. At least one job
    if plan.jobs.is_empty() {
        errors.push("plan must contain at least one job".into());
    }

    // 5. Unique asset IDs
    let mut asset_ids: HashSet<&str> = HashSet::new();
    for asset in &plan.assets {
        if asset.id.trim().is_empty() {
            errors.push("asset id must not be empty".into());
        } else if !asset_ids.insert(asset.id.as_str()) {
            errors.push(format!("duplicate asset id '{}'", asset.id));
        }
    }

    // 6. Unique job IDs; collect for dep-ref check
    let mut job_ids: HashSet<&str> = HashSet::new();
    for job in &plan.jobs {
        if job.id.trim().is_empty() {
            errors.push("job id must not be empty".into());
        } else if !job_ids.insert(job.id.as_str()) {
            errors.push(format!("duplicate job id '{}'", job.id));
        }
    }

    for job in &plan.jobs {
        // 7. Dep refs resolve to known jobs
        for dep in &job.depends_on {
            if !job_ids.contains(dep.job_id.as_str()) {
                errors.push(format!(
                    "job '{}' depends on unknown job '{}'",
                    job.id, dep.job_id
                ));
            }
        }

        // 8. Output asset refs resolve to known assets
        for out in &job.outputs {
            if !asset_ids.contains(out.asset_id.as_str()) {
                errors.push(format!(
                    "job '{}' outputs unknown asset '{}'",
                    job.id, out.asset_id
                ));
            }
        }

        // 9. Timeout present
        if job.timeout_secs == 0 {
            errors.push(format!("job '{}' timeout_secs must be > 0", job.id));
        }
    }

    // 10. DAG acyclicity
    if let Err(cycle) = validate_dag(&plan.jobs) {
        errors.push(format!("dependency cycle detected: {}", cycle));
    }

    ValidationResult {
        valid: errors.is_empty(),
        errors,
    }
}

fn validate_dag(jobs: &[Job]) -> Result<(), String> {
    let ids: Vec<&str> = jobs.iter().map(|j| j.id.as_str()).collect();
    let mut color: HashMap<&str, u8> = HashMap::new(); // 0=white 1=gray 2=black

    for id in &ids {
        if color.get(id).copied().unwrap_or(0) == 0 {
            if let Some(cycle) = dfs_cycle(id, jobs, &mut color) {
                return Err(cycle);
            }
        }
    }
    Ok(())
}

fn dfs_cycle<'a>(
    node: &'a str,
    jobs: &'a [Job],
    color: &mut HashMap<&'a str, u8>,
) -> Option<String> {
    color.insert(node, 1); // gray = in-progress
    if let Some(job) = jobs.iter().find(|j| j.id == node) {
        for dep in &job.depends_on {
            let dep_id = dep.job_id.as_str();
            match color.get(dep_id).copied().unwrap_or(0) {
                1 => return Some(format!("{} → {}", node, dep_id)),
                0 => {
                    if let Some(cycle) = dfs_cycle(dep_id, jobs, color) {
                        return Some(cycle);
                    }
                }
                _ => {}
            }
        }
    }
    color.insert(node, 2); // black = done
    None
}

// ─── Compiler (Kahn's topological sort) ──────────────────────────────────────

pub fn compile_plan(campaign_id: &str, plan: &CampaignPlan) -> ExecutionPlan {
    // Build adjacency and in-degree maps
    let mut in_degree: HashMap<&str, usize> = HashMap::new();
    let mut dependents: HashMap<&str, Vec<&str>> = HashMap::new();

    for job in &plan.jobs {
        in_degree.entry(job.id.as_str()).or_insert(0);
        for dep in &job.depends_on {
            *in_degree.entry(job.id.as_str()).or_insert(0) += 1;
            dependents
                .entry(dep.job_id.as_str())
                .or_default()
                .push(job.id.as_str());
        }
    }

    let mut queue: std::collections::VecDeque<&str> = in_degree
        .iter()
        .filter(|(_, &d)| d == 0)
        .map(|(&id, _)| id)
        .collect();

    let mut ordered: Vec<&str> = Vec::new();
    while let Some(id) = queue.pop_front() {
        ordered.push(id);
        if let Some(nexts) = dependents.get(id) {
            for next in nexts {
                let deg = in_degree.entry(next).or_insert(0);
                *deg = deg.saturating_sub(1);
                if *deg == 0 {
                    queue.push_back(next);
                }
            }
        }
    }

    let job_map: HashMap<&str, &Job> = plan.jobs.iter().map(|j| (j.id.as_str(), j)).collect();
    let cost_per_job: u32 = if plan.jobs.is_empty() {
        0
    } else {
        plan.budget_cents / plan.jobs.len() as u32
    };

    let executable_jobs: Vec<ExecutableJob> = ordered
        .iter()
        .filter_map(|id| job_map.get(id))
        .map(|job| ExecutableJob {
            job_id: job.id.clone(),
            label: job.label.clone(),
            worker: action_to_worker(&job.action),
            timeout_secs: job.timeout_secs,
            output_asset_ids: job.outputs.iter().map(|o| o.asset_id.clone()).collect(),
        })
        .collect();

    ExecutionPlan {
        campaign_id: campaign_id.to_string(),
        ordered_jobs: executable_jobs,
        estimated_cost_cents: cost_per_job * plan.jobs.len() as u32,
    }
}

fn action_to_worker(action: &JobAction) -> WorkerKind {
    match action {
        JobAction::GenerateText => WorkerKind::TextWorker,
        JobAction::GenerateImage => WorkerKind::ImageWorker,
        JobAction::GenerateVideo => WorkerKind::VideoWorker,
        JobAction::GenerateAudio => WorkerKind::AudioWorker,
        JobAction::Generate3d => WorkerKind::Worker3d,
        JobAction::ResearchWeb => WorkerKind::ResearchWorker,
        JobAction::SummarizeContent => WorkerKind::SummaryWorker,
        JobAction::PublishPost => WorkerKind::PublishWorker,
        JobAction::SendEmail => WorkerKind::EmailWorker,
        JobAction::Noop => WorkerKind::NoopWorker,
    }
}

// ─── Worker Dispatch ──────────────────────────────────────────────────────────

/// Dispatch a campaign job to its worker implementation.
/// Text/Summary workers use the AI routing layer. Social publishing workers
/// require external API credentials (see address Stub issues.MD STUB-003).
async fn dispatch_worker(
    job: &ExecutableJob,
    pool: &sqlx::SqlitePool,
) -> Result<WorkerResult, String> {
    let start = std::time::Instant::now();

    let (status, message) = match &job.worker {
        WorkerKind::TextWorker | WorkerKind::SummaryWorker | WorkerKind::ResearchWorker => {
            // AUD-HIGH-012 Phase 7.4: route through central adapter instead of hardcoded Anthropic URL.
            // Pick the first enabled non-local model with an API key configured.
            let model_id: Option<String> = sqlx::query_scalar(
                "SELECT m.id FROM models m
                 WHERE m.enabled = 1
                   AND m.provider_type NOT IN ('ollama','llama_cpp','lm_studio','vllm','bitnet','bridge')
                   AND m.api_key_ref != ''
                 ORDER BY m.cost_tier ASC LIMIT 1"
            )
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();

            match model_id {
                Some(mid) => {
                    let req = crate::commands::model_completion::CompletionRequest {
                        model_id: mid,
                        system: "You are a marketing campaign assistant. Complete the task concisely.".to_string(),
                        user: format!("Complete this campaign task: {}", job.label),
                        max_tokens: Some(1024),
                    };
                    match crate::commands::model_completion::complete(pool, req).await {
                        Ok(r)  => (WorkerStatus::Success, r.text),
                        Err(e) => (WorkerStatus::Failed, format!("AI request failed: {e}")),
                    }
                }
                None => (WorkerStatus::Failed,
                         "No cloud API model is configured. Add a model with an API key in Settings → Models.".to_string()),
            }
        }
        WorkerKind::NoopWorker => {
            // AUD-HIGH-012: NoopWorker performs no work — must not count as Success.
            (WorkerStatus::Skipped, "No-op step skipped.".to_string())
        }
        WorkerKind::PublishWorker | WorkerKind::EmailWorker => {
            // Social publishing requires platform API credentials — see address Stub issues.MD STUB-003
            (WorkerStatus::Failed, format!(
                "Social publishing for '{}' requires platform API credentials. See Settings → Services to connect social accounts.",
                job.label
            ))
        }
        _ => {
            // Image, video, audio, 3D workers route to local servers
            (WorkerStatus::Failed, format!(
                "Worker for '{}' requires the corresponding AI server to be running. Start the server from the relevant Studio tab.",
                job.label
            ))
        }
    };

    Ok(WorkerResult {
        job_id: job.job_id.clone(),
        status,
        message,
        duration_ms: start.elapsed().as_millis() as u64,
    })
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

#[tauri::command]
pub async fn validate_campaign_plan(plan_json: String) -> Result<ValidationResult, String> {
    let plan: CampaignPlan =
        serde_json::from_str(&plan_json).map_err(|e| format!("invalid JSON: {e}"))?;
    Ok(validate_plan(&plan))
}

#[tauri::command]
pub async fn compile_campaign_plan(
    campaign_id: String,
    plan_json: String,
) -> Result<ExecutionPlan, String> {
    let plan: CampaignPlan =
        serde_json::from_str(&plan_json).map_err(|e| format!("invalid JSON: {e}"))?;
    let vr = validate_plan(&plan);
    if !vr.valid {
        return Err(format!("plan validation failed: {}", vr.errors.join("; ")));
    }
    Ok(compile_plan(&campaign_id, &plan))
}

#[tauri::command]
pub async fn execute_campaign_plan(
    state: State<'_, AppState>,
    campaign_id: String,
    plan_json: String,
) -> Result<Vec<WorkerResult>, String> {
    let plan: CampaignPlan =
        serde_json::from_str(&plan_json).map_err(|e| format!("invalid JSON: {e}"))?;
    let vr = validate_plan(&plan);
    if !vr.valid {
        return Err(format!("plan validation failed: {}", vr.errors.join("; ")));
    }
    let exec = compile_plan(&campaign_id, &plan);
    let pool = (*state.pool).clone();

    // Record campaign as running
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query!(
        r#"INSERT OR REPLACE INTO campaigns
           (campaign_id, objective, plan_json, status, created_at, started_at)
           VALUES (?, ?, ?, 'running', ?, ?)"#,
        campaign_id,
        plan.objective,
        plan_json,
        now,
        now,
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("db error: {e}"))?;

    // Execute workers sequentially in topological order.
    // Each worker must return Ok or the campaign is marked failed.
    let mut results: Vec<WorkerResult> = Vec::new();
    for job in &exec.ordered_jobs {
        let result = dispatch_worker(job, &pool).await.map_err(|e| {
            // Mark campaign as failed before surfacing the error
            let pool_clone = pool.clone();
            let id_clone = campaign_id.clone();
            tokio::spawn(async move {
                let _ = sqlx::query!(
                    "UPDATE campaigns SET status = 'failed' WHERE campaign_id = ?",
                    id_clone,
                )
                .execute(&pool_clone)
                .await;
            });
            e
        })?;
        results.push(result);
    }

    let completed_at = chrono::Utc::now().to_rfc3339();
    sqlx::query!(
        "UPDATE campaigns SET status = 'success', completed_at = ? WHERE campaign_id = ?",
        completed_at,
        campaign_id,
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("db error: {e}"))?;

    Ok(results)
}

#[tauri::command]
pub async fn get_campaign_status(
    state: State<'_, AppState>,
    campaign_id: String,
) -> Result<Option<serde_json::Value>, String> {
    let row = sqlx::query!(
        r#"SELECT
             campaign_id as "campaign_id!",
             objective   as "objective!",
             status      as "status!",
             created_at  as "created_at!",
             started_at,
             completed_at,
             cost_cents_actual
           FROM campaigns
           WHERE campaign_id = ?"#,
        campaign_id,
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| format!("db error: {e}"))?;

    Ok(row.map(|r| {
        serde_json::json!({
            "campaign_id": r.campaign_id,
            "objective":   r.objective,
            "status":      r.status,
            "created_at":  r.created_at,
            "started_at":  r.started_at,
            "completed_at":r.completed_at,
            "cost_cents_actual": r.cost_cents_actual,
        })
    }))
}
