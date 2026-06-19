// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! score_store.rs — Model Performance Scoring Database (model_scores.db)
//! =======================================================================
//! Maintains a SEPARATE SQLite database (`model_scores.db`) that tracks
//! model run telemetry, audit scores, and aggregated performance summaries.
//!
//! Written exclusively by the audit pipeline and run logger — models
//! themselves never write to this database.
//!
//! PATTERN
//! --------
//! Follows the same OnceLock pool pattern as `key_store.rs`:
//! - One global `SCORE_POOL` stored in a `OnceLock<SqlitePool>`
//! - `init_score_db(app)` called once at startup, creates schema, returns pool
//! - `set_score_pool(pool)` stores the pool into the lock
//! - `get_score_pool()` returns a static reference, panics if uninitialized
//!
//! -- EXPORTS --
//!   init_score_db(app)                     -> Result<SqlitePool, String>
//!   set_score_pool(pool)                   -> ()
//!   get_score_pool()                       -> &'static SqlitePool
//!   log_run(...)                           -> ()   [fire-and-forget]
//!   update_summary(catalog_id)             -> ()
//!   get_summary_for_swarm(catalog_ids)     -> Vec<ScoreSummary>

use sqlx::sqlite::SqlitePool;
use sqlx::Row;
use std::sync::OnceLock;
use uuid::Uuid;

pub const CALIBRATION_PACK_V1: &str = include_str!("../calibration/pack_v1.json");

static SCORE_POOL: OnceLock<SqlitePool> = OnceLock::new();

/// Called exactly once at app startup, after `init_score_db` returns.
pub fn set_score_pool(pool: SqlitePool) {
    let _ = SCORE_POOL.set(pool);
}

/// Returns the global score DB pool. Panics with a clear message if called
/// before `set_score_pool`. This cannot happen in practice because the DB
/// initialises before the WebView2 frontend mounts.
pub fn get_score_pool() -> &'static SqlitePool {
    SCORE_POOL
        .get()
        .expect("[More AI] Score DB pool accessed before initialization completed")
}

pub fn try_get_score_pool() -> Result<&'static SqlitePool, String> {
    SCORE_POOL
        .get()
        .ok_or_else(|| "[More AI] Score database is unavailable; model telemetry and Colosseum scoring are degraded.".to_string())
}

// ---------------------------------------------------------------------------
// Score summary struct returned to swarm builder
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ScoreSummary {
    pub catalog_id: String,
    pub runs_total: i64,
    pub success_rate: f64,
    pub mean_audit_score: Option<f64>,
    pub p50_latency_ms: Option<i64>,
    pub cost_efficiency: Option<f64>,
}

// ---------------------------------------------------------------------------
// Database initialization
// ---------------------------------------------------------------------------

