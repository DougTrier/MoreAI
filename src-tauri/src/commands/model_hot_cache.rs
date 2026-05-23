// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O9 — Local Model Hot Cache
// ============================
// Keeps the most likely-needed Ollama models pre-loaded in VRAM so that
// cold-start time (8–15 s for large models) drops to zero.
//
// Two signals drive which models to preload:
//   DNA signal   — models from `dna_model_outcomes` with acceptance_rate ≥ 0.70
//   Recency      — models used in the last 2 hours from `execution_metrics`
//
// VRAM-aware gate:
//   Queries Ollama /api/ps for currently loaded model sizes.
//   Skips preload if total already-loaded VRAM exceeds VRAM_CEILING bytes,
//   or if we'd load more than MAX_HOT_MODELS concurrently.
//
// Eviction:
//   `evict_hot_cache_model` sends keep_alive:0 to Ollama, which releases VRAM
//   immediately rather than waiting for the natural 15-min timeout.
//
// Builds on:
//   execution_dna.rs  — dna_model_outcomes table
//   ollama.rs         — /api/ps, /api/generate keep_alive
//   predictive_prewarmer.rs — existing 5-min keepalive (O9 extends to 15 min)
//
// Migration: 0275_model_hot_cache.sql
//
// Tauri commands:
//   warm_hot_cache(keep_alive_mins?)  → HotCacheWarmResult
//   get_hot_cache_status()            → HotCacheStatus
//   evict_hot_cache_model(model_name) → ()
//   get_hot_cache_stats(days?)        → HotCacheStats

use serde::Serialize;
use tauri::State;

use crate::AppState;
use super::ollama_server::OLLAMA_BASE;

// ─────────────────────────────────────────────────────────────────────────────
// Constants

/// DNA acceptance_rate threshold: only preload models the DNA layer is > 70% confident in.
const DNA_CONFIDENCE_THRESHOLD: f64 = 0.70;

/// Skip preloading if total VRAM already committed to Ollama exceeds this ceiling.
/// 8 GB covers most consumer GPU configs without risking OOM.
const VRAM_CEILING_BYTES: u64 = 8_000_000_000;

/// Maximum number of models to hold in the hot cache at once.
const MAX_HOT_MODELS: usize = 3;

/// Default keep-alive duration for pre-loaded models (15 minutes in seconds).
const DEFAULT_KEEP_ALIVE_SECS: u64 = 900;

// ─────────────────────────────────────────────────────────────────────────────
// Public types

#[derive(Debug, Serialize)]
pub struct HotCacheWarmResult {
    pub preloaded:     Vec<String>,   // model names that were sent a keep_alive ping
    pub already_hot:   Vec<String>,   // already in VRAM — no action needed
    pub skipped_vram:  Vec<String>,   // skipped because VRAM ceiling would be exceeded
    pub skipped_conf:  Vec<String>,   // skipped because DNA confidence < threshold
    pub vram_used_bytes: u64,         // total VRAM in use by Ollama at scan time
}

#[derive(Debug, Serialize)]
pub struct HotCacheModel {
    pub name:          String,
    pub size_bytes:    u64,
    pub size_vram:     u64,
    pub vram_fraction: f64,
    pub loaded_at:     Option<String>,
    pub dna_confidence: Option<f64>,
    pub trigger_type:  Option<String>,
}

#[derive(Debug, Serialize)]
pub struct HotCacheStatus {
    pub models:        Vec<HotCacheModel>,
    pub total_vram:    u64,    // sum of size_vram across all loaded models
    pub max_models:    usize,  // MAX_HOT_MODELS constant
    pub vram_ceiling:  u64,    // VRAM_CEILING_BYTES constant
}

#[derive(Debug, Serialize)]
pub struct HotCacheStats {
    pub total_preloads:   i64,
    pub total_evictions:  i64,
    pub dna_triggered:    i64,
    pub recency_triggered: i64,
    pub avg_dna_confidence: f64,
}

// ─────────────────────────────────────────────────────────────────────────────
// Ollama helpers

#[derive(serde::Deserialize)]
struct OllamaPsResponse {
    models: Vec<OllamaPsModel>,
}

#[derive(serde::Deserialize)]
struct OllamaPsModel {
    name:      String,
    size:      u64,
    size_vram: u64,
}

async fn get_running_models(client: &reqwest::Client) -> Vec<OllamaPsModel> {
    let resp = client
        .get(format!("{OLLAMA_BASE}/api/ps"))
        .timeout(std::time::Duration::from_secs(3))
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => {
            r.json::<OllamaPsResponse>().await.map(|p| p.models).unwrap_or_default()
        }
        _ => vec![],
    }
}

