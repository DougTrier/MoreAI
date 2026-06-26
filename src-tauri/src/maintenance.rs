// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! maintenance.rs — Rolling Database Cleanup with Hash Chain Checkpointing
//! =========================================================================
//! Manages scheduled pruning of model_scores.db and provenance.db to prevent
//! unbounded growth. Before deleting any rows a chain_checkpoints record is
//! written that preserves the SHA-256 hash of the last deleted row so the
//! audit chain can be verified even after pruning.
//!
//! Configuration lives in `db_maintenance_config` in the main `more_ai.db`
//! (migration 0200). Maintenance runs automatically no more than once per 30
//! days; it can also be triggered immediately via the Tauri command.
//!
//! -- EXPORTS --
//!   run_maintenance(main_pool)              -> Result<(), String>
//!   should_run_maintenance(main_pool)       -> bool
//!   get_db_stats()                         -> DbStats
//!   get_db_maintenance_stats(state)         [#[tauri::command]]
//!   run_db_maintenance_now(state)           [#[tauri::command]]

use sha2::{Digest, Sha256};
use uuid::Uuid;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(serde::Serialize)]
pub struct DbStats {
    pub model_runs_count: i64,
    pub audit_events_count: i64,
    pub code_blocks_count: i64,
    pub block_revisions_count: i64,
    pub last_maintenance_at: String,
    pub more_ai_db_mb: f64,
    pub score_db_mb: f64,
    pub keys_db_mb: f64,
    pub provenance_db_mb: f64,
    pub memory_db_mb: f64,
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn sha256_hex(parts: &[&str]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update(b"|");
    }
    hex::encode(h.finalize())
}

// ---------------------------------------------------------------------------
// Retention config
// ---------------------------------------------------------------------------

struct RetentionConfig {
    retention_months_runs: i64,
    retention_months_audits: i64,
}

async fn load_retention(main_pool: &sqlx::SqlitePool) -> RetentionConfig {
    // Non-macro query_as — migration 0200 may not yet be reflected in the
    // compile-time SQLx DB; runtime access via the live pool is correct.
    #[derive(sqlx::FromRow)]
    struct Row {
        retention_months_runs: i64,
        retention_months_audits: i64,
    }

    let row = sqlx::query_as::<_, Row>(
        "SELECT retention_months_runs, retention_months_audits
         FROM db_maintenance_config
         WHERE id = 'singleton'",
    )
    .fetch_optional(main_pool)
    .await;

    match row {
        Ok(Some(r)) => RetentionConfig {
            retention_months_runs: r.retention_months_runs,
            retention_months_audits: r.retention_months_audits,
        },
        _ => RetentionConfig {
            retention_months_runs: 12,
            retention_months_audits: 24,
        },
    }
}

// ---------------------------------------------------------------------------
// Checkpoint writer — score_store (model_scores.db)
// ---------------------------------------------------------------------------

