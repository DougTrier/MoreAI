// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! provenance_store.rs — Code Block Provenance Database (provenance.db)
//! ======================================================================
//! Maintains a SEPARATE SQLite database (`provenance.db`) that tracks which
//! AI model wrote which code block and any subsequent revisions.
//!
//! Every written code block receives a SHA-256 content hash and a chain
//! signature binding the author identity to the content at write time.
//! Revisions track a line-level diff so the audit pipeline can measure
//! each model's change rate over time.
//!
//! PATTERN
//! --------
//! Follows the same OnceLock pool pattern as `key_store.rs` and `score_store.rs`.
//!
//! -- EXPORTS --
//!   init_provenance_db(app)                -> Result<SqlitePool, String>
//!   set_provenance_pool(pool)              -> ()
//!   get_provenance_pool()                  -> &'static SqlitePool
//!   record_code_block(...)                 -> Result<String, String>
//!   record_revision(...)                   -> Result<(), String>
//!   get_change_rate_for_catalog(...)       -> f64

use sha2::{Digest, Sha256};
use sqlx::sqlite::SqlitePool;
use std::sync::OnceLock;
use uuid::Uuid;

static PROVENANCE_POOL: OnceLock<SqlitePool> = OnceLock::new();

/// Called exactly once at app startup, after `init_provenance_db` returns.
pub fn set_provenance_pool(pool: SqlitePool) {
    let _ = PROVENANCE_POOL.set(pool);
}

/// Returns the global provenance DB pool. Panics with a clear message if
/// called before `set_provenance_pool`.
pub fn get_provenance_pool() -> &'static SqlitePool {
    PROVENANCE_POOL
        .get()
        .expect("[More AI] Provenance DB pool accessed before initialization completed")
}

pub fn try_get_provenance_pool() -> Result<&'static SqlitePool, String> {
    PROVENANCE_POOL.get().ok_or_else(|| {
        "[More AI] Provenance database is unavailable; code authorship tracking is degraded."
            .to_string()
    })
}

// ---------------------------------------------------------------------------
// Database initialization
// ---------------------------------------------------------------------------

/// Open (or create) `provenance.db` in the app data directory, create all
/// schema tables and indexes. Safe to call on every startup — all DDL uses
/// `IF NOT EXISTS`.
pub async fn init_provenance_db(app: &tauri::AppHandle) -> Result<SqlitePool, String> {
    let app_data_dir = crate::db::resolve_database_app_data_dir(app)?;

    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    let pool = crate::db::open_recoverable_sqlite_pool(
        &app_data_dir,
        "provenance.db",
        "provenance.live-recovery.db",
        3,
        false,
        "provenance",
    )
    .await?;

    let ddl_statements: &[&str] = &[
        "CREATE TABLE IF NOT EXISTS code_blocks (
            block_id         TEXT PRIMARY KEY,
            catalog_id       TEXT NOT NULL,
            provider_type    TEXT NOT NULL,
            model_name       TEXT NOT NULL,
            content_hash     TEXT NOT NULL,
            line_count       INTEGER,
            session_id       TEXT,
            file_hint        TEXT,
            written_at       TEXT NOT NULL,
            chain_signature  TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS block_revisions (
            revision_id      TEXT PRIMARY KEY,
            block_id         TEXT NOT NULL,
            revised_by       TEXT NOT NULL,
            revised_by_type  TEXT NOT NULL DEFAULT 'model',
            original_hash    TEXT NOT NULL,
            revised_hash     TEXT NOT NULL,
            lines_total      INTEGER,
            lines_changed    INTEGER,
            lines_inserted   INTEGER,
            lines_deleted    INTEGER,
            audit_event_id   TEXT,
            revised_at       TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS chain_checkpoints (
            id               TEXT PRIMARY KEY,
            table_name       TEXT NOT NULL,
            pruned_from      TEXT NOT NULL,
            pruned_to        TEXT NOT NULL,
            records_deleted  INTEGER NOT NULL,
            last_hash        TEXT NOT NULL,
            checkpoint_hash  TEXT NOT NULL,
            created_at       TEXT NOT NULL
        )",
        "CREATE INDEX IF NOT EXISTS idx_blocks_catalog ON code_blocks(catalog_id, written_at)",
        "CREATE INDEX IF NOT EXISTS idx_blocks_session ON code_blocks(session_id)",
        "CREATE INDEX IF NOT EXISTS idx_revisions_block ON block_revisions(block_id)",
    ];

    for stmt in ddl_statements {
        sqlx::query(stmt)
            .execute(&pool)
            .await
            .map_err(|e| format!("Provenance DB schema error: {e}\nStatement: {stmt}"))?;
    }

    Ok(pool)
}

// ---------------------------------------------------------------------------
// Write path — record a new code block
// ---------------------------------------------------------------------------

/// SHA-256 hash a string and return lowercase hex.
fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    hex::encode(h.finalize())
}

/// Compute a chain_signature that binds catalog_id + content_hash + timestamp.
/// The signature is a SHA-256 of those three fields concatenated with `|` separators
/// so that any tampering with either field invalidates the signature.
fn make_chain_signature(catalog_id: &str, content_hash: &str, written_at: &str) -> String {
    let mut h = Sha256::new();
    h.update(catalog_id.as_bytes());
    h.update(b"|");
    h.update(content_hash.as_bytes());
    h.update(b"|");
    h.update(written_at.as_bytes());
    hex::encode(h.finalize())
}

