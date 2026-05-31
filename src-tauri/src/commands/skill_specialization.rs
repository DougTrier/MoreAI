// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O4 — Dynamic Skill Specialization
// ====================================
// Agents that repeatedly handle the same task type accumulate a specialization
// profile — a set of human-readable rules that capture what works and what
// fails for this specific codebase. The profile is prepended to future agent
// system prompts so the agent already "knows" your codebase patterns on the
// first attempt.
//
// Three rule sources:
//   accepted_pattern   — phrases from accepted alignment_mirror signals that
//                        recur ≥ 3 times for a given task_type
//   alignment_signal   — preference_key/value pairs from accepted+edited signals
//                        that appear ≥ 2 times; surfaced as positive guidelines
//   failure_correction — corrections from failure_patterns table for matching
//                        intent_type, confidence ≥ 0.5, not dismissed
//
// Profile is keyed on (profile_type, project_id). project_id = NULL means
// app-global (applies to all sessions for that task type).
//
// Migration: 0277_skill_specialization_profiles.sql
//
// Tauri commands:
//   build_specialization_profiles(project_id?, days?) → SpecializationReport
//   get_specialization_profile(profile_type, project_id?) → Option<SpecializationProfile>
//   list_specialization_profiles()  → Vec<SpecializationProfile>
//   update_specialization_rule(profile_id, rule_index, new_text) → ()
//   reset_specialization_profile(profile_id)  → ()
//   get_specialization_prompt(profile_type, project_id?) → Option<String>
//   toggle_specialization_profile(profile_id, enabled) → ()

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Public types

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SpecializationRule {
    pub source: String, // accepted_pattern | alignment_signal | failure_correction | manual
    pub text: String,   // human-readable rule
    pub weight: f64,    // 0–1; higher = more reliable evidence
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct SpecializationProfile {
    pub id: String,
    pub profile_type: String,
    pub project_id: Option<String>,
    pub rules: Vec<SpecializationRule>,
    pub run_count: i64,
    pub last_updated: String,
    pub enabled: bool,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct SpecializationReport {
    pub profiles_built: usize,
    pub profiles_updated: usize,
    pub rules_added: usize,
    pub task_types_found: usize,
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn parse_rules(json_str: &str) -> Vec<SpecializationRule> {
    serde_json::from_str(json_str).unwrap_or_default()
}

fn serialize_rules(rules: &[SpecializationRule]) -> String {
    serde_json::to_string(rules).unwrap_or_else(|_| "[]".to_string())
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Analyse accepted outputs and failure patterns to build/refresh specialization
/// profiles for each task_type. Safe to run repeatedly — UPSERT by (profile_type, project_id).
#[tauri::command]
pub async fn build_specialization_profiles(
    state: State<'_, AppState>,
    project_id: Option<String>,
    days: Option<i64>,
) -> Result<SpecializationReport, String> {
    let pool = &*state.pool;
    let window = days.unwrap_or(90).max(1);
    let proj = project_id.as_deref().unwrap_or("");
    let now = now_utc();

    let mut profiles_built = 0usize;
    let mut profiles_updated = 0usize;
    let mut rules_added_total = 0usize;

    // ── Collect distinct task types with enough accepted runs ─────────────────
    #[derive(sqlx::FromRow)]
    struct TaskRow {
        task_type: String,
        run_count: i64,
    }

    let task_q = format!(
        "SELECT task_type, COUNT(*) AS run_count
         FROM execution_traces
         WHERE output_accepted = 1
           AND task_type IS NOT NULL
           AND task_type != ''
           AND created_at > datetime('now', '-{window} days')
         GROUP BY task_type
         HAVING run_count >= 5
         ORDER BY run_count DESC
         LIMIT 20"
    );

    let task_rows: Vec<TaskRow> = sqlx::query_as::<_, TaskRow>(&task_q)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

    let task_types_found = task_rows.len();

    for task in &task_rows {
        let tt = &task.task_type;
        let mut new_rules: Vec<SpecializationRule> = Vec::new();

        // ── Source 1: Alignment signal patterns ────────────────────────────────
        // Accepted or edited alignment signals whose preference_key recurs ≥2 times
        #[derive(sqlx::FromRow)]
        struct AlignRow {
            preference_key: String,
            preference_value: String,
            cnt: i64,
            avg_conf: f64,
        }

        let align_q = format!(
            "SELECT am.preference_key, am.preference_value,
                    COUNT(*) AS cnt, AVG(am.confidence) AS avg_conf
             FROM alignment_mirror am
             JOIN execution_traces et ON et.session_id = am.intent_hash
             WHERE am.signal_type IN ('accepted', 'edited')
               AND am.dismissed    = 0
               AND et.task_type    = ?
               AND et.output_accepted = 1
               AND am.observed_at  > datetime('now', '-{window} days')
               AND am.preference_value != ''
             GROUP BY am.preference_key, am.preference_value
             HAVING cnt >= 2
             ORDER BY cnt DESC
             LIMIT 8"
        );

        if let Ok(rows) = sqlx::query_as::<_, AlignRow>(&align_q)
            .bind(tt)
            .fetch_all(pool)
            .await
        {
            for row in &rows {
                let text = format!(
                    "Style preference observed in accepted {} outputs: {} → {}",
                    tt, row.preference_key, row.preference_value
                );
                new_rules.push(SpecializationRule {
                    source: "alignment_signal".to_string(),
                    text,
                    weight: (row.cnt as f64 / 20.0).min(0.95).max(0.30) * row.avg_conf,
                    created_at: now.clone(),
                });
            }
        }

        // ── Source 2: Accepted phrase patterns from session prompts ────────────
        // Phrases found in session prompts that precede accepted outputs for this task_type
        // Extract the first 500 chars of each accepted session prompt for this task_type
        // then tokenise into 20–100 char runs that appear ≥3 times
        // We do this in two queries: fetch prompts, then bucket in Rust
        #[derive(sqlx::FromRow)]
        struct PromptRow {
            prompt: Option<String>,
        }

        let prompt_q = format!(
            "SELECT s.prompt
             FROM sessions s
             JOIN execution_traces et ON et.session_id = s.id
             WHERE et.output_accepted = 1
               AND et.task_type       = ?
               AND et.created_at      > datetime('now', '-{window} days')
               AND s.prompt IS NOT NULL
             LIMIT 200"
        );

        // Collect phrase fragments from accepted prompts
        let mut phrase_counts: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        if let Ok(p_rows) = sqlx::query_as::<_, PromptRow>(&prompt_q)
            .bind(tt)
            .fetch_all(pool)
            .await
        {
            for pr in &p_rows {
                if let Some(ref prompt) = pr.prompt {
                    // Extract instruction-like sentences (20–120 chars, contains verb)
                    for chunk in prompt.split(['.', '\n', ';']) {
                        let chunk = chunk.trim();
                        if chunk.len() >= 20 && chunk.len() <= 120 {
                            // Basic heuristic: contains a common instruction verb
                            let low = chunk.to_lowercase();
                            if low.contains("always")
                                || low.contains("make sure")
                                || low.contains("ensure")
                                || low.contains("check")
                                || low.contains("verify")
                                || low.contains("never")
                                || low.contains("must")
                                || low.contains("should")
                            {
                                *phrase_counts.entry(chunk.to_string()).or_insert(0) += 1;
                            }
                        }
                    }
                }
            }
        }

        // Add high-frequency phrases as accepted_pattern rules
        let mut phrases: Vec<(String, usize)> = phrase_counts
            .into_iter()
            .filter(|(_, cnt)| *cnt >= 3)
            .collect();
        phrases.sort_by(|a, b| b.1.cmp(&a.1));
        for (phrase, cnt) in phrases.iter().take(5) {
            new_rules.push(SpecializationRule {
                source: "accepted_pattern".to_string(),
                text: phrase.clone(),
                weight: ((*cnt as f64) / 30.0).min(0.9).max(0.25),
                created_at: now.clone(),
            });
        }

        // ── Source 3: Failure pattern corrections ─────────────────────────────
        // Non-dismissed failure patterns for this intent_type, confidence ≥ 0.5
        #[derive(sqlx::FromRow)]
        struct FpRow {
            correction: String,
            confidence: f64,
        }

        if let Ok(fp_rows) = sqlx::query_as::<_, FpRow>(
            "SELECT correction, confidence
             FROM failure_patterns
             WHERE intent_type = ?
               AND dismissed   = 0
               AND confidence >= 0.5
             ORDER BY confidence DESC
             LIMIT 6",
        )
        .bind(tt)
        .fetch_all(pool)
        .await
        {
            for fp in &fp_rows {
                // Parse JSON correction to extract the detail field
                let detail: String = serde_json::from_str::<serde_json::Value>(&fp.correction)
                    .ok()
                    .and_then(|v| {
                        v.get("detail")
                            .and_then(|d| d.as_str())
                            .map(|s| s.to_string())
                    })
                    .unwrap_or_else(|| fp.correction.clone());

                new_rules.push(SpecializationRule {
                    source: "failure_correction".to_string(),
                    text: format!("Pre-check for {} tasks: {}", tt, detail),
                    weight: fp.confidence.min(0.95).max(0.0),
                    created_at: now.clone(),
                });
            }
        }

        if new_rules.is_empty() {
            continue;
        }

        // ── Dedup: merge with existing rules ──────────────────────────────────
        let project_key = if proj.is_empty() { None } else { Some(proj) };

        let existing: Option<(String, String, i64)> = {
            let row = if let Some(pk) = project_key {
                sqlx::query(
                    "SELECT id, rules_json, run_count
                     FROM skill_specialization_profiles
                     WHERE profile_type = ? AND project_id = ?",
                )
                .bind(tt)
                .bind(pk)
                .fetch_optional(pool)
                .await
            } else {
                sqlx::query(
                    "SELECT id, rules_json, run_count
                     FROM skill_specialization_profiles
                     WHERE profile_type = ? AND project_id IS NULL",
                )
                .bind(tt)
                .fetch_optional(pool)
                .await
            };

            row.map_err(|e| e.to_string())?.map(|r| {
                use sqlx::Row as _;
                let id: String = r.try_get("id").unwrap_or_default();
                let rules_j: String = r.try_get("rules_json").unwrap_or_else(|_| "[]".to_string());
                let rc: i64 = r.try_get("run_count").unwrap_or(0);
                (id, rules_j, rc)
            })
        };

        let rules_added = new_rules.len();
        let merged_rules = if let Some((_, ref ex_json, _)) = existing {
            let mut ex_rules = parse_rules(ex_json);
            // Merge: replace same-source rules, append new ones
            for nr in new_rules {
                if let Some(pos) = ex_rules.iter().position(|r| r.text == nr.text) {
                    // Update weight (keep best evidence)
                    if nr.weight > ex_rules[pos].weight {
                        ex_rules[pos].weight = nr.weight;
                    }
                } else {
                    ex_rules.push(nr);
                }
            }
            // Sort by weight descending, cap at 20 rules
            ex_rules.sort_by(|a, b| {
                b.weight
                    .partial_cmp(&a.weight)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            ex_rules.truncate(20);
            ex_rules
        } else {
            let mut r = new_rules;
            r.sort_by(|a, b| {
                b.weight
                    .partial_cmp(&a.weight)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            r.truncate(20);
            r
        };

        let rules_json_str = serialize_rules(&merged_rules);

        if let Some((ref id, _, rc)) = existing {
            // Update existing profile
            sqlx::query(
                "UPDATE skill_specialization_profiles
                 SET rules_json = ?, run_count = ?, last_updated = ?
                 WHERE id = ?",
            )
            .bind(&rules_json_str)
            .bind(rc + task.run_count)
            .bind(&now)
            .bind(id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
            profiles_updated += 1;
        } else {
            // Insert new profile
            let new_id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO skill_specialization_profiles
                     (id, profile_type, project_id, rules_json, run_count, last_updated, enabled, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, 1, ?)"
            )
            .bind(&new_id)
            .bind(tt)
            .bind(project_key)
            .bind(&rules_json_str)
            .bind(task.run_count)
            .bind(&now)
            .bind(&now)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
            profiles_built += 1;
        }

        rules_added_total += rules_added;
    }

    Ok(SpecializationReport {
        profiles_built,
        profiles_updated,
        rules_added: rules_added_total,
        task_types_found,
    })
}

/// Retrieve a single profile for a (profile_type, project_id) pair.
#[tauri::command]
pub async fn get_specialization_profile(
    state: State<'_, AppState>,
    profile_type: String,
    project_id: Option<String>,
) -> Result<Option<SpecializationProfile>, String> {
    let pool = &*state.pool;
    let proj = project_id.as_deref();

    let row = if let Some(pk) = proj {
        sqlx::query(
            "SELECT id, profile_type, project_id, rules_json, run_count, last_updated, enabled, created_at
             FROM skill_specialization_profiles
             WHERE profile_type = ? AND project_id = ?"
        )
        .bind(&profile_type)
        .bind(pk)
        .fetch_optional(pool)
        .await
    } else {
        sqlx::query(
            "SELECT id, profile_type, project_id, rules_json, run_count, last_updated, enabled, created_at
             FROM skill_specialization_profiles
             WHERE profile_type = ? AND project_id IS NULL"
        )
        .bind(&profile_type)
        .fetch_optional(pool)
        .await
    }
    .map_err(|e| e.to_string())?;

    Ok(row.map(|r| {
        use sqlx::Row as _;
        let rules_json: String = r.try_get("rules_json").unwrap_or_else(|_| "[]".to_string());
        SpecializationProfile {
            id: r.try_get("id").unwrap_or_default(),
            profile_type: r.try_get("profile_type").unwrap_or_default(),
            project_id: r.try_get("project_id").ok().flatten(),
            rules: parse_rules(&rules_json),
            run_count: r.try_get("run_count").unwrap_or(0),
            last_updated: r.try_get("last_updated").unwrap_or_default(),
            enabled: r.try_get::<i64, _>("enabled").unwrap_or(1) != 0,
            created_at: r.try_get("created_at").unwrap_or_default(),
        }
    }))
}

/// List all specialization profiles, ordered by most recently updated.
#[tauri::command]
pub async fn list_specialization_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<SpecializationProfile>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT id, profile_type, project_id, rules_json, run_count, last_updated, enabled, created_at
         FROM skill_specialization_profiles
         ORDER BY last_updated DESC"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row as _;
            let rules_json: String = r.try_get("rules_json").unwrap_or_else(|_| "[]".to_string());
            SpecializationProfile {
                id: r.try_get("id").unwrap_or_default(),
                profile_type: r.try_get("profile_type").unwrap_or_default(),
                project_id: r.try_get("project_id").ok().flatten(),
                rules: parse_rules(&rules_json),
                run_count: r.try_get("run_count").unwrap_or(0),
                last_updated: r.try_get("last_updated").unwrap_or_default(),
                enabled: r.try_get::<i64, _>("enabled").unwrap_or(1) != 0,
                created_at: r.try_get("created_at").unwrap_or_default(),
            }
        })
        .collect())
}

/// Update a single rule's text within a profile. rule_index is 0-based.
#[tauri::command]
pub async fn update_specialization_rule(
    state: State<'_, AppState>,
    profile_id: String,
    rule_index: usize,
    new_text: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    let row = sqlx::query("SELECT rules_json FROM skill_specialization_profiles WHERE id = ?")
        .bind(&profile_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

    let Some(row) = row else {
        return Err(format!("Profile {} not found", profile_id));
    };

    use sqlx::Row as _;
    let rules_json: String = row
        .try_get("rules_json")
        .unwrap_or_else(|_| "[]".to_string());
    let mut rules = parse_rules(&rules_json);

    if rule_index >= rules.len() {
        return Err(format!(
            "Rule index {} out of bounds (len={})",
            rule_index,
            rules.len()
        ));
    }

    rules[rule_index].text = new_text;
    rules[rule_index].source = "manual".to_string();
    rules[rule_index].created_at = now_utc();

    sqlx::query(
        "UPDATE skill_specialization_profiles
         SET rules_json = ?, last_updated = ?
         WHERE id = ?",
    )
    .bind(&serialize_rules(&rules))
    .bind(&now_utc())
    .bind(&profile_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Reset a profile back to zero rules (keeps the row so the user can rebuild).
#[tauri::command]
pub async fn reset_specialization_profile(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    sqlx::query(
        "UPDATE skill_specialization_profiles
         SET rules_json = '[]', run_count = 0, last_updated = ?
         WHERE id = ?",
    )
    .bind(&now_utc())
    .bind(&profile_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Enable or disable injection of a profile into agent prompts.
#[tauri::command]
pub async fn toggle_specialization_profile(
    state: State<'_, AppState>,
    profile_id: String,
    enabled: bool,
) -> Result<(), String> {
    let pool = &*state.pool;
    let flag = enabled as i64;

    sqlx::query(
        "UPDATE skill_specialization_profiles SET enabled = ?, last_updated = ? WHERE id = ?",
    )
    .bind(flag)
    .bind(&now_utc())
    .bind(&profile_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Return the formatted prompt prefix for a given agent type + project combo.
/// Returns None if no enabled profile exists or the profile has no rules.
/// This is called by the executor before dispatching a task to prepend
/// specialization context to the system prompt.
#[tauri::command]
pub async fn get_specialization_prompt(
    state: State<'_, AppState>,
    profile_type: String,
    project_id: Option<String>,
) -> Result<Option<String>, String> {
    let pool = &*state.pool;
    let proj = project_id.as_deref();

    let row = if let Some(pk) = proj {
        sqlx::query(
            "SELECT rules_json FROM skill_specialization_profiles
             WHERE profile_type = ? AND project_id = ? AND enabled = 1",
        )
        .bind(&profile_type)
        .bind(pk)
        .fetch_optional(pool)
        .await
    } else {
        sqlx::query(
            "SELECT rules_json FROM skill_specialization_profiles
             WHERE profile_type = ? AND project_id IS NULL AND enabled = 1",
        )
        .bind(&profile_type)
        .fetch_optional(pool)
        .await
    }
    .map_err(|e| e.to_string())?;

    let Some(row) = row else {
        return Ok(None);
    };

    use sqlx::Row as _;
    let rules_json: String = row
        .try_get("rules_json")
        .unwrap_or_else(|_| "[]".to_string());
    let rules = parse_rules(&rules_json);

    if rules.is_empty() {
        return Ok(None);
    }

    // Build a human-readable prompt prefix
    let mut lines = vec![
        format!("=== Specialization Context: {} ===", profile_type),
        "The following rules were learned from your accepted outputs and corrections:".to_string(),
    ];

    for rule in rules.iter().filter(|r| r.weight >= 0.25) {
        lines.push(format!("• {}", rule.text));
    }

    lines.push("=== End Specialization Context ===".to_string());

    Ok(Some(lines.join("\n")))
}
