// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O15 — Inference Result Micro-Cache
// =====================================
// Persistent, cross-session SQLite cache for deterministic LLM sub-task results.
// Complements O10 (run-scoped in-memory deduplication) with a persistent layer
// that survives across app sessions.
//
// Cache key:  SHA-256(model_id | task_type | prompt | system_prompt | max_tokens)
// Eviction:   LRU — delete least-recently-hit entries when total size_bytes > 500 MB
// Invalidation: source_hash allows batch-invalidation when source content changes
//              (e.g., a file that was used to build the prompt has since been modified)
//
// Injection order in worker_dispatch:
//   1. O10 in-memory hit (this run)          → instant return
//   2. O15 persistent hit (any past session) → instant return + update last_hit
//   3. Model call (cache miss)
//   4. Store result in O15 (persist for next session)
//   5. Store result in O10 (deduplicate within this run)
//
// What is NEVER cached:
//   - Anything where temperature > 0 was specifically intended for diversity (caller's choice)
//   - write_file (has side effects)
//   - Local server workers (outputs are binary files, not text)
//
// Tauri commands:
//   get_micro_cache_stats()                       → MicroCacheStats
//   get_micro_cache_entries(limit?)               → Vec<MicroCacheEntry>
//   clear_micro_cache()                           → ()
//   invalidate_micro_cache_source(source_hash)    → i64 (entries removed)

use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/// Maximum total size of cached results before LRU eviction kicks in.
const MAX_CACHE_BYTES: i64 = 500 * 1024 * 1024; // 500 MB

/// Number of entries to evict per LRU pass when over the size limit.
const EVICT_BATCH: i64 = 50;

// ─────────────────────────────────────────────────────────────────────────────
// Key construction
// ─────────────────────────────────────────────────────────────────────────────

/// Build the content-addressed cache key for a generate_text call.
/// All inputs are hashed together so any change in model, prompt, or config
/// produces a different key and bypasses the stale entry.
pub fn make_input_hash(
    model_id: &str,
    task_type: &str,
    prompt: &str,
    system_prompt: &str,
    max_tokens: u32,
) -> String {
    let mut h = Sha256::new();
    h.update(model_id.as_bytes());
    h.update(b"|");
    h.update(task_type.as_bytes());
    h.update(b"|");
    h.update(prompt.as_bytes());
    h.update(b"|");
    h.update(system_prompt.as_bytes());
    h.update(b"|");
    h.update(max_tokens.to_string().as_bytes());
    hex::encode(h.finalize())
}

// ─────────────────────────────────────────────────────────────────────────────
// Core cache operations — called from worker_dispatch (no Tauri State)
// ─────────────────────────────────────────────────────────────────────────────

/// Look up a cached result by input_hash.
/// Updates last_hit and hit_count on a hit (async fire-and-forget).
pub async fn lookup(pool: &sqlx::SqlitePool, input_hash: &str) -> Option<String> {
    let row = sqlx::query("SELECT result FROM inference_micro_cache WHERE input_hash = ?")
        .bind(input_hash)
        .fetch_optional(pool)
        .await
        .ok()??;

    let result: String = row.try_get("result").ok()?;

    // Update access metadata (best-effort — don't fail the cache hit if this fails)
    let _ = sqlx::query(
        "UPDATE inference_micro_cache
         SET hit_count = hit_count + 1, last_hit = datetime('now')
         WHERE input_hash = ?",
    )
    .bind(input_hash)
    .execute(pool)
    .await;

    Some(result)
}

