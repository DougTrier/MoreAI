// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! semantic_cache.rs — Multi-Tier Semantic Cache Layer
//! ====================================================
//! Caches exact prompts, workflow results, and artifacts to eliminate
//! redundant model calls. LRU eviction at 10,000 entries. Zero internet required.

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use tauri::State;

#[derive(Debug, Serialize, Deserialize)]
pub struct CacheEntry {
    pub id: String,
    pub cache_type: String,
    pub key_hash: String,
    pub value: serde_json::Value,
    pub model_id: Option<String>,
    pub hit_count: i64,
    pub created_at: String,
    pub expires_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CacheStats {
    pub total_entries: i64,
    pub total_hits: i64,
    pub exact_entries: i64,
    pub workflow_entries: i64,
    pub artifact_entries: i64,
    pub synthesis_entries: i64,
    pub expired_entries: i64,
}

pub fn build_key_hash(parts: &[&str]) -> String {
    let mut h = DefaultHasher::new();
    parts.join("|").hash(&mut h);
    format!("{:x}", h.finish())
}

/// Query the cache for an exact match.
#[tauri::command]
pub async fn query_semantic_cache(
    cache_type: String,
    key_hash: String,
    state: State<'_, AppState>,
) -> Result<Option<CacheEntry>, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        r#"SELECT id, cache_type, key_hash, value, model_id, hit_count, created_at, expires_at
           FROM semantic_cache
           WHERE cache_type = ? AND key_hash = ?
             AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
        cache_type,
        key_hash
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        // Increment hit count
        let _ = sqlx::query!(
            r#"UPDATE semantic_cache SET hit_count = hit_count + 1,
               last_hit_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE cache_type = ? AND key_hash = ?"#,
            cache_type,
            key_hash
        )
        .execute(pool)
        .await;

        let value = serde_json::from_str(&r.value).unwrap_or(serde_json::Value::Null);
        return Ok(Some(CacheEntry {
            id: r.id.unwrap_or_default(),
            cache_type: r.cache_type,
            key_hash: r.key_hash,
            value,
            model_id: r.model_id,
            hit_count: r.hit_count + 1,
            created_at: r.created_at,
            expires_at: r.expires_at,
        }));
    }

    Ok(None)
}

/// Store an entry in the cache.
#[tauri::command]
pub async fn store_semantic_cache(
    cache_type: String,
    key_hash: String,
    value_json: String,
    model_id: Option<String>,
    ttl_hours: Option<i64>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let ttl = ttl_hours.unwrap_or(24);

    let expires_at = chrono::Utc::now()
        .checked_add_signed(chrono::Duration::hours(ttl))
        .map(|t| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
        .unwrap_or_default();

    // Evict LRU if over 10,000 entries
    let count: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM semantic_cache")
        .fetch_one(pool)
        .await
        .unwrap_or(0);

    if count >= 10_000 {
        sqlx::query!(
            r#"DELETE FROM semantic_cache WHERE id IN (
               SELECT id FROM semantic_cache ORDER BY hit_count ASC, last_hit_at ASC LIMIT 500)"#
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    sqlx::query!(
        r#"INSERT INTO semantic_cache (id, cache_type, key_hash, value, model_id, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(cache_type, key_hash) DO UPDATE SET
               value = excluded.value,
               expires_at = excluded.expires_at,
               last_hit_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')"#,
        id,
        cache_type,
        key_hash,
        value_json,
        model_id,
        expires_at
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

/// Invalidate a specific cache entry.
#[tauri::command]
pub async fn invalidate_cache_entry(
    cache_type: String,
    key_hash: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query!(
        "DELETE FROM semantic_cache WHERE cache_type = ? AND key_hash = ?",
        cache_type,
        key_hash
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Remove all expired entries.
#[tauri::command]
pub async fn evict_expired_cache(state: State<'_, AppState>) -> Result<u64, String> {
    let pool = &*state.pool;
    let r = sqlx::query!(
        "DELETE FROM semantic_cache WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(r.rows_affected())
}

/// Get cache statistics for Run Intel.
#[tauri::command]
pub async fn get_cache_stats(state: State<'_, AppState>) -> Result<CacheStats, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        r#"SELECT COUNT(*) as total,
                  SUM(hit_count) as hits,
                  SUM(CASE WHEN cache_type = 'exact_prompt' THEN 1 ELSE 0 END) as exact,
                  SUM(CASE WHEN cache_type = 'workflow_result' THEN 1 ELSE 0 END) as workflow,
                  SUM(CASE WHEN cache_type = 'artifact' THEN 1 ELSE 0 END) as artifact,
                  SUM(CASE WHEN cache_type = 'synthesis' THEN 1 ELSE 0 END) as synthesis,
                  SUM(CASE WHEN expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 1 ELSE 0 END) as expired
           FROM semantic_cache"#
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(CacheStats {
        total_entries: row.total,
        total_hits: row.hits.unwrap_or(0),
        exact_entries: row.exact.unwrap_or(0),
        workflow_entries: row.workflow.unwrap_or(0),
        artifact_entries: row.artifact.unwrap_or(0),
        synthesis_entries: row.synthesis.unwrap_or(0),
        expired_entries: row.expired.unwrap_or(0),
    })
}