/// Write a chain_checkpoints row before pruning a table in model_scores.db.
/// Returns the number of rows that *will be* deleted (already counted before
/// this call) so the caller can embed it in the summary string.
async fn checkpoint_score_table(
    score_pool: &sqlx::SqlitePool,
    table_name: &str,
    timestamp_col: &str,
    cutoff_expr: &str,
) -> Result<i64, String> {
    // Count rows to be deleted
    let count_sql =
        format!("SELECT COUNT(*) as cnt FROM {table_name} WHERE {timestamp_col} < {cutoff_expr}");
    let count: i64 = sqlx::query_scalar(&count_sql)
        .fetch_one(score_pool)
        .await
        .unwrap_or(0);

    if count == 0 {
        return Ok(0);
    }

    // Find oldest and newest-to-be-pruned timestamps
    let oldest_sql = format!(
        "SELECT MIN({timestamp_col}) FROM {table_name} WHERE {timestamp_col} < {cutoff_expr}"
    );
    let newest_sql = format!(
        "SELECT MAX({timestamp_col}) FROM {table_name} WHERE {timestamp_col} < {cutoff_expr}"
    );

    let pruned_from: String = sqlx::query_scalar(&oldest_sql)
        .fetch_one(score_pool)
        .await
        .unwrap_or_else(|_| "unknown".to_string());
    let pruned_to: String = sqlx::query_scalar(&newest_sql)
        .fetch_one(score_pool)
        .await
        .unwrap_or_else(|_| "unknown".to_string());

    // Grab the chain_hash of the last-to-be-deleted audit_event row if available,
    // otherwise use a hash of the timestamp.
    let last_hash = if table_name == "audit_events" {
        let hash_sql = format!(
            "SELECT chain_hash FROM {table_name}
             WHERE {timestamp_col} = (
                 SELECT MAX({timestamp_col}) FROM {table_name}
                 WHERE {timestamp_col} < {cutoff_expr}
             ) LIMIT 1"
        );
        sqlx::query_scalar::<_, String>(&hash_sql)
            .fetch_optional(score_pool)
            .await
            .ok()
            .flatten()
            .unwrap_or_else(|| sha256_hex(&[&pruned_to]))
    } else {
        sha256_hex(&[table_name, &pruned_to])
    };

    let checkpoint_hash = sha256_hex(&[&last_hash, &pruned_to, &count.to_string()]);
    let checkpoint_id = Uuid::new_v4().to_string();
    let created_at = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO chain_checkpoints
             (id, table_name, pruned_from, pruned_to, records_deleted,
              last_hash, checkpoint_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&checkpoint_id)
    .bind(table_name)
    .bind(&pruned_from)
    .bind(&pruned_to)
    .bind(count)
    .bind(&last_hash)
    .bind(&checkpoint_hash)
    .bind(&created_at)
    .execute(score_pool)
    .await
    .map_err(|e| format!("Failed to write score checkpoint for {table_name}: {e}"))?;

    Ok(count)
}

// ---------------------------------------------------------------------------
// Checkpoint writer — provenance.db
// ---------------------------------------------------------------------------

async fn checkpoint_provenance_table(
    prov_pool: &sqlx::SqlitePool,
    table_name: &str,
    timestamp_col: &str,
    cutoff_expr: &str,
) -> Result<i64, String> {
    let count_sql =
        format!("SELECT COUNT(*) as cnt FROM {table_name} WHERE {timestamp_col} < {cutoff_expr}");
    let count: i64 = sqlx::query_scalar(&count_sql)
        .fetch_one(prov_pool)
        .await
        .unwrap_or(0);

    if count == 0 {
        return Ok(0);
    }

    let oldest_sql = format!(
        "SELECT MIN({timestamp_col}) FROM {table_name} WHERE {timestamp_col} < {cutoff_expr}"
    );
    let newest_sql = format!(
        "SELECT MAX({timestamp_col}) FROM {table_name} WHERE {timestamp_col} < {cutoff_expr}"
    );

    let pruned_from: String = sqlx::query_scalar(&oldest_sql)
        .fetch_one(prov_pool)
        .await
        .unwrap_or_else(|_| "unknown".to_string());
    let pruned_to: String = sqlx::query_scalar(&newest_sql)
        .fetch_one(prov_pool)
        .await
        .unwrap_or_else(|_| "unknown".to_string());

    let last_hash = sha256_hex(&[table_name, &pruned_to, &count.to_string()]);
    let checkpoint_hash = sha256_hex(&[&last_hash, &pruned_to, &count.to_string()]);
    let checkpoint_id = Uuid::new_v4().to_string();
    let created_at = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO chain_checkpoints
             (id, table_name, pruned_from, pruned_to, records_deleted,
              last_hash, checkpoint_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&checkpoint_id)
    .bind(table_name)
    .bind(&pruned_from)
    .bind(&pruned_to)
    .bind(count)
    .bind(&last_hash)
    .bind(&checkpoint_hash)
    .bind(&created_at)
    .execute(prov_pool)
    .await
    .map_err(|e| format!("Failed to write provenance checkpoint for {table_name}: {e}"))?;

    Ok(count)
}

