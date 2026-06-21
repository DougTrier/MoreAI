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

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions};
use std::fs;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::Duration;
use tauri::Manager;

pub(crate) const SQLITE_BUSY_TIMEOUT_MS: u64 = 5000;

pub(crate) fn resolve_database_app_data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(override_dir) = std::env::var("MOREAI_DB_APP_DATA_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }

    app.path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))
}

pub(crate) fn sqlite_connect_options(
    db_path: &Path,
    journal_mode: Option<SqliteJournalMode>,
    foreign_keys: bool,
    create_if_missing: bool,
) -> Result<SqliteConnectOptions, String> {
    let mut options = SqliteConnectOptions::from_str(&format!("sqlite://{}", db_path.display()))
        .map_err(|e| format!("Invalid SQLite path {}: {e}", db_path.display()))?
        .create_if_missing(create_if_missing)
        .busy_timeout(Duration::from_millis(SQLITE_BUSY_TIMEOUT_MS))
        .foreign_keys(foreign_keys);

    if let Some(journal_mode) = journal_mode {
        options = options.journal_mode(journal_mode);
    }

    Ok(options)
}

pub(crate) async fn open_sqlite_pool(
    db_path: &Path,
    max_connections: u32,
    journal_mode: Option<SqliteJournalMode>,
    foreign_keys: bool,
    label: &str,
) -> Result<SqlitePool, String> {
    let connect_options = sqlite_connect_options(db_path, journal_mode, foreign_keys, true)?;

    SqlitePoolOptions::new()
        .max_connections(max_connections)
        .connect_with(connect_options)
        .await
        .map_err(|e| {
            format!(
                "Failed to open {label} database at {}: {e}",
                db_path.display()
            )
        })
}

pub(crate) async fn open_existing_sqlite_pool_for_diagnostics(
    db_path: &Path,
    read_only: bool,
    label: &str,
) -> Result<SqlitePool, String> {
    let mut connect_options = sqlite_connect_options(db_path, None, false, false)?;
    if read_only {
        connect_options = connect_options.read_only(true);
    }

    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(connect_options)
        .await
        .map_err(|e| {
            format!(
                "Failed to open existing {label} database at {}: {e}",
                db_path.display()
            )
        })
}

pub(crate) async fn assert_write_transaction(pool: &SqlitePool, label: &str) -> Result<(), String> {
    // Transactions are connection-local in SQLite. Run BEGIN and ROLLBACK on
    // one acquired connection; using the pool for both lets SQLx choose two
    // different connections and creates a false "no transaction is active".
    let mut conn = pool
        .acquire()
        .await
        .map_err(|e| format!("{label} database write probe could not acquire connection: {e}"))?;

    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut *conn)
        .await
        .map_err(|e| format!("{label} database cannot start a write transaction: {e}"))?;
    sqlx::query("ROLLBACK")
        .execute(&mut *conn)
        .await
        .map_err(|e| format!("{label} database write probe rollback failed: {e}"))?;
    Ok(())
}

fn copy_primary_to_recovery(
    primary_path: &Path,
    recovery_path: &Path,
    label: &str,
) -> Result<(), String> {
    if recovery_path.exists() {
        println!(
            "[More AI] Using existing {label} live recovery database at {}",
            recovery_path.display()
        );
        return Ok(());
    }

    if let Some(parent) = recovery_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {label} recovery directory: {e}"))?;
    }

    if primary_path.exists() {
        fs::copy(primary_path, recovery_path).map_err(|e| {
            format!(
                "Failed to copy {label} database from {} to {}: {e}",
                primary_path.display(),
                recovery_path.display()
            )
        })?;
        eprintln!(
            "[More AI] Preserved readable {label} database by copying {} to {}",
            primary_path.display(),
            recovery_path.display()
        );
    } else {
        eprintln!(
            "[More AI] Primary {label} database is missing; creating live recovery database at {}",
            recovery_path.display()
        );
    }

    Ok(())
}