/// Open (or create) `model_scores.db` in the app data directory, create all
/// schema tables and indexes. Safe to call on every startup — all DDL uses
/// `IF NOT EXISTS`.
pub async fn init_score_db(app: &tauri::AppHandle) -> Result<SqlitePool, String> {
    let app_data_dir = crate::db::resolve_database_app_data_dir(app)?;

    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    let pool = crate::db::open_recoverable_sqlite_pool(
        &app_data_dir,
        "model_scores.db",
        "model_scores.live-recovery.db",
        3,
        false,
        "score",
    )
    .await?;

    // --- Schema creation (raw SQL, no migrations system) ---
    // Each statement is executed separately; sqlx does not support multi-statement
    // strings via `query()` with the sqlite driver.

    let ddl_statements: &[&str] = &[
        "CREATE TABLE IF NOT EXISTS model_runs (
            id               TEXT PRIMARY KEY,
            catalog_id       TEXT NOT NULL,
            provider_type    TEXT NOT NULL,
            model_name       TEXT NOT NULL,
            task_type        TEXT NOT NULL DEFAULT 'general',
            started_at       TEXT NOT NULL,
            duration_ms      INTEGER,
            input_tokens     INTEGER,
            output_tokens    INTEGER,
            success          INTEGER NOT NULL DEFAULT 1,
            audit_score      REAL,
            audited_at       TEXT,
            cost_usd         REAL
        )",
        "CREATE TABLE IF NOT EXISTS model_score_summary (
            catalog_id         TEXT PRIMARY KEY,
            provider_type      TEXT NOT NULL,
            model_name         TEXT NOT NULL,
            runs_total         INTEGER NOT NULL DEFAULT 0,
            runs_audited       INTEGER NOT NULL DEFAULT 0,
            success_rate       REAL NOT NULL DEFAULT 1.0,
            mean_audit_score   REAL,
            p50_latency_ms     INTEGER,
            p95_latency_ms     INTEGER,
            tokens_per_sec     REAL,
            cost_efficiency    REAL,
            last_run_at        TEXT,
            updated_at         TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS lane_unreliable_events (
            id                  TEXT PRIMARY KEY,
            model_id            TEXT NOT NULL,
            run_id              TEXT NOT NULL,
            turn_id             TEXT NOT NULL,
            role_category       TEXT NOT NULL,
            failure_category    TEXT NOT NULL,
            contract_name       TEXT,
            correction_attempts INTEGER NOT NULL DEFAULT 0,
            context_mode        TEXT NOT NULL,
            recorded_at         TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS monthly_cost_summary (
            id                  TEXT PRIMARY KEY,
            model_id            TEXT NOT NULL,
            model_name          TEXT NOT NULL,
            provider_type       TEXT NOT NULL,
            runtime_source      TEXT NOT NULL DEFAULT 'unknown',
            month               TEXT NOT NULL,
            tasks_run           INTEGER NOT NULL DEFAULT 0,
            total_cost_usd      REAL    NOT NULL DEFAULT 0.0,
            first_pass_count    INTEGER NOT NULL DEFAULT 0,
            correction_count    INTEGER NOT NULL DEFAULT 0,
            gate_passed_count   INTEGER NOT NULL DEFAULT 0,
            gate_failed_count   INTEGER NOT NULL DEFAULT 0,
            created_at          TEXT NOT NULL,
            updated_at          TEXT NOT NULL,
            UNIQUE(model_id, month)
        )",
        "CREATE TABLE IF NOT EXISTS audit_events (
            id               TEXT PRIMARY KEY,
            run_id           TEXT NOT NULL,
            catalog_id       TEXT NOT NULL,
            original_hash    TEXT NOT NULL,
            revised_hash     TEXT,
            lines_total      INTEGER,
            lines_changed    INTEGER,
            lines_inserted   INTEGER,
            lines_deleted    INTEGER,
            auditor_1_model  TEXT,
            auditor_1_score  REAL,
            auditor_2_model  TEXT,
            auditor_2_score  REAL,
            score_delta      REAL,
            consensus_score  REAL,
            chain_hash       TEXT NOT NULL,
            audited_at       TEXT NOT NULL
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
        "CREATE INDEX IF NOT EXISTS idx_runs_catalog ON model_runs(catalog_id, started_at)",
        "CREATE INDEX IF NOT EXISTS idx_runs_type ON model_runs(task_type, started_at)",
        "CREATE INDEX IF NOT EXISTS idx_audit_run ON audit_events(run_id, catalog_id)",
        "CREATE INDEX IF NOT EXISTS idx_summary_provider ON model_score_summary(provider_type)",
        "CREATE TABLE IF NOT EXISTS calibration_epochs (
            epoch_id           TEXT PRIMARY KEY,
            calibration_version INTEGER NOT NULL,
            started_at         TEXT NOT NULL,
            completed_at       TEXT,
            models_tested      INTEGER DEFAULT 0,
            total_tasks        INTEGER DEFAULT 0,
            total_cost_usd     REAL DEFAULT 0.0,
            triggered_by       TEXT
        )",
        "CREATE TABLE IF NOT EXISTS calibration_results (
            id                  TEXT PRIMARY KEY,
            calibration_epoch   TEXT NOT NULL,
            calibration_version INTEGER NOT NULL,
            model_id            TEXT NOT NULL,
            model_name          TEXT NOT NULL,
            provider_type       TEXT NOT NULL,
            runtime_source      TEXT NOT NULL DEFAULT 'unknown',
            model_snapshot_hash TEXT NOT NULL,
            task_id             TEXT NOT NULL,
            pack_name           TEXT NOT NULL,
            role_category       TEXT NOT NULL,
            scoring_strategy    TEXT NOT NULL,
            scorer_version      INTEGER NOT NULL DEFAULT 1,
            difficulty          TEXT NOT NULL,
            score               INTEGER NOT NULL,
            max_score           INTEGER NOT NULL DEFAULT 100,
            pass_fail           INTEGER NOT NULL,
            failure_reason      TEXT,
            latency_ms          INTEGER,
            input_tokens        INTEGER,
            output_tokens       INTEGER,
            token_cost_usd      REAL,
            temperature         REAL DEFAULT 0.0,
            output_fingerprint  TEXT,
            run_timestamp       TEXT NOT NULL,
            hardware_snapshot   TEXT
        )",
        "CREATE TABLE IF NOT EXISTS calibration_artifacts (
            id                  TEXT PRIMARY KEY,
            result_id           TEXT NOT NULL,
            prompt              TEXT,
            expected_output     TEXT,
            model_output        TEXT,
            normalized_output   TEXT,
            retained_until      TEXT,
            privacy_class       TEXT NOT NULL DEFAULT 'calibration_only'
        )",
        "CREATE TABLE IF NOT EXISTS calibration_failures (
            id                  TEXT PRIMARY KEY,
            result_id           TEXT NOT NULL,
            failure_category    TEXT NOT NULL,
            detail              TEXT,
            recorded_at         TEXT NOT NULL
        )",
        "CREATE TABLE IF NOT EXISTS compression_stats (
            id                  TEXT PRIMARY KEY,
            session_id          TEXT NOT NULL,
            model_id            TEXT NOT NULL,
            original_tokens     INTEGER NOT NULL DEFAULT 0,
            compressed_tokens   INTEGER NOT NULL DEFAULT 0,
            tokens_saved        INTEGER GENERATED ALWAYS AS (original_tokens - compressed_tokens) STORED,
            compression_ratio   REAL    GENERATED ALWAYS AS (CAST(compressed_tokens AS REAL) / NULLIF(original_tokens, 0)) STORED,
            estimated_cost_saved REAL   NOT NULL DEFAULT 0.0,
            created_at          TEXT    NOT NULL DEFAULT (datetime('now'))
        )",
        "CREATE INDEX IF NOT EXISTS idx_compression_session ON compression_stats (session_id)",
        "CREATE INDEX IF NOT EXISTS idx_compression_model   ON compression_stats (model_id)",
        "CREATE VIEW IF NOT EXISTS model_calibration_scores AS
         SELECT
             model_id, model_name, provider_type, runtime_source, pack_name, role_category,
             calibration_version,
             COUNT(*)                        AS run_count,
             ROUND(
                 SUM(score * CASE
                     WHEN julianday('now') - julianday(run_timestamp) < 7   THEN 1.0
                     WHEN julianday('now') - julianday(run_timestamp) < 30  THEN 0.8
                     WHEN julianday('now') - julianday(run_timestamp) < 90  THEN 0.5
                     ELSE 0.2
                 END)
                 /
                 NULLIF(SUM(CASE
                     WHEN julianday('now') - julianday(run_timestamp) < 7   THEN 1.0
                     WHEN julianday('now') - julianday(run_timestamp) < 30  THEN 0.8
                     WHEN julianday('now') - julianday(run_timestamp) < 90  THEN 0.5
                     ELSE 0.2
                 END), 0)
             , 1) AS decay_weighted_score,
             ROUND(AVG(score), 1)            AS raw_avg_score,
             ROUND(AVG(pass_fail) * 100, 1)  AS pass_rate,
             ROUND(AVG(latency_ms))          AS avg_latency_ms,
             SUM(token_cost_usd)             AS total_cost_usd,
             MAX(run_timestamp)              AS last_run,
             CASE
                 WHEN COUNT(*) < 5  THEN 'low'
                 WHEN COUNT(*) < 25 THEN 'medium'
                 ELSE 'high'
             END AS confidence_level
         FROM calibration_results
         GROUP BY model_id, pack_name, role_category",
        // ── Role Badge system ──────────────────────────────────────────────────
        // A model earns a role badge by passing a Colosseum evaluation.
        // score is a 0.0–1.0 composite; the badge is "active" only when
        // score >= the current threshold for that role (see role_thresholds).
        "CREATE TABLE IF NOT EXISTS model_role_badges (
            model_id    TEXT NOT NULL,
            role        TEXT NOT NULL,
            score       REAL NOT NULL,
            earned_at   TEXT NOT NULL,
            match_id    TEXT,
            PRIMARY KEY (model_id, role)
        )",
        // User-controlled per-role pass threshold (default 0.75 = 75 %).
        // Raising the threshold revokes badges that no longer meet the bar
        // without deleting historical data — the raw score is always retained.
        "CREATE TABLE IF NOT EXISTS role_thresholds (
            role        TEXT PRIMARY KEY,
            min_score   REAL NOT NULL DEFAULT 0.75
        )",
        "CREATE INDEX IF NOT EXISTS idx_badges_model ON model_role_badges(model_id)",
        "CREATE INDEX IF NOT EXISTS idx_badges_role  ON model_role_badges(role)",
        // ── Colosseum tables ───────────────────────────────────────────────
        // All Colosseum data lives in model_scores.db alongside calibration scores.
        "CREATE TABLE IF NOT EXISTS colosseum_matches (
            id              TEXT PRIMARY KEY,
            game_type       TEXT NOT NULL,
            variant         TEXT NOT NULL DEFAULT '',
            match_type      TEXT NOT NULL DEFAULT 'agent_agent',
            player_a_type   TEXT NOT NULL DEFAULT 'agent',
            player_a_id     TEXT NOT NULL,
            player_b_type   TEXT NOT NULL DEFAULT 'agent',
            player_b_id     TEXT,
            agent_role      TEXT,
            agent_role_id   TEXT,
            outcome         TEXT NOT NULL DEFAULT 'pending',
            total_turns     INTEGER NOT NULL DEFAULT 0,
            total_tokens_a  INTEGER NOT NULL DEFAULT 0,
            total_tokens_b  INTEGER NOT NULL DEFAULT 0,
            illegal_moves_a INTEGER NOT NULL DEFAULT 0,
            illegal_moves_b INTEGER NOT NULL DEFAULT 0,
            drift_turn_a    INTEGER,
            drift_token_a   INTEGER,
            drift_turn_b    INTEGER,
            drift_token_b   INTEGER,
            p2p_session_id  TEXT,
            duration_ms     INTEGER NOT NULL DEFAULT 0,
            total_cost_usd  REAL NOT NULL DEFAULT 0.0,
            played_at       TEXT NOT NULL DEFAULT (datetime('now')),
            rounds_total    INTEGER NOT NULL DEFAULT 1,
            rounds_played   INTEGER NOT NULL DEFAULT 0,
            rounds_won      INTEGER NOT NULL DEFAULT 0,
            rounds_lost     INTEGER NOT NULL DEFAULT 0,
            rounds_pushed   INTEGER NOT NULL DEFAULT 0
        )",
        "CREATE TABLE IF NOT EXISTS colosseum_turns (
            id                TEXT PRIMARY KEY,
            match_id          TEXT NOT NULL REFERENCES colosseum_matches(id),
            agent_model       TEXT NOT NULL,
            turn_number       INTEGER NOT NULL,
            token_count_cum   INTEGER NOT NULL DEFAULT 0,
            prompt_chars      INTEGER NOT NULL DEFAULT 0,
            response_chars    INTEGER NOT NULL DEFAULT 0,
            action_taken      TEXT NOT NULL DEFAULT '',
            action_legal      INTEGER NOT NULL DEFAULT 1,
            self_corrected    INTEGER NOT NULL DEFAULT 0,
            correction_needed INTEGER NOT NULL DEFAULT 0,
            strategy_score    REAL NOT NULL DEFAULT 0.0,
            latency_ms        INTEGER NOT NULL DEFAULT 0,
            cost_usd          REAL NOT NULL DEFAULT 0.0,
            context_pressure  REAL NOT NULL DEFAULT 0.0,
            played_at         TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        "CREATE TABLE IF NOT EXISTS agent_capability_cards (
            model_id             TEXT PRIMARY KEY,
            planning_score       REAL NOT NULL DEFAULT 0.0,
            rule_retention       REAL NOT NULL DEFAULT 0.0,
            long_context_stable  REAL NOT NULL DEFAULT 0.0,
            hidden_info_score    REAL NOT NULL DEFAULT 0.0,
            arithmetic_score     REAL NOT NULL DEFAULT 0.0,
            correction_recovery  REAL NOT NULL DEFAULT 0.0,
            negotiation_score    REAL NOT NULL DEFAULT 0.0,
            illegal_rate         REAL NOT NULL DEFAULT 0.0,
            drift_turn_avg       REAL,
            drift_token_avg      REAL,
            true_stable_context  REAL,
            matches_played       INTEGER NOT NULL DEFAULT 0,
            last_gauntlet_at     TEXT,
            routing_notes        TEXT NOT NULL DEFAULT '',
            best_lanes_json      TEXT NOT NULL DEFAULT '[]',
            avoid_lanes_json     TEXT NOT NULL DEFAULT '[]',
            updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        "CREATE TABLE IF NOT EXISTS model_profile_brains (
            model_id                  TEXT PRIMARY KEY,
            best_prompt_structure     TEXT NOT NULL DEFAULT '',
            known_weaknesses_json     TEXT NOT NULL DEFAULT '[]',
            failure_modes_json        TEXT NOT NULL DEFAULT '[]',
            correction_patterns_json  TEXT NOT NULL DEFAULT '[]',
            memory_style              TEXT NOT NULL DEFAULT '',
            preferred_context_summary TEXT NOT NULL DEFAULT '',
            context_drift_threshold   INTEGER,
            prompt_injection_template TEXT NOT NULL DEFAULT '',
            psychology_profile        TEXT NOT NULL DEFAULT '',
            version                   INTEGER NOT NULL DEFAULT 1,
            last_gauntlet_basis       TEXT,
            updated_at                TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        "CREATE TABLE IF NOT EXISTS human_play_profiles (
            profile_id          TEXT PRIMARY KEY,
            display_name        TEXT NOT NULL DEFAULT '',
            matches_played      INTEGER NOT NULL DEFAULT 0,
            style_notes_json    TEXT NOT NULL DEFAULT '{}',
            aggression_score    REAL NOT NULL DEFAULT 0.5,
            risk_tolerance      REAL NOT NULL DEFAULT 0.5,
            planning_horizon    INTEGER NOT NULL DEFAULT 3,
            bluff_rate          REAL NOT NULL DEFAULT 0.0,
            favorite_games_json TEXT NOT NULL DEFAULT '[]',
            observed_patterns   TEXT NOT NULL DEFAULT '',
            updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        "CREATE TABLE IF NOT EXISTS adaptive_collaboration_memory (
            id                    TEXT PRIMARY KEY,
            model_id              TEXT NOT NULL,
            human_profile_id      TEXT NOT NULL,
            thinking_style_json   TEXT NOT NULL DEFAULT '[]',
            communication_prefs   TEXT NOT NULL DEFAULT '',
            task_delegation_notes TEXT NOT NULL DEFAULT '',
            correction_style      TEXT NOT NULL DEFAULT '',
            prompt_injection_hint TEXT NOT NULL DEFAULT '',
            observation_count     INTEGER NOT NULL DEFAULT 0,
            confidence_score      REAL NOT NULL DEFAULT 0.0,
            last_session_at       TEXT,
            updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(model_id, human_profile_id)
        )",
        "CREATE TABLE IF NOT EXISTS human_compatibility_scores (
            id                    TEXT PRIMARY KEY,
            human_profile_id      TEXT NOT NULL,
            model_id              TEXT NOT NULL,
            compatibility_score   REAL NOT NULL DEFAULT 0.0,
            task_alignment        REAL NOT NULL DEFAULT 0.0,
            comm_alignment        REAL NOT NULL DEFAULT 0.0,
            sessions_measured     INTEGER NOT NULL DEFAULT 0,
            routing_notes         TEXT NOT NULL DEFAULT '',
            best_task_types_json  TEXT NOT NULL DEFAULT '[]',
            avoid_task_types_json TEXT NOT NULL DEFAULT '[]',
            updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(human_profile_id, model_id)
        )",
        "CREATE TABLE IF NOT EXISTS agent_identity_profiles (
            model_id            TEXT PRIMARY KEY,
            display_name        TEXT NOT NULL DEFAULT '',
            role_label          TEXT NOT NULL DEFAULT '',
            playstyle_summary   TEXT NOT NULL DEFAULT '',
            strengths_json      TEXT NOT NULL DEFAULT '[]',
            weaknesses_json     TEXT NOT NULL DEFAULT '[]',
            pressure_profile    TEXT NOT NULL DEFAULT '',
            favorite_games_json TEXT NOT NULL DEFAULT '[]',
            avoid_games_json    TEXT NOT NULL DEFAULT '[]',
            arena_wins          INTEGER NOT NULL DEFAULT 0,
            arena_losses        INTEGER NOT NULL DEFAULT 0,
            arena_draws         INTEGER NOT NULL DEFAULT 0,
            human_wins          INTEGER NOT NULL DEFAULT 0,
            human_losses        INTEGER NOT NULL DEFAULT 0,
            updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        "CREATE INDEX IF NOT EXISTS idx_col_matches_type  ON colosseum_matches(match_type, played_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_col_matches_model ON colosseum_matches(player_a_id, played_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_col_turns_match   ON colosseum_turns(match_id, turn_number)",
        "CREATE INDEX IF NOT EXISTS idx_col_turns_model   ON colosseum_turns(agent_model, action_legal)",
        // Per-match game state — kept separate so the DDL stays modifiable
        // without touching the colosseum_matches row schema.
        "CREATE TABLE IF NOT EXISTS colosseum_match_states (
            match_id   TEXT PRIMARY KEY,
            state_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        // ── Phase M — Gauntlet Scheduler ──────────────────────────────────────
        // Stores per-model weekly gauntlet schedules. One row per model.
        "CREATE TABLE IF NOT EXISTS gauntlet_schedules (
            model_id      TEXT PRIMARY KEY,
            model_name    TEXT NOT NULL DEFAULT '',
            enabled       INTEGER NOT NULL DEFAULT 1,
            weekday       INTEGER NOT NULL DEFAULT 1,  -- 0=Sun … 6=Sat
            last_run_at   TEXT,
            next_run_date TEXT
        )",
        // ── F3-1: Agent response ratings (👍 / 👎 from IDE user) ──────────────
        "CREATE TABLE IF NOT EXISTS agent_response_ratings (
            id              TEXT PRIMARY KEY,
            session_id      TEXT NOT NULL,
            message_id      TEXT NOT NULL,
            model_name      TEXT NOT NULL DEFAULT '',
            rating          INTEGER NOT NULL,   -- 1 = thumbs up, -1 = thumbs down
            workspace_path  TEXT,
            rated_at        TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(session_id, message_id)
        )",
        "CREATE INDEX IF NOT EXISTS idx_ratings_model ON agent_response_ratings(model_name, rated_at)",
    ];

    for stmt in ddl_statements {
        sqlx::query(stmt)
            .execute(&pool)
            .await
            .map_err(|e| format!("Score DB schema error: {e}\nStatement: {stmt}"))?;
    }

    // Schema upgrades — safe to run on every startup.
    // SQLite returns "duplicate column name" for columns that already exist; we ignore those.
    // New installs already have these columns from CREATE TABLE above, so these are no-ops for them.
    let upgrades = [
        "ALTER TABLE colosseum_matches ADD COLUMN rounds_total  INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE colosseum_matches ADD COLUMN rounds_played INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE colosseum_matches ADD COLUMN rounds_won    INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE colosseum_matches ADD COLUMN rounds_lost   INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE colosseum_matches ADD COLUMN rounds_pushed INTEGER NOT NULL DEFAULT 0",
        // Q1-1 / Sprint 9: Domain tagging + K1-3: uncertainty tracking on model_runs
        "ALTER TABLE model_runs ADD COLUMN domain           TEXT    NOT NULL DEFAULT 'general'",
        "ALTER TABLE model_runs ADD COLUMN uncertainty_count INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE model_runs ADD COLUMN sync_score       INTEGER NOT NULL DEFAULT 0",
    ];
    for stmt in upgrades {
        let _ = sqlx::query(stmt).execute(&pool).await; // ignore "duplicate column" errors
    }

    Ok(pool)
}

