// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O14 — Prompt Template Learning
// =================================
// Identifies which prompt phrase patterns correlate with higher acceptance rates
// for each model-family + task-type combination. All analysis runs locally against
// sessions + execution_traces — no prompt content leaves the device.
//
// Algorithm:
//   1. Load accepted and rejected runs per (model_bucket, task_type) from execution_traces.
//   2. Fetch the session.prompt for each run_id.
//   3. Extract instruction phrases: split prompt on sentence boundaries + newlines,
//      take the first 400 chars (instruction area), keep chunks 10–120 chars.
//   4. For each phrase: score = (accepted_with / accepted_total) - (rejected_with / rejected_total)
//   5. Create a template rule if score ≥ 0.20 AND accepted_with ≥ 3.
//
// Model bucketing mirrors O2: claude* → anthropic, gpt*/openai* → openai, etc.
// Rules generalise across model versions within the same family.
//
// Tauri commands:
//   analyze_prompt_templates(days?)             → PromptTemplateReport
//   get_prompt_templates()                      → Vec<PromptTemplate>
//   get_templates_for_run(model_id, task_type)  → Vec<String>
//   toggle_prompt_template(id, enabled)         → ()
//   dismiss_prompt_template(id)                 → ()
//   delete_prompt_template(id)                  → ()

use std::collections::HashMap;

use serde::Serialize;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Public types

#[derive(Debug, Serialize, Clone)]
pub struct PromptTemplate {
    pub id:               String,
    pub model_bucket:     String,
    pub task_type:        String,
    pub template_phrase:  String,
    pub acceptance_delta: f64,
    pub run_count_with:   i64,
    pub run_count_without: i64,
    pub enabled:          bool,
    pub dismissed:        bool,
    pub created_at:       String,
}

#[derive(Debug, Serialize)]
pub struct PromptTemplateReport {
    pub templates_found:  usize,
    pub templates_new:    usize,
    pub window_days:      i64,
    pub groups_analyzed:  usize,
    pub sessions_scanned: usize,
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers

fn model_bucket(model_id: &str) -> &'static str {
    let id = model_id.to_ascii_lowercase();
    if id.contains("claude")                        { return "anthropic"; }
    if id.contains("gpt") || id.contains("openai")  { return "openai"; }
    if id.contains("gemini")                        { return "google"; }
    if id.contains("qwen")                          { return "qwen"; }
    if id.contains("llama")                         { return "llama"; }
    if id.contains("mistral") || id.contains("mixtral") { return "mistral"; }
    "local"
}

/// Extract instruction phrases from the first 400 chars of a prompt.
/// Splits on common sentence/clause boundaries, keeps chunks 10–120 chars,
/// normalises whitespace, lowercases. Returns up to 30 unique phrases.
fn extract_phrases(prompt: &str) -> Vec<String> {
    let head: &str = &prompt[..prompt.len().min(400)];
    // Split on sentence-ending punctuation followed by whitespace, or newlines
    let chunks: Vec<&str> = head
        .split(|c: char| c == '\n' || c == '.' || c == '!' || c == '?' || c == ';')
        .collect();

    let mut out: Vec<String> = Vec::new();
    for chunk in chunks {
        let trimmed = chunk.trim();
        if trimmed.len() < 10 || trimmed.len() > 120 { continue; }
        // Normalise internal whitespace
        let normalised: String = trimmed
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if !normalised.is_empty() && !out.contains(&normalised) {
            out.push(normalised);
        }
        if out.len() >= 30 { break; }
    }
    out
}

// ─────────────────────────────────────────────────────────────────────────────
// Analysis engine