// ---------------------------------------------------------------------------
// Core maintenance routine
// ---------------------------------------------------------------------------

/// Run a full maintenance pass:
/// 1. Load retention config from main DB.
/// 2. Checkpoint + prune model_runs and audit_events in model_scores.db.
/// 3. Checkpoint + prune code_blocks and block_revisions in provenance.db.
/// 4. VACUUM both secondary DBs.
/// 5. Update `last_maintenance_at` in main DB.
pub async fn run_session_state_transitions(main_pool: &sqlx::SqlitePool) -> Result<(), String> {
    sqlx::query(
        "UPDATE sessions
         SET session_state = 'closed_complete',
             closed_at     = datetime('now')
         WHERE session_state = 'soft_closed'
           AND last_activity_at < datetime('now', '-7 days')",
    )
    .execute(main_pool)
    .await
    .map_err(|e| format!("Transition soft_closed -> closed_complete failed: {}", e))?;

    sqlx::query(
        "UPDATE sessions
         SET session_state = 'abandoned'
         WHERE session_state = 'in_progress'
           AND gate_passed IS NOT 1
           AND last_activity_at < datetime('now', '-7 days')",
    )
    .execute(main_pool)
    .await
    .map_err(|e| format!("Transition in_progress -> abandoned failed: {}", e))?;

    Ok(())
}

