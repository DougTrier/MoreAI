// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! catalog_refresh.rs — Phase 19D Model Capability Catalog
//! ========================================================
//! Boot-time catalog refresh: for each provider with a verified key,
//! call the provider's list_models endpoint, diff against the existing
//! model_catalogue, and write {added, deprecated, last_seen_at} updates.
//!
//! Constraints (per MoreAI Governance.md + PLAN_MODEL_CAPABILITY_CATALOG.md):
//! - Non-blocking: fired via tokio::spawn after window mounts
//! - Cooldown: 1 hour between refreshes per provider
//! - Concurrency: 4 parallel
//! - Per-provider timeout: 30 s
//! - Network-resilient: cached catalog kept on failure
//! - Local models never auto-deprecated
//! - Never logs raw API keys
//!
//! See PLAN_MODEL_CAPABILITY_CATALOG.md for the full spec.

use crate::AppState;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, State};

const COOLDOWN_MINUTES: i64 = 60;
const CONCURRENCY: usize = 4;
const PER_PROVIDER_TIMEOUT: Duration = Duration::from_secs(30);

// ── Public types ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct CatalogChange {
    pub model_id: String,
    pub display_name: String,
    pub vertical_bucket: String,
    pub capability: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CatalogRefreshReport {
    pub provider: String,
    pub success: bool,
    pub skipped_reason: Option<String>,
    pub added: Vec<CatalogChange>,
    pub deprecated: Vec<CatalogChange>,
    pub unchanged_count: u32,
    pub duration_ms: u64,
    pub error_message: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ProviderRefreshState {
    pub provider: String,
    pub last_refreshed_at: Option<String>,
    pub last_check_failed_at: Option<String>,
    pub last_error_message: Option<String>,
    pub models_count: i64,
    pub duration_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct CatalogEntry {
    pub id: String,
    pub label: String,
    pub provider: String,
    pub vertical_bucket: Option<String>,
    pub capability_category: String,
    pub deprecation_status: String,
    pub deprecated_at: Option<String>,
    pub replacement_model_id: Option<String>,
    pub auto_discovered: bool,
}

#[derive(Debug, Serialize)]
pub struct DeprecationImpact {
    pub model_id: String,
    pub affected_models_rows: i64,
    pub affected_routing_decisions: i64,
    pub affected_saved_agents: i64,
    pub suggested_replacement: Option<String>,
}

// ── Capability → vertical bucket map ───────────────────────────────────────

fn capability_to_bucket(cap: &str) -> Option<&'static str> {
    static MAP: OnceLock<HashMap<String, &'static str>> = OnceLock::new();
    let map = MAP.get_or_init(|| {
        let json: serde_json::Value =
            serde_json::from_str(include_str!("../provider_configs/_capability_map.json"))
                .expect("capability map malformed");
        let mut m: HashMap<String, &'static str> = HashMap::new();
        if let Some(buckets) = json.get("buckets").and_then(|v| v.as_object()) {
            for (bucket, caps) in buckets {
                let bucket_static: &'static str = Box::leak(bucket.clone().into_boxed_str());
                if let Some(arr) = caps.as_array() {
                    for c in arr {
                        if let Some(s) = c.as_str() {
                            m.insert(s.to_string(), bucket_static);
                        }
                    }
                }
            }
        }
        m
    });
    map.get(cap).copied()
}

fn category_for_capability(cap: &str) -> &'static str {
    match capability_to_bucket(cap) {
        Some("pictures") => "Image Generation",
        Some("video") => "Video Generation",
        Some("audio") => "Music Generation",
        Some("chat") => "Document Creation",
        _ => "Other",
    }
}

// ── Public refresh entry point (called from boot hook) ─────────────────────