// ---------------------------------------------------------------------------
// Write path — log_run
// ---------------------------------------------------------------------------

/// Insert a model_runs row and kick off an async summary recalculation.
/// This is fire-and-forget from the caller's perspective; errors are logged
/// but not propagated so a scoring failure never interrupts the main run.
pub async fn log_run(
    catalog_id: &str,
    provider_type: &str,
    model_name: &str,
    task_type: &str,
    duration_ms: i64,
    input_tokens: i64,
    output_tokens: i64,
    success: bool,
    cost_usd: Option<f64>,
) {
    let Ok(pool) = try_get_score_pool() else {
        eprintln!("[More AI] score_store: log_run skipped because model_scores.db is unavailable");
        return;
    };
    let id = Uuid::new_v4().to_string();
    let started_at = chrono::Utc::now().to_rfc3339();
    let success_int: i64 = if success { 1 } else { 0 };

    let result = sqlx::query(
        "INSERT INTO model_runs
             (id, catalog_id, provider_type, model_name, task_type, started_at,
              duration_ms, input_tokens, output_tokens, success, cost_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(catalog_id)
    .bind(provider_type)
    .bind(model_name)
    .bind(task_type)
    .bind(&started_at)
    .bind(duration_ms)
    .bind(input_tokens)
    .bind(output_tokens)
    .bind(success_int)
    .bind(cost_usd)
    .execute(pool)
    .await;

    if let Err(e) = result {
        eprintln!("[More AI] score_store: failed to log run for {catalog_id}: {e}");
        return;
    }

    // Recalculate summary in a background task — never block the caller.
    let cid = catalog_id.to_string();
    tauri::async_runtime::spawn(async move {
        update_summary(&cid).await;
        // CAT-10-003: Write a hash chain checkpoint every 100 runs
        maybe_write_checkpoint().await;
    });
}

// ---------------------------------------------------------------------------
// Summary recalculation
// ---------------------------------------------------------------------------

/// Recalculate and UPSERT the model_score_summary row for a given catalog_id,
/// using only the rolling 90-day window of model_runs.
pub async fn update_summary(catalog_id: &str) {
    let Ok(pool) = try_get_score_pool() else {
        eprintln!(
            "[More AI] score_store: summary update skipped because model_scores.db is unavailable"
        );
        return;
    };

    // --- Fetch all relevant runs (rolling 90 days) ---
    // Use the non-macro query_as so this compiles without the separate model_scores.db
    // being present in the SQLx compile-time DB (it's managed by its own OnceLock pool).
    #[derive(sqlx::FromRow)]
    struct RunRow {
        provider_type: String,
        model_name: String,
        duration_ms: Option<i64>,
        output_tokens: Option<i64>,
        success: i64,
        audit_score: Option<f64>,
        cost_usd: Option<f64>,
        started_at: String,
    }

    let rows = sqlx::query_as::<_, RunRow>(
        r#"SELECT provider_type, model_name,
                  duration_ms, output_tokens, success,
                  audit_score, cost_usd, started_at
           FROM model_runs
           WHERE catalog_id = ?
             AND started_at >= datetime('now', '-90 days')
           ORDER BY started_at ASC"#,
    )
    .bind(catalog_id)
    .fetch_all(pool)
    .await;

    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            eprintln!(
                "[More AI] score_store: failed to fetch runs for summary ({catalog_id}): {e}"
            );
            return;
        }
    };

    if rows.is_empty() {
        return;
    }

    // --- Derive aggregated fields ---
    let runs_total = rows.len() as i64;
    let provider_type = rows[0].provider_type.clone();
    let model_name = rows[0].model_name.clone();

    let success_count = rows.iter().filter(|r| r.success != 0).count() as f64;
    let success_rate = success_count / runs_total as f64;

    let runs_audited = rows.iter().filter(|r| r.audit_score.is_some()).count() as i64;

    let mean_audit_score: Option<f64> = {
        let scores: Vec<f64> = rows.iter().filter_map(|r| r.audit_score).collect();
        if scores.is_empty() {
            None
        } else {
            Some(scores.iter().sum::<f64>() / scores.len() as f64)
        }
    };

    // Percentile latency — collect valid durations, sort, pick indices
    let (p50_latency_ms, p95_latency_ms): (Option<i64>, Option<i64>) = {
        let mut durations: Vec<i64> = rows.iter().filter_map(|r| r.duration_ms).collect();
        if durations.is_empty() {
            (None, None)
        } else {
            durations.sort_unstable();
            let n = durations.len();
            let p50_idx = (n as f64 * 0.50).ceil() as usize;
            let p95_idx = (n as f64 * 0.95).ceil() as usize;
            let p50 = durations[p50_idx.saturating_sub(1).min(n - 1)];
            let p95 = durations[p95_idx.saturating_sub(1).min(n - 1)];
            (Some(p50), Some(p95))
        }
    };

    // tokens_per_sec: mean of (output_tokens / duration_ms * 1000) per run
    let tokens_per_sec: Option<f64> = {
        let rates: Vec<f64> = rows
            .iter()
            .filter_map(|r| {
                let toks = r.output_tokens? as f64;
                let dur = r.duration_ms.filter(|&d| d > 0)? as f64;
                Some(toks / dur * 1000.0)
            })
            .collect();
        if rates.is_empty() {
            None
        } else {
            Some(rates.iter().sum::<f64>() / rates.len() as f64)
        }
    };

    // cost_efficiency: mean_audit_score / avg cost_usd, only when both present
    let cost_efficiency: Option<f64> = {
        let costs: Vec<f64> = rows.iter().filter_map(|r| r.cost_usd).collect();
        if costs.is_empty() || mean_audit_score.is_none() {
            None
        } else {
            let avg_cost = costs.iter().sum::<f64>() / costs.len() as f64;
            if avg_cost == 0.0 {
                None
            } else {
                mean_audit_score.map(|s| s / avg_cost)
            }
        }
    };

    let last_run_at = rows.last().map(|r| r.started_at.clone());
    let updated_at = chrono::Utc::now().to_rfc3339();

    let result = sqlx::query(
        "INSERT INTO model_score_summary
             (catalog_id, provider_type, model_name, runs_total, runs_audited,
              success_rate, mean_audit_score, p50_latency_ms, p95_latency_ms,
              tokens_per_sec, cost_efficiency, last_run_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(catalog_id) DO UPDATE SET
             provider_type    = excluded.provider_type,
             model_name       = excluded.model_name,
             runs_total       = excluded.runs_total,
             runs_audited     = excluded.runs_audited,
             success_rate     = excluded.success_rate,
             mean_audit_score = excluded.mean_audit_score,
             p50_latency_ms   = excluded.p50_latency_ms,
             p95_latency_ms   = excluded.p95_latency_ms,
             tokens_per_sec   = excluded.tokens_per_sec,
             cost_efficiency  = excluded.cost_efficiency,
             last_run_at      = excluded.last_run_at,
             updated_at       = excluded.updated_at",
    )
    .bind(catalog_id)
    .bind(&provider_type)
    .bind(&model_name)
    .bind(runs_total)
    .bind(runs_audited)
    .bind(success_rate)
    .bind(mean_audit_score)
    .bind(p50_latency_ms)
    .bind(p95_latency_ms)
    .bind(tokens_per_sec)
    .bind(cost_efficiency)
    .bind(last_run_at)
    .bind(&updated_at)
    .execute(pool)
    .await;

    if let Err(e) = result {
        eprintln!("[More AI] score_store: failed to upsert summary for {catalog_id}: {e}");
    }
}

// ---------------------------------------------------------------------------
// F3-1: Agent response rating (👍 / 👎 from IDE user)
// ---------------------------------------------------------------------------

/// Record a thumbs-up (+1) or thumbs-down (-1) rating for a completed agent
/// response. UNIQUE(session_id, message_id) means re-rating replaces the old vote.
#[tauri::command]
pub async fn rate_agent_response(
    session_id: String,
    message_id: String,
    model_name: String,
    rating: i64, // 1 = thumbs up, -1 = thumbs down
    workspace_path: Option<String>,
) -> Result<(), String> {
    let pool = try_get_score_pool().map_err(|e| {
        format!("rate_agent_response unavailable because model_scores.db is degraded: {e}")
    })?;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT OR REPLACE INTO agent_response_ratings
           (id, session_id, message_id, model_name, rating, workspace_path, rated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&session_id)
    .bind(&message_id)
    .bind(&model_name)
    .bind(rating)
    .bind(workspace_path.as_deref())
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("rate_agent_response: {e}"))?;

    Ok(())
}