/// Run phrase-frequency analysis over the last `days` days.
#[tauri::command]
pub async fn analyze_prompt_templates(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<PromptTemplateReport, String> {
    let pool = &*state.pool;
    let window = days.unwrap_or(30).max(1);

    // ── Load all relevant traces with their prompt text ─────────────────────
    #[derive(sqlx::FromRow)]
    struct TraceRow {
        model_id:        String,
        task_type:       String,
        output_accepted: i64,
        prompt:          Option<String>,
    }

    let q = format!(
        "SELECT et.model_id, et.task_type, et.output_accepted, s.prompt
         FROM execution_traces et
         LEFT JOIN sessions s ON s.id = et.session_id
         WHERE et.created_at > datetime('now', '-{window} days')
           AND s.prompt IS NOT NULL
           AND LENGTH(s.prompt) >= 10"
    );
    let rows = sqlx::query_as::<_, TraceRow>(&q)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

    let sessions_scanned = rows.len();

    // ── Group by (model_bucket, task_type) ───────────────────────────────────
    // Each group holds vecs of phrases for accepted and rejected runs.
    type GroupKey = (String, String); // (model_bucket, task_type)
    let mut accepted_phrases: HashMap<GroupKey, Vec<Vec<String>>> = HashMap::new();
    let mut rejected_phrases: HashMap<GroupKey, Vec<Vec<String>>> = HashMap::new();

    for row in &rows {
        let bucket = model_bucket(&row.model_id).to_string();
        let key = (bucket, row.task_type.clone());
        let prompt = row.prompt.as_deref().unwrap_or("");
        let phrases = extract_phrases(prompt);
        if row.output_accepted != 0 {
            accepted_phrases.entry(key).or_default().push(phrases);
        } else {
            rejected_phrases.entry(key).or_default().push(phrases);
        }
    }

    let groups_analyzed = accepted_phrases.len();

    // ── Score phrases per group ───────────────────────────────────────────────
    struct NewTemplate {
        model_bucket:     String,
        task_type:        String,
        template_phrase:  String,
        acceptance_delta: f64,
        run_count_with:   i64,
        run_count_without: i64,
    }

    let mut candidates: Vec<NewTemplate> = Vec::new();

    for ((bucket, task_type), accepted_sets) in &accepted_phrases {
        let rejected_sets = rejected_phrases
            .get(&(bucket.clone(), task_type.clone()))
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let total_accepted = accepted_sets.len();
        let total_rejected = rejected_sets.len();
        if total_accepted < 3 { continue; }

        // Collect all unique phrases seen in accepted runs
        let mut all_phrases: Vec<String> = Vec::new();
        for set in accepted_sets.iter() {
            for p in set {
                if !all_phrases.contains(p) {
                    all_phrases.push(p.clone());
                }
            }
        }

        for phrase in &all_phrases {
            // Count accepted runs that contain this phrase
            let acc_with = accepted_sets
                .iter()
                .filter(|set| set.contains(phrase))
                .count() as f64;
            // Count rejected runs that contain this phrase
            let rej_with = rejected_sets
                .iter()
                .filter(|set| set.contains(phrase))
                .count() as f64;

            let acc_rate = acc_with / total_accepted as f64;
            let rej_rate = if total_rejected > 0 {
                rej_with / total_rejected as f64
            } else {
                0.0
            };

            let delta = acc_rate - rej_rate;

            // Only keep meaningful signals
            if delta >= 0.20 && acc_with >= 3.0 {
                let run_count_without = (total_accepted as f64 - acc_with) as i64
                    + (total_rejected as f64 - rej_with) as i64;
                candidates.push(NewTemplate {
                    model_bucket:     bucket.clone(),
                    task_type:        task_type.clone(),
                    template_phrase:  phrase.clone(),
                    acceptance_delta: delta,
                    run_count_with:   acc_with as i64,
                    run_count_without,
                });
            }
        }
    }

    // ── Upsert templates ─────────────────────────────────────────────────────
    let mut templates_new = 0usize;
    let templates_found   = candidates.len();

    for c in &candidates {
        let existing: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM prompt_templates
             WHERE model_bucket = ? AND task_type = ? AND template_phrase = ?",
        )
        .bind(&c.model_bucket)
        .bind(&c.task_type)
        .bind(&c.template_phrase)
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        if let Some((eid,)) = existing {
            // Update delta and counts
            let _ = sqlx::query(
                "UPDATE prompt_templates
                 SET acceptance_delta  = MAX(acceptance_delta, ?),
                     run_count_with    = ?,
                     run_count_without = ?,
                     updated_at        = datetime('now')
                 WHERE id = ?",
            )
            .bind(c.acceptance_delta)
            .bind(c.run_count_with)
            .bind(c.run_count_without)
            .bind(&eid)
            .execute(pool)
            .await;
        } else {
            templates_new += 1;
            let id = Uuid::new_v4().to_string();
            let _ = sqlx::query(
                "INSERT INTO prompt_templates
                     (id, model_bucket, task_type, template_phrase,
                      acceptance_delta, run_count_with, run_count_without,
                      enabled, dismissed)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0)",
            )
            .bind(&id)
            .bind(&c.model_bucket)
            .bind(&c.task_type)
            .bind(&c.template_phrase)
            .bind(c.acceptance_delta)
            .bind(c.run_count_with)
            .bind(c.run_count_without)
            .execute(pool)
            .await;
        }
    }

    Ok(PromptTemplateReport {
        templates_found,
        templates_new,
        window_days: window,
        groups_analyzed,
        sessions_scanned,
    })
}