pub async fn refresh_all_due(app: &tauri::AppHandle) -> Result<Vec<CatalogRefreshReport>, String> {
    let pool = &*app.state::<AppState>().pool;

    // Find providers that have a stored key. We probe one row per distinct
    // model_id-prefix to find configured providers; the actual key match
    // happens per-worker via key_store::retrieve_key.
    let provider_rows: Vec<String> = sqlx::query_scalar(
        r#"SELECT DISTINCT
              CASE
                WHEN model_id LIKE '%_global' THEN substr(model_id, 1, length(model_id) - 7)
                ELSE model_id
              END AS provider
           FROM api_keys"#,
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error listing providers: {e}"))?;

    if provider_rows.is_empty() {
        return Ok(Vec::new());
    }

    use futures::stream::{self, StreamExt};
    let app_for_stream = app.clone();
    let reports: Vec<CatalogRefreshReport> = stream::iter(provider_rows)
        .map(|p| {
            let app = app_for_stream.clone();
            async move { refresh_one(app, p).await }
        })
        .buffer_unordered(CONCURRENCY)
        .collect()
        .await;

    Ok(reports)
}

// ── Per-provider worker ────────────────────────────────────────────────────

async fn refresh_one(app: tauri::AppHandle, provider: String) -> CatalogRefreshReport {
    let started = Instant::now();
    let pool: sqlx::SqlitePool = (*app.state::<AppState>().pool).clone();
    let now = chrono::Utc::now().to_rfc3339();

    // Cooldown gate
    let last: Option<String> = sqlx::query_scalar::<_, Option<String>>(
        "SELECT last_refreshed_at FROM catalog_refresh_state WHERE provider = ?",
    )
    .bind(&provider)
    .fetch_optional(&pool)
    .await
    .ok()
    .flatten()
    .flatten();

    if let Some(last_str) = last.as_deref() {
        if let Ok(last_dt) = chrono::DateTime::parse_from_rfc3339(last_str) {
            let age = chrono::Utc::now().signed_duration_since(last_dt.with_timezone(&chrono::Utc));
            if age.num_minutes() < COOLDOWN_MINUTES {
                return CatalogRefreshReport {
                    provider,
                    success: true,
                    skipped_reason: Some(format!(
                        "cooldown ({}m remaining)",
                        COOLDOWN_MINUTES - age.num_minutes()
                    )),
                    added: vec![],
                    deprecated: vec![],
                    unchanged_count: 0,
                    duration_ms: 0,
                    error_message: None,
                };
            }
        }
    }

    // Retrieve key (never logged)
    let key_storage_id = format!("{provider}_global");
    let api_key = match crate::key_store::retrieve_key(&key_storage_id).await {
        Ok(k) if !k.is_empty() => k,
        _ => {
            return CatalogRefreshReport {
                provider,
                success: false,
                skipped_reason: Some("no API key configured".to_string()),
                added: vec![],
                deprecated: vec![],
                unchanged_count: 0,
                duration_ms: started.elapsed().as_millis() as u64,
                error_message: None,
            };
        }
    };

    let adapter = match crate::commands::provider_matrix::get_adapter(&provider) {
        Ok(a) => a,
        Err(e) => {
            return CatalogRefreshReport {
                provider,
                success: false,
                skipped_reason: Some("unknown provider".to_string()),
                added: vec![],
                deprecated: vec![],
                unchanged_count: 0,
                duration_ms: started.elapsed().as_millis() as u64,
                error_message: Some(e),
            };
        }
    };

    // Fetch model list with timeout
    let models_result =
        tokio::time::timeout(PER_PROVIDER_TIMEOUT, adapter.list_models(&api_key)).await;

    let models = match models_result {
        Ok(Ok(m)) => m,
        Ok(Err(e)) => {
            let err_str = e.to_string();
            persist_failure(&pool, &provider, &now, &err_str).await;
            return CatalogRefreshReport {
                provider,
                success: false,
                skipped_reason: None,
                added: vec![],
                deprecated: vec![],
                unchanged_count: 0,
                duration_ms: started.elapsed().as_millis() as u64,
                error_message: Some(err_str),
            };
        }
        Err(_) => {
            let err_str = "timeout".to_string();
            persist_failure(&pool, &provider, &now, &err_str).await;
            return CatalogRefreshReport {
                provider,
                success: false,
                skipped_reason: None,
                added: vec![],
                deprecated: vec![],
                unchanged_count: 0,
                duration_ms: started.elapsed().as_millis() as u64,
                error_message: Some(err_str),
            };
        }
    };

    // Diff against existing catalog for this provider
    use sqlx::Row;
    let existing_rows =
        sqlx::query("SELECT id, deprecation_status FROM model_catalogue WHERE source = ?")
            .bind(&provider)
            .fetch_all(&pool)
            .await
            .unwrap_or_default();

    let existing: Vec<(String, String)> = existing_rows
        .into_iter()
        .map(|r| {
            (
                r.try_get::<String, _>("id").unwrap_or_default(),
                r.try_get::<String, _>("deprecation_status")
                    .unwrap_or_else(|_| "active".to_string()),
            )
        })
        .collect();

    let returned_ids: HashSet<&str> = models.iter().map(|m| m.id.as_str()).collect();
    let existing_ids: HashSet<&str> = existing.iter().map(|e| e.0.as_str()).collect();

    let mut added = Vec::new();
    let mut deprecated = Vec::new();
    let mut unchanged_count: u32 = 0;

    // Newly added
    for m in &models {
        if !existing_ids.contains(m.id.as_str()) {
            let bucket = capability_to_bucket(&m.capability).unwrap_or("chat");
            let category = category_for_capability(&m.capability);
            if let Err(e) = sqlx::query(
                r#"INSERT OR IGNORE INTO model_catalogue
                   (id, category, label, description, source, vertical_bucket, deprecation_status, auto_discovered, last_seen_at, last_refreshed)
                   VALUES (?, ?, ?, '', ?, ?, 'active', 1, ?, ?)"#,
            )
            .bind(&m.id)
            .bind(category)
            .bind(&m.display_name)
            .bind(&provider)
            .bind(bucket)
            .bind(&now)
            .bind(&now)
            .execute(&pool)
            .await { eprintln!("[catalog] Failed to insert model {}: {e}", m.id); }

            added.push(CatalogChange {
                model_id: m.id.clone(),
                display_name: m.display_name.clone(),
                vertical_bucket: bucket.to_string(),
                capability: m.capability.clone(),
            });
        } else {
            unchanged_count += 1;
        }
    }

    // Newly deprecated: in existing but not in returned (and currently active).
    // Local models never auto-deprecated (only providers with adapters get here,
    // local models live in 'ollama' / 'huggingface' source — those don't have
    // ProviderAdapter implementations so refresh_one is never called for them).
    for (id, status) in &existing {
        if status == "active" && !returned_ids.contains(id.as_str()) {
            if let Err(e) = sqlx::query(
                "UPDATE model_catalogue SET deprecation_status = 'deprecated', deprecated_at = ?
                 WHERE id = ? AND source = ?",
            )
            .bind(&now)
            .bind(id)
            .bind(&provider)
            .execute(&pool)
            .await
            {
                eprintln!("[catalog] Failed to deprecate model {id}: {e}");
            }

            deprecated.push(CatalogChange {
                model_id: id.clone(),
                display_name: id.clone(),
                vertical_bucket: "unknown".to_string(),
                capability: "unknown".to_string(),
            });
        }
    }

    // Update last_seen_at for present models
    for m in &models {
        if let Err(e) =
            sqlx::query("UPDATE model_catalogue SET last_seen_at = ? WHERE id = ? AND source = ?")
                .bind(&now)
                .bind(&m.id)
                .bind(&provider)
                .execute(&pool)
                .await
        {
            eprintln!("[catalog] Failed to update last_seen_at for {}: {e}", m.id);
        }
    }

    // Persist refresh state
    let duration_ms = started.elapsed().as_millis() as i64;
    let models_count = models.len() as i64;
    if let Err(e) = sqlx::query(
        r#"INSERT INTO catalog_refresh_state (provider, last_refreshed_at, models_count, duration_ms)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(provider) DO UPDATE SET
             last_refreshed_at    = excluded.last_refreshed_at,
             models_count         = excluded.models_count,
             duration_ms          = excluded.duration_ms,
             last_check_failed_at = NULL,
             last_error_message   = NULL"#,
    )
    .bind(&provider)
    .bind(&now)
    .bind(models_count)
    .bind(duration_ms)
    .execute(&pool)
    .await { eprintln!("[catalog] Failed to persist refresh state for {provider}: {e}"); }

    if !added.is_empty() || !deprecated.is_empty() {
        let _ = app.emit(
            "catalog:updated",
            serde_json::json!({
                "provider": &provider,
                "added": &added,
                "deprecated": &deprecated,
            }),
        );
    }

    CatalogRefreshReport {
        provider,
        success: true,
        skipped_reason: None,
        added,
        deprecated,
        unchanged_count,
        duration_ms: duration_ms as u64,
        error_message: None,
    }
}

async fn persist_failure(pool: &sqlx::SqlitePool, provider: &str, now: &str, err: &str) {
    if let Err(e) = sqlx::query(
        r#"INSERT INTO catalog_refresh_state (provider, last_check_failed_at, last_error_message)
           VALUES (?, ?, ?)
           ON CONFLICT(provider) DO UPDATE SET
             last_check_failed_at = excluded.last_check_failed_at,
             last_error_message   = excluded.last_error_message"#,
    )
    .bind(provider)
    .bind(now)
    .bind(err)
    .execute(pool)
    .await
    {
        eprintln!("[catalog] Failed to persist failure state for {provider}: {e}");
    }
}

// ── Tauri commands ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn refresh_model_catalog(
    provider: Option<String>,
    force: bool,
    app: tauri::AppHandle,
    _state: State<'_, AppState>,
) -> Result<Vec<CatalogRefreshReport>, String> {
    if let Some(p) = provider {
        // Single provider; bypass cooldown if forced
        if force {
            let pool = &*app.state::<AppState>().pool;
            if let Err(e) = sqlx::query("DELETE FROM catalog_refresh_state WHERE provider = ?")
                .bind(&p)
                .execute(pool)
                .await
            {
                eprintln!("[catalog] Failed to clear refresh state for {p}: {e}");
            }
        }
        Ok(vec![refresh_one(app, p).await])
    } else {
        if force {
            let pool = &*app.state::<AppState>().pool;
            if let Err(e) = sqlx::query("DELETE FROM catalog_refresh_state")
                .execute(pool)
                .await
            {
                eprintln!("[catalog] Failed to clear all refresh state: {e}");
            }
        }
        refresh_all_due(&app).await
    }
}