/// Send a keep_alive ping to an Ollama model.  keep_alive_str = "15m" | "0".
async fn send_keep_alive(client: &reqwest::Client, model: &str, keep_alive_str: &str) -> bool {
    client
        .post(format!("{OLLAMA_BASE}/api/generate"))
        .timeout(std::time::Duration::from_secs(10))
        .json(&serde_json::json!({
            "model": model,
            "prompt": "",
            "stream": false,
            "keep_alive": keep_alive_str,
        }))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

// ─────────────────────────────────────────────────────────────────────────────
// Tauri commands

/// Scan recent usage and DNA signals, then preload the most valuable Ollama
/// models with a 15-minute keep_alive.  VRAM-gated — stops if ceiling is hit.
#[tauri::command]
pub async fn warm_hot_cache(
    state:            State<'_, AppState>,
    keep_alive_mins:  Option<u64>,
) -> Result<HotCacheWarmResult, String> {
    let pool = &*state.pool;
    let keep_secs = keep_alive_mins
        .map(|m| m.min(60) * 60)
        .unwrap_or(DEFAULT_KEEP_ALIVE_SECS);
    let keep_str  = format!("{}m", keep_secs / 60);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    // ── 1. Get currently loaded models + VRAM state ──────────────────────────
    let running = get_running_models(&client).await;
    let running_names: std::collections::HashSet<String> =
        running.iter().map(|m| m.name.clone()).collect();
    let total_vram_used: u64 = running.iter().map(|m| m.size_vram).sum();

    // ── 2. Collect candidates ────────────────────────────────────────────────
    // Source A: DNA model outcomes (acceptance_rate ≥ threshold)
    use sqlx::Row;

    let dna_candidates: Vec<(String, f64)> = sqlx::query(
        "SELECT model_id, acceptance_rate
         FROM dna_model_outcomes
         WHERE run_count >= 3
         ORDER BY acceptance_rate DESC
         LIMIT 20",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .filter_map(|row| {
        let model_id: String = row.try_get("model_id").ok()?;
        let rate: f64        = row.try_get("acceptance_rate").ok()?;
        // Only Ollama models (no ':' separator that would indicate a provider prefix,
        // or explicitly prefixed 'ollama:')
        if model_id.starts_with("ollama:") || (!model_id.contains('/') && !model_id.contains('@')) {
            let name = model_id.trim_start_matches("ollama:").to_string();
            Some((name, rate))
        } else {
            None
        }
    })
    .collect();

    // Source B: Recency — Ollama models used in the last 2 hours
    let recent_candidates: Vec<String> = sqlx::query(
        "SELECT DISTINCT model_id FROM execution_metrics
         WHERE start_ts >= datetime('now', '-2 hours')
           AND model_id IS NOT NULL
           AND (model_id LIKE 'ollama:%' OR (model_id NOT LIKE '%:%' AND model_id NOT LIKE '%/%'))
         ORDER BY start_ts DESC
         LIMIT 10",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .filter_map(|row| row.try_get::<String, _>("model_id").ok())
    .map(|id| id.trim_start_matches("ollama:").to_string())
    .collect();

    // ── 3. Build unified candidate list ─────────────────────────────────────
    let mut candidates: Vec<(String, f64, &str)> = Vec::new(); // (name, confidence, trigger)

    // DNA-triggered candidates first (highest value)
    for (name, rate) in &dna_candidates {
        candidates.push((name.clone(), *rate, "dna"));
    }
    // Recency candidates that aren't already from DNA
    let dna_names: std::collections::HashSet<&str> =
        dna_candidates.iter().map(|(n, _)| n.as_str()).collect();
    for name in &recent_candidates {
        if !dna_names.contains(name.as_str()) {
            candidates.push((name.clone(), 0.0, "recency"));
        }
    }
    // Deduplicate keeping first occurrence
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|(name, _, _)| seen.insert(name.clone()));

    // ── 4. Gate and preload ──────────────────────────────────────────────────
    let mut preloaded    = Vec::new();
    let mut already_hot  = Vec::new();
    let mut skipped_vram = Vec::new();
    let mut skipped_conf = Vec::new();
    let mut vram_used    = total_vram_used;
    let now              = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    for (model_name, confidence, trigger) in &candidates {
        if preloaded.len() + already_hot.len() >= MAX_HOT_MODELS { break; }

        // Already loaded — just update DB keep_alive record
        if running_names.contains(model_name) {
            already_hot.push(model_name.clone());
            continue;
        }

        // DNA confidence gate
        if *trigger == "dna" && *confidence < DNA_CONFIDENCE_THRESHOLD {
            skipped_conf.push(model_name.clone());
            continue;
        }

        // VRAM ceiling gate
        if vram_used >= VRAM_CEILING_BYTES {
            skipped_vram.push(model_name.clone());
            continue;
        }

        // Send keep_alive ping
        let ok = send_keep_alive(&client, model_name, &keep_str).await;
        if ok {
            // Record in DB
            let id = uuid::Uuid::new_v4().to_string();
            let _ = sqlx::query(
                "INSERT INTO model_hot_cache
                     (id, model_name, loaded_at, keep_alive_secs, vram_already_used,
                      dna_confidence, trigger_type, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'loaded')",
            )
            .bind(&id)
            .bind(model_name)
            .bind(&now)
            .bind(keep_secs as i64)
            .bind(vram_used as i64)
            .bind(confidence)
            .bind(trigger)
            .execute(pool)
            .await;

            preloaded.push(model_name.clone());
            // Conservative estimate: add 4 GB per model to vram_used
            vram_used = vram_used.saturating_add(4_000_000_000);
        }
    }

    Ok(HotCacheWarmResult {
        preloaded,
        already_hot,
        skipped_vram,
        skipped_conf,
        vram_used_bytes: total_vram_used,
    })
}

