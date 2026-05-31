// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! work_ledger.rs — I5 AI Work Ledger
//! ====================================
//! Computes a running economic summary of AI activity from existing tables:
//! - execution_metrics          (runs, tokens, latency, status, retry_count)
//! - execution_traces           (cache_hit, tokens)
//! - models                     (display_name, provider_type, input_cost_per_mtok, output_cost_per_mtok)
//! - model_performance_profiles (acceptance_rate per model, sample_count)
//!
//! No new migrations — reads from existing schema only.
//! Local models: provider_type = 'ollama' → no API cost.
//!
//! COMMANDS EXPORTED:
//!   get_work_ledger_summary(period)         → WorkLedgerSummary
//!   get_work_ledger_model_breakdown(period) → Vec<ModelLedgerRow>

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;

// ─── Public Types ─────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct ModelLedgerRow {
    pub model_id: String,
    pub display_name: String,
    pub is_local: bool,
    pub provider_type: String,
    pub run_count: i64,
    pub success_count: i64,
    pub success_rate: f64,
    pub acceptance_rate: f64, // 0–100, from model_performance_profiles
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub cost_usd: f64,
    pub avg_latency_ms: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct WorkLedgerSummary {
    pub period: String, // "7d" | "30d" | "all"
    pub period_label: String,

    // Volume
    pub total_runs: i64,
    pub success_count: i64,
    pub error_count: i64,
    pub rework_count: i64, // runs where retry_count > 0
    pub success_rate: f64, // 0–100
    pub rework_rate: f64,  // 0–100

    // Tokens & cost
    pub total_tokens_in: i64,
    pub total_tokens_out: i64,
    pub total_tokens: i64,
    pub total_cost_usd: f64,
    pub api_cost_usd: f64,

    // Cache savings
    pub cache_hits: i64,
    pub cache_total: i64,
    pub cache_hit_rate: f64, // 0–100
    pub cache_saved_tokens: i64,
    pub cache_saved_usd: f64,

    // Performance
    pub avg_latency_ms: f64,
    pub best_model_id: String,
    pub best_model_name: String,
    pub best_model_acceptance_rate: f64, // 0–100
    pub least_efficient_model_id: String,
    pub least_efficient_model_name: String,
    pub least_efficient_acceptance_rate: f64,

    // ROI estimate (shown near donation CTA)
    pub estimated_hours_saved: f64,
    pub roi_estimate_usd: f64,        // all-time lifetime savings estimate
    pub roi_basis: String,            // explanation label for transparency
    pub total_cost_usd_all_time: f64, // cumulative API spend
    /// Number of SESSIONS (conversations) completed successfully in the selected period.
    /// Used for the "time saved" bar.  Distinct from success_count which counts individual
    /// model responses — a 12-agent swarm is 1 conversation, not 12 tasks.
    pub success_sessions: i64,

    // Breakdown
    pub model_breakdown: Vec<ModelLedgerRow>,
}

// ─── Private helpers ──────────────────────────────────────────────────────────

fn period_since(period: &str) -> String {
    let days: i64 = match period {
        "30d" => 30,
        "all" => 3650, // ~10 years — effectively all time
        _ => 7,
    };
    let cutoff = chrono::Utc::now() - chrono::Duration::days(days);
    cutoff.to_rfc3339()
}

fn period_label(period: &str) -> &'static str {
    match period {
        "30d" => "Last 30 days",
        "all" => "All time",
        _ => "Last 7 days",
    }
}