#[tauri::command]
pub async fn list_catalog_for_bucket(
    vertical_bucket: String,
    include_deprecated: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Vec<CatalogEntry>, String> {
    let pool = &*state.pool;
    let include_dep = include_deprecated.unwrap_or(false);

    let sql = if include_dep {
        "SELECT id, label, source as provider, vertical_bucket, category as capability_category,
                deprecation_status, deprecated_at, replacement_model_id, auto_discovered
         FROM model_catalogue
         WHERE vertical_bucket = ?
         ORDER BY deprecation_status ASC, label ASC"
    } else {
        "SELECT id, label, source as provider, vertical_bucket, category as capability_category,
                deprecation_status, deprecated_at, replacement_model_id, auto_discovered
         FROM model_catalogue
         WHERE vertical_bucket = ? AND deprecation_status = 'active'
         ORDER BY label ASC"
    };

    use sqlx::Row;
    let rows = sqlx::query(sql)
        .bind(&vertical_bucket)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| CatalogEntry {
            id: r.try_get("id").unwrap_or_default(),
            label: r.try_get("label").unwrap_or_default(),
            provider: r.try_get("provider").unwrap_or_default(),
            vertical_bucket: r.try_get("vertical_bucket").ok(),
            capability_category: r.try_get("capability_category").unwrap_or_default(),
            deprecation_status: r
                .try_get("deprecation_status")
                .unwrap_or_else(|_| "active".into()),
            deprecated_at: r.try_get("deprecated_at").ok(),
            replacement_model_id: r.try_get("replacement_model_id").ok(),
            auto_discovered: r.try_get::<i64, _>("auto_discovered").unwrap_or(0) == 1,
        })
        .collect())
}

