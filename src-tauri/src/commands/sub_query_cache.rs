// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O10 — Sub-Query Deduplication
// ================================
// In-memory, run-scoped I/O cache. Every read_file, generate_text, search_knowledge,
// and local-server call made during a workflow run is keyed by SHA-256 of its inputs.
// When multiple steps in the same DAG run request the same operation, the first call
// goes through; subsequent identical calls return from cache instantly.
//
// Scope: one run_id → one cache namespace. Cleared when the run completes.
// Cross-run persistence is NOT the goal here — that is O15 (Inference Result Micro-Cache).
//
// Tauri commands:
//   get_sub_query_stats(days?)        → SubQuerySummary
//   get_sub_query_run_stats(limit?)   → Vec<SubQueryRunStat>
//   clear_sub_query_history()         → ()

use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::State;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// In-process cache store
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone)]
struct CacheEntry {
    result: String,
    size_bytes: usize,
    hit_count: u32,
}

struct RunCache {
    entries: HashMap<String, CacheEntry>, // op_key → CacheEntry
    miss_count: u32,
}

struct CacheStore {
    runs: HashMap<String, RunCache>, // run_id → RunCache
    total_hits: u64,
    total_misses: u64,
    total_saved_bytes: u64,
}

static CACHE: OnceLock<Mutex<CacheStore>> = OnceLock::new();

