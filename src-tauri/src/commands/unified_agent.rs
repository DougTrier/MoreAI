// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/unified_agent.rs — Phase 29: Unified Agent Interface
//! ==============================================================
//! Intent resolver, cross-tab asset sharing, and quality gate configuration.
//!
//! 29A: Global Intent Resolver — keyword → worker mapping (NO LLM inference)
//! 29B: Cross-Tab Context Sharing — shared_assets table, referenced by ID
//! 29C: Autonomous Quality Gates — configurable thresholds + retry limits

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

// ─── 29A: Intent Resolver ─────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct WorkerSuggestion {
    pub worker: String,
    pub tab_id: String,
    pub icon: String,
    pub task: String,
    pub relevance: u32,
    pub local_only: bool,
}

#[derive(Serialize)]
pub struct IntentPlan {
    pub id: String,
    pub goal: String,
    pub workers: Vec<WorkerSuggestion>,
    pub est_cost_cents: f64,
    pub est_secs: i64,
    pub notes: String,
}

/// Keyword → worker mappings.
/// Each entry: (keywords, worker_name, tab_id, icon, task_template, local_only)
type WorkerDef = (
    &'static [&'static str],
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    bool,
);

const WORKER_DEFS: &[WorkerDef] = &[
    (
        &[
            "marketing",
            "campaign",
            "brand",
            "launch",
            "promote",
            "advertis",
        ],
        "Marketing Engine",
        "growth",
        "📣",
        "Build marketing assets and copy for the goal",
        true,
    ),
    (
        &["seo", "keyword", "rank", "search engine", "organic"],
        "SEO Worker",
        "growth",
        "🔍",
        "Research and optimize for search visibility",
        true,
    ),
    (
        &[
            "social",
            "post",
            "twitter",
            "linkedin",
            "instagram",
            "youtube",
            "content",
        ],
        "Social Content",
        "growth",
        "📲",
        "Create platform-specific social posts",
        true,
    ),
    (
        &[
            "video", "film", "animate", "footage", "reel", "clip", "movie",
        ],
        "Video Studio",
        "threed",
        "🎬",
        "Generate or animate video content",
        true,
    ),
    (
        &[
            "music", "audio", "song", "track", "beat", "sound", "compose", "melody",
        ],
        "Music Studio",
        "music",
        "🎵",
        "Generate a music track matching the goal",
        true,
    ),
    (
        &[
            "voice",
            "speech",
            "narrat",
            "podcast",
            "read aloud",
            "tts",
            "speak",
        ],
        "Voice Studio",
        "voice",
        "🎙️",
        "Generate speech or narration using a cloned voice",
        true,
    ),
    (
        &[
            "3d", "model", "mesh", "render", "object", "asset", "glb", "print",
        ],
        "3D Studio",
        "threed",
        "🧊",
        "Generate a 3D model or asset",
        true,
    ),
    (
        &[
            "code",
            "build",
            "develop",
            "program",
            "app",
            "api",
            "function",
            "script",
            "rust",
            "typescript",
            "python",
        ],
        "AI IDE",
        "ide",
        "💻",
        "Write and refactor code for the goal",
        true,
    ),
    (
        &["skill", "pipeline", "workflow", "automat", "chain", "dag"],
        "Skill Builder",
        "skills",
        "⚙️",
        "Build a reusable AI skill or workflow",
        true,
    ),
    (
        &[
            "research",
            "analyz",
            "investigat",
            "find",
            "report",
            "summariz",
            "data",
        ],
        "Research Agent",
        "knowledge",
        "🔬",
        "Research and synthesize information on the topic",
        true,
    ),
    (
        &[
            "write",
            "article",
            "blog",
            "essay",
            "long-form",
            "script",
            "story",
            "copy",
            "document",
        ],
        "Writing Studio",
        "writing",
        "✍️",
        "Produce written content for the goal",
        true,
    ),
    (
        &["translat", "language", "multilingual", "localiz"],
        "Translation",
        "translation",
        "🌐",
        "Translate content to the target language",
        true,
    ),
    (
        &["swarm", "parallel", "multi-agent", "agent team", "agents"],
        "Swarm Mode",
        "swarm",
        "🐝",
        "Decompose into parallel agent branches for speed",
        true,
    ),
    (
        &[
            "orchestrat",
            "sequenti",
            "researcher writer critic",
            "chain agents",
        ],
        "Orchestra",
        "orchestra",
        "🎼",
        "Run a sequential Researcher → Writer → Critic pipeline",
        true,
    ),
];