/// Inner query: per-model breakdown. Called by both summary and breakdown commands.
async fn query_model_breakdown(
    pool: &SqlitePool,
    since: &str,
) -> Result<Vec<ModelLedgerRow>, String> {
    let rows = sqlx::query!(
        r#"SELECT em.model_id,
                  COALESCE(m.display_name, em.model_id)          AS display_name,
                  CASE WHEN m.provider_type = 'ollama' THEN 1 ELSE 0 END AS is_local,
                  COALESCE(m.provider_type, 'unknown')           AS provider_type,
                  COUNT(*)                                        AS run_count,
                  SUM(CASE WHEN em.status IN ('success','completed','done') THEN 1 ELSE 0 END)
                                                                  AS success_count,
                  SUM(COALESCE(em.token_estimate_in,  0))        AS tok_in,
                  SUM(COALESCE(em.token_estimate_out, 0))        AS tok_out,
                  COALESCE(m.input_cost_per_mtok,  0.0)         AS in_rate,
                  COALESCE(m.output_cost_per_mtok, 0.0)         AS out_rate,
                  AVG(COALESCE(CAST(em.latency_ms AS REAL), 0.0)) AS avg_latency,
                  COALESCE(mpp.acceptance_rate, 0.5)             AS acceptance_rate
           FROM execution_metrics em
           LEFT JOIN models m   ON m.id = em.model_id
           LEFT JOIN model_performance_profiles mpp ON mpp.model_id = em.model_id
           WHERE em.start_ts >= ?
           GROUP BY em.model_id
           ORDER BY run_count DESC
           LIMIT 20"#,
        since
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let result = rows
        .into_iter()
        .map(|r| {
            let run_count = r.run_count;
            let success_count = r.success_count;
            let tok_in = r.tok_in;
            let tok_out = r.tok_out;
            let in_rate = r.in_rate;
            let out_rate = r.out_rate;
            let is_local = r.is_local != 0;
            let cost_usd = if is_local {
                0.0
            } else {
                (tok_in as f64 / 1_000_000.0) * in_rate + (tok_out as f64 / 1_000_000.0) * out_rate
            };
            let success_rate = if run_count > 0 {
                success_count as f64 / run_count as f64 * 100.0
            } else {
                0.0
            };
            let acceptance_rate = r.acceptance_rate * 100.0;

            ModelLedgerRow {
                model_id: r.model_id,
                display_name: r.display_name,
                is_local,
                provider_type: r.provider_type,
                run_count,
                success_count,
                success_rate,
                acceptance_rate,
                tokens_in: tok_in,
                tokens_out: tok_out,
                cost_usd,
                avg_latency_ms: r.avg_latency,
            }
        })
        .collect();

    Ok(result)
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

/// Full work ledger summary for the given period ("7d", "30d", "all").
/// The roi_estimate_usd and total_cost_usd_all_time fields always span all time
/// (suitable for the donation CTA) regardless of the period filter.
#[tauri::command]
pub async fn get_work_ledger_summary(
    period: Option<String>,
    state: State<'_, AppState>,
) -> Result<WorkLedgerSummary, String> {
    let pool = &*state.pool;
    let p = period.as_deref().unwrap_or("7d");
    let since = period_since(p);
    let since_all = period_since("all");

    // ── 1. Aggregate run stats for the selected period ────────────────────────
    let agg = sqlx::query!(
        r#"SELECT COUNT(*)                                                                  AS total_runs,
                  SUM(CASE WHEN status IN ('success','completed','done') THEN 1 ELSE 0 END) AS success_count,
                  SUM(CASE WHEN status IN ('error','failed')             THEN 1 ELSE 0 END) AS error_count,
                  SUM(CASE WHEN COALESCE(retry_count,0) > 0             THEN 1 ELSE 0 END) AS rework_count,
                  SUM(COALESCE(token_estimate_in,  0))                  AS tok_in,
                  SUM(COALESCE(token_estimate_out, 0))                  AS tok_out,
                  AVG(COALESCE(CAST(latency_ms AS REAL), 0.0))          AS avg_latency
           FROM execution_metrics
           WHERE start_ts >= ?"#,
        since
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let total_runs = agg.total_runs;
    let success_count = agg.success_count.unwrap_or(0);
    let error_count = agg.error_count.unwrap_or(0);
    let rework_count = agg.rework_count.unwrap_or(0);
    let tok_in = agg.tok_in.unwrap_or(0);
    let tok_out = agg.tok_out.unwrap_or(0);
    let avg_latency = agg.avg_latency.unwrap_or(0.0);
    let success_rate = if total_runs > 0 {
        success_count as f64 / total_runs as f64 * 100.0
    } else {
        0.0
    };
    let rework_rate = if total_runs > 0 {
        rework_count as f64 / total_runs as f64 * 100.0
    } else {
        0.0
    };

    // ── 2. Cost for the selected period (non-ollama models only) ─────────────
    let cost_rows = sqlx::query!(
        r#"SELECT CASE WHEN m.provider_type = 'ollama' THEN 1 ELSE 0 END AS is_local,
                  SUM(COALESCE(em.token_estimate_in,  0)) AS tok_in,
                  SUM(COALESCE(em.token_estimate_out, 0)) AS tok_out,
                  COALESCE(m.input_cost_per_mtok,  0.0)  AS in_rate,
                  COALESCE(m.output_cost_per_mtok, 0.0)  AS out_rate
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           WHERE em.start_ts >= ?
           GROUP BY em.model_id"#,
        since
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let mut api_cost_usd = 0.0f64;
    for r in &cost_rows {
        if r.is_local == 0 {
            api_cost_usd += (r.tok_in as f64 / 1_000_000.0) * r.in_rate
                + (r.tok_out as f64 / 1_000_000.0) * r.out_rate;
        }
    }
    let total_cost_usd = api_cost_usd;

    // ── 3. All-time API spend (for the donation CTA context) ─────────────────
    let all_time_cost: f64 = sqlx::query!(
        r#"SELECT COALESCE(SUM(
               CASE WHEN m.provider_type != 'ollama' THEN
                   (COALESCE(em.token_estimate_in,  0) / 1000000.0) * COALESCE(m.input_cost_per_mtok,  0.0)
                 + (COALESCE(em.token_estimate_out, 0) / 1000000.0) * COALESCE(m.output_cost_per_mtok, 0.0)
               ELSE 0 END
           ), 0.0) AS total_cost
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           WHERE em.start_ts >= ?"#,
        since_all
    )
    .fetch_one(pool)
    .await
    .map(|r| r.total_cost)
    .unwrap_or(0.0);

    // ── 4. Cache stats from execution_traces ─────────────────────────────────
    let (cache_total, cache_hits, avg_tok_per_trace) = sqlx::query!(
        r#"SELECT COUNT(*)                                                             AS total,
                  SUM(CASE WHEN cache_hit != 0 THEN 1 ELSE 0 END)                    AS hits,
                  COALESCE(AVG(COALESCE(tokens_in,0) + COALESCE(tokens_out,0)), 0.0) AS avg_tok
           FROM execution_traces
           WHERE created_at >= ?"#,
        since
    )
    .fetch_one(pool)
    .await
    .map(|r| (r.total, r.hits.unwrap_or(0), r.avg_tok))
    .unwrap_or((0, 0, 0.0));

    let cache_hit_rate = if cache_total > 0 {
        cache_hits as f64 / cache_total as f64 * 100.0
    } else {
        0.0
    };
    let cache_saved_tokens = (cache_hits as f64 * avg_tok_per_trace) as i64;
    let cost_per_tok = if tok_in + tok_out > 0 {
        api_cost_usd / (tok_in + tok_out) as f64
    } else {
        0.0
    };
    let cache_saved_usd = cache_saved_tokens as f64 * cost_per_tok;

    // ── 5. Best / least efficient model from model_performance_profiles ──────
    let perf_rows = sqlx::query!(
        r#"SELECT mpp.model_id,
                  COALESCE(m.display_name, mpp.model_id) AS display_name,
                  COALESCE(mpp.acceptance_rate, 0.5)     AS acceptance_rate
           FROM model_performance_profiles mpp
           LEFT JOIN models m ON m.id = mpp.model_id
           WHERE mpp.sample_count >= 3
           ORDER BY mpp.acceptance_rate DESC"#
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let best_model_id = perf_rows
        .first()
        .and_then(|r| r.model_id.clone())
        .unwrap_or_default();
    let best_model_name = perf_rows
        .first()
        .map(|r| {
            r.display_name
                .clone()
                .unwrap_or_else(|| best_model_id.clone())
        })
        .unwrap_or_default();
    let best_model_ar = perf_rows
        .first()
        .map(|r| r.acceptance_rate * 100.0)
        .unwrap_or(0.0);

    let least_model_id = perf_rows
        .last()
        .and_then(|r| r.model_id.clone())
        .unwrap_or_default();
    let least_model_name = perf_rows
        .last()
        .map(|r| {
            r.display_name
                .clone()
                .unwrap_or_else(|| least_model_id.clone())
        })
        .unwrap_or_default();
    let least_model_ar = perf_rows
        .last()
        .map(|r| r.acceptance_rate * 100.0)
        .unwrap_or(0.0);

    // ── 6. ROI estimate (all-time basis, shown in donation CTA) ──────────────
    // Count DISTINCT sessions (conversations), NOT individual model responses.
    // A 12-agent swarm is 1 conversation — counting per model inflated savings by 12×.
    let success_sessions: i64 = sqlx::query!(
        r#"SELECT COUNT(*) AS n
           FROM sessions
           WHERE created_at >= ?
             AND status IN ('complete','partial')"#,
        since
    )
    .fetch_one(pool)
    .await
    .map(|r| r.n)
    .unwrap_or(0);

    let all_time_success_sessions: i64 = sqlx::query!(
        r#"SELECT COUNT(*) AS n
           FROM sessions
           WHERE created_at >= ?
             AND status IN ('complete','partial')"#,
        since_all
    )
    .fetch_one(pool)
    .await
    .map(|r| r.n)
    .unwrap_or(0);

    let contractor_rate_usd = 150.0f64;
    let minutes_per_task = 15.0f64;
    let estimated_hours_saved = success_sessions as f64 * (minutes_per_task / 60.0);
    let roi_estimate_usd =
        all_time_success_sessions as f64 * (minutes_per_task / 60.0) * contractor_rate_usd;
    let roi_basis = format!(
        "{} lifetime conversations × {:.0} min avg task baseline @ ${:.0}/hr",
        all_time_success_sessions, minutes_per_task, contractor_rate_usd
    );

    // ── 7. Per-model breakdown ────────────────────────────────────────────────
    let model_breakdown = query_model_breakdown(pool, &since)
        .await
        .unwrap_or_default();

    Ok(WorkLedgerSummary {
        period: p.to_string(),
        period_label: period_label(p).to_string(),
        total_runs,
        success_count,
        error_count,
        rework_count,
        success_rate,
        rework_rate,
        total_tokens_in: tok_in,
        total_tokens_out: tok_out,
        total_tokens: tok_in + tok_out,
        total_cost_usd,
        api_cost_usd,
        cache_hits,
        cache_total,
        cache_hit_rate,
        cache_saved_tokens,
        cache_saved_usd,
        avg_latency_ms: avg_latency,
        best_model_id,
        best_model_name,
        best_model_acceptance_rate: best_model_ar,
        least_efficient_model_id: least_model_id,
        least_efficient_model_name: least_model_name,
        least_efficient_acceptance_rate: least_model_ar,
        estimated_hours_saved,
        roi_estimate_usd,
        roi_basis,
        total_cost_usd_all_time: all_time_cost,
        success_sessions,
        model_breakdown,
    })
}

/// Per-model breakdown table for the given period.
#[tauri::command]
pub async fn get_work_ledger_model_breakdown(
    period: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<ModelLedgerRow>, String> {
    let pool = &*state.pool;
    let p = period.as_deref().unwrap_or("7d");
    let since = period_since(p);
    query_model_breakdown(pool, &since).await
}

// ─── Savings Vector Breakdown ────────────────────────────────────────────────

/// One savings vector shown in the Proof modal.
#[derive(Debug, Serialize, Deserialize)]
pub struct SavingsVector {
    pub id: String, // "cache" | "local" | "model_selection" | "time"
    pub label: String,
    pub description: String, // one-line explanation
    pub saved_usd: f64,      // dollar savings from this vector
    pub detail: String,      // e.g. "847 cache hits × 3.2K avg tokens × $0.000015/tok"
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SavingsVectorBreakdown {
    pub vectors: Vec<SavingsVector>,
    pub total_saved_usd: f64,
    pub baseline_label: String, // e.g. "vs Claude Sonnet API ($3/$15 per 1M tokens)"
    pub total_api_spent_usd: f64,
    pub roi_ratio: f64, // total_saved / total_spent  (0 if spent = 0)
    /// Hours of work routed through the app (informational — NOT counted in savings).
    /// Time is only money if you're billing a client; the developer owns their own time.
    pub productivity_hours: f64,
    /// Dollar equivalent of productivity_hours at $150/hr — shown as "if billing" estimate,
    /// never included in total_saved_usd.
    pub productivity_usd_if_billing: f64,
}

/// Baseline "traditional premium API" rate used for all comparisons.
/// Claude Sonnet 4.x pricing — a well-known mid-tier premium model.
const BASELINE_IN_PER_MTOK: f64 = 3.0;
const BASELINE_OUT_PER_MTOK: f64 = 15.0;
const BASELINE_LABEL: &str = "vs Claude Sonnet API ($3/$15 per 1M tokens)";

/// Compute savings vector breakdown for the Proof modal.
/// Always uses all-time data so the numbers match the headline ROI figure.
#[tauri::command]
pub async fn get_savings_vector_breakdown(
    state: State<'_, AppState>,
) -> Result<SavingsVectorBreakdown, String> {
    let pool = &*state.pool;
    let since = period_since("all");

    // ── Vector 1: Semantic cache savings ─────────────────────────────────────
    // Tokens served from cache = $0 cost; baseline says they'd have cost full rate.
    let (cache_hits, avg_cache_tok) = sqlx::query!(
        r#"SELECT SUM(CASE WHEN cache_hit != 0 THEN 1 ELSE 0 END)                    AS hits,
                  COALESCE(AVG(CASE WHEN cache_hit != 0
                      THEN COALESCE(tokens_in,0) + COALESCE(tokens_out,0)
                      ELSE NULL END), 0.0)                                             AS avg_tok
           FROM execution_traces WHERE created_at >= ?"#,
        since
    )
    .fetch_one(pool)
    .await
    .map(|r| (r.hits.unwrap_or(0), r.avg_tok))
    .unwrap_or((0, 0.0));

    // Assume half of avg_cache_tok are output tokens (more expensive)
    let cache_saved_usd = cache_hits as f64
        * ((avg_cache_tok * 0.5 / 1_000_000.0) * BASELINE_IN_PER_MTOK
            + (avg_cache_tok * 0.5 / 1_000_000.0) * BASELINE_OUT_PER_MTOK);
    let vec_cache = SavingsVector {
        id: "cache".to_string(),
        label: "Semantic Cache".to_string(),
        description: "Repeated queries answered instantly from cache — zero API cost.".to_string(),
        saved_usd: cache_saved_usd,
        detail: format!(
            "{} cache hits × {:.0} avg tokens × {:.5}¢/tok (baseline)",
            cache_hits,
            avg_cache_tok,
            (BASELINE_OUT_PER_MTOK / 1_000_000.0) * 100.0
        ),
    };

    // ── Vector 2: Local model savings (Ollama) ────────────────────────────────
    // Tokens run locally = $0; baseline rate applied to all those tokens.
    let (local_runs, local_tok_in, local_tok_out) = sqlx::query!(
        r#"SELECT COUNT(*)                              AS n,
                  SUM(COALESCE(em.token_estimate_in,  0)) AS tok_in,
                  SUM(COALESCE(em.token_estimate_out, 0)) AS tok_out
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           WHERE m.provider_type = 'ollama'
             AND em.start_ts >= ?"#,
        since
    )
    .fetch_one(pool)
    .await
    .map(|r| (r.n, r.tok_in.unwrap_or(0), r.tok_out.unwrap_or(0)))
    .unwrap_or((0, 0, 0));

    let local_saved_usd = (local_tok_in as f64 / 1_000_000.0) * BASELINE_IN_PER_MTOK
        + (local_tok_out as f64 / 1_000_000.0) * BASELINE_OUT_PER_MTOK;
    let vec_local = SavingsVector {
        id: "local".to_string(),
        label: "Local Model Inference".to_string(),
        description: "Runs on your own hardware via Ollama — $0 API cost, full capability."
            .to_string(),
        saved_usd: local_saved_usd,
        detail: format!(
            "{} local runs · {}K tokens in / {}K tokens out · would cost {} at baseline",
            local_runs,
            local_tok_in / 1000,
            local_tok_out / 1000,
            format!("${:.2}", local_saved_usd)
        ),
    };

    // ── Vector 3: Model selection efficiency ─────────────────────────────────
    // Difference between baseline rate and actual rate paid for API models.
    let selection_saved: f64 = sqlx::query!(
        r#"SELECT COALESCE(SUM(
               CASE WHEN m.provider_type != 'ollama' THEN
                   (COALESCE(em.token_estimate_in,  0) / 1000000.0)
                       * (? - COALESCE(m.input_cost_per_mtok,  ?))
                 + (COALESCE(em.token_estimate_out, 0) / 1000000.0)
                       * (? - COALESCE(m.output_cost_per_mtok, ?))
               ELSE 0 END
           ), 0.0) AS saved
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           WHERE em.start_ts >= ?"#,
        BASELINE_IN_PER_MTOK,
        BASELINE_IN_PER_MTOK,
        BASELINE_OUT_PER_MTOK,
        BASELINE_OUT_PER_MTOK,
        since
    )
    .fetch_one(pool)
    .await
    .map(|r| r.saved.max(0.0)) // clamp — if user chose pricier model, show $0 not negative
    .unwrap_or(0.0);

    let vec_selection = SavingsVector {
        id: "model_selection".to_string(),
        label: "Smart Model Selection".to_string(),
        description: "More AI picks the best model for each task — not always the priciest one."
            .to_string(),
        saved_usd: selection_saved,
        detail: format!(
            "Difference between {} baseline rate and actual model rates used",
            BASELINE_LABEL
        ),
    };

    // ── Vector 4: Time savings ────────────────────────────────────────────────
    let all_success: i64 = sqlx::query!(
        r#"SELECT SUM(CASE WHEN status IN ('success','completed','done') THEN 1 ELSE 0 END) AS n
           FROM execution_metrics WHERE start_ts >= ?"#,
        since
    )
    .fetch_one(pool)
    .await
    .map(|r| r.n.unwrap_or(0))
    .unwrap_or(0);

    // Time is informational-only — NOT counted in savings.
    // The developer owns their own time; it's only a dollar saving if billing a client.
    let productivity_hours = all_success as f64 * (15.0 / 60.0);
    let productivity_usd_if_billing = productivity_hours * 150.0;

    // ── Total API spend (denominator for ROI ratio) ───────────────────────────
    let total_api_spent: f64 = sqlx::query!(
        r#"SELECT COALESCE(SUM(
               CASE WHEN m.provider_type != 'ollama' THEN
                   (COALESCE(em.token_estimate_in,  0) / 1000000.0) * COALESCE(m.input_cost_per_mtok,  0.0)
                 + (COALESCE(em.token_estimate_out, 0) / 1000000.0) * COALESCE(m.output_cost_per_mtok, 0.0)
               ELSE 0 END
           ), 0.0) AS spent
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           WHERE em.start_ts >= ?"#,
        since
    )
    .fetch_one(pool)
    .await
    .map(|r| r.spent)
    .unwrap_or(0.0);

    // Only real infrastructure savings count — time is NOT included.
    let total_saved = cache_saved_usd + local_saved_usd + selection_saved;
    let roi_ratio = if total_api_spent > 0.0 {
        total_saved / total_api_spent
    } else {
        0.0
    };

    let mut vectors = vec![vec_cache, vec_local, vec_selection];
    // Sort descending by saved_usd so biggest saver is first
    vectors.sort_by(|a, b| {
        b.saved_usd
            .partial_cmp(&a.saved_usd)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    Ok(SavingsVectorBreakdown {
        vectors,
        total_saved_usd: total_saved,
        baseline_label: BASELINE_LABEL.to_string(),
        total_api_spent_usd: total_api_spent,
        roi_ratio,
        productivity_hours,
        productivity_usd_if_billing,
    })
}

// ─── Run History Ledger ───────────────────────────────────────────────────────

/// One row in the scrollable run ledger.
#[derive(Debug, Serialize, Deserialize)]
pub struct LedgerRunRow {
    pub run_id: String,
    pub date: String, // "YYYY-MM-DD HH:MM"
    pub model_name: String,
    pub provider_type: String,
    pub is_local: bool,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub more_ai_cost: f64,        // actual API cost (0 for local/cache)
    pub platform_equiv_cost: f64, // same tokens at BASELINE rate
    pub savings: f64,             // platform_equiv - more_ai_cost
    pub status: String,
    pub latency_ms: i64,
}

/// Paginated run history for the scrollable ledger table.
/// limit: rows per page (default 50), offset: for pagination.
#[tauri::command]
pub async fn get_ledger_run_history(
    limit: Option<i64>,
    offset: Option<i64>,
    period: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<LedgerRunRow>, String> {
    let pool = &*state.pool;
    let n = limit.unwrap_or(50).min(200);
    let off = offset.unwrap_or(0);
    let p = period.as_deref().unwrap_or("all");
    let since = period_since(p);

    let rows = sqlx::query!(
        r#"SELECT em.id,
                  COALESCE(em.start_ts, '')                       AS date,
                  COALESCE(m.display_name, em.model_id)           AS model_name,
                  COALESCE(m.provider_type, 'unknown')            AS provider_type,
                  CASE WHEN m.provider_type = 'ollama' THEN 1 ELSE 0 END AS is_local,
                  COALESCE(em.token_estimate_in,  0)              AS tok_in,
                  COALESCE(em.token_estimate_out, 0)              AS tok_out,
                  COALESCE(m.input_cost_per_mtok,  0.0)          AS in_rate,
                  COALESCE(m.output_cost_per_mtok, 0.0)          AS out_rate,
                  em.status,
                  COALESCE(em.latency_ms, 0)                      AS latency_ms
           FROM execution_metrics em
           LEFT JOIN models m ON m.id = em.model_id
           WHERE em.start_ts >= ?
           ORDER BY em.start_ts DESC
           LIMIT ? OFFSET ?"#,
        since,
        n,
        off
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let result = rows
        .into_iter()
        .map(|r| {
            let is_local = r.is_local != 0;
            let tok_in = r.tok_in;
            let tok_out = r.tok_out;

            let more_ai_cost = if is_local {
                0.0
            } else {
                (tok_in as f64 / 1_000_000.0) * r.in_rate
                    + (tok_out as f64 / 1_000_000.0) * r.out_rate
            };
            let platform_equiv_cost = (tok_in as f64 / 1_000_000.0) * BASELINE_IN_PER_MTOK
                + (tok_out as f64 / 1_000_000.0) * BASELINE_OUT_PER_MTOK;
            let savings = (platform_equiv_cost - more_ai_cost).max(0.0);

            // Trim timestamp to "YYYY-MM-DD HH:MM"
            let date = r
                .date
                .chars()
                .take(16)
                .collect::<String>()
                .replace('T', " ");

            LedgerRunRow {
                run_id: r.id,
                date,
                model_name: r.model_name,
                provider_type: r.provider_type,
                is_local,
                tokens_in: tok_in,
                tokens_out: tok_out,
                more_ai_cost,
                platform_equiv_cost,
                savings,
                status: r.status,
                latency_ms: r.latency_ms,
            }
        })
        .collect();

    Ok(result)
}