fn store() -> &'static Mutex<CacheStore> {
    CACHE.get_or_init(|| {
        Mutex::new(CacheStore {
            runs: HashMap::new(),
            total_hits: 0,
            total_misses: 0,
            total_saved_bytes: 0,
        })
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API — called from worker_dispatch.rs
// ─────────────────────────────────────────────────────────────────────────────

/// Build a stable, order-independent cache key for an operation.
/// op_type: "read_file" | "generate_text" | "kb_search" | "local_server"
/// inputs:  canonical JSON or plain string describing the inputs
pub fn make_op_key(op_type: &str, inputs: &str) -> String {
    let mut h = Sha256::new();
    h.update(op_type.as_bytes());
    h.update(b"|");
    h.update(inputs.as_bytes());
    hex::encode(h.finalize())
}

/// Look up a cached result for (run_id, op_key).
/// Returns `Some(result)` on a hit; `None` on a miss.
///
/// The inner block releases the mutable borrow on `st.runs` before we
/// update global counters — required by the Rust borrow checker.
pub fn cache_get(run_id: &str, op_key: &str) -> Option<String> {
    let mut st = store().lock().unwrap_or_else(|p| p.into_inner());

    // Phase 1: look up and, on a hit, clone the values we need while the borrow is live.
    // hit_outcome = Some((result_string, size_bytes)) on a hit, None on a miss.
    let hit_outcome: Option<(String, usize)> = {
        if let Some(run) = st.runs.get_mut(run_id) {
            if let Some(entry) = run.entries.get_mut(op_key) {
                entry.hit_count += 1;
                Some((entry.result.clone(), entry.size_bytes))
            } else {
                run.miss_count += 1;
                None
            }
        } else {
            // First call for this run — create the namespace and record miss
            st.runs.insert(
                run_id.to_string(),
                RunCache {
                    entries: HashMap::new(),
                    miss_count: 1,
                },
            );
            None
        }
    }; // ← st.runs borrow fully released here

    // Phase 2: update global counters (no active borrows through st.runs)
    if let Some((result, size)) = hit_outcome {
        st.total_hits += 1;
        st.total_saved_bytes += size as u64;
        Some(result)
    } else {
        st.total_misses += 1;
        None
    }
}

/// Store a result in the cache for (run_id, op_key).
pub fn cache_put(run_id: &str, op_key: &str, result: String) {
    let size = result.len();
    let mut st = store().lock().unwrap_or_else(|p| p.into_inner());
    let run = st
        .runs
        .entry(run_id.to_string())
        .or_insert_with(|| RunCache {
            entries: HashMap::new(),
            miss_count: 0,
        });
    run.entries.insert(
        op_key.to_string(),
        CacheEntry {
            result,
            size_bytes: size,
            hit_count: 0,
        },
    );
}

/// Evict all entries for a completed run.
/// Call this from executor.rs when the run reaches a terminal state.
pub fn cache_evict_run(run_id: &str) -> EvictedRunStats {
    let mut st = store().lock().unwrap_or_else(|p| p.into_inner());
    if let Some(run) = st.runs.remove(run_id) {
        let hit_count: u32 = run.entries.values().map(|e| e.hit_count).sum();
        let ops_deduped = run.entries.values().filter(|e| e.hit_count > 0).count() as u32;
        let bytes_saved: u64 = run
            .entries
            .values()
            .map(|e| e.size_bytes as u64 * e.hit_count as u64)
            .sum();
        EvictedRunStats {
            hit_count,
            miss_count: run.miss_count,
            ops_deduped,
            bytes_saved,
        }
    } else {
        EvictedRunStats {
            hit_count: 0,
            miss_count: 0,
            ops_deduped: 0,
            bytes_saved: 0,
        }
    }
}

pub struct EvictedRunStats {
    pub hit_count: u32,
    pub miss_count: u32,
    pub ops_deduped: u32,
    pub bytes_saved: u64,
}

// ─────────────────────────────────────────────────────────────────────────────
// Return types for Tauri commands
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct SubQuerySummary {
    pub total_runs: i64,
    pub runs_with_hits: i64,
    pub total_hits: i64,
    pub total_misses: i64,
    pub total_ops_deduped: i64,
    pub total_bytes_saved: i64,
    pub hit_rate_pct: f64,
    pub window_days: i64,
}

#[derive(Serialize)]
pub struct SubQueryRunStat {
    pub run_id: String,
    pub hit_count: i64,
    pub miss_count: i64,
    pub ops_deduped: i64,
    pub bytes_saved: i64,
    pub created_at: String,
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_sub_query_stats(
    state: State<'_, AppState>,
    days: Option<i64>,
) -> Result<SubQuerySummary, String> {
    let window = days.unwrap_or(30);
    let cutoff = chrono::Utc::now()
        .checked_sub_signed(chrono::Duration::days(window))
        .unwrap_or_else(chrono::Utc::now)
        .to_rfc3339();

    let rows = sqlx::query(
        "SELECT run_id, hit_count, miss_count, ops_deduped, bytes_saved
         FROM sub_query_cache_stats
         WHERE created_at >= ?
         ORDER BY created_at DESC",
    )
    .bind(&cutoff)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let total_runs = rows.len() as i64;
    let runs_with_hits = rows
        .iter()
        .filter(|r| r.try_get::<i64, _>("hit_count").unwrap_or(0) > 0)
        .count() as i64;
    let total_hits: i64 = rows
        .iter()
        .map(|r| r.try_get::<i64, _>("hit_count").unwrap_or(0))
        .sum();
    let total_misses: i64 = rows
        .iter()
        .map(|r| r.try_get::<i64, _>("miss_count").unwrap_or(0))
        .sum();
    let total_ops_deduped: i64 = rows
        .iter()
        .map(|r| r.try_get::<i64, _>("ops_deduped").unwrap_or(0))
        .sum();
    let total_bytes_saved: i64 = rows
        .iter()
        .map(|r| r.try_get::<i64, _>("bytes_saved").unwrap_or(0))
        .sum();

    let total_ops = total_hits + total_misses;
    let hit_rate_pct = if total_ops > 0 {
        (total_hits as f64 / total_ops as f64) * 100.0
    } else {
        0.0
    };

    Ok(SubQuerySummary {
        total_runs,
        runs_with_hits,
        total_hits,
        total_misses,
        total_ops_deduped,
        total_bytes_saved,
        hit_rate_pct,
        window_days: window,
    })
}

#[tauri::command]
pub async fn get_sub_query_run_stats(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<SubQueryRunStat>, String> {
    let n = limit.unwrap_or(50);
    let rows = sqlx::query(
        "SELECT run_id, hit_count, miss_count, ops_deduped, bytes_saved, created_at
         FROM sub_query_cache_stats
         ORDER BY created_at DESC
         LIMIT ?",
    )
    .bind(n)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let out = rows
        .iter()
        .map(|r| SubQueryRunStat {
            run_id: r.try_get("run_id").unwrap_or_default(),
            hit_count: r.try_get("hit_count").unwrap_or(0),
            miss_count: r.try_get("miss_count").unwrap_or(0),
            ops_deduped: r.try_get("ops_deduped").unwrap_or(0),
            bytes_saved: r.try_get("bytes_saved").unwrap_or(0),
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect();

    Ok(out)
}

#[tauri::command]
pub async fn clear_sub_query_history(state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query("DELETE FROM sub_query_cache_stats")
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}
