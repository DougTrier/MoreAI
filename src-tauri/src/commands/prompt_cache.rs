// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/prompt_cache.rs — O7 Prompt Cache Maximizer Stats
//! ============================================================
//! Exposes cache performance metrics from execution_traces to the frontend.
//! The actual caching is applied automatically by openai_adapter.rs on every
//! Anthropic request — this module surfaces the results for the user to see.
//!
//! Architecture:
//!   - Cache-optimal request structure is built in openai_adapter.rs
//!   - Cache hit tokens are tracked via AdapterEvent::CacheHit in engine.rs
//!   - execution_traces.cache_hit / context_tokens_saved records each session
//!   - This module queries those tables for reporting

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;

#[derive(Debug, Serialize, Deserialize)]
pub struct CacheSessionStat {
    pub session_id: String,
    pub model_id: String,
    pub cache_hit: bool,
    pub tokens_in: i64,
    pub tokens_saved: i64,
    pub latency_ms: i64,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CacheEfficiencySummary {
    /// Total executions tracked
    pub total_runs: i64,
    /// Runs where Anthropic returned cache_read tokens > 0
    pub cache_hit_runs: i64,
    /// Cache hit rate as 0–100
    pub hit_rate_pct: f64,
    /// Total tokens read from Anthropic cache
    pub total_tokens_saved: i64,
    /// Estimated USD saved (cache read = ~10% of normal input price)
    /// Assumes $3/MTok input price as a conservative average.
    pub estimated_usd_saved: f64,
    /// Average latency for cache hit runs (ms)
    pub avg_latency_cache_hit_ms: f64,
    /// Average latency for non-cache runs (ms)
    pub avg_latency_cold_ms: f64,
    /// Number of distinct Anthropic models with cache activity
    pub active_model_count: i64,
    pub window_days: i64,
}

/// Return per-run cache stats for the last N days (default 30).
/// Only returns rows from Anthropic-provider sessions (cache_hit field is
/// only meaningful for those — Ollama and OpenAI just return false/0).
#[tauri::command]
pub async fn get_prompt_cache_stats(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<Vec<CacheSessionStat>, String> {
    let pool = &*state.pool;
    let window = days.unwrap_or(30);

    let rows = sqlx::query(
        "SELECT et.session_id, et.model_id, et.cache_hit, et.tokens_in,
                COALESCE(et.context_tokens_saved, 0) AS tokens_saved,
                et.latency_ms, et.created_at
         FROM execution_traces et
         WHERE et.created_at >= datetime('now', ? || ' days')
           AND et.cache_hit = 1
         ORDER BY et.created_at DESC
         LIMIT 200",
    )
    .bind(format!("-{window}"))
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| CacheSessionStat {
            session_id: r.try_get("session_id").unwrap_or_default(),
            model_id: r.try_get("model_id").unwrap_or_default(),
            cache_hit: r.try_get::<i64, _>("cache_hit").unwrap_or(0) == 1,
            tokens_in: r.try_get::<i64, _>("tokens_in").unwrap_or(0),
            tokens_saved: r.try_get::<i64, _>("tokens_saved").unwrap_or(0),
            latency_ms: r.try_get::<i64, _>("latency_ms").unwrap_or(0),
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect())
}

/// Aggregate cache efficiency report for the last N days (default 30).
/// The frontend uses this to display the "cache payoff" summary in Settings → Intelligence.
#[tauri::command]
pub async fn get_cache_efficiency_summary(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<CacheEfficiencySummary, String> {
    let pool = &*state.pool;
    let window = days.unwrap_or(30);
    let window_str = format!("-{window}");

    let total_runs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM execution_traces WHERE created_at >= datetime('now', ?)",
    )
    .bind(&window_str)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let cache_hit_runs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM execution_traces WHERE created_at >= datetime('now', ?) AND cache_hit = 1"
    )
    .bind(&window_str)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let total_tokens_saved: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(context_tokens_saved), 0) FROM execution_traces
         WHERE created_at >= datetime('now', ?) AND cache_hit = 1",
    )
    .bind(&window_str)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let avg_latency_cache: f64 = sqlx::query_scalar::<_, f64>(
        "SELECT COALESCE(AVG(latency_ms), 0.0) FROM execution_traces
         WHERE created_at >= datetime('now', ?) AND cache_hit = 1",
    )
    .bind(&window_str)
    .fetch_one(pool)
    .await
    .unwrap_or(0.0);

    let avg_latency_cold: f64 = sqlx::query_scalar::<_, f64>(
        "SELECT COALESCE(AVG(latency_ms), 0.0) FROM execution_traces
         WHERE created_at >= datetime('now', ?) AND cache_hit = 0",
    )
    .bind(&window_str)
    .fetch_one(pool)
    .await
    .unwrap_or(0.0);

    let active_model_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(DISTINCT model_id) FROM execution_traces
         WHERE created_at >= datetime('now', ?) AND cache_hit = 1",
    )
    .bind(&window_str)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let hit_rate_pct = if total_runs > 0 {
        (cache_hit_runs as f64 / total_runs as f64) * 100.0
    } else {
        0.0
    };

    // Anthropic cache read price ≈ 10% of input price.
    // Conservative estimate: $3/MTok input → $2.70/MTok saved (not paying full price)
    // Actually: savings = normal_cost - cache_read_cost
    //   = tokens_saved * $3/MTok - tokens_saved * $0.30/MTok
    //   = tokens_saved * $2.70/MTok
    let estimated_usd_saved = (total_tokens_saved as f64 / 1_000_000.0) * 2.70;

    Ok(CacheEfficiencySummary {
        total_runs,
        cache_hit_runs,
        hit_rate_pct,
        total_tokens_saved,
        estimated_usd_saved,
        avg_latency_cache_hit_ms: avg_latency_cache,
        avg_latency_cold_ms: avg_latency_cold,
        active_model_count,
        window_days: window,
    })
}

/// Reset cache stats tracking (clears cache_hit = 1 rows from execution_traces).
/// Used by the user if they want a fresh baseline measurement.
#[tauri::command]
pub async fn reset_prompt_cache_stats(state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query(
        "UPDATE execution_traces SET cache_hit = 0, context_tokens_saved = 0
         WHERE cache_hit = 1",
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}