/// Return all prompt templates, enabled first, then by acceptance_delta descending.
#[tauri::command]
pub async fn get_prompt_templates(
    state: State<'_, AppState>,
) -> Result<Vec<PromptTemplate>, String> {
    let pool = &*state.pool;

    #[derive(sqlx::FromRow)]
    struct Row {
        id:               String,
        model_bucket:     String,
        task_type:        String,
        template_phrase:  String,
        acceptance_delta: f64,
        run_count_with:   i64,
        run_count_without: i64,
        enabled:          i64,
        dismissed:        i64,
        created_at:       String,
    }

    let rows = sqlx::query_as::<_, Row>(
        "SELECT id, model_bucket, task_type, template_phrase,
                acceptance_delta, run_count_with, run_count_without,
                enabled, dismissed, created_at
         FROM prompt_templates
         ORDER BY dismissed ASC, enabled DESC, acceptance_delta DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to load prompt templates: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| PromptTemplate {
            id:               r.id,
            model_bucket:     r.model_bucket,
            task_type:        r.task_type,
            template_phrase:  r.template_phrase,
            acceptance_delta: r.acceptance_delta,
            run_count_with:   r.run_count_with,
            run_count_without: r.run_count_without,
            enabled:          r.enabled != 0,
            dismissed:        r.dismissed != 0,
            created_at:       r.created_at,
        })
        .collect())
}

/// Return enabled template phrases to prepend for a specific model_id + task_type.
/// Called by the executor before dispatching a task. Returns phrases ordered by
/// acceptance_delta descending (most impactful first), capped at 5.
#[tauri::command]
pub async fn get_templates_for_run(
    state: State<'_, AppState>,
    model_id: String,
    task_type: String,
) -> Result<Vec<String>, String> {
    let pool = &*state.pool;
    let bucket = model_bucket(&model_id).to_string();

    #[derive(sqlx::FromRow)]
    struct Row { template_phrase: String }

    let rows = sqlx::query_as::<_, Row>(
        "SELECT template_phrase FROM prompt_templates
         WHERE (model_bucket = ? OR model_bucket = 'any')
           AND task_type  = ?
           AND enabled    = 1
           AND dismissed  = 0
         ORDER BY acceptance_delta DESC
         LIMIT 5",
    )
    .bind(&bucket)
    .bind(&task_type)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to load templates for run: {e}"))?;

    Ok(rows.into_iter().map(|r| r.template_phrase).collect())
}

/// Enable or disable a prompt template.
#[tauri::command]
pub async fn toggle_prompt_template(
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    let pool = &*state.pool;
    let val: i64 = if enabled { 1 } else { 0 };
    sqlx::query(
        "UPDATE prompt_templates SET enabled = ?, updated_at = datetime('now') WHERE id = ?",
    )
    .bind(val)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to toggle template: {e}"))?;
    Ok(())
}

/// Dismiss a template — it will no longer appear in the active list or be applied.
#[tauri::command]
pub async fn dismiss_prompt_template(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query(
        "UPDATE prompt_templates SET dismissed = 1, enabled = 0, updated_at = datetime('now') WHERE id = ?",
    )
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to dismiss template: {e}"))?;
    Ok(())
}

/// Permanently delete a prompt template.
#[tauri::command]
pub async fn delete_prompt_template(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM prompt_templates WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to delete template: {e}"))?;
    Ok(())
}