// ---------------------------------------------------------------------------
// Read path — swarm builder query
// ---------------------------------------------------------------------------

/// Fetch `ScoreSummary` records for a set of catalog IDs. Catalog IDs that
/// have no summary row yet are silently omitted — the swarm builder falls back
/// to `catalog_rank` ordering for those models.
pub async fn get_summary_for_swarm(catalog_ids: &[String]) -> Vec<ScoreSummary> {
    if catalog_ids.is_empty() {
        return vec![];
    }

    let pool = match try_get_score_pool() {
        Ok(pool) => pool,
        Err(e) => {
            eprintln!("[More AI] score_store: swarm summaries unavailable: {e}");
            return Vec::new();
        }
    };
    let mut results = Vec::with_capacity(catalog_ids.len());

    // Non-macro query_as — model_score_summary lives in model_scores.db, not the
    // compile-time migrations DB.
    #[derive(sqlx::FromRow)]
    struct SummaryRow {
        runs_total: i64,
        success_rate: f64,
        mean_audit_score: Option<f64>,
        p50_latency_ms: Option<i64>,
        cost_efficiency: Option<f64>,
    }

    // SQLite doesn't accept variable-length IN lists via bind — query one at a time.
    // For swarm sizes (typically 3–10 models) this is fine.
    for cid in catalog_ids {
        let row = sqlx::query_as::<_, SummaryRow>(
            r#"SELECT runs_total, success_rate, mean_audit_score,
                      p50_latency_ms, cost_efficiency
               FROM model_score_summary
               WHERE catalog_id = ?"#,
        )
        .bind(cid)
        .fetch_optional(pool)
        .await;

        match row {
            Ok(Some(r)) => {
                results.push(ScoreSummary {
                    catalog_id: cid.clone(),
                    runs_total: r.runs_total,
                    success_rate: r.success_rate,
                    mean_audit_score: r.mean_audit_score,
                    p50_latency_ms: r.p50_latency_ms,
                    cost_efficiency: r.cost_efficiency,
                });
            }
            Ok(None) => {
                // No history yet for this model — swarm builder uses catalog_rank as fallback.
            }
            Err(e) => {
                eprintln!("[More AI] score_store: summary query error for {cid}: {e}");
            }
        }
    }

    results
}