#[tauri::command]
pub async fn get_catalog_refresh_state(
    state: State<'_, AppState>,
) -> Result<Vec<ProviderRefreshState>, String> {
    let pool = &*state.pool;
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT provider, last_refreshed_at, last_check_failed_at, last_error_message, models_count, duration_ms
         FROM catalog_refresh_state ORDER BY provider ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| ProviderRefreshState {
            provider: r.try_get("provider").unwrap_or_default(),
            last_refreshed_at: r.try_get("last_refreshed_at").ok(),
            last_check_failed_at: r.try_get("last_check_failed_at").ok(),
            last_error_message: r.try_get("last_error_message").ok(),
            models_count: r.try_get("models_count").unwrap_or(0),
            duration_ms: r.try_get("duration_ms").ok(),
        })
        .collect())
}

#[tauri::command]
pub async fn list_deprecation_impact(
    model_id: String,
    state: State<'_, AppState>,
) -> Result<DeprecationImpact, String> {
    let pool = &*state.pool;

    // models table — user-configured endpoints referencing this model_name
    let models_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM models WHERE model_name = ?")
        .bind(&model_id)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

    // routing_decisions — recent uses (Agent Builder)
    let routing_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM routing_decisions WHERE model_chosen = ? AND created_at >= datetime('now','-30 days')",
    )
    .bind(&model_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    // saved_agents — config_json mentions the model id
    let agents_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM saved_agents WHERE config_json LIKE ?")
            .bind(format!("%{model_id}%"))
            .fetch_one(pool)
            .await
            .unwrap_or(0);

    // Suggested replacement from catalogue
    let suggested: Option<String> =
        sqlx::query_scalar("SELECT replacement_model_id FROM model_catalogue WHERE id = ?")
            .bind(&model_id)
            .fetch_optional(pool)
            .await
            .unwrap_or(None)
            .flatten();

    Ok(DeprecationImpact {
        model_id,
        affected_models_rows: models_count,
        affected_routing_decisions: routing_count,
        affected_saved_agents: agents_count,
        suggested_replacement: suggested,
    })
}