pub async fn run_maintenance(main_pool: &sqlx::SqlitePool) -> Result<(), String> {
    let _ = run_session_state_transitions(main_pool).await;
    let cfg = load_retention(main_pool).await;

    let score_pool = crate::score_store::try_get_score_pool()
        .map_err(|e| format!("model_scores.db is unavailable; maintenance skipped: {e}"))?;
    let prov_pool = crate::provenance_store::try_get_provenance_pool()
        .map_err(|e| format!("provenance.db is unavailable; maintenance skipped: {e}"))?;

    // Retention window modifiers — typed from DB i64, bound as parameters (no SQL interpolation).
    let runs_cutoff_mod   = format!("-{} months", cfg.retention_months_runs);
    let audits_cutoff_mod = format!("-{} months", cfg.retention_months_audits);
    // For checkpoint helpers that still accept a cutoff expression string (internal trusted use)
    let runs_cutoff   = format!("datetime('now', '{}')", runs_cutoff_mod);
    let audits_cutoff = format!("datetime('now', '{}')", audits_cutoff_mod);
    let blocks_cutoff = runs_cutoff.clone();

    // --- Main DB: session_responses rollup and pruning ---
    #[derive(sqlx::FromRow)]
    struct RollupPair {
        model_id: Option<String>,
        month: Option<String>,
    }

    let pairs = sqlx::query_as::<_, RollupPair>(
        "SELECT DISTINCT sr.model_id, strftime('%Y-%m', s.created_at) AS month
         FROM session_responses sr
         JOIN sessions s ON sr.session_id = s.id
         WHERE s.created_at < datetime('now', '-90 days') AND sr.model_id IS NOT NULL",
    )
    .fetch_all(main_pool)
    .await
    .map_err(|e| format!("Failed to find rollup pairs: {}", e))?;

    for pair in pairs {
        if let (Some(m_id), Some(mo)) = (pair.model_id, pair.month) {
            crate::score_store::rollup_month_for_model(&m_id, &mo, main_pool, score_pool).await?;
        }
    }

    sqlx::query(
        "DELETE FROM session_responses
         WHERE session_id IN (
             SELECT id FROM sessions WHERE created_at < datetime('now', '-90 days')
         )",
    )
    .execute(main_pool)
    .await
    .map_err(|e| format!("Failed to prune session_responses: {}", e))?;

    // --- Score DB: checkpoint then delete ---
    checkpoint_score_table(score_pool, "model_runs", "started_at", &runs_cutoff).await?;
    checkpoint_score_table(score_pool, "audit_events", "audited_at", &audits_cutoff).await?;

    sqlx::query("DELETE FROM model_runs WHERE started_at < datetime('now', ?)")
        .bind(&runs_cutoff_mod)
        .execute(score_pool)
        .await
        .map_err(|e| format!("Failed to prune model_runs: {e}"))?;

    sqlx::query("DELETE FROM audit_events WHERE audited_at < datetime('now', ?)")
        .bind(&audits_cutoff_mod)
        .execute(score_pool)
        .await
        .map_err(|e| format!("Failed to prune audit_events: {e}"))?;

    sqlx::query(
        "DELETE FROM lane_unreliable_events
         WHERE recorded_at < datetime('now', '-90 days')",
    )
    .execute(score_pool)
    .await
    .map_err(|e| format!("Failed to prune lane_unreliable_events: {}", e))?;

    sqlx::query("VACUUM")
        .execute(score_pool)
        .await
        .map_err(|e| format!("VACUUM failed on model_scores.db: {e}"))?;

    // --- Provenance DB: checkpoint then delete ---
    checkpoint_provenance_table(prov_pool, "code_blocks", "written_at", &blocks_cutoff).await?;
    // block_revisions uses revised_at; same retention window as runs
    checkpoint_provenance_table(prov_pool, "block_revisions", "revised_at", &blocks_cutoff).await?;

    sqlx::query("DELETE FROM code_blocks WHERE written_at < datetime('now', ?)")
        .bind(&runs_cutoff_mod)
        .execute(prov_pool)
        .await
        .map_err(|e| format!("Failed to prune code_blocks: {e}"))?;

    sqlx::query("DELETE FROM block_revisions WHERE revised_at < datetime('now', ?)")
        .bind(&runs_cutoff_mod)
        .execute(prov_pool)
        .await
        .map_err(|e| format!("Failed to prune block_revisions: {e}"))?;

    sqlx::query("VACUUM")
        .execute(prov_pool)
        .await
        .map_err(|e| format!("VACUUM failed on provenance.db: {e}"))?;

    // --- Update last_maintenance_at in main DB ---
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("UPDATE db_maintenance_config SET last_maintenance_at = ? WHERE id = 'singleton'")
        .bind(&now)
        .execute(main_pool)
        .await
        .map_err(|e| format!("Failed to update last_maintenance_at: {e}"))?;

    println!("[More AI] maintenance: completed at {now}");
    Ok(())
}

// ---------------------------------------------------------------------------
// Guard — should_run_maintenance
// ---------------------------------------------------------------------------

/// Returns `true` if maintenance has never run or ran more than 30 days ago.
pub async fn should_run_maintenance(main_pool: &sqlx::SqlitePool) -> bool {
    #[derive(sqlx::FromRow)]
    struct Row {
        last_maintenance_at: Option<String>,
    }

    let row = sqlx::query_as::<_, Row>(
        "SELECT last_maintenance_at FROM db_maintenance_config WHERE id = 'singleton'",
    )
    .fetch_optional(main_pool)
    .await;

    match row {
        Ok(Some(Row {
            last_maintenance_at: Some(ts),
        })) => {
            // Parse the timestamp; if we can't, assume maintenance is overdue.
            let last =
                chrono::DateTime::parse_from_rfc3339(&ts).map(|dt| dt.with_timezone(&chrono::Utc));
            match last {
                Ok(dt) => {
                    let age = chrono::Utc::now().signed_duration_since(dt);
                    age.num_days() > 30
                }
                Err(_) => true,
            }
        }
        _ => true, // no row or no timestamp — run now
    }
}

// ---------------------------------------------------------------------------
// Stats query
// ---------------------------------------------------------------------------

