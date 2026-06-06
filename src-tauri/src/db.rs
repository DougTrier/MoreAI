// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! db.rs — Database Initialization & Migration Runner
//! ====================================================
//! Resolves the SQLite database path from Tauri's app data directory,
//! creates the database file on first launch, and runs all pending
//! migrations via sqlx::migrate!. The migration runner is idempotent —
//! safe to call on every startup. Already-applied migrations are skipped.
//!
//! The pool is stored in Tauri managed state and injected into commands.
//! No database path is ever hardcoded. Path resolution uses the Tauri
//! AppHandle to ensure correct OS-specific app data location.
//!
//! API KEYS DB
//! -----------
//! `init_keys_db` opens a SEPARATE `keys.db` file that is NEVER touched by
//! migrations. This isolates API keys so a DB reset (during development or
//! on a fresh install) does not lose stored credentials. The `api_keys` table
//! is created via raw SQL in this function — no migration involvement.
//!
//! -- EXPORTS --
//!   init_db(app: &AppHandle) -> Result<SqlitePool, String>
//!     Initializes main pool, runs migrations, returns pool for state management.
//!   init_keys_db(app: &AppHandle) -> Result<SqlitePool, String>
//!     Opens keys.db (separate file), creates api_keys table if missing.

#[path = "profile_migrations.rs"]
mod profile_migrations;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use std::str::FromStr;
use tauri::Manager;

/// Initialize the SQLite database and run all pending migrations.
/// Called once during app setup. Returns the connection pool.
pub async fn init_db(app: &tauri::AppHandle) -> Result<SqlitePool, String> {
    // Resolve app data directory via Tauri — never hardcoded
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;

    // Create the directory if it doesn't exist (first launch)
    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    let db_path = app_data_dir.join("more_ai.db");

    // Build connection options: create file if missing, enable WAL mode
    // for better concurrent read performance during streaming sessions.
    // busy_timeout=5000ms: prevents SQLITE_BUSY from silently failing writes
    // when swarm tasks (multiple models + receiver loops) concurrently write
    // session_responses / swarm_messages during multi-turn conversations.
    let connect_options =
        SqliteConnectOptions::from_str(&format!("sqlite://{}", db_path.display()))
            .map_err(|e| format!("Invalid SQLite path: {e}"))?
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
            .busy_timeout(std::time::Duration::from_millis(5000))
            .foreign_keys(true);

    // Build pool — 20 connections for a swarm-heavy desktop app.
    // With 8 models × (adapter + receiver) = 16 concurrent tasks per turn,
    // the old limit of 5 caused pool exhaustion that silently dropped writes.
    let pool = SqlitePoolOptions::new()
        .max_connections(20)
        .connect_with(connect_options)
        .await
        .map_err(|e| format!("Failed to open database: {e}"))?;

    // Run all pending migrations in order — idempotent, safe on every launch
    profile_migrations::migrator()
        .run(&pool)
        .await
        .map_err(|e| format!("Migration failed: {e}"))?;

    // Cleanup zombie sessions from previous crashed or aborted runs
    let _ = sqlx::query!(
        "UPDATE session_responses 
         SET status = 'error', error_message = 'Session terminated unexpectedly' 
         WHERE status = 'streaming'"
    )
    .execute(&pool)
    .await;

    // Drop and recreate the view every startup so schema changes (e.g. user_deleted filter)
    // are always applied. CREATE VIEW IF NOT EXISTS would silently keep the old definition.
    let _ = sqlx::query("DROP VIEW IF EXISTS model_selection_view")
        .execute(&pool)
        .await;
    let _ = sqlx::query(
        "CREATE VIEW model_selection_view AS
         SELECT *,
           CASE
             WHEN availability_status = 'deprecated'                        THEN 'hidden'
             WHEN auth_status IN ('invalid', 'missing')                     THEN 'blocked'
             WHEN health_status IN ('timeout', 'error')                     THEN 'blocked'
             WHEN auth_status = 'rate_limited'                              THEN 'temporarily_unavailable'
             ELSE 'selectable'
           END AS selection_status
         FROM models
         WHERE COALESCE(user_deleted, 0) = 0;"
    ).execute(&pool).await;

    Ok(pool)
}

/// Initialize the isolated API keys database.
/// Opens (or creates) `keys.db` in the same app data directory as `more_ai.db`.
/// Creates the `api_keys` table using raw SQL — no SQLx migrations, no
/// migration checksums, no dependency on the main database lifecycle.
/// Safe to call every startup; `CREATE TABLE IF NOT EXISTS` is idempotent.
pub async fn init_keys_db(app: &tauri::AppHandle) -> Result<SqlitePool, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;

    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    let keys_path = app_data_dir.join("keys.db");

    let connect_options =
        SqliteConnectOptions::from_str(&format!("sqlite://{}", keys_path.display()))
            .map_err(|e| format!("Invalid keys DB path: {e}"))?
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
            .foreign_keys(false); // no cross-DB foreign keys

    let pool = SqlitePoolOptions::new()
        .max_connections(3)
        .connect_with(connect_options)
        .await
        .map_err(|e| format!("Failed to open keys database: {e}"))?;

    // Create the api_keys table — no migration system, just raw DDL.
    // Schema deliberately omits the REFERENCES models(id) constraint
    // so keys.db has no dependency on the main database.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS api_keys (
            id            TEXT PRIMARY KEY NOT NULL,
            model_id      TEXT NOT NULL UNIQUE,
            encrypted_key TEXT NOT NULL,
            key_hint      TEXT,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
        )",
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Failed to create api_keys table: {e}"))?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_keys_model_id ON api_keys(model_id)")
        .execute(&pool)
        .await
        .map_err(|e| format!("Failed to create api_keys index: {e}"))?;

    Ok(pool)
}