/// Return all catalog_id → ScoreSummary mappings from model_score_summary.
/// Used by get_conductor_team_recommendation to overlay quality history.
pub async fn get_all_active_summaries() -> Vec<(String, ScoreSummary)> {
    let pool = match try_get_score_pool() {
        Ok(pool) => pool,
        Err(e) => {
            eprintln!("[More AI] score_store: active summaries unavailable: {e}");
            return Vec::new();
        }
    };
    let rows = sqlx::query(
        "SELECT catalog_id, runs_total, success_rate, mean_audit_score,
                p50_latency_ms, cost_efficiency
         FROM model_score_summary WHERE runs_total > 0",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    rows.into_iter()
        .filter_map(|r| {
            let cid: String = r.try_get("catalog_id").ok()?;
            Some((
                cid.clone(),
                ScoreSummary {
                    catalog_id: cid,
                    runs_total: r.try_get("runs_total").unwrap_or(0),
                    success_rate: r.try_get("success_rate").unwrap_or(0.8),
                    mean_audit_score: r.try_get("mean_audit_score").ok().flatten(),
                    p50_latency_ms: r.try_get("p50_latency_ms").ok().flatten(),
                    cost_efficiency: r.try_get("cost_efficiency").ok().flatten(),
                },
            ))
        })
        .collect()
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CalibrationRecommendation {
    pub model_id: String,
    pub failure_category: String,
    pub event_count: i64,
}

#[tauri::command]
pub async fn get_calibration_recommendations() -> Result<Vec<CalibrationRecommendation>, String> {
    let pool = try_get_score_pool().map_err(|e| {
        format!(
            "Calibration recommendations are unavailable because model_scores.db is degraded: {e}"
        )
    })?;

    #[derive(sqlx::FromRow)]
    struct RecRow {
        model_id: String,
        failure_category: String,
        event_count: i64,
    }

    let rows = sqlx::query_as::<_, RecRow>(
        r#"
        SELECT model_id, failure_category, COUNT(*) AS event_count
        FROM lane_unreliable_events
        WHERE failure_category IN ('json', 'format', 'reasoning', 'safety')
          AND recorded_at >= datetime('now', '-7 days')
        GROUP BY model_id, failure_category
        HAVING event_count >= 5
        "#,
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| CalibrationRecommendation {
            model_id: r.model_id,
            failure_category: r.failure_category,
            event_count: r.event_count,
        })
        .collect())
}

pub async fn log_lane_unreliable_event(
    model_id: &str,
    run_id: &str,
    turn_id: &str,
    role_category: &str,
    failure_category: &str,
    contract_name: Option<&str>,
    correction_attempts: i32,
    context_mode: &str,
) -> Result<(), String> {
    let pool = try_get_score_pool().map_err(|e| {
        format!("lane reliability event unavailable because model_scores.db is degraded: {e}")
    })?;
    let id = Uuid::new_v4().to_string();
    let recorded_at = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO lane_unreliable_events (
            id, model_id, run_id, turn_id, role_category, failure_category,
            contract_name, correction_attempts, context_mode, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(id)
    .bind(model_id)
    .bind(run_id)
    .bind(turn_id)
    .bind(role_category)
    .bind(failure_category)
    .bind(contract_name)
    .bind(correction_attempts)
    .bind(context_mode)
    .bind(recorded_at)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

pub async fn rollup_month_for_model(
    model_id: &str,
    month: &str,
    main_pool: &SqlitePool,
    score_pool: &SqlitePool,
) -> Result<(), String> {
    let row: (i64, f64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT
            COUNT(DISTINCT s.id)                                        AS tasks_run,
            COALESCE(SUM(sr.actual_cost_usd), 0.0)                     AS total_cost_usd,
            SUM(CASE WHEN s.first_pass = 1 THEN 1 ELSE 0 END)          AS first_pass_count,
            COALESCE(SUM(s.correction_count), 0)                        AS correction_count,
            SUM(CASE WHEN s.gate_passed = 1 THEN 1 ELSE 0 END)         AS gate_passed_count,
            SUM(CASE WHEN s.gate_passed = 0 THEN 1 ELSE 0 END)         AS gate_failed_count
         FROM session_responses sr
         JOIN sessions s ON sr.session_id = s.id
         WHERE sr.model_id = ?
           AND strftime('%Y-%m', s.created_at) = ?",
    )
    .bind(model_id)
    .bind(month)
    .fetch_one(main_pool)
    .await
    .map_err(|e| format!("Failed to aggregate month for {}: {}", model_id, e))?;

    let tasks_run = row.0;
    let total_cost_usd = row.1;
    let first_pass_count = row.2;
    let correction_count = row.3;
    let gate_passed_count = row.4;
    let gate_failed_count = row.5;

    let model_row = sqlx::query!(
        "SELECT model_name, provider_type, source_class FROM models WHERE id = ?",
        model_id
    )
    .fetch_optional(main_pool)
    .await
    .unwrap_or(None);

    let model_name = model_row
        .as_ref()
        .map(|r| r.model_name.clone())
        .unwrap_or_else(|| "unknown".into());
    let provider_type = model_row
        .as_ref()
        .map(|r| r.provider_type.clone())
        .unwrap_or_else(|| "unknown".into());
    let runtime_source = model_row
        .as_ref()
        .map(|r| r.source_class.clone())
        .unwrap_or_else(|| "unknown".into());

    let now = chrono::Utc::now().to_rfc3339();
    let id = uuid::Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO monthly_cost_summary (
            id, model_id, model_name, provider_type, runtime_source, month,
            tasks_run, total_cost_usd, first_pass_count, correction_count,
            gate_passed_count, gate_failed_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(model_id, month) DO UPDATE SET
            tasks_run = excluded.tasks_run,
            total_cost_usd = excluded.total_cost_usd,
            first_pass_count = excluded.first_pass_count,
            correction_count = excluded.correction_count,
            gate_passed_count = excluded.gate_passed_count,
            gate_failed_count = excluded.gate_failed_count,
            updated_at = excluded.updated_at",
    )
    .bind(id)
    .bind(model_id)
    .bind(model_name)
    .bind(provider_type)
    .bind(runtime_source)
    .bind(month)
    .bind(tasks_run)
    .bind(total_cost_usd)
    .bind(first_pass_count)
    .bind(correction_count)
    .bind(gate_passed_count)
    .bind(gate_failed_count)
    .bind(&now)
    .bind(&now)
    .execute(score_pool)
    .await
    .map_err(|e| format!("Failed to upsert rollup for {}: {}", model_id, e))?;

    Ok(())
}

// ── Value Ledger API ─────────────────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct LedgerSummary {
    pub total_spend_usd: f64,
    pub tasks_completed: i64,
    pub tasks_abandoned: i64,
    pub first_pass_rate: f64,
    pub corrections: i64,
    pub gate_passes: i64,
    pub gate_failures: i64,
    pub models: Vec<LedgerModelRecord>,
}

#[derive(serde::Serialize)]
pub struct LedgerModelRecord {
    pub model_id: String,
    pub tasks: i64,
    pub tasks_abandoned: i64,
    pub cost_usd: f64,
    pub first_pass_rate: f64,
    pub corrections: i64,
}

#[tauri::command]
pub async fn get_value_ledger_summary(
    days: Option<i64>,
    state: tauri::State<'_, crate::AppState>,
) -> Result<LedgerSummary, String> {
    let mut rows = Vec::new();

    if let Some(d) = days {
        // Query live data from more_ai.db for specific time windows (<= 90 days)
        let main_pool = &*state.pool;
        let time_modifier = format!("-{} days", d);
        let live_rows = sqlx::query(
            "SELECT 
                sr.model_id,
                SUM(CASE WHEN s.session_state = 'closed_complete' THEN 1 ELSE 0 END) as tasks,
                SUM(CASE WHEN s.session_state = 'abandoned' THEN 1 ELSE 0 END) as tasks_abandoned,
                SUM(COALESCE(sr.actual_cost_usd, 0.0)) as cost,
                SUM(COALESCE(s.correction_count, 0)) as corrections,
                SUM(CASE WHEN s.first_pass = 1 AND s.session_state = 'closed_complete' THEN 1 ELSE 0 END) as first_passes,
                0 as gates_passed,
                0 as gates_failed
             FROM session_responses sr
             JOIN sessions s ON sr.session_id = s.id
             WHERE s.created_at >= datetime('now', ?)
             GROUP BY sr.model_id"
        )
        .bind(&time_modifier)
        .fetch_all(main_pool)
        .await
        .map_err(|e| format!("Failed to read live ledger: {}", e))?;

        // Map to standard row format
        for r in live_rows {
            rows.push(r);
        }
    } else {
        // Query aggregated historical data for "all time"
        let pool = try_get_score_pool().map_err(|e| {
            format!(
                "Historical value ledger is unavailable because model_scores.db is degraded: {e}"
            )
        })?;
        let hist_rows = sqlx::query(
            "SELECT 
                model_id,
                SUM(tasks_run) as tasks,
                0 as tasks_abandoned,
                SUM(total_cost_usd) as cost,
                SUM(correction_count) as corrections,
                SUM(first_pass_count) as first_passes,
                SUM(gate_passed_count) as gates_passed,
                SUM(gate_failed_count) as gates_failed
             FROM monthly_cost_summary
             GROUP BY model_id",
        )
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Failed to read ledger: {}", e))?;

        for r in hist_rows {
            rows.push(r);
        }
    }

    let mut total_spend = 0.0;
    let mut total_tasks = 0;
    let mut total_corrections = 0;
    let mut total_first_passes = 0;
    let mut total_gate_passes = 0;
    let mut total_gate_failures = 0;
    let mut models = Vec::new();

    let mut total_tasks_abandoned = 0;

    for row in rows {
        let model_id: String = row.get("model_id");
        let tasks: i64 = row.get("tasks");
        let tasks_abandoned: i64 = row.get("tasks_abandoned");
        let cost: f64 = row.get("cost");
        let corrections: i64 = row.get("corrections");
        let first_passes: i64 = row.get("first_passes");
        let gates_passed: i64 = row.get("gates_passed");
        let gates_failed: i64 = row.get("gates_failed");

        total_spend += cost;
        total_tasks += tasks;
        total_tasks_abandoned += tasks_abandoned;
        total_corrections += corrections;
        total_first_passes += first_passes;
        total_gate_passes += gates_passed;
        total_gate_failures += gates_failed;

        let first_pass_rate = if tasks > 0 {
            (first_passes as f64 / tasks as f64) * 100.0
        } else {
            0.0
        };

        models.push(LedgerModelRecord {
            model_id,
            tasks,
            tasks_abandoned,
            cost_usd: cost,
            first_pass_rate,
            corrections,
        });
    }

    let overall_first_pass_rate = if total_tasks > 0 {
        (total_first_passes as f64 / total_tasks as f64) * 100.0
    } else {
        0.0
    };

    Ok(LedgerSummary {
        total_spend_usd: total_spend,
        tasks_completed: total_tasks,
        tasks_abandoned: total_tasks_abandoned,
        first_pass_rate: overall_first_pass_rate,
        corrections: total_corrections,
        gate_passes: total_gate_passes,
        gate_failures: total_gate_failures,
        models,
    })
}

// ---------------------------------------------------------------------------
// Role Badge system
// ---------------------------------------------------------------------------

/// An earned role badge returned to callers.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct EarnedBadge {
    pub model_id: String,
    pub role: String,
    pub score: f64,
    pub earned_at: String,
    pub match_id: Option<String>,
    /// True when score meets the current threshold for this role.
    pub active: bool,
}

/// Upsert a role badge. If a row for (model_id, role) already exists,
/// the score and earned_at are updated only if the new score is higher.
pub async fn award_role_badge(
    model_id: &str,
    role: &str,
    score: f64,
    match_id: Option<&str>,
) -> Result<(), String> {
    let pool = try_get_score_pool().map_err(|e| {
        format!("award_role_badge unavailable because model_scores.db is degraded: {e}")
    })?;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO model_role_badges (model_id, role, score, earned_at, match_id)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(model_id, role) DO UPDATE SET
             score     = CASE WHEN excluded.score > model_role_badges.score THEN excluded.score ELSE model_role_badges.score END,
             earned_at = CASE WHEN excluded.score > model_role_badges.score THEN excluded.earned_at ELSE model_role_badges.earned_at END,
             match_id  = CASE WHEN excluded.score > model_role_badges.score THEN excluded.match_id  ELSE model_role_badges.match_id  END",
    )
    .bind(model_id)
    .bind(role)
    .bind(score)
    .bind(&now)
    .bind(match_id)
    .execute(pool)
    .await
    .map_err(|e| format!("award_role_badge failed: {e}"))?;
    Ok(())
}