/// Store a result in the persistent micro-cache, then run LRU eviction.
/// `source_hash` identifies the source content (file, URL) this result depends on.
/// Pass empty string if the result has no distinct source beyond its own inputs.
pub async fn store(
    pool: &sqlx::SqlitePool,
    input_hash: &str,
    model_id: &str,
    task_type: &str,
    result: &str,
    source_hash: &str,
) {
    let id = Uuid::new_v4().to_string();
    let size = result.len() as i64;

    let _ = sqlx::query(
        "INSERT INTO inference_micro_cache
         (id, input_hash, model_id, task_type, result, source_hash, size_bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(input_hash) DO UPDATE SET
           result      = excluded.result,
           hit_count   = hit_count + 1,
           size_bytes  = excluded.size_bytes,
           last_hit    = datetime('now')",
    )
    .bind(&id)
    .bind(input_hash)
    .bind(model_id)
    .bind(task_type)
    .bind(result)
    .bind(source_hash)
    .bind(size)
    .execute(pool)
    .await;

    // Enforce size limit — runs asynchronously after the store
    evict_lru_if_needed(pool).await;
}

/// Evict the least-recently-hit entries until total size_bytes is within the limit.
async fn evict_lru_if_needed(pool: &sqlx::SqlitePool) {
    loop {
        let total: i64 =
            sqlx::query_scalar("SELECT COALESCE(SUM(size_bytes), 0) FROM inference_micro_cache")
                .fetch_one(pool)
                .await
                .unwrap_or(0);

        if total <= MAX_CACHE_BYTES {
            break;
        }

        // Delete EVICT_BATCH oldest entries by last_hit
        let deleted = sqlx::query(
            "DELETE FROM inference_micro_cache
             WHERE id IN (
                 SELECT id FROM inference_micro_cache
                 ORDER BY last_hit ASC
                 LIMIT ?
             )",
        )
        .bind(EVICT_BATCH)
        .execute(pool)
        .await
        .map(|r| r.rows_affected())
        .unwrap_or(0);

        if deleted == 0 {
            break; // nothing left to evict
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Return types for Tauri commands
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct MicroCacheStats {
    pub total_entries: i64,
    pub total_hits: i64,
    pub total_size_bytes: i64,
    pub max_size_bytes: i64,
    pub fill_pct: f64,
    pub unique_models: i64,
    pub hit_rate_pct: f64, // hits / (hits + 1 per entry as initial miss) — approximation
    pub oldest_entry_at: Option<String>,
    pub newest_entry_at: Option<String>,
}

#[derive(Serialize)]
pub struct MicroCacheEntry {
    pub id: String,
    pub input_hash: String,
    pub model_id: String,
    pub task_type: String,
    pub hit_count: i64,
    pub size_bytes: i64,
    pub created_at: String,
    pub last_hit: String,
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands
// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_micro_cache_stats(state: State<'_, AppState>) -> Result<MicroCacheStats, String> {
    let pool = &*state.pool;

    let (total_entries, total_hits, total_size_bytes, unique_models) = {
        let row = sqlx::query(
            "SELECT
               COUNT(*)                           AS cnt,
               COALESCE(SUM(hit_count), 0)       AS hits,
               COALESCE(SUM(size_bytes), 0)      AS sz,
               COUNT(DISTINCT model_id)           AS models
             FROM inference_micro_cache",
        )
        .fetch_one(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

        (
            row.try_get::<i64, _>("cnt").unwrap_or(0),
            row.try_get::<i64, _>("hits").unwrap_or(0),
            row.try_get::<i64, _>("sz").unwrap_or(0),
            row.try_get::<i64, _>("models").unwrap_or(0),
        )
    };

    let oldest_entry_at = sqlx::query_scalar::<_, Option<String>>(
        "SELECT MIN(created_at) FROM inference_micro_cache",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(None);

    let newest_entry_at = sqlx::query_scalar::<_, Option<String>>(
        "SELECT MAX(created_at) FROM inference_micro_cache",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(None);

    let fill_pct = if MAX_CACHE_BYTES > 0 {
        (total_size_bytes as f64 / MAX_CACHE_BYTES as f64) * 100.0
    } else {
        0.0
    };

    // hit_rate_pct: total_hits / (total_hits + total_entries) — each entry had at least 1 miss
    let total_ops = total_hits + total_entries;
    let hit_rate_pct = if total_ops > 0 {
        (total_hits as f64 / total_ops as f64) * 100.0
    } else {
        0.0
    };

    Ok(MicroCacheStats {
        total_entries,
        total_hits,
        total_size_bytes,
        max_size_bytes: MAX_CACHE_BYTES,
        fill_pct,
        unique_models,
        hit_rate_pct,
        oldest_entry_at,
        newest_entry_at,
    })
}

#[tauri::command]
pub async fn get_micro_cache_entries(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<MicroCacheEntry>, String> {
    let n = limit.unwrap_or(50);
    let rows = sqlx::query(
        "SELECT id, input_hash, model_id, task_type, hit_count, size_bytes, created_at, last_hit
         FROM inference_micro_cache
         ORDER BY last_hit DESC
         LIMIT ?",
    )
    .bind(n)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let out = rows
        .iter()
        .map(|r| MicroCacheEntry {
            id: r.try_get("id").unwrap_or_default(),
            input_hash: r
                .try_get::<String, _>("input_hash")
                .unwrap_or_default()
                .chars()
                .take(12)
                .collect::<String>()
                + "…",
            model_id: r.try_get("model_id").unwrap_or_default(),
            task_type: r.try_get("task_type").unwrap_or_default(),
            hit_count: r.try_get("hit_count").unwrap_or(0),
            size_bytes: r.try_get("size_bytes").unwrap_or(0),
            created_at: r.try_get("created_at").unwrap_or_default(),
            last_hit: r.try_get("last_hit").unwrap_or_default(),
        })
        .collect();

    Ok(out)
}

#[tauri::command]
pub async fn clear_micro_cache(state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query("DELETE FROM inference_micro_cache")
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Invalidate all cache entries that were derived from a specific source.
/// Returns the number of entries removed.
/// Call this when a source file is modified: pass sha256(old_file_contents).
#[tauri::command]
pub async fn invalidate_micro_cache_source(
    state: State<'_, AppState>,
    source_hash: String,
) -> Result<i64, String> {
    if source_hash.is_empty() {
        return Ok(0);
    }
    let result = sqlx::query("DELETE FROM inference_micro_cache WHERE source_hash = ?")
        .bind(&source_hash)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

    Ok(result.rows_affected() as i64)
}
