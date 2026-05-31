// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O11 — Token Efficiency Analyzer
// ==================================
// Analyzes historical execution data entirely locally to surface prompt waste.
// No prompt content is ever sent externally — analysis runs against SQLite only.
//
// Analysis reads from:
//   execution_traces   — tokens_in, tokens_out, output_accepted, model_id, created_at
//   sessions           — prompt (text), context_files (JSON array of file metadata)
//   model_performance_profiles — token_efficiency, acceptance_rate, cost_tier
//
// Five pattern detectors:
//   distribution   — token size variance; p75 > 2×p25 means some prompts are over-sized
//   context_file   — files in context_files JSON that appear in >70% of sessions
//   low_yield      — high-token runs (>p75) with below-average acceptance rate
//   redundancy     — prompt text with the same first 120 chars appearing in >3 sessions
//   model_mismatch — expensive model used for tasks a low-cost model handles equally well
//
// Tauri commands:
//   run_token_efficiency_analysis(days?)   → AnalysisReport
//   get_token_efficiency_stats(days?)      → TokenEfficiencyStats
//   get_token_efficiency_rules()           → Vec<TokenEfficiencyRule>
//   apply_efficiency_rule(id)             → ()
//   dismiss_efficiency_rule(id)           → ()
//   delete_efficiency_rule(id)            → ()

use serde::Serialize;
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Return types
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
pub struct TokenEfficiencyStats {
    pub window_days: i64,
    pub total_runs: i64,
    pub avg_tokens_in: f64,
    pub median_tokens_in: f64,
    pub p75_tokens_in: f64,
    pub p95_tokens_in: f64,
    pub estimated_optimal_avg: f64,
    pub waste_pct: f64,
    pub estimated_monthly_saving_usd: f64,
    pub total_tokens_analyzed: i64,
}

#[derive(Serialize, Clone)]
pub struct TokenEfficiencyRule {
    pub id: String,
    pub title: String,
    pub description: String,
    pub rule_type: String,
    pub rule_data: String,
    pub tokens_saved_estimate: i64,
    pub run_count: i64,
    pub applied: bool,
    pub dismissed: bool,
    pub created_at: String,
}

#[derive(Serialize)]
pub struct AnalysisReport {
    pub stats: TokenEfficiencyStats,
    pub rules_found: i64,
    pub rules_new: i64,
}