/// Return the current state of the hot cache by querying Ollama /api/ps live,
/// merged with the most recent DB metadata for each loaded model.
#[tauri::command]
pub async fn get_hot_cache_status(
    state: State<'_, AppState>,
) -> Result<HotCacheStatus, String> {
    let pool = &*state.pool;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let running = get_running_models(&client).await;
    let total_vram: u64 = running.iter().map(|m| m.size_vram).sum();

    // Look up DB metadata for each running model
    let mut models = Vec::new();
    for rm in &running {
        let vram_frac = if rm.size > 0 {
            rm.size_vram as f64 / rm.size as f64
        } else {
            0.0
        };

        // Fetch most recent DB record for this model
        #[derive(sqlx::FromRow)]
        struct DbRow {
            loaded_at:      String,
            dna_confidence: f64,
            trigger_type:   String,
        }

        let meta = sqlx::query_as::<_, DbRow>(
            "SELECT loaded_at, dna_confidence, trigger_type
             FROM model_hot_cache
             WHERE model_name = ? AND status = 'loaded'
             ORDER BY loaded_at DESC
             LIMIT 1",
        )
        .bind(&rm.name)
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        models.push(HotCacheModel {
            name:           rm.name.clone(),
            size_bytes:     rm.size,
            size_vram:      rm.size_vram,
            vram_fraction:  vram_frac,
            loaded_at:      meta.as_ref().map(|m| m.loaded_at.clone()),
            dna_confidence: meta.as_ref().map(|m| m.dna_confidence),
            trigger_type:   meta.as_ref().map(|m| m.trigger_type.clone()),
        });
    }

    Ok(HotCacheStatus {
        models,
        total_vram,
        max_models:   MAX_HOT_MODELS,
        vram_ceiling: VRAM_CEILING_BYTES,
    })
}

/// Explicitly evict a model from the hot cache by sending keep_alive:0 to Ollama.
/// Ollama releases the VRAM immediately rather than waiting for the natural timeout.
#[tauri::command]
pub async fn evict_hot_cache_model(
    state:      State<'_, AppState>,
    model_name: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    // Send keep_alive:0 — Ollama unloads immediately
    let _ = send_keep_alive(&client, &model_name, "0").await;

    // Mark evicted in DB
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    sqlx::query(
        "UPDATE model_hot_cache
         SET status = 'evicted', evicted_at = ?
         WHERE model_name = ? AND status = 'loaded'",
    )
    .bind(&now)
    .bind(&model_name)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Aggregate statistics over recent hot cache operations.
#[tauri::command]
pub async fn get_hot_cache_stats(
    state: State<'_, AppState>,
    days:  Option<i64>,
) -> Result<HotCacheStats, String> {
    let pool = &*state.pool;
    let days = days.unwrap_or(30).max(1);

    #[derive(sqlx::FromRow)]
    struct StatsRow {
        total_preloads:    i64,
        total_evictions:   i64,
        dna_triggered:     i64,
        recency_triggered: i64,
        avg_confidence:    f64,
    }

    let row = sqlx::query_as::<_, StatsRow>(
        "SELECT
             COUNT(*)                                                    AS total_preloads,
             SUM(CASE WHEN status = 'evicted' THEN 1 ELSE 0 END)        AS total_evictions,
             SUM(CASE WHEN trigger_type = 'dna' THEN 1 ELSE 0 END)      AS dna_triggered,
             SUM(CASE WHEN trigger_type = 'recency' THEN 1 ELSE 0 END)  AS recency_triggered,
             COALESCE(AVG(dna_confidence), 0.0)                         AS avg_confidence
         FROM model_hot_cache
         WHERE loaded_at >= datetime('now', ? || ' days')",
    )
    .bind(format!("-{days}"))
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(HotCacheStats {
        total_preloads:    row.total_preloads,
        total_evictions:   row.total_evictions,
        dna_triggered:     row.dna_triggered,
        recency_triggered: row.recency_triggered,
        avg_dna_confidence: row.avg_confidence,
    })
}