/// Permanently delete a badge row (hard revoke — use when model is known bad).
pub async fn revoke_role_badge(model_id: &str, role: &str) -> Result<(), String> {
    let pool = try_get_score_pool().map_err(|e| {
        format!("revoke_role_badge unavailable because model_scores.db is degraded: {e}")
    })?;
    sqlx::query("DELETE FROM model_role_badges WHERE model_id = ? AND role = ?")
        .bind(model_id)
        .bind(role)
        .execute(pool)
        .await
        .map_err(|e| format!("revoke_role_badge failed: {e}"))?;
    Ok(())
}

/// Return all badges for one model, with `active` flag based on current threshold.
pub async fn get_badges_for_model(model_id: &str) -> Vec<EarnedBadge> {
    let pool = match try_get_score_pool() {
        Ok(pool) => pool,
        Err(e) => {
            eprintln!("[More AI] score_store: badges unavailable for {model_id}: {e}");
            return Vec::new();
        }
    };
    let rows = sqlx::query(
        "SELECT b.model_id, b.role, b.score, b.earned_at, b.match_id,
                COALESCE(t.min_score, 0.75) AS threshold
         FROM model_role_badges b
         LEFT JOIN role_thresholds t ON t.role = b.role
         WHERE b.model_id = ?
         ORDER BY b.role",
    )
    .bind(model_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    rows.iter()
        .map(|r| {
            let score: f64 = r.get("score");
            let threshold: f64 = r.get("threshold");
            EarnedBadge {
                model_id: r.get("model_id"),
                role: r.get("role"),
                score,
                earned_at: r.get("earned_at"),
                match_id: r.get("match_id"),
                active: score >= threshold,
            }
        })
        .collect()
}

/// Return a map of model_id → vec of active role names (score ≥ threshold).
/// Used by list_models to attach badge info to every ModelRecord in one call.
pub async fn get_all_active_badges() -> std::collections::HashMap<String, Vec<String>> {
    let pool = match try_get_score_pool() {
        Ok(pool) => pool,
        Err(e) => {
            eprintln!("[More AI] score_store: active badges unavailable: {e}");
            return std::collections::HashMap::new();
        }
    };
    let rows = sqlx::query(
        "SELECT b.model_id, b.role
         FROM model_role_badges b
         LEFT JOIN role_thresholds t ON t.role = b.role
         WHERE b.score >= COALESCE(t.min_score, 0.75)
         ORDER BY b.model_id, b.role",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let mut map: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
    for r in &rows {
        let mid: String = r.get("model_id");
        let role: String = r.get("role");
        map.entry(mid).or_default().push(role);
    }
    map
}

/// Return all current thresholds. Missing roles default to 0.75.
pub async fn get_role_thresholds() -> std::collections::HashMap<String, f64> {
    let pool = match try_get_score_pool() {
        Ok(pool) => pool,
        Err(e) => {
            eprintln!("[More AI] score_store: role thresholds unavailable: {e}");
            return std::collections::HashMap::new();
        }
    };
    let rows = sqlx::query("SELECT role, min_score FROM role_thresholds")
        .fetch_all(pool)
        .await
        .unwrap_or_default();
    rows.iter()
        .map(|r| (r.get::<String, _>("role"), r.get::<f64, _>("min_score")))
        .collect()
}

/// Upsert the pass threshold for a role. Clamped to [0.50, 1.00].
pub async fn set_role_threshold(role: &str, min_score: f64) -> Result<(), String> {
    let pool = try_get_score_pool().map_err(|e| {
        format!("set_role_threshold unavailable because model_scores.db is degraded: {e}")
    })?;
    let clamped = min_score.clamp(0.50, 1.00);
    sqlx::query(
        "INSERT INTO role_thresholds (role, min_score) VALUES (?, ?)
         ON CONFLICT(role) DO UPDATE SET min_score = excluded.min_score",
    )
    .bind(role)
    .bind(clamped)
    .execute(pool)
    .await
    .map_err(|e| format!("set_role_threshold failed: {e}"))?;
    Ok(())
}

// ── Q1-1 / K1-3 / Sprint 9: IDE Agent Session logging ─────────────────────────

/// Log a completed IDE agent session run into model_runs.
/// Called at agent:done and agent:cancel.  Fire-and-forget via tokio::spawn.
pub async fn log_agent_session(
    model_name: &str,
    provider_type: &str,
    catalog_id: &str, // model UUID from the models table
    domain: &str,
    duration_ms: i64,
    input_tokens: i64,
    output_tokens: i64,
    success: bool,
    cost_usd: Option<f64>,
    uncertainty_count: u32,
    sync_score: u32,
) {
    let Ok(pool) = try_get_score_pool() else {
        eprintln!(
            "[More AI] score_store: log_agent_session skipped because model_scores.db is unavailable"
        );
        return;
    };
    let id = Uuid::new_v4().to_string();
    let started_at = chrono::Utc::now().to_rfc3339();
    let success_int: i64 = if success { 1 } else { 0 };

    let result = sqlx::query(
        "INSERT INTO model_runs
             (id, catalog_id, provider_type, model_name, task_type, started_at,
              duration_ms, input_tokens, output_tokens, success, cost_usd,
              domain, uncertainty_count, sync_score)
         VALUES (?, ?, ?, ?, 'ide_agent', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(catalog_id)
    .bind(provider_type)
    .bind(model_name)
    .bind(&started_at)
    .bind(duration_ms)
    .bind(input_tokens)
    .bind(output_tokens)
    .bind(success_int)
    .bind(cost_usd)
    .bind(domain)
    .bind(uncertainty_count as i64)
    .bind(sync_score as i64)
    .execute(pool)
    .await;

    if let Err(e) = result {
        eprintln!("[More AI] score_store: log_agent_session failed for {model_name}: {e}");
    }
}

// ── Q1-2 / Sprint 9: Per-model domain reliability profile ─────────────────────

/// Return domain reliability stats for a specific model_name + domain.
/// Only meaningful when run_count >= 3.  Returns JSON with keys:
///   model_name, domain, run_count, success_rate, thumbs_up, thumbs_down
#[tauri::command]
pub async fn get_model_domain_profile(
    model_name: String,
    domain: String,
) -> Result<serde_json::Value, String> {
    let pool = try_get_score_pool().map_err(|e| {
        format!("Model domain profile is unavailable because model_scores.db is degraded: {e}")
    })?;

    // Aggregate from model_runs (ide_agent task_type only)
    let row = sqlx::query(
        "SELECT
             model_name,
             domain,
             COUNT(*)                           AS run_count,
             ROUND(AVG(CAST(success AS REAL)) * 100, 1) AS success_rate,
             ROUND(AVG(CAST(uncertainty_count AS REAL)), 1) AS avg_uncertainty,
             ROUND(AVG(CAST(sync_score AS REAL)), 1) AS avg_sync_score
         FROM model_runs
         WHERE model_name = ? AND domain = ? AND task_type = 'ide_agent'
         GROUP BY model_name, domain",
    )
    .bind(&model_name)
    .bind(&domain)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Thumbs from agent_response_ratings
    let thumbs = sqlx::query(
        "SELECT
             SUM(CASE WHEN rating =  1 THEN 1 ELSE 0 END) AS thumbs_up,
             SUM(CASE WHEN rating = -1 THEN 1 ELSE 0 END) AS thumbs_down
         FROM agent_response_ratings
         WHERE model_name = ?",
    )
    .bind(&model_name)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    let thumbs_up: i64 = thumbs
        .as_ref()
        .and_then(|r| r.try_get("thumbs_up").ok())
        .unwrap_or(0);
    let thumbs_down: i64 = thumbs
        .as_ref()
        .and_then(|r| r.try_get("thumbs_down").ok())
        .unwrap_or(0);

    match row {
        None => Ok(serde_json::json!({
            "model_name": model_name,
            "domain": domain,
            "run_count": 0,
            "success_rate": null,
            "avg_uncertainty": null,
            "avg_sync_score": null,
            "thumbs_up": thumbs_up,
            "thumbs_down": thumbs_down,
        })),
        Some(r) => Ok(serde_json::json!({
            "model_name":      r.try_get::<String, _>("model_name").unwrap_or_default(),
            "domain":          r.try_get::<String, _>("domain").unwrap_or_default(),
            "run_count":       r.try_get::<i64, _>("run_count").unwrap_or(0),
            "success_rate":    r.try_get::<f64, _>("success_rate").ok(),
            "avg_uncertainty": r.try_get::<f64, _>("avg_uncertainty").ok(),
            "avg_sync_score":  r.try_get::<f64, _>("avg_sync_score").ok(),
            "thumbs_up":       thumbs_up,
            "thumbs_down":     thumbs_down,
        })),
    }
}

// CAT-10-003: Hash chain checkpoint — write every 100 model_runs
async fn maybe_write_checkpoint() {
    let Ok(pool) = try_get_score_pool() else {
        return;
    };
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM model_runs")
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    if count % 100 != 0 || count == 0 {
        return;
    }
    // Compute checkpoint hash over the last 100 run IDs (deterministic ordering)
    let rows: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM model_runs ORDER BY started_at DESC LIMIT 100")
            .fetch_all(pool)
            .await
            .unwrap_or_default();
    if rows.is_empty() {
        return;
    }
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    for (id,) in &rows {
        hasher.update(id.as_bytes());
    }
    let checkpoint_hash = hex::encode(hasher.finalize());
    let last_hash = rows.first().map(|(id,)| id.as_str()).unwrap_or("");
    let now = chrono::Utc::now().to_rfc3339();
    let cp_id = uuid::Uuid::new_v4().to_string();
    let _ = sqlx::query(
        "INSERT INTO chain_checkpoints
             (id, table_name, pruned_from, pruned_to, records_deleted,
              last_hash, checkpoint_hash, created_at)
         VALUES (?, 'model_runs', '', '', 0, ?, ?, ?)",
    )
    .bind(&cp_id)
    .bind(last_hash)
    .bind(&checkpoint_hash)
    .bind(&now)
    .execute(pool)
    .await;
    eprintln!(
        "[More AI] score_store: checkpoint written at run_count={count} hash={}",
        &checkpoint_hash[..12]
    );
}