/// Initialize the operational memory database (separate from main DB and keys DB).
/// Creates `operational_memory.db` in the app data directory with all memory tables.
pub async fn init_memory_db(app: &tauri::AppHandle) -> Result<SqlitePool, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;

    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    let db_path = app_data_dir.join("operational_memory.db");

    let connect_options =
        SqliteConnectOptions::from_str(&format!("sqlite://{}", db_path.display()))
            .map_err(|e| format!("Invalid memory DB path: {e}"))?
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
            .foreign_keys(false);

    let pool = SqlitePoolOptions::new()
        .max_connections(3)
        .connect_with(connect_options)
        .await
        .map_err(|e| format!("Failed to open memory database: {e}"))?;

    let ddl_statements = [
        "CREATE TABLE IF NOT EXISTS personal_workflow_memory (
            id TEXT PRIMARY KEY NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.5,
            reinforcement_count INTEGER NOT NULL DEFAULT 0,
            last_reinforced_at TEXT,
            decay_rate REAL NOT NULL DEFAULT 0.1,
            provenance TEXT,
            created_at TEXT,
            updated_at TEXT,
            locked INTEGER NOT NULL DEFAULT 0,
            status TEXT,
            success_count INTEGER NOT NULL DEFAULT 0,
            total_uses INTEGER NOT NULL DEFAULT 0,
            governance_alignment REAL NOT NULL DEFAULT 1.0,
            frozen INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0
        )",
        "CREATE TABLE IF NOT EXISTS project_memory (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.5,
            provenance TEXT,
            locked INTEGER NOT NULL DEFAULT 0,
            frozen INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            last_reinforced_at TEXT
        )",
        "CREATE TABLE IF NOT EXISTS runtime_memory (
            id TEXT PRIMARY KEY NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.5,
            provenance TEXT,
            locked INTEGER NOT NULL DEFAULT 0,
            frozen INTEGER NOT NULL DEFAULT 0
        )",
        "CREATE TABLE IF NOT EXISTS governance_memory (
            id TEXT PRIMARY KEY NOT NULL,
            tier TEXT NOT NULL,
            rule_key TEXT NOT NULL,
            rule_value TEXT NOT NULL,
            locked INTEGER NOT NULL DEFAULT 0,
            frozen INTEGER NOT NULL DEFAULT 0
        )",
        "CREATE TABLE IF NOT EXISTS code_brain (
            id TEXT PRIMARY KEY NOT NULL,
            problem_fingerprint TEXT NOT NULL,
            solution TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.5,
            locked INTEGER NOT NULL DEFAULT 0,
            frozen INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0
        )",
        "CREATE TABLE IF NOT EXISTS asset_memory (
            id TEXT PRIMARY KEY NOT NULL,
            key TEXT NOT NULL,
            value TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.5,
            provenance TEXT,
            locked INTEGER NOT NULL DEFAULT 0,
            frozen INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            last_reinforced_at TEXT
        )",
        "CREATE TABLE IF NOT EXISTS memory_audit_log (
            id TEXT PRIMARY KEY NOT NULL,
            operation TEXT NOT NULL,
            memory_table TEXT NOT NULL,
            memory_id TEXT NOT NULL,
            actor TEXT NOT NULL,
            previous_value TEXT,
            new_value TEXT,
            timestamp TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS memory_confidence_history (
            id TEXT PRIMARY KEY NOT NULL,
            memory_id TEXT NOT NULL,
            memory_table TEXT NOT NULL,
            confidence_before REAL NOT NULL,
            confidence_after REAL NOT NULL,
            reason TEXT,
            timestamp TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS extracted_patterns (
            id TEXT PRIMARY KEY NOT NULL,
            pattern_type TEXT NOT NULL,
            description TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.5,
            trigger_events TEXT,
            acknowledged INTEGER NOT NULL DEFAULT 0,
            rejected INTEGER NOT NULL DEFAULT 0,
            created_at TEXT,
            updated_at TEXT
        )",
        "CREATE TABLE IF NOT EXISTS event_buffer (
            id TEXT PRIMARY KEY NOT NULL,
            surface TEXT NOT NULL,
            event_type TEXT NOT NULL,
            payload TEXT,
            timestamp TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS rejected_patterns (
            id TEXT PRIMARY KEY NOT NULL,
            pattern_key TEXT NOT NULL,
            pattern_value TEXT NOT NULL,
            rejection_reason TEXT,
            rejected_by TEXT NOT NULL,
            rejection_context TEXT,
            conditions_at_rejection TEXT,
            reconsider_after INTEGER,
            reaccepted_at INTEGER,
            created_at INTEGER NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS memory_session_narratives (
            id TEXT PRIMARY KEY NOT NULL,
            session_id TEXT NOT NULL,
            narrative TEXT NOT NULL,
            viewed INTEGER NOT NULL DEFAULT 0,
            timestamp TEXT NOT NULL
        )",
    ];

    for ddl in &ddl_statements {
        sqlx::query(ddl)
            .execute(&pool)
            .await
            .map_err(|e| format!("Failed to create memory table: {e}"))?;
    }

    Ok(pool)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// DS4P-Low-002: Verify all migrations replay cleanly from an empty in-memory DB.
    /// Catches migration gaps, ordering errors, and SQL syntax regressions.
    #[tokio::test]
    async fn migration_replay_from_empty_db() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("failed to open in-memory SQLite DB");

        profile_migrations::migrator()
            .run(&pool)
            .await
            .expect("migration replay failed — check migrations/ for syntax errors or gaps");
    }
}