/// Record a new code block written by an AI model. Returns the generated `block_id`.
///
/// The `content` string is hashed (not stored raw) so the provenance DB remains
/// compact and does not duplicate file contents already held in the project.
pub async fn record_code_block(
    catalog_id: &str,
    provider_type: &str,
    model_name: &str,
    content: &str,
    line_count: i64,
    session_id: &str,
    file_hint: &str,
) -> Result<String, String> {
    let pool =
        try_get_provenance_pool().map_err(|e| format!("provenance tracking unavailable: {e}"))?;
    let block_id = Uuid::new_v4().to_string();
    let written_at = chrono::Utc::now().to_rfc3339();
    let content_hash = sha256_hex(content);
    let chain_signature = make_chain_signature(catalog_id, &content_hash, &written_at);

    sqlx::query(
        "INSERT INTO code_blocks
             (block_id, catalog_id, provider_type, model_name, content_hash,
              line_count, session_id, file_hint, written_at, chain_signature)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&block_id)
    .bind(catalog_id)
    .bind(provider_type)
    .bind(model_name)
    .bind(&content_hash)
    .bind(line_count)
    .bind(session_id)
    .bind(file_hint)
    .bind(&written_at)
    .bind(&chain_signature)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to record code block: {e}"))?;

    Ok(block_id)
}

// ---------------------------------------------------------------------------
// Write path — record a revision to an existing block
// ---------------------------------------------------------------------------

/// Compute a simple line-level diff between two strings.
/// Returns (lines_total, lines_changed, lines_inserted, lines_deleted).
///
/// Algorithm: compare the two slices line by line up to the shorter length,
/// count differing positions as "changed". Lines beyond the shorter slice are
/// counted as inserted (if revised is longer) or deleted (if original is longer).
fn line_diff(original: &str, revised: &str) -> (i64, i64, i64, i64) {
    let orig_lines: Vec<&str> = original.lines().collect();
    let rev_lines: Vec<&str> = revised.lines().collect();

    let common_len = orig_lines.len().min(rev_lines.len());
    let changed = orig_lines[..common_len]
        .iter()
        .zip(rev_lines[..common_len].iter())
        .filter(|(a, b)| a != b)
        .count() as i64;

    let inserted = rev_lines.len().saturating_sub(orig_lines.len()) as i64;
    let deleted = orig_lines.len().saturating_sub(rev_lines.len()) as i64;
    let lines_total = orig_lines.len() as i64;

    (lines_total, changed, inserted, deleted)
}

/// Record a revision to an existing code block.
///
/// `revised_by_type` is typically `"model"` (another AI revised it) or
/// `"human"` (a developer edited it manually).
pub async fn record_revision(
    block_id: &str,
    revised_by: &str,
    revised_by_type: &str,
    original_content: &str,
    revised_content: &str,
) -> Result<(), String> {
    let pool = try_get_provenance_pool()
        .map_err(|e| format!("provenance revision tracking unavailable: {e}"))?;
    let revision_id = Uuid::new_v4().to_string();
    let revised_at = chrono::Utc::now().to_rfc3339();
    let original_hash = sha256_hex(original_content);
    let revised_hash = sha256_hex(revised_content);
    let (lines_total, lines_changed, lines_inserted, lines_deleted) =
        line_diff(original_content, revised_content);

    sqlx::query(
        "INSERT INTO block_revisions
             (revision_id, block_id, revised_by, revised_by_type,
              original_hash, revised_hash, lines_total, lines_changed,
              lines_inserted, lines_deleted, audit_event_id, revised_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)",
    )
    .bind(&revision_id)
    .bind(block_id)
    .bind(revised_by)
    .bind(revised_by_type)
    .bind(&original_hash)
    .bind(&revised_hash)
    .bind(lines_total)
    .bind(lines_changed)
    .bind(lines_inserted)
    .bind(lines_deleted)
    .bind(&revised_at)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to record revision: {e}"))?;

    Ok(())
}

// ---------------------------------------------------------------------------
// Read path — change rate
// ---------------------------------------------------------------------------

/// Returns the average fraction of lines changed per revision for all blocks
/// originally authored by `catalog_id`.
///
/// Formula per revision: `lines_changed / lines_total` (skips rows where
/// `lines_total` is NULL or 0). Returns `0.0` if no revision data exists.
pub async fn get_change_rate_for_catalog(catalog_id: &str) -> f64 {
    let Ok(pool) = try_get_provenance_pool() else {
        eprintln!(
            "[More AI] provenance_store: change-rate lookup skipped because provenance.db is unavailable"
        );
        return 0.0;
    };

    // Non-macro query_as — block_revisions lives in provenance.db, not the
    // compile-time migrations DB.
    #[derive(sqlx::FromRow)]
    struct RevRow {
        lines_total: Option<i64>,
        lines_changed: Option<i64>,
    }

    let rows = sqlx::query_as::<_, RevRow>(
        r#"SELECT br.lines_total, br.lines_changed
           FROM block_revisions br
           JOIN code_blocks cb ON cb.block_id = br.block_id
           WHERE cb.catalog_id = ?"#,
    )
    .bind(catalog_id)
    .fetch_all(pool)
    .await;

    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[More AI] provenance_store: change rate query error for {catalog_id}: {e}");
            return 0.0;
        }
    };

    let rates: Vec<f64> = rows
        .iter()
        .filter_map(|r| {
            let total = r.lines_total.filter(|&t| t > 0)? as f64;
            let changed = r.lines_changed.unwrap_or(0) as f64;
            Some(changed / total)
        })
        .collect();

    if rates.is_empty() {
        0.0
    } else {
        rates.iter().sum::<f64>() / rates.len() as f64
    }
}