pub(crate) async fn open_recoverable_sqlite_pool(
    app_data_dir: &Path,
    primary_name: &str,
    recovery_name: &str,
    max_connections: u32,
    foreign_keys: bool,
    label: &str,
) -> Result<SqlitePool, String> {
    let primary_path = app_data_dir.join(primary_name);
    let recovery_path = app_data_dir.join(recovery_name);

    if recovery_path.exists() {
        let pool = open_sqlite_pool(
            &recovery_path,
            max_connections,
            Some(SqliteJournalMode::Delete),
            foreign_keys,
            label,
        )
        .await?;
        assert_write_transaction(&pool, label).await?;
        return Ok(pool);
    }

    match open_sqlite_pool(
        &primary_path,
        max_connections,
        Some(SqliteJournalMode::Wal),
        foreign_keys,
        label,
    )
    .await
    {
        Ok(pool) => match assert_write_transaction(&pool, label).await {
            Ok(()) => Ok(pool),
            Err(write_error) => {
                pool.close().await;
                eprintln!(
                    "[More AI] {label} database opened but failed write probe ({write_error}); switching to live recovery copy."
                );
                copy_primary_to_recovery(&primary_path, &recovery_path, label)?;
                let recovery_pool = open_sqlite_pool(
                    &recovery_path,
                    max_connections,
                    Some(SqliteJournalMode::Delete),
                    foreign_keys,
                    label,
                )
                .await?;
                assert_write_transaction(&recovery_pool, label).await?;
                Ok(recovery_pool)
            }
        },
        Err(open_error) => {
            eprintln!(
                "[More AI] {label} database failed to open ({open_error}); switching to live recovery copy."
            );
            copy_primary_to_recovery(&primary_path, &recovery_path, label)?;
            let recovery_pool = open_sqlite_pool(
                &recovery_path,
                max_connections,
                Some(SqliteJournalMode::Delete),
                foreign_keys,
                label,
            )
            .await?;
            assert_write_transaction(&recovery_pool, label).await?;
            Ok(recovery_pool)
        }
    }
}

pub(crate) fn explain_migration_error(error: impl std::fmt::Display) -> String {
    let detail = error.to_string();
    let lower = detail.to_lowercase();
    let immutable_hint = lower.contains("previously applied")
        || lower.contains("has been modified")
        || lower.contains("checksum");

    if immutable_hint {
        format!(
            "Migration failed: {detail}\n\n\
             More AI detected that a SQL migration already recorded in this user profile no longer matches the migration file bundled with this build. \
             Applied migrations are immutable release artifacts: do not edit an existing numbered migration after it may have shipped. \
             Add a new migration for follow-up schema changes, or repair this profile from a verified backup before launching again."
        )
    } else {
        format!("Migration failed: {detail}")
    }
}

/// Initialize the SQLite database and run all pending migrations.
/// Called once during app setup. Returns the connection pool.
pub async fn init_db(app: &tauri::AppHandle) -> Result<SqlitePool, String> {
    // Resolve app data directory via Tauri — never hardcoded
    let app_data_dir = resolve_database_app_data_dir(app)?;

    // Create the directory if it doesn't exist (first launch)
    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    // Antivirus/security filters can quarantine SQLite WAL/SHM sidecars while
    // leaving the base DB readable. In that state SQLite opens, but every write
    // fails as "readonly". The recoverable opener proves the primary can take a
    // write transaction before the pool is returned.

    // Build pool — 20 connections for a swarm-heavy desktop app.
    // With 8 models × (adapter + receiver) = 16 concurrent tasks per turn,
    // the old limit of 5 caused pool exhaustion that silently dropped writes.
    let pool = open_recoverable_sqlite_pool(
        &app_data_dir,
        "more_ai.db",
        "more_ai.live-recovery.db",
        20,
        true,
        "main",
    )
    .await?;

    // Run all pending migrations in order — idempotent, safe on every launch
    profile_migrations::migrator()
        .run(&pool)
        .await
        .map_err(explain_migration_error)?;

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
    let app_data_dir = resolve_database_app_data_dir(app)?;

    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;
    crate::key_store::set_key_store_sentinel_path(app_data_dir.join("keys.meta"));
    let recovery_path = app_data_dir.join("keys.live-recovery.db");

    // keys.db is isolated from migrations, but it can still be blocked by a
    // poisoned WAL sidecar. Use the same write-probed recovery path as the main
    // database so saved key refs remain available after an AV false positive.
    let pool = open_recoverable_sqlite_pool(
        &app_data_dir,
        "keys.db",
        "keys.live-recovery.db",
        3,
        false, // no cross-DB foreign keys
        "keys",
    )
    .await?;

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

    let key_row_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_keys")
        .fetch_one(&pool)
        .await
        .map_err(|e| format!("Failed to count key-store rows: {e}"))?;

    if key_row_count > 0 {
        crate::key_store::mark_key_store_has_contained_keys();
    } else if recovery_path.exists() && crate::key_store::key_store_has_contained_keys_marker() {
        crate::key_store::record_health_warning(
            "keys.live-recovery.db is active but contains no API key records, while this profile previously stored API keys. Security software may have quarantined or removed keys.db or its sidecars; restore a verified backup or re-save provider keys.",
        );
    }

    Ok(pool)
}

/// Initialize the operational memory database (separate from main DB and keys DB).
/// Creates `operational_memory.db` in the app data directory with all memory tables.
pub async fn init_memory_db(app: &tauri::AppHandle) -> Result<SqlitePool, String> {
    let app_data_dir = resolve_database_app_data_dir(app)?;

    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    let pool = open_recoverable_sqlite_pool(
        &app_data_dir,
        "operational_memory.db",
        "operational_memory.live-recovery.db",
        3,
        false,
        "operational memory",
    )
    .await?;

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
