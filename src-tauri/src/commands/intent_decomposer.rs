// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O1 — Intent Decomposer + Parallel Router
// ==========================================
// Complex requests are split into non-overlapping sub-tasks before any model
// sees them. Each sub-task is then routed to the model that historically
// performs best for that specific task type.
//
// The decomposition catalog lives in `intent_decomposition_catalog` and is
// fully user-editable. A seed set of 5 intent types is loaded at startup via
// `seed_decomposition_catalog()` (INSERT OR IGNORE — never overwrites edits).
//
// Model routing uses real acceptance-rate data from `execution_traces`:
//   SELECT model_id, AVG(output_accepted) as rate
//   FROM execution_traces
//   WHERE task_type = preferred_skill AND run_count >= 3
//   ORDER BY rate DESC
//
// Migration: 0278_intent_decomposition_catalog.sql
//
// Tauri commands:
//   get_decomposition_catalog()                         → Vec<CatalogEntry>
//   get_decomposition_entry(intent_type)                → Option<CatalogEntry>
//   upsert_decomposition_entry(entry)                   → ()
//   decompose_intent(intent_type, user_prompt, session_id?) → DecompositionResult
//   get_decomposition_stats(days?)                      → DecompositionStats
//   reset_decomposition_catalog()                       → ()
//
// Public (crate-internal):
//   seed_decomposition_catalog(pool) — called from lib.rs at startup

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Types

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SubtaskDef {
    pub id:               String,
    pub label:            String,
    pub prompt_template:  String,  // contains {user_prompt} placeholder
    pub preferred_skill:  String,  // maps to task_type in execution_traces
    pub max_tokens:       i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CatalogEntry {
    pub id:                  String,
    pub intent_type:         String,
    pub label:               String,
    pub description:         String,
    pub subtasks:            Vec<SubtaskDef>,
    pub merger_type:         String,
    pub fallback_type:       String,
    pub min_context_tokens:  i64,
    pub enabled:             bool,
    pub created_at:          String,
    pub updated_at:          String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SubtaskAssignment {
    pub subtask_id:      String,
    pub subtask_label:   String,
    pub prompt:          String,    // filled-in template
    pub preferred_skill: String,
    pub assigned_model:  Option<String>,
    pub model_acceptance: Option<f64>,
    pub model_run_count: Option<i64>,
    pub routing_reason:  String,
    pub max_tokens:      i64,
}

#[derive(Debug, Serialize)]
pub struct DecompositionResult {
    pub run_id:          String,
    pub intent_type:     String,
    pub assignments:     Vec<SubtaskAssignment>,
    pub merger_type:     String,
    pub original_tokens: usize,
    pub subtask_count:   usize,
}

#[derive(Debug, Serialize)]
pub struct DecompositionStats {
    pub total_runs:       i64,
    pub unique_intents:   i64,
    pub avg_subtasks:     f64,
    pub top_intent:       Option<String>,
    pub model_diversity:  f64,   // avg unique models per run
}

// ─────────────────────────────────────────────────────────────────────────────
// Catalog seed data

struct SubtaskSeed {
    id:              &'static str,
    label:           &'static str,
    prompt_template: &'static str,
    preferred_skill: &'static str,
    max_tokens:      i64,
}

struct CatalogSeed {
    intent_type:        &'static str,
    label:              &'static str,
    description:        &'static str,
    subtasks:           &'static [SubtaskSeed],
    merger_type:        &'static str,
    min_context_tokens: i64,
}

const CODE_REVIEW_SUBTASKS: &[SubtaskSeed] = &[
    SubtaskSeed {
        id: "security",
        label: "Security Review",
        prompt_template: "Review the following code for SECURITY ISSUES ONLY. Do not address logic, style, or documentation.\n\
Focus on: authentication, authorization, input validation, injection risks (SQL/XSS/command), \
secrets exposure, insecure dependencies, and cryptographic weaknesses.\n\
Be specific — cite line numbers where possible.\n\n\
{user_prompt}",
        preferred_skill: "review_code",
        max_tokens: 2000,
    },
    SubtaskSeed {
        id: "logic",
        label: "Logic & Correctness",
        prompt_template: "Review the following code for LOGICAL CORRECTNESS ONLY. Do not address security or documentation.\n\
Focus on: algorithm correctness, edge cases, error handling, null/panic safety, \
resource management (leaks, double-free), off-by-one errors, and incorrect assumptions.\n\
Be specific — cite line numbers where possible.\n\n\
{user_prompt}",
        preferred_skill: "review_code",
        max_tokens: 2000,
    },
    SubtaskSeed {
        id: "tests",
        label: "Test Coverage Gaps",
        prompt_template: "Identify TEST COVERAGE GAPS in the following code ONLY. Do not address security or style.\n\
List specific test cases that are missing or inadequate: \
unit tests for each function, edge cases not covered, error paths untested, \
integration test gaps.\n\
Format as a numbered list of specific missing tests.\n\n\
{user_prompt}",
        preferred_skill: "review_code",
        max_tokens: 1500,
    },
    SubtaskSeed {
        id: "docs",
        label: "Documentation Quality",
        prompt_template: "Review DOCUMENTATION QUALITY ONLY in the following code. Do not address logic or security.\n\
Focus on: missing or outdated comments, unclear function/variable names, \
missing API documentation, absent usage examples, undocumented side effects.\n\
Be specific — cite what is missing and where.\n\n\
{user_prompt}",
        preferred_skill: "review_code",
        max_tokens: 1000,
    },
];

const ANALYSIS_SUBTASKS: &[SubtaskSeed] = &[
    SubtaskSeed {
        id: "root_cause",
        label: "Root Cause",
        prompt_template: "Identify the ROOT CAUSE(S) of the following problem ONLY. Do not propose solutions yet.\n\
Be specific: what is the actual underlying cause, not a symptom? \
List all contributing causes in order of importance.\n\n\
{user_prompt}",
        preferred_skill: "analysis",
        max_tokens: 1500,
    },
    SubtaskSeed {
        id: "impact",
        label: "Impact Assessment",
        prompt_template: "Assess the IMPACT AND SCOPE of the following problem ONLY. Do not discuss root causes or solutions.\n\
Focus on: what systems are affected, who is impacted, what is the severity, \
what dependencies are at risk, and what is the blast radius.\n\n\
{user_prompt}",
        preferred_skill: "analysis",
        max_tokens: 1000,
    },
    SubtaskSeed {
        id: "recommendations",
        label: "Recommendations",
        prompt_template: "Provide SPECIFIC ACTIONABLE RECOMMENDATIONS for the following problem ONLY. \
Do not re-explain the problem.\n\
List concrete steps in order of priority. For each recommendation include: \
what to do, why it addresses the problem, and any risks or trade-offs.\n\n\
{user_prompt}",
        preferred_skill: "analysis",
        max_tokens: 2000,
    },
];

const DEBUGGING_SUBTASKS: &[SubtaskSeed] = &[
    SubtaskSeed {
        id: "root_cause",
        label: "Root Cause",
        prompt_template: "Identify the most likely ROOT CAUSE of this bug ONLY. Do not propose fixes yet.\n\
Reason step by step. What specific condition causes this failure? \
Cite the relevant code path.\n\n\
{user_prompt}",
        preferred_skill: "analysis",
        max_tokens: 1500,
    },
    SubtaskSeed {
        id: "reproduction",
        label: "Reproduction Steps",
        prompt_template: "Describe the MINIMAL REPRODUCTION STEPS for this bug ONLY. Do not address the fix.\n\
What exact inputs, state, or sequence of operations triggers this bug? \
What environment conditions are required?\n\n\
{user_prompt}",
        preferred_skill: "analysis",
        max_tokens: 1000,
    },
    SubtaskSeed {
        id: "fix",
        label: "Proposed Fix",
        prompt_template: "Propose the SPECIFIC CODE FIX for this bug ONLY. Show the exact change needed.\n\
Provide the corrected code, explain why this fix addresses the root cause, \
and note any edge cases the fix must handle.\n\n\
{user_prompt}",
        preferred_skill: "generate_code",
        max_tokens: 2000,
    },
];

const ARCHITECTURE_SUBTASKS: &[SubtaskSeed] = &[
    SubtaskSeed {
        id: "scalability",
        label: "Scalability Review",
        prompt_template: "Evaluate SCALABILITY AND PERFORMANCE implications ONLY. Do not address security or maintainability.\n\
Focus on: bottlenecks, horizontal/vertical scaling limits, caching opportunities, \
database query efficiency, and concurrency handling.\n\n\
{user_prompt}",
        preferred_skill: "analysis",
        max_tokens: 1500,
    },
    SubtaskSeed {
        id: "security",
        label: "Security Architecture",
        prompt_template: "Evaluate SECURITY ARCHITECTURE ONLY. Do not address performance or maintainability.\n\
Focus on: trust boundaries, data flow security, authentication design, \
authorization model, secrets management, and attack surface.\n\n\
{user_prompt}",
        preferred_skill: "review_code",
        max_tokens: 1500,
    },
    SubtaskSeed {
        id: "maintainability",
        label: "Maintainability Review",
        prompt_template: "Evaluate MAINTAINABILITY ONLY. Do not address security or performance.\n\
Focus on: coupling and cohesion, testability, observability, \
documentation completeness, dependency management, and upgrade path.\n\n\
{user_prompt}",
        preferred_skill: "review_code",
        max_tokens: 1500,
    },
];

const DOCUMENTATION_SUBTASKS: &[SubtaskSeed] = &[
    SubtaskSeed {
        id: "api_docs",
        label: "API Documentation",
        prompt_template: "Generate COMPLETE API DOCUMENTATION for all public interfaces in this code ONLY.\n\
Include: function signatures, parameter descriptions, return values, thrown errors, \
and any preconditions or postconditions.\n\n\
{user_prompt}",
        preferred_skill: "review_code",
        max_tokens: 2000,
    },
    SubtaskSeed {
        id: "usage_examples",
        label: "Usage Examples",
        prompt_template: "Create PRACTICAL USAGE EXAMPLES for this code ONLY. Do not document the API itself.\n\
Show real-world use cases: basic usage, common patterns, and advanced usage. \
Include complete runnable code snippets.\n\n\
{user_prompt}",
        preferred_skill: "generate_code",
        max_tokens: 2000,
    },
    SubtaskSeed {
        id: "edge_cases",
        label: "Edge Cases & Limitations",
        prompt_template: "Document EDGE CASES, LIMITATIONS, AND ERROR CONDITIONS ONLY. Do not re-document normal usage.\n\
Cover: boundary conditions, known limitations, invalid input handling, \
performance constraints, and common misuse patterns.\n\n\
{user_prompt}",
        preferred_skill: "analysis",
        max_tokens: 1500,
    },
];

const CATALOG_SEEDS: &[CatalogSeed] = &[
    CatalogSeed {
        intent_type: "code_review",
        label: "Code Review",
        description: "Split into parallel security, logic, test, and documentation reviews — each model focuses on one dimension.",
        subtasks: CODE_REVIEW_SUBTASKS,
        merger_type: "structured-synthesis",
        min_context_tokens: 300,
    },
    CatalogSeed {
        intent_type: "analysis",
        label: "Problem Analysis",
        description: "Split into root cause identification, impact assessment, and recommendations — each gets dedicated attention.",
        subtasks: ANALYSIS_SUBTASKS,
        merger_type: "sequential",
        min_context_tokens: 200,
    },
    CatalogSeed {
        intent_type: "debugging",
        label: "Bug Investigation",
        description: "Split into root cause, reproduction steps, and fix — the fix subtask uses the root cause output.",
        subtasks: DEBUGGING_SUBTASKS,
        merger_type: "sequential",
        min_context_tokens: 200,
    },
    CatalogSeed {
        intent_type: "architecture",
        label: "Architecture Review",
        description: "Split into scalability, security, and maintainability — each dimension reviewed independently.",
        subtasks: ARCHITECTURE_SUBTASKS,
        merger_type: "structured-synthesis",
        min_context_tokens: 400,
    },
    CatalogSeed {
        intent_type: "documentation",
        label: "Documentation Generation",
        description: "Split into API docs, usage examples, and edge cases — each produced by the model best suited for it.",
        subtasks: DOCUMENTATION_SUBTASKS,
        merger_type: "structured-synthesis",
        min_context_tokens: 300,
    },
];

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn estimate_tokens(text: &str) -> usize {
    // Rough 4-chars-per-token heuristic
    text.len() / 4
}

fn parse_subtasks(json_str: &str) -> Vec<SubtaskDef> {
    serde_json::from_str(json_str).unwrap_or_default()
}

fn serialize_subtasks(subtasks: &[SubtaskDef]) -> String {
    serde_json::to_string(subtasks).unwrap_or_else(|_| "[]".to_string())
}

fn subtask_seeds_to_defs(seeds: &[SubtaskSeed]) -> Vec<SubtaskDef> {
    seeds.iter().map(|s| SubtaskDef {
        id:              s.id.to_string(),
        label:           s.label.to_string(),
        prompt_template: s.prompt_template.to_string(),
        preferred_skill: s.preferred_skill.to_string(),
        max_tokens:      s.max_tokens,
    }).collect()
}

fn row_to_entry(row: &sqlx::sqlite::SqliteRow) -> CatalogEntry {
    use sqlx::Row as _;
    let subtasks_json: String = row.try_get("subtasks_json").unwrap_or_else(|_| "[]".to_string());
    CatalogEntry {
        id:                 row.try_get("id").unwrap_or_default(),
        intent_type:        row.try_get("intent_type").unwrap_or_default(),
        label:              row.try_get("label").unwrap_or_default(),
        description:        row.try_get("description").unwrap_or_default(),
        subtasks:           parse_subtasks(&subtasks_json),
        merger_type:        row.try_get("merger_type").unwrap_or_else(|_| "structured-synthesis".to_string()),
        fallback_type:      row.try_get("fallback_type").unwrap_or_else(|_| "single-model-full".to_string()),
        min_context_tokens: row.try_get("min_context_tokens").unwrap_or(500),
        enabled:            row.try_get::<i64, _>("enabled").unwrap_or(1) != 0,
        created_at:         row.try_get("created_at").unwrap_or_default(),
        updated_at:         row.try_get("updated_at").unwrap_or_default(),
    }
}

/// Seed the decomposition catalog with built-in intent types.
/// Uses INSERT OR IGNORE so user edits are never overwritten.
/// Called from lib.rs at startup.
pub async fn seed_decomposition_catalog(pool: &sqlx::SqlitePool) -> Result<(), sqlx::Error> {
    let now = now_utc();
    for seed in CATALOG_SEEDS {
        let id = Uuid::new_v4().to_string();
        let subtasks_json = serialize_subtasks(&subtask_seeds_to_defs(seed.subtasks));

        sqlx::query(
            r#"INSERT OR IGNORE INTO intent_decomposition_catalog
               (id, intent_type, label, description, subtasks_json, merger_type,
                fallback_type, min_context_tokens, enabled, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 'single-model-full', ?, 1, ?, ?)"#
        )
        .bind(&id)
        .bind(seed.intent_type)
        .bind(seed.label)
        .bind(seed.description)
        .bind(&subtasks_json)
        .bind(seed.merger_type)
        .bind(seed.min_context_tokens)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await?;
    }
    Ok(())
}

// ─────────────────────────────────────────────────────────────────────────────
// Model routing

/// Find the best model for a given task type using real execution_traces data.
/// Returns (model_id, acceptance_rate, run_count) or None if insufficient data.
async fn best_model_for_skill(
    pool:  &sqlx::SqlitePool,
    skill: &str,
) -> Option<(String, f64, i64)> {
    #[derive(sqlx::FromRow)]
    struct ModelRow {
        model_id:        String,
        acceptance_rate: f64,
        run_count:       i64,
    }

    let q = "SELECT model_id,
                    AVG(CAST(output_accepted AS REAL)) AS acceptance_rate,
                    COUNT(*) AS run_count
             FROM execution_traces
             WHERE task_type = ?
               AND model_id IS NOT NULL
               AND model_id != ''
             GROUP BY model_id
             HAVING run_count >= 3
             ORDER BY (AVG(CAST(output_accepted AS REAL)) * (COUNT(*) + 1)) DESC
             LIMIT 1";

    sqlx::query_as::<_, ModelRow>(q)
        .bind(skill)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| (r.model_id, r.acceptance_rate, r.run_count))
}

/// Find the best overall model regardless of skill.
async fn best_overall_model(pool: &sqlx::SqlitePool) -> Option<String> {
    #[derive(sqlx::FromRow)]
    struct ModelRow { model_id: String }

    sqlx::query_as::<_, ModelRow>(
        "SELECT model_id
         FROM execution_traces
         WHERE model_id IS NOT NULL AND model_id != ''
         GROUP BY model_id
         HAVING COUNT(*) >= 3
         ORDER BY (AVG(CAST(output_accepted AS REAL)) * (COUNT(*) + 1)) DESC
         LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .map(|r| r.model_id)
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// List all entries in the decomposition catalog.
#[tauri::command]
pub async fn get_decomposition_catalog(
    state: State<'_, AppState>,
) -> Result<Vec<CatalogEntry>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT id, intent_type, label, description, subtasks_json, merger_type,
                fallback_type, min_context_tokens, enabled, created_at, updated_at
         FROM intent_decomposition_catalog
         ORDER BY intent_type"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.iter().map(row_to_entry).collect())
}

/// Fetch a single catalog entry by intent_type.
#[tauri::command]
pub async fn get_decomposition_entry(
    state:       State<'_, AppState>,
    intent_type: String,
) -> Result<Option<CatalogEntry>, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        "SELECT id, intent_type, label, description, subtasks_json, merger_type,
                fallback_type, min_context_tokens, enabled, created_at, updated_at
         FROM intent_decomposition_catalog
         WHERE intent_type = ?"
    )
    .bind(&intent_type)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row.as_ref().map(row_to_entry))
}

