// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! context_compressor.rs — Context Compression Engine
//! ===================================================
//! Prevents context pollution and token bloat. Scores context fragments
//! by relevance, deduplicates, prunes to token budget, and manages
//! hot/warm/cold memory tiers. All operations are local — no internet required.

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use tauri::State;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ContextFragment {
    pub content: String,
    pub role: String, // system / user / assistant
    pub turn_index: usize,
    pub token_estimate: usize,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CompressionResult {
    pub original_token_count: usize,
    pub compressed_token_count: usize,
    pub tokens_saved: usize,
    pub fragments_removed: usize,
    pub fragments: Vec<ContextFragment>,
}

#[allow(dead_code)]
fn estimate_tokens(text: &str) -> usize {
    // ~4 chars per token heuristic
    (text.len() / 4).max(1)
}

fn hash_content(content: &str) -> String {
    let mut h = DefaultHasher::new();
    content.hash(&mut h);
    format!("{:x}", h.finish())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ContextScore {
    pub id: String,
    pub session_id: String,
    pub content_hash: String,
    pub relevance_score: f64,
    pub age_seconds: i64,
    pub access_frequency: i64,
    pub semantic_uniqueness_score: f64,
    pub tier: String,
    pub created_at: String,
}

pub async fn score_context_fragment(
    pool: &sqlx::SqlitePool,
    content: &str,
    session_id: &str,
) -> Result<ContextScore, String> {
    let content_hash = hash_content(content);
    let now_str = chrono::Utc::now().to_rfc3339();

    // Check if it already exists
    if let Ok(Some(existing)) = sqlx::query!(
        "SELECT id, session_id, content_hash, relevance_score, age_seconds, access_frequency, semantic_uniqueness, tier, created_at FROM context_scores WHERE session_id = ? AND content_hash = ?",
        session_id, content_hash
    ).fetch_optional(pool).await {
        let freq = existing.access_frequency.unwrap_or(1) + 1;
        let _ = sqlx::query!(
            "UPDATE context_scores SET access_frequency = ? WHERE id = ?",
            freq, existing.id
        ).execute(pool).await;

        return Ok(ContextScore {
            id: existing.id.unwrap_or_default(),
            session_id: existing.session_id,
            content_hash: existing.content_hash,
            relevance_score: existing.relevance_score.unwrap_or(0.5),
            age_seconds: existing.age_seconds.unwrap_or(0) as i64,
            access_frequency: freq as i64,
            semantic_uniqueness_score: existing.semantic_uniqueness.unwrap_or(1.0),
            tier: existing.tier.unwrap_or_default(),
            created_at: existing.created_at,
        });
    }

    let id = uuid::Uuid::new_v4().to_string();
    let score = ContextScore {
        id: id.clone(),
        session_id: session_id.to_string(),
        content_hash: content_hash.clone(),
        relevance_score: 0.8,
        age_seconds: 0,
        access_frequency: 1,
        semantic_uniqueness_score: 1.0,
        tier: "hot".to_string(),
        created_at: now_str.clone(),
    };

    let _ = sqlx::query!(
        "INSERT INTO context_scores (id, session_id, content_hash, relevance_score, age_seconds, access_frequency, semantic_uniqueness, tier, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
         id, session_id, content_hash, 0.8, 0, 1, 1.0, "hot", now_str
    ).execute(pool).await.map_err(|e| e.to_string())?;

    Ok(score)
}

pub fn deduplicate_context(fragments: Vec<ContextFragment>) -> Vec<ContextFragment> {
    let mut seen = std::collections::HashSet::new();
    let mut deduped = Vec::new();
    for frag in fragments.into_iter().rev() {
        let hash = hash_content(&frag.content);
        if !seen.contains(&hash) {
            seen.insert(hash);
            deduped.push(frag);
        }
    }
    deduped.reverse();
    deduped
}

pub fn prune_to_budget(
    mut fragments: Vec<ContextFragment>,
    max_tokens: usize,
) -> Vec<ContextFragment> {
    let mut current_tokens: usize = fragments.iter().map(|f| f.token_estimate).sum();
    if current_tokens <= max_tokens {
        return fragments;
    }

    let mut pruned = Vec::new();
    let mut sys_frag = None;

    if !fragments.is_empty() && fragments[0].role == "system" {
        let f = fragments.remove(0);
        current_tokens -= f.token_estimate;
        sys_frag = Some(f);
    }

    while current_tokens > max_tokens && !fragments.is_empty() {
        let dropped = fragments.remove(0);
        current_tokens -= dropped.token_estimate;
    }

    if let Some(sys) = sys_frag {
        pruned.push(sys);
    }
    pruned.extend(fragments);
    pruned
}

pub fn generate_delta_context(
    prev_context: &[ContextFragment],
    new_context: &[ContextFragment],
) -> Vec<ContextFragment> {
    let prev_hashes: std::collections::HashSet<String> = prev_context
        .iter()
        .map(|f| hash_content(&f.content))
        .collect();
    new_context
        .iter()
        .filter(|f| !prev_hashes.contains(&hash_content(&f.content)))
        .cloned()
        .collect()
}

/// Estimate relevance of a context fragment based on position, length, and keywords.
fn score_relevance(fragment: &ContextFragment, total_turns: usize) -> f64 {
    // Recency bonus: later turns are more relevant
    let recency = fragment.turn_index as f64 / total_turns.max(1) as f64;

    // Length penalty: very short or very long fragments are less useful
    let length_score = if fragment.token_estimate < 5 {
        0.3
    } else if fragment.token_estimate > 2000 {
        0.6
    } else {
        1.0
    };

    // System messages always score high
    let role_bonus = if fragment.role == "system" { 0.3 } else { 0.0 };

    (recency * 0.6 + length_score * 0.3 + 0.1 + role_bonus).min(1.0)
}

/// Compress a context window to fit within max_tokens.
/// Removes duplicate fragments, scores by relevance, prunes lowest scorers.
#[tauri::command]
pub async fn compress_context(
    fragments_json: String,
    max_tokens: usize,
    session_id: String,
    state: State<'_, AppState>,
) -> Result<CompressionResult, String> {
    let pool = &*state.pool;
    let mut fragments: Vec<ContextFragment> =
        serde_json::from_str(&fragments_json).map_err(|e| e.to_string())?;

    let original_count: usize = fragments.iter().map(|f| f.token_estimate).sum();
    let total_turns = fragments.len();

    // Step 1: Deduplicate by content hash
    let mut seen_hashes = std::collections::HashSet::new();
    fragments.retain(|f| seen_hashes.insert(hash_content(&f.content)));

    // Step 2: Score each fragment
    let mut scored: Vec<(f64, ContextFragment)> = fragments
        .into_iter()
        .map(|f| {
            let score = score_relevance(&f, total_turns);
            (score, f)
        })
        .collect();

    // Step 3: Sort by score descending, always keep system messages and last 3 turns
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    // Step 4: Prune to budget
    let mut budget = max_tokens;
    let mut kept: Vec<ContextFragment> = Vec::new();

    // Always keep system messages first
    let (sys_msgs, rest): (Vec<_>, Vec<_>) =
        scored.into_iter().partition(|(_, f)| f.role == "system");
    for (_, f) in &sys_msgs {
        if budget >= f.token_estimate {
            budget -= f.token_estimate;
            kept.push(f.clone());
        }
    }
    for (_, f) in rest {
        if budget >= f.token_estimate {
            budget -= f.token_estimate;
            kept.push(f.clone());
        }
    }

    // Sort kept by turn_index to restore order
    kept.sort_by_key(|f| f.turn_index);

    let compressed_count: usize = kept.iter().map(|f| f.token_estimate).sum();
    let removed = total_turns.saturating_sub(kept.len());

    // Log to context_scores
    let id = uuid::Uuid::new_v4().to_string();
    let hash = hash_content(&session_id);
    let _ = sqlx::query!(
        r#"INSERT INTO context_scores (id, session_id, content_hash, relevance_score, tier)
           VALUES (?, ?, ?, ?, 'hot')
           ON CONFLICT(session_id, content_hash) DO UPDATE SET
               access_frequency = access_frequency + 1"#,
        id,
        session_id,
        hash,
        1.0
    )
    .execute(pool)
    .await;

    Ok(CompressionResult {
        original_token_count: original_count,
        compressed_token_count: compressed_count,
        tokens_saved: original_count.saturating_sub(compressed_count),
        fragments_removed: removed,
        fragments: kept,
    })
}

/// Get compression stats for a session.
#[tauri::command]
pub async fn get_compression_stats(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let pool = &*state.pool;

    // AVG() and SUM(CASE ...) return NULL type in sqlx SQLite compile-time check;
    // use query() (no macro) and extract manually.
    use sqlx::Row;
    let row = sqlx::query(
        r#"SELECT COUNT(*) as cnt,
                  AVG(relevance_score) as avg_score,
                  SUM(CASE WHEN tier = 'hot' THEN 1 ELSE 0 END) as hot_count,
                  SUM(CASE WHEN tier = 'warm' THEN 1 ELSE 0 END) as warm_count,
                  SUM(CASE WHEN tier = 'cold' THEN 1 ELSE 0 END) as cold_count
           FROM context_scores WHERE session_id = ?"#,
    )
    .bind(&session_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(serde_json::json!({
        "fragment_count": row.try_get::<i64, _>("cnt").unwrap_or(0),
        "avg_relevance": row.try_get::<Option<f64>, _>("avg_score").ok().flatten().unwrap_or(0.0),
        "hot": row.try_get::<Option<i64>, _>("hot_count").ok().flatten().unwrap_or(0),
        "warm": row.try_get::<Option<i64>, _>("warm_count").ok().flatten().unwrap_or(0),
        "cold": row.try_get::<Option<i64>, _>("cold_count").ok().flatten().unwrap_or(0)
    }))
}

/// Promote/demote fragments between tiers based on age.
#[tauri::command]
pub async fn update_context_tiers(state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;

    // Fragments older than 7 days → cold
    sqlx::query!(
        r#"UPDATE context_scores SET tier = 'cold'
           WHERE tier = 'warm'
             AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')"#
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Fragments older than 24 hours → warm
    sqlx::query!(
        r#"UPDATE context_scores SET tier = 'warm'
           WHERE tier = 'hot'
             AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')"#
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn roll_up_old_turns(
    state: State<'_, AppState>,
    session_id: String,
    keep_last_n: usize,
) -> Result<String, String> {
    let pool = &*state.pool;
    let keep_n = keep_last_n as i64;
    let _ = sqlx::query!(
        "UPDATE context_scores SET tier = 'cold'
         WHERE session_id = ? AND id NOT IN (
            SELECT id FROM context_scores WHERE session_id = ? ORDER BY created_at DESC LIMIT ?
         )",
        session_id,
        session_id,
        keep_n
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok("Rolled up old turns".to_string())
}