// ─────────────────────────────────────────────────────────────────────────────
// Analysis engine — all computation is local, no external calls
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn run_token_efficiency_analysis(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<AnalysisReport, String> {
    let pool = &*state.pool;
    let window = days.unwrap_or(30);
    let cutoff = chrono::Utc::now()
        .checked_sub_signed(chrono::Duration::days(window))
        .unwrap_or_else(chrono::Utc::now)
        .to_rfc3339();

    // ── Step 1: load token distribution ────────────────────────────────────
    let trace_rows = sqlx::query(
        "SELECT et.tokens_in, et.output_accepted, et.model_id, et.created_at,
                s.context_files, s.prompt
         FROM execution_traces et
         LEFT JOIN sessions s ON s.id = et.session_id
         WHERE et.created_at >= ? AND et.tokens_in > 0
         ORDER BY et.tokens_in ASC",
    )
    .bind(&cutoff)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error loading traces: {e}"))?;

    if trace_rows.is_empty() {
        let empty_stats = TokenEfficiencyStats {
            window_days: window,
            total_runs: 0,
            avg_tokens_in: 0.0,
            median_tokens_in: 0.0,
            p75_tokens_in: 0.0,
            p95_tokens_in: 0.0,
            estimated_optimal_avg: 0.0,
            waste_pct: 0.0,
            estimated_monthly_saving_usd: 0.0,
            total_tokens_analyzed: 0,
        };
        return Ok(AnalysisReport {
            stats: empty_stats,
            rules_found: 0,
            rules_new: 0,
        });
    }

    // Extract token counts sorted ascending (already sorted in query)
    let tokens_in_sorted: Vec<i64> = trace_rows
        .iter()
        .filter_map(|r| r.try_get::<i64, _>("tokens_in").ok())
        .collect();

    let n = tokens_in_sorted.len();
    let avg_tokens_in = tokens_in_sorted.iter().sum::<i64>() as f64 / n as f64;
    let median_tokens_in = percentile(&tokens_in_sorted, 50);
    let p25 = percentile(&tokens_in_sorted, 25);
    let p75 = percentile(&tokens_in_sorted, 75);
    let p95 = percentile(&tokens_in_sorted, 95);
    let total_tokens: i64 = tokens_in_sorted.iter().sum();

    // Optimal estimate: p25 represents lean prompts — use it as the efficiency baseline
    let estimated_optimal_avg = p25.max(100.0); // never below 100 tokens
    let waste_pct = if avg_tokens_in > estimated_optimal_avg {
        ((avg_tokens_in - estimated_optimal_avg) / avg_tokens_in) * 100.0
    } else {
        0.0
    };

    // Estimate monthly saving: wasted tokens × price ($3/MTok input for Claude Sonnet class)
    // Runs per month ≈ (total_runs / window_days) × 30
    let daily_runs = n as f64 / window as f64;
    let monthly_runs = daily_runs * 30.0;
    let wasted_per_run = avg_tokens_in - estimated_optimal_avg;
    let monthly_wasted_tokens = (wasted_per_run * monthly_runs).max(0.0);
    let estimated_monthly_saving_usd = (monthly_wasted_tokens / 1_000_000.0) * 3.0;

    let stats = TokenEfficiencyStats {
        window_days: window,
        total_runs: n as i64,
        avg_tokens_in,
        median_tokens_in,
        p75_tokens_in: p75,
        p95_tokens_in: p95,
        estimated_optimal_avg,
        waste_pct,
        estimated_monthly_saving_usd,
        total_tokens_analyzed: total_tokens,
    };

    // ── Step 2: run pattern detectors ──────────────────────────────────────
    let mut new_rules: Vec<NewRule> = Vec::new();

    // Pattern A — token distribution variance (p75 > 2×p25 signals bloated outliers)
    if p75 > 0.0 && p75 > 2.0 * p25 && n >= 10 {
        new_rules.push(NewRule {
            title: "High token variance — some prompts are significantly over-sized".to_string(),
            description: format!(
                "Median prompt is {:.0} tokens but p75 is {:.0} tokens ({:.0}× larger). \
                 The largest 25% of prompts use disproportionately more tokens. \
                 Review large context attachments — many may not be needed for every run.",
                median_tokens_in,
                p75,
                p75 / median_tokens_in.max(1.0)
            ),
            rule_type: "distribution".to_string(),
            rule_data: serde_json::json!({
                "median": median_tokens_in,
                "p75": p75,
                "p25": p25,
            })
            .to_string(),
            tokens_saved_estimate: ((p75 - median_tokens_in) * 0.25 * n as f64) as i64
                / n.max(1) as i64,
            run_count: n as i64,
        });
    }

    // Pattern B — context file frequency (files in >70% of sessions may be over-included)
    let mut file_counts: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    let sessions_with_files = trace_rows
        .iter()
        .filter_map(|r| {
            r.try_get::<Option<String>, _>("context_files")
                .ok()
                .flatten()
        })
        .count();

    for row in &trace_rows {
        let cf_json = row
            .try_get::<Option<String>, _>("context_files")
            .ok()
            .flatten()
            .unwrap_or_default();
        if let Ok(files) = serde_json::from_str::<serde_json::Value>(&cf_json) {
            if let Some(arr) = files.as_array() {
                for f in arr {
                    let name = f
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    if !name.is_empty() {
                        *file_counts.entry(name).or_insert(0) += 1;
                    }
                }
            }
        }
    }

    if sessions_with_files >= 5 {
        let threshold = (sessions_with_files as f64 * 0.70) as usize;
        let mut freq_files: Vec<(String, usize)> = file_counts
            .into_iter()
            .filter(|(_, count)| *count >= threshold)
            .collect();
        freq_files.sort_by(|a, b| b.1.cmp(&a.1));

        for (filename, count) in freq_files.iter().take(3) {
            new_rules.push(NewRule {
                title: format!("'{}' included in {:.0}% of runs — consider selective inclusion", filename, (*count as f64 / sessions_with_files as f64) * 100.0),
                description: format!(
                    "The file '{}' appears in the context of {} out of {} analyzed runs ({:.0}%). \
                     If this file is included automatically for all tasks, consider only attaching it \
                     when the task explicitly needs it — saving ~{} tokens per run where it's unnecessary.",
                    filename, count, sessions_with_files,
                    (*count as f64 / sessions_with_files as f64) * 100.0,
                    200 // rough estimate: avg file adds ~200 tokens
                ),
                rule_type: "context_file".to_string(),
                rule_data: serde_json::json!({ "filename": filename, "frequency": count }).to_string(),
                tokens_saved_estimate: 200,
                run_count: *count as i64,
            });
        }
    }

    // Pattern C — low-yield high-token runs
    let high_token_runs: Vec<_> = trace_rows
        .iter()
        .filter(|r| {
            let tok = r.try_get::<i64, _>("tokens_in").unwrap_or(0) as f64;
            tok > p75
        })
        .collect();

    if !high_token_runs.is_empty() {
        let accepted_high: usize = high_token_runs
            .iter()
            .filter(|r| r.try_get::<bool, _>("output_accepted").unwrap_or(false))
            .count();
        let accepted_all: usize = trace_rows
            .iter()
            .filter(|r| r.try_get::<bool, _>("output_accepted").unwrap_or(false))
            .count();

        let high_accept_rate = accepted_high as f64 / high_token_runs.len() as f64;
        let overall_accept_rate = accepted_all as f64 / n as f64;

        if high_accept_rate < overall_accept_rate * 0.85 && high_token_runs.len() >= 5 {
            new_rules.push(NewRule {
                title: format!(
                    "Large prompts (>{:.0} tokens) have {:.0}% lower acceptance rate",
                    p75,
                    (overall_accept_rate - high_accept_rate) * 100.0
                ),
                description: format!(
                    "Runs with more than {:.0} tokens (top 25% by size) have a {:.0}% acceptance rate \
                     vs {:.0}% overall. More context is not improving output quality — \
                     it may be diluting the model's focus. Consider trimming context for these task types.",
                    p75,
                    high_accept_rate * 100.0,
                    overall_accept_rate * 100.0
                ),
                rule_type: "low_yield".to_string(),
                rule_data: serde_json::json!({
                    "p75_threshold": p75,
                    "high_token_accept_rate": high_accept_rate,
                    "overall_accept_rate": overall_accept_rate,
                    "high_token_run_count": high_token_runs.len(),
                }).to_string(),
                tokens_saved_estimate: ((p75 - median_tokens_in) * 0.5) as i64,
                run_count: high_token_runs.len() as i64,
            });
        }
    }

    // Pattern D — redundant prompts (same prompt prefix appears in 3+ sessions)
    let mut prefix_counts: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    for row in &trace_rows {
        let prompt = row
            .try_get::<Option<String>, _>("prompt")
            .ok()
            .flatten()
            .unwrap_or_default();
        if prompt.len() > 20 {
            let prefix: String = prompt.chars().take(120).collect();
            *prefix_counts.entry(prefix).or_insert(0) += 1;
        }
    }
    let redundant_count: usize = prefix_counts.values().filter(|&&c| c >= 3).sum();
    let redundant_unique = prefix_counts.values().filter(|&&c| c >= 3).count();

    if redundant_unique > 0 {
        new_rules.push(NewRule {
            title: format!(
                "{} prompt patterns run 3+ times — candidates for caching or templates",
                redundant_unique
            ),
            description: format!(
                "{} runs ({} unique prompt patterns) appear to repeat the same task. \
                 Consider using Skill Builder to encode these as a reusable skill, \
                 or ensure O15 Micro-Cache is enabled to serve results from the persistent cache.",
                redundant_count, redundant_unique
            ),
            rule_type: "redundancy".to_string(),
            rule_data: serde_json::json!({
                "redundant_run_count": redundant_count,
                "unique_patterns": redundant_unique,
            })
            .to_string(),
            tokens_saved_estimate: (avg_tokens_in * redundant_count as f64 * 0.8) as i64
                / redundant_count.max(1) as i64,
            run_count: redundant_count as i64,
        });
    }

    // ── Step 3: persist new rules (skip if a rule with same title already exists) ──
    let mut rules_new = 0i64;
    let total_found = new_rules.len() as i64;

    for rule in new_rules {
        let existing: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM token_efficiency_rules WHERE title = ?")
                .bind(&rule.title)
                .fetch_one(pool)
                .await
                .unwrap_or(0);

        if existing == 0 {
            let id = Uuid::new_v4().to_string();
            let _ = sqlx::query(
                "INSERT INTO token_efficiency_rules
                 (id, title, description, rule_type, rule_data, tokens_saved_estimate, run_count)
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&id)
            .bind(&rule.title)
            .bind(&rule.description)
            .bind(&rule.rule_type)
            .bind(&rule.rule_data)
            .bind(rule.tokens_saved_estimate)
            .bind(rule.run_count)
            .execute(pool)
            .await;
            rules_new += 1;
        } else {
            // Update run_count on existing rule to keep it current
            let _ = sqlx::query(
                "UPDATE token_efficiency_rules
                 SET run_count = ?, updated_at = datetime('now')
                 WHERE title = ?",
            )
            .bind(rule.run_count)
            .bind(&rule.title)
            .execute(pool)
            .await;
        }
    }

    Ok(AnalysisReport {
        stats,
        rules_found: total_found,
        rules_new,
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Stats command — summary without re-running analysis
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_token_efficiency_stats(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<TokenEfficiencyStats, String> {
    let pool = &*state.pool;
    let window = days.unwrap_or(30);
    let cutoff = chrono::Utc::now()
        .checked_sub_signed(chrono::Duration::days(window))
        .unwrap_or_else(chrono::Utc::now)
        .to_rfc3339();

    let tokens_sorted: Vec<i64> = sqlx::query(
        "SELECT tokens_in FROM execution_traces WHERE created_at >= ? AND tokens_in > 0 ORDER BY tokens_in ASC",
    )
    .bind(&cutoff)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .into_iter()
    .filter_map(|r| r.try_get::<i64, _>("tokens_in").ok())
    .collect();

    if tokens_sorted.is_empty() {
        return Ok(TokenEfficiencyStats {
            window_days: window,
            total_runs: 0,
            avg_tokens_in: 0.0,
            median_tokens_in: 0.0,
            p75_tokens_in: 0.0,
            p95_tokens_in: 0.0,
            estimated_optimal_avg: 0.0,
            waste_pct: 0.0,
            estimated_monthly_saving_usd: 0.0,
            total_tokens_analyzed: 0,
        });
    }

    let n = tokens_sorted.len();
    let avg = tokens_sorted.iter().sum::<i64>() as f64 / n as f64;
    let p25 = percentile(&tokens_sorted, 25);
    let p75 = percentile(&tokens_sorted, 75);
    let p95 = percentile(&tokens_sorted, 95);
    let total: i64 = tokens_sorted.iter().sum();
    let optimal = p25.max(100.0);
    let waste_pct = if avg > optimal {
        ((avg - optimal) / avg) * 100.0
    } else {
        0.0
    };
    let monthly_saving = {
        let daily_runs = n as f64 / window as f64;
        let wasted = (avg - optimal).max(0.0);
        (wasted * daily_runs * 30.0 / 1_000_000.0) * 3.0
    };

    Ok(TokenEfficiencyStats {
        window_days: window,
        total_runs: n as i64,
        avg_tokens_in: avg,
        median_tokens_in: percentile(&tokens_sorted, 50),
        p75_tokens_in: p75,
        p95_tokens_in: p95,
        estimated_optimal_avg: optimal,
        waste_pct,
        estimated_monthly_saving_usd: monthly_saving,
        total_tokens_analyzed: total,
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Rules CRUD
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_token_efficiency_rules(
    state: State<'_, AppState>,
) -> Result<Vec<TokenEfficiencyRule>, String> {
    let rows = sqlx::query(
        "SELECT id, title, description, rule_type, rule_data,
                tokens_saved_estimate, run_count, applied, dismissed, created_at
         FROM token_efficiency_rules
         ORDER BY dismissed ASC, applied ASC, tokens_saved_estimate DESC",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .iter()
        .map(|r| TokenEfficiencyRule {
            id: r.try_get("id").unwrap_or_default(),
            title: r.try_get("title").unwrap_or_default(),
            description: r.try_get("description").unwrap_or_default(),
            rule_type: r.try_get("rule_type").unwrap_or_default(),
            rule_data: r.try_get("rule_data").unwrap_or_default(),
            tokens_saved_estimate: r.try_get("tokens_saved_estimate").unwrap_or(0),
            run_count: r.try_get("run_count").unwrap_or(0),
            applied: r.try_get::<i64, _>("applied").unwrap_or(0) != 0,
            dismissed: r.try_get::<i64, _>("dismissed").unwrap_or(0) != 0,
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect())
}

#[tauri::command]
pub async fn apply_efficiency_rule(state: State<'_, AppState>, id: String) -> Result<(), String> {
    sqlx::query(
        "UPDATE token_efficiency_rules SET applied = 1, updated_at = datetime('now') WHERE id = ?",
    )
    .bind(&id)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn dismiss_efficiency_rule(state: State<'_, AppState>, id: String) -> Result<(), String> {
    sqlx::query(
        "UPDATE token_efficiency_rules SET dismissed = 1, updated_at = datetime('now') WHERE id = ?",
    )
    .bind(&id)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn delete_efficiency_rule(state: State<'_, AppState>, id: String) -> Result<(), String> {
    sqlx::query("DELETE FROM token_efficiency_rules WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/// Internal struct for building rules before DB insertion
struct NewRule {
    title: String,
    description: String,
    rule_type: String,
    rule_data: String,
    tokens_saved_estimate: i64,
    run_count: i64,
}

/// Compute a percentile from a sorted slice.
fn percentile(sorted: &[i64], pct: usize) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if pct == 0 {
        return sorted[0] as f64;
    }
    if pct >= 100 {
        return *sorted.last().unwrap() as f64;
    }
    let idx_f = (pct as f64 / 100.0) * (sorted.len() - 1) as f64;
    let lo = idx_f.floor() as usize;
    let hi = idx_f.ceil() as usize;
    let frac = idx_f - lo as f64;
    sorted[lo] as f64 * (1.0 - frac) + sorted[hi] as f64 * frac
}