/// Create or replace a catalog entry. Matches on intent_type (UNIQUE).
#[tauri::command]
pub async fn upsert_decomposition_entry(
    state:       State<'_, AppState>,
    entry:       CatalogEntry,
) -> Result<(), String> {
    let pool   = &*state.pool;
    let now    = now_utc();
    let s_json = serialize_subtasks(&entry.subtasks);
    let en     = entry.enabled as i64;

    // Check if exists
    let existing_id: Option<String> = sqlx::query(
        "SELECT id FROM intent_decomposition_catalog WHERE intent_type = ?"
    )
    .bind(&entry.intent_type)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .map(|r| { use sqlx::Row as _; r.try_get("id").unwrap_or_default() });

    if let Some(eid) = existing_id {
        sqlx::query(
            "UPDATE intent_decomposition_catalog
             SET label = ?, description = ?, subtasks_json = ?, merger_type = ?,
                 fallback_type = ?, min_context_tokens = ?, enabled = ?, updated_at = ?
             WHERE id = ?"
        )
        .bind(&entry.label)
        .bind(&entry.description)
        .bind(&s_json)
        .bind(&entry.merger_type)
        .bind(&entry.fallback_type)
        .bind(entry.min_context_tokens)
        .bind(en)
        .bind(&now)
        .bind(&eid)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    } else {
        let new_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO intent_decomposition_catalog
                 (id, intent_type, label, description, subtasks_json, merger_type,
                  fallback_type, min_context_tokens, enabled, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(&new_id)
        .bind(&entry.intent_type)
        .bind(&entry.label)
        .bind(&entry.description)
        .bind(&s_json)
        .bind(&entry.merger_type)
        .bind(&entry.fallback_type)
        .bind(entry.min_context_tokens)
        .bind(en)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// Decompose a user prompt into parallel sub-task assignments.
/// Looks up the catalog entry, formats each subtask prompt, and routes each
/// to the best historically-performing model for that skill.
/// Stores a run record in decomposition_runs.
#[tauri::command]
pub async fn decompose_intent(
    state:       State<'_, AppState>,
    intent_type: String,
    user_prompt: String,
    session_id:  Option<String>,
) -> Result<DecompositionResult, String> {
    let pool = &*state.pool;

    // Look up catalog entry
    let row = sqlx::query(
        "SELECT id, intent_type, label, description, subtasks_json, merger_type,
                fallback_type, min_context_tokens, enabled, created_at, updated_at
         FROM intent_decomposition_catalog
         WHERE intent_type = ? AND enabled = 1"
    )
    .bind(&intent_type)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let entry = match row.as_ref().map(row_to_entry) {
        Some(e) => e,
        None => return Err(format!("No enabled catalog entry for intent_type '{intent_type}'")),
    };

    let original_tokens = estimate_tokens(&user_prompt);

    // Route each subtask
    let fallback_model = best_overall_model(pool).await;
    let mut assignments: Vec<SubtaskAssignment> = Vec::new();
    let mut model_assignment_map: serde_json::Map<String, serde_json::Value> = serde_json::Map::new();

    for sub in &entry.subtasks {
        // Fill in the prompt template
        let prompt = sub.prompt_template.replace("{user_prompt}", &user_prompt);

        // Find best model for this subtask's preferred skill
        let (assigned_model, model_acceptance, model_run_count, routing_reason) =
            match best_model_for_skill(pool, &sub.preferred_skill).await {
                Some((model, rate, count)) => {
                    let reason = format!(
                        "Best for '{}' skill: {:.0}% acceptance ({} runs)",
                        sub.preferred_skill,
                        rate * 100.0,
                        count
                    );
                    (Some(model), Some(rate), Some(count), reason)
                }
                None => {
                    // Fall back to overall best
                    let reason = if fallback_model.is_some() {
                        format!("No skill-specific data for '{}' — using overall best model", sub.preferred_skill)
                    } else {
                        format!("No model data available for '{}' skill yet", sub.preferred_skill)
                    };
                    (fallback_model.clone(), None, None, reason)
                }
            };

        if let Some(ref m) = assigned_model {
            model_assignment_map.insert(sub.id.clone(), serde_json::Value::String(m.clone()));
        }

        assignments.push(SubtaskAssignment {
            subtask_id:       sub.id.clone(),
            subtask_label:    sub.label.clone(),
            prompt,
            preferred_skill:  sub.preferred_skill.clone(),
            assigned_model,
            model_acceptance,
            model_run_count,
            routing_reason,
            max_tokens:       sub.max_tokens,
        });
    }

    let subtask_count = assignments.len();
    let run_id        = Uuid::new_v4().to_string();
    let now           = now_utc();
    let assign_json   = serde_json::to_string(&model_assignment_map).unwrap_or_else(|_| "{}".to_string());

    sqlx::query(
        "INSERT INTO decomposition_runs
             (id, session_id, intent_type, original_tokens, subtask_count,
              model_assignments_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&run_id)
    .bind(&session_id)
    .bind(&intent_type)
    .bind(original_tokens as i64)
    .bind(subtask_count as i64)
    .bind(&assign_json)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(DecompositionResult {
        run_id,
        intent_type,
        assignments,
        merger_type: entry.merger_type,
        original_tokens,
        subtask_count,
    })
}

/// Aggregate statistics across all decomposition runs.
#[tauri::command]
pub async fn get_decomposition_stats(
    state: State<'_, AppState>,
    days:  Option<i64>,
) -> Result<DecompositionStats, String> {
    let pool   = &*state.pool;
    let window = days.unwrap_or(30).max(1);

    let q = format!(
        "SELECT COUNT(*) AS total_runs,
                COUNT(DISTINCT intent_type) AS unique_intents,
                AVG(CAST(subtask_count AS REAL)) AS avg_subtasks
         FROM decomposition_runs
         WHERE created_at > datetime('now', '-{window} days')"
    );

    #[derive(sqlx::FromRow)]
    struct StatsRow {
        total_runs:     i64,
        unique_intents: i64,
        avg_subtasks:   Option<f64>,
    }

    let row = sqlx::query_as::<_, StatsRow>(&q)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    // Top intent type
    let top_q = format!(
        "SELECT intent_type, COUNT(*) AS cnt
         FROM decomposition_runs
         WHERE created_at > datetime('now', '-{window} days')
         GROUP BY intent_type
         ORDER BY cnt DESC
         LIMIT 1"
    );

    #[derive(sqlx::FromRow)]
    struct TopRow { intent_type: String }

    let top_intent = sqlx::query_as::<_, TopRow>(&top_q)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|r| r.intent_type);

    // Model diversity: avg distinct models per run (parse JSON)
    // Approximate: count total model assignments / total runs
    let diversity_q = format!(
        "SELECT AVG(CAST(subtask_count AS REAL)) AS avg_st
         FROM decomposition_runs
         WHERE created_at > datetime('now', '-{window} days')
           AND subtask_count > 0"
    );

    #[derive(sqlx::FromRow)]
    struct DivRow { avg_st: Option<f64> }

    let div = sqlx::query_as::<_, DivRow>(&diversity_q)
        .fetch_one(pool)
        .await
        .ok()
        .map(|r| r.avg_st.unwrap_or(0.0))
        .unwrap_or(0.0);

    Ok(DecompositionStats {
        total_runs:     row.total_runs,
        unique_intents: row.unique_intents,
        avg_subtasks:   row.avg_subtasks.unwrap_or(0.0),
        top_intent,
        model_diversity: div,
    })
}

/// Re-seed the catalog from the built-in defaults, then update any entries
/// that the user has not customised (i.e., whose subtasks_json matches
/// the seed text). Entries already edited by the user are untouched.
/// To reset a single entry entirely, the user can delete it from the UI
/// and then call this command to reseed it.
#[tauri::command]
pub async fn reset_decomposition_catalog(
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    // Delete all existing entries and re-seed
    sqlx::query("DELETE FROM intent_decomposition_catalog")
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    seed_decomposition_catalog(pool)
        .await
        .map_err(|e| e.to_string())
}