/// Resolve a plain-language goal into a set of worker suggestions.
/// This is a deterministic keyword lookup — no LLM calls.
pub fn resolve_intent_sync(goal: &str) -> Vec<WorkerSuggestion> {
    let lower = goal.to_lowercase();

    let mut scored: Vec<(u32, WorkerSuggestion)> = WORKER_DEFS
        .iter()
        .filter_map(|(keywords, worker, tab, icon, task_tmpl, local)| {
            let score: u32 = keywords.iter().filter(|kw| lower.contains(*kw)).count() as u32;
            if score == 0 {
                return None;
            }
            Some((
                score,
                WorkerSuggestion {
                    worker: worker.to_string(),
                    tab_id: tab.to_string(),
                    icon: icon.to_string(),
                    task: format!("{task_tmpl}: {}", goal.chars().take(80).collect::<String>()),
                    relevance: score,
                    local_only: *local,
                },
            ))
        })
        .collect();

    // Sort by relevance descending
    scored.sort_by(|a, b| b.0.cmp(&a.0));

    // Cap at 7 workers for readability
    scored.into_iter().map(|(_, w)| w).take(7).collect()
}

#[tauri::command]
pub async fn resolve_intent(goal: String) -> Result<Vec<WorkerSuggestion>, String> {
    if goal.trim().is_empty() {
        return Err("Goal must not be empty".to_string());
    }
    Ok(resolve_intent_sync(&goal))
}

#[tauri::command]
pub async fn store_intent_plan(
    state: State<'_, AppState>,
    goal: String,
    workers: Vec<WorkerSuggestion>,
    est_cost_cents: f64,
    est_secs: i64,
    notes: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let workers_json = serde_json::to_string(&workers).map_err(|e| e.to_string())?;

    sqlx::query(
        "INSERT INTO intent_plans (id, goal, workers_json, est_cost_cents, est_secs, notes)
         VALUES (?,?,?,?,?,?)",
    )
    .bind(&id)
    .bind(&goal)
    .bind(&workers_json)
    .bind(est_cost_cents)
    .bind(est_secs)
    .bind(&notes)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Create step rows
    for (i, w) in workers.iter().enumerate() {
        let step_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO intent_steps (id, plan_id, worker, task, step_order)
             VALUES (?,?,?,?,?)",
        )
        .bind(&step_id)
        .bind(&id)
        .bind(&w.worker)
        .bind(&w.task)
        .bind(i as i64)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(id)
}

#[derive(Serialize)]
pub struct IntentPlanSummary {
    pub id: String,
    pub goal: String,
    pub status: String,
    pub worker_count: i64,
    pub est_cost_cents: f64,
    pub est_secs: i64,
    pub created_at: String,
    pub executed_at: Option<String>,
}

#[tauri::command]
pub async fn list_intent_plans(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<IntentPlanSummary>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50);
    use sqlx::Row;

    let rows = sqlx::query(
        "SELECT p.id, p.goal, p.status, p.est_cost_cents, p.est_secs, p.created_at, p.executed_at,
                (SELECT COUNT(*) FROM intent_steps WHERE plan_id=p.id) as worker_count
         FROM intent_plans p ORDER BY p.created_at DESC LIMIT ?",
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| IntentPlanSummary {
            id: r.try_get("id").unwrap_or_default(),
            goal: r.try_get("goal").unwrap_or_default(),
            status: r.try_get("status").unwrap_or_default(),
            worker_count: r.try_get("worker_count").unwrap_or(0),
            est_cost_cents: r.try_get("est_cost_cents").unwrap_or(0.0),
            est_secs: r.try_get("est_secs").unwrap_or(0),
            created_at: r.try_get("created_at").unwrap_or_default(),
            executed_at: r.try_get("executed_at").ok().flatten(),
        })
        .collect())
}

