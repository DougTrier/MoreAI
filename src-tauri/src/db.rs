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
    // for better concurrent read performance during streaming sessions
    let connect_options = SqliteConnectOptions::from_str(
        &format!("sqlite://{}", db_path.display())
    )
    .map_err(|e| format!("Invalid SQLite path: {e}"))?
    .create_if_missing(true)
    .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
    .foreign_keys(true);

    // Build pool — limit max connections for a desktop single-user app
    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(connect_options)
        .await
        .map_err(|e| format!("Failed to open database: {e}"))?;

    // Clean up migration 82 which was modified
    let _ = sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 82")
        .execute(&pool).await;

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

    let connect_options = SqliteConnectOptions::from_str(
        &format!("sqlite://{}", keys_path.display())
    )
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
        )"
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Failed to create api_keys table: {e}"))?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_keys_model_id ON api_keys(model_id)"
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Failed to create api_keys index: {e}"))?;

    Ok(pool)
}