/// Gather row counts from both secondary databases and the last maintenance time.
pub async fn get_db_stats(app_data_dir: std::path::PathBuf) -> DbStats {
    let model_runs_count: i64 = match crate::score_store::try_get_score_pool() {
        Ok(score_pool) => sqlx::query_scalar("SELECT COUNT(*) FROM model_runs")
            .fetch_one(score_pool)
            .await
            .unwrap_or(0),
        Err(_) => 0,
    };

    let audit_events_count: i64 = match crate::score_store::try_get_score_pool() {
        Ok(score_pool) => sqlx::query_scalar("SELECT COUNT(*) FROM audit_events")
            .fetch_one(score_pool)
            .await
            .unwrap_or(0),
        Err(_) => 0,
    };

    let code_blocks_count: i64 = match crate::provenance_store::try_get_provenance_pool() {
        Ok(prov_pool) => sqlx::query_scalar("SELECT COUNT(*) FROM code_blocks")
            .fetch_one(prov_pool)
            .await
            .unwrap_or(0),
        Err(_) => 0,
    };

    let block_revisions_count: i64 = match crate::provenance_store::try_get_provenance_pool() {
        Ok(prov_pool) => sqlx::query_scalar("SELECT COUNT(*) FROM block_revisions")
            .fetch_one(prov_pool)
            .await
            .unwrap_or(0),
        Err(_) => 0,
    };

    let get_file_mb = |filename: &str| -> f64 {
        app_data_dir
            .join(filename)
            .metadata()
            .map(|m| m.len() as f64 / 1_048_576.0)
            .unwrap_or(0.0)
    };

    DbStats {
        model_runs_count,
        audit_events_count,
        code_blocks_count,
        block_revisions_count,
        last_maintenance_at: String::new(),
        more_ai_db_mb: get_file_mb("more_ai.db"),
        score_db_mb: get_file_mb("model_scores.db"),
        keys_db_mb: get_file_mb("keys.db"),
        provenance_db_mb: get_file_mb("provenance.db"),
        memory_db_mb: get_file_mb("operational_memory.db"),
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_db_maintenance_stats(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
) -> Result<DbStats, String> {
    let main_pool: &sqlx::SqlitePool = &state.pool;
    use tauri::Manager;
    let app_data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut stats = get_db_stats(app_data_dir).await;

    // Fill in last_maintenance_at from main DB (non-macro — migration 0200)
    #[derive(sqlx::FromRow)]
    struct Row {
        last_maintenance_at: Option<String>,
    }
    let row = sqlx::query_as::<_, Row>(
        "SELECT last_maintenance_at FROM db_maintenance_config WHERE id = 'singleton'",
    )
    .fetch_optional(main_pool)
    .await
    .ok()
    .flatten();

    stats.last_maintenance_at = row
        .and_then(|r| r.last_maintenance_at)
        .unwrap_or_else(|| "Never".to_string());

    Ok(stats)
}

#[tauri::command]
pub async fn run_db_maintenance_now(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
) -> Result<String, String> {
    let main_pool: &sqlx::SqlitePool = &state.pool;

    use tauri::Manager;
    let app_data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;

    // Capture counts before so we can report how many rows were removed.
    let before = get_db_stats(app_data_dir.clone()).await;

    run_maintenance(main_pool).await?;

    let after = get_db_stats(app_data_dir).await;

    let runs_removed = before
        .model_runs_count
        .saturating_sub(after.model_runs_count);
    let audits_removed = before
        .audit_events_count
        .saturating_sub(after.audit_events_count);
    let blocks_removed = before
        .code_blocks_count
        .saturating_sub(after.code_blocks_count);
    let revisions_removed = before
        .block_revisions_count
        .saturating_sub(after.block_revisions_count);

    let summary = format!(
        "Cleaned {runs_removed} run(s), {audits_removed} audit event(s), \
         {blocks_removed} code block(s), {revisions_removed} revision(s). \
         Databases vacuumed."
    );

    Ok(summary)
}