#[tauri::command]
pub async fn approve_intent_plan(
    state: State<'_, AppState>,
    plan_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query(
        "UPDATE intent_plans SET status='approved', executed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",
    )
    .bind(&plan_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // --- Task 1: Trace Writer ---
    let trace = crate::commands::trace_writer::AgentTrace {
        id: uuid::Uuid::new_v4().to_string(),
        agent_id: "unified_agent".to_string(),
        session_id: plan_id.clone(),
        action_type: "approve_intent_plan".to_string(),
        latency_ms: 0,
        tokens_in: 0,
        tokens_out: 0,
        tool_calls_json: "[]".to_string(),
        output_quality_score: None,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    let _ = crate::commands::trace_writer::write_agent_trace(pool, trace).await;

    Ok(())
}

#[tauri::command]
pub async fn cancel_intent_plan(state: State<'_, AppState>, plan_id: String) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("UPDATE intent_plans SET status='cancelled' WHERE id=?")
        .bind(&plan_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ─── 29B: Cross-Tab Asset Sharing ────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct SharedAsset {
    pub id: String,
    pub source_tab: String,
    pub asset_type: String,
    pub label: String,
    pub data_ref: String,
    pub tags: Vec<String>,
    pub created_at: String,
}

#[tauri::command]
pub async fn share_asset(
    state: State<'_, AppState>,
    source_tab: String,
    asset_type: String,
    label: String,
    data_ref: String,
    tags: Option<Vec<String>>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let tags_json = serde_json::to_string(&tags.unwrap_or_default()).map_err(|e| e.to_string())?;

    sqlx::query(
        "INSERT INTO shared_assets (id, source_tab, asset_type, label, data_ref, tags)
         VALUES (?,?,?,?,?,?)",
    )
    .bind(&id)
    .bind(&source_tab)
    .bind(&asset_type)
    .bind(&label)
    .bind(&data_ref)
    .bind(&tags_json)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn list_shared_assets(
    state: State<'_, AppState>,
    asset_type: Option<String>,
) -> Result<Vec<SharedAsset>, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let rows = if let Some(ref t) = asset_type {
        sqlx::query(
            "SELECT id, source_tab, asset_type, label, data_ref, tags, created_at
             FROM shared_assets WHERE asset_type=? ORDER BY created_at DESC",
        )
        .bind(t)
        .fetch_all(pool)
        .await
    } else {
        sqlx::query(
            "SELECT id, source_tab, asset_type, label, data_ref, tags, created_at
             FROM shared_assets ORDER BY created_at DESC",
        )
        .fetch_all(pool)
        .await
    }
    .map_err(|e| e.to_string())?;

    rows.into_iter()
        .map(|r| {
            let tags_str: String = r.try_get("tags").unwrap_or_else(|_| "[]".to_string());
            let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
            Ok(SharedAsset {
                id: r.try_get("id").map_err(|e: sqlx::Error| e.to_string())?,
                source_tab: r
                    .try_get("source_tab")
                    .map_err(|e: sqlx::Error| e.to_string())?,
                asset_type: r
                    .try_get("asset_type")
                    .map_err(|e: sqlx::Error| e.to_string())?,
                label: r.try_get("label").map_err(|e: sqlx::Error| e.to_string())?,
                data_ref: r
                    .try_get("data_ref")
                    .map_err(|e: sqlx::Error| e.to_string())?,
                tags,
                created_at: r
                    .try_get("created_at")
                    .map_err(|e: sqlx::Error| e.to_string())?,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn delete_shared_asset(
    state: State<'_, AppState>,
    asset_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM shared_assets WHERE id=?")
        .bind(&asset_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ─── 29C: Quality Gate Configuration ────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct QualityGateConfig {
    pub image_threshold: f64,
    pub copy_threshold: f64,
    pub video_threshold: f64,
    pub audio_threshold: f64,
    pub max_retries: i64,
    pub log_retries: bool,
    pub surface_failed: bool,
}

#[tauri::command]
pub async fn get_quality_gate_config(
    state: State<'_, AppState>,
) -> Result<QualityGateConfig, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let row = sqlx::query(
        "SELECT image_threshold, copy_threshold, video_threshold, audio_threshold,
                max_retries, log_retries, surface_failed
         FROM quality_gate_config WHERE id=1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(match row {
        Some(r) => QualityGateConfig {
            image_threshold: r.try_get("image_threshold").unwrap_or(0.7),
            copy_threshold: r.try_get("copy_threshold").unwrap_or(0.6),
            video_threshold: r.try_get("video_threshold").unwrap_or(0.7),
            audio_threshold: r.try_get("audio_threshold").unwrap_or(0.65),
            max_retries: r.try_get("max_retries").unwrap_or(2),
            log_retries: r.try_get::<i64, _>("log_retries").unwrap_or(1) != 0,
            surface_failed: r.try_get::<i64, _>("surface_failed").unwrap_or(1) != 0,
        },
        None => QualityGateConfig {
            image_threshold: 0.7,
            copy_threshold: 0.6,
            video_threshold: 0.7,
            audio_threshold: 0.65,
            max_retries: 2,
            log_retries: true,
            surface_failed: true,
        },
    })
}

#[tauri::command]
pub async fn update_quality_gate_config(
    state: State<'_, AppState>,
    image_threshold: Option<f64>,
    copy_threshold: Option<f64>,
    video_threshold: Option<f64>,
    audio_threshold: Option<f64>,
    max_retries: Option<i64>,
    log_retries: Option<bool>,
    surface_failed: Option<bool>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();

    macro_rules! update_field {
        ($col:expr, $val:expr, $typ:ty) => {
            if let Some(v) = $val {
                sqlx::query(&format!(
                    "UPDATE quality_gate_config SET {}=?, updated_at=? WHERE id=1",
                    $col
                ))
                .bind(v as $typ)
                .bind(&now)
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
            }
        };
    }

    update_field!("image_threshold", image_threshold, f64);
    update_field!("copy_threshold", copy_threshold, f64);
    update_field!("video_threshold", video_threshold, f64);
    update_field!("audio_threshold", audio_threshold, f64);
    update_field!("max_retries", max_retries, i64);
    if let Some(v) = log_retries {
        sqlx::query("UPDATE quality_gate_config SET log_retries=?, updated_at=? WHERE id=1")
            .bind(v as i64)
            .bind(&now)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }
    if let Some(v) = surface_failed {
        sqlx::query("UPDATE quality_gate_config SET surface_failed=?, updated_at=? WHERE id=1")
            .bind(v as i64)
            .bind(&now)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
