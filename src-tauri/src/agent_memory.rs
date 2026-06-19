// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! agent_memory.rs — IDE Agent Memory System (agent_memory.db)
//! =============================================================
//! Three-tier local memory database for IDE agent sessions.
//! Gives agents continuity of consequence — they arrive knowing the project,
//! not rediscovering it. Stored locally, privately owned, never cloud-dependent.
//!
//! ARCHITECTURE
//! ─────────────
//! Mirrors how human operational memory actually functions:
//!
//!   Tier 1 — Working Memory (volatile, current session)
//!     → Maps to `agent_note` tool calls during a run
//!     → Flushed to Tier 2 summary at session end
//!
//!   Tier 2 — Session Summaries (episodic, 90-day retention)
//!     → One row per completed session
//!     → Human-readable, retained long enough for lessons to be extracted
//!     → Auto-pruned after 90 days (AFTER lesson extraction)
//!
//!   Tier 3 — Long-Term Lessons (permanent, decay-weighted)
//!     → Compressed project-specific insights
//!     → confidence_score rises when confirmed, drops when contradicted
//!     → Expired when confidence_score < 0.25 (active = 0)
//!     → Auto-promoted when the same finding appears in 3+ summaries
//!
//!   UUID Event Ledger (G3-0)
//!     → Every significant event gets a UUID anchor
//!     → Enables precise consequence tracking: "what happened AFTER session X?"
//!     → Powers the "what changed while you were gone" briefing
//!
//! PATTERN
//! ────────
//! Follows the same OnceLock pool pattern as `score_store.rs` and `key_store.rs`.
//! One global MEMORY_POOL, initialized once at startup, static reference returned
//! by get_memory_pool(). Never shares a pool with more_ai.db.
//!
//! -- EXPORTS --
//!   init_agent_memory_db(app)               -> Result<SqlitePool, String>
//!   set_memory_pool(pool)                   -> ()
//!   get_memory_pool()                       -> &'static SqlitePool
//!   store_working_memory(session_id, note)  -> ()  [fire-and-forget]
//!   write_session_summary(input)            -> ()  [fire-and-forget]
//!   inject_memory_context(workspace_path)   -> String  [sys prompt block]
//!   append_ledger_event(event)              -> String  [returns UUID]
//!   query_ledger(...)                       -> Vec<LedgerEvent>
//!   what_changed_briefing(workspace_path)   -> String

use sqlx::sqlite::SqlitePool;
use sqlx::Row;
use std::sync::OnceLock;
use uuid::Uuid;

// ── Global pool ───────────────────────────────────────────────────────────────

static MEMORY_POOL: OnceLock<SqlitePool> = OnceLock::new();

pub fn set_memory_pool(pool: SqlitePool) {
    let _ = MEMORY_POOL.set(pool);
}

pub fn get_memory_pool() -> &'static SqlitePool {
    MEMORY_POOL
        .get()
        .expect("[More AI] Agent memory DB pool accessed before initialization")
}

pub fn try_get_memory_pool() -> Result<&'static SqlitePool, String> {
    MEMORY_POOL.get().ok_or_else(|| {
        "[More AI] Agent memory database is unavailable; IDE memory features are degraded."
            .to_string()
    })
}

// ── Ledger event types ────────────────────────────────────────────────────────

pub const EV_SESSION_START: &str = "SESSION_START";
pub const EV_SESSION_END: &str = "SESSION_END";
pub const EV_FILE_MODIFIED: &str = "FILE_MODIFIED";
pub const EV_CARGO_CHECK: &str = "CARGO_CHECK";
pub const EV_AGENT_NOTE_POSTED: &str = "AGENT_NOTE_POSTED";
pub const EV_OUTCOME_CONFIRMED: &str = "OUTCOME_CONFIRMED";
pub const EV_OUTCOME_REGRESSION: &str = "OUTCOME_REGRESSION";
pub const EV_USER_CORRECTION: &str = "USER_CORRECTION";
pub const EV_GIT_COMMIT: &str = "GIT_COMMIT";
pub const EV_PEER_MESSAGE: &str = "PEER_MESSAGE";

// ── Public types ──────────────────────────────────────────────────────────────

#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct LedgerEvent {
    pub id: String,
    pub session_id: Option<String>,
    pub event_type: String,
    pub payload: Option<String>,
    pub created_at: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct SessionSummary {
    pub session_id: String,
    pub date: String,
    pub task: String,
    pub model: String,
    pub files_modified: Option<String>, // JSON array
    pub key_findings: Option<String>,   // JSON array
    pub outcome: String,
    pub summary: String,
    pub turn_count: i64,
    pub tool_call_count: i64,
    pub created_at: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct LongTermLesson {
    pub id: String,
    pub lesson: String,
    pub source_session: Option<String>,
    pub times_confirmed: i64,
    pub times_contradicted: i64,
    pub confidence_score: f64,
    pub files_relevant: Option<String>, // JSON array
    pub last_validated: Option<String>,
    pub created_at: String,
    pub active: bool,
    /// Operational scars — non-decaying catastrophic event memory.
    /// is_scar = true → confidence never decays, surfaces with ⚠️ SCAR prefix.
    pub is_scar: bool,
    pub scar_date: Option<String>,
}

/// A Tier-1 working memory note with structured type tag.
#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct WorkingNote {
    pub id: String,
    pub session_id: String,
    pub note: String,
    /// One of: "note" | "warning" | "lesson" | "discovery" | "reminder" | "confirmed"
    pub note_type: String,
    pub created_at: String,
}

/// A peer message left by a previous agent session for the next one to act on.
#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct PeerMessage {
    pub id: String,
    pub content: String,
    pub from_session: Option<String>,
    pub created_at: String,
    pub dismissed: bool,
}

/// Input to write_session_summary — collected by the agent loop at session end.
pub struct SessionSummaryInput {
    pub session_id: String,
    pub task: String,  // original prompt
    pub model: String, // model_name used
    pub files_modified: Vec<String>,
    pub key_findings: Vec<String>, // agent_notes accumulated
    pub turn_count: u32,
    pub tool_call_count: u32,
    pub workspace_path: String,
    // L1-1/L1-2 — Sprint 8: Collaboration Intelligence metrics
    pub sync_score: u32,          // 0–100 collaboration quality score
    pub clarification_count: u32, // mid-run correction events
    pub backtrack_count: u32,     // file re-read > 3× events
    // Phase AI-and-Me: additional quality metrics
    pub momentum_score: u32,           // 0–100 forward momentum vs friction
    pub reorientation_count: u32,      // times agent pivoted to a new file cluster
    pub audit_quality: u32,            // 0–10 audit quality score (if audit task)
    pub messages_json: Option<String>, // full message array for history browser
}

// ── Database initialization ───────────────────────────────────────────────────

/// Open (or create) `agent_memory.db` in the app data directory.
/// Creates all tables. Safe to call every startup — all DDL uses IF NOT EXISTS.
pub async fn init_agent_memory_db(app: &tauri::AppHandle) -> Result<SqlitePool, String> {
    let app_data_dir = crate::db::resolve_database_app_data_dir(app)?;

    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data dir: {e}"))?;

    let db_path = app_data_dir.join("agent_memory.db");
    let pool = crate::db::open_recoverable_sqlite_pool(
        &app_data_dir,
        "agent_memory.db",
        "agent_memory.live-recovery.db",
        4,
        false,
        "agent memory",
    )
    .await?;

    let ddl: &[&str] = &[
        // ── Tier 1: Working memory (current session agent_note calls) ──────────
        "CREATE TABLE IF NOT EXISTS working_memory (
            id         TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            note       TEXT NOT NULL,
            created_at TEXT NOT NULL
        )",
        "CREATE INDEX IF NOT EXISTS idx_wm_session ON working_memory(session_id)",
        // ── Tier 2: Session summaries (90-day episodic retention) ──────────────
        "CREATE TABLE IF NOT EXISTS session_summaries (
            session_id      TEXT PRIMARY KEY,
            date            TEXT NOT NULL,
            task            TEXT NOT NULL,
            model           TEXT NOT NULL,
            workspace_path  TEXT,
            files_modified  TEXT,           -- JSON array of file paths
            key_findings    TEXT,           -- JSON array of finding strings
            outcome         TEXT NOT NULL DEFAULT 'unknown',
            summary         TEXT NOT NULL,
            turn_count      INTEGER NOT NULL DEFAULT 0,
            tool_call_count INTEGER NOT NULL DEFAULT 0,
            created_at      TEXT NOT NULL,
            expires_at      TEXT NOT NULL   -- 90 days from created_at
        )",
        "CREATE INDEX IF NOT EXISTS idx_ss_date       ON session_summaries(date DESC)",
        "CREATE INDEX IF NOT EXISTS idx_ss_workspace  ON session_summaries(workspace_path)",
        "CREATE INDEX IF NOT EXISTS idx_ss_expires    ON session_summaries(expires_at)",
        // ── Tier 3: Long-term lessons (permanent, decay-weighted) ──────────────
        // confidence_score: 0.0–1.0
        //   Initial:      0.70
        //   +confirmed:   min(1.0, score + 0.10)
        //   +contradicted:max(0.0, score - 0.20)
        //   Expired when: confidence_score < 0.25 (active set to 0)
        "CREATE TABLE IF NOT EXISTS long_term_lessons (
            id                 TEXT PRIMARY KEY,
            lesson             TEXT NOT NULL,
            source_session     TEXT,        -- session_id that first produced this lesson
            times_confirmed    INTEGER NOT NULL DEFAULT 1,
            times_contradicted INTEGER NOT NULL DEFAULT 0,
            confidence_score   REAL    NOT NULL DEFAULT 0.70,
            files_relevant     TEXT,        -- JSON array of related file paths
            last_validated     TEXT,        -- ISO timestamp of last confirmation / contradiction
            created_at         TEXT NOT NULL,
            active             INTEGER NOT NULL DEFAULT 1  -- 0 = expired/superseded
        )",
        "CREATE INDEX IF NOT EXISTS idx_ltl_active ON long_term_lessons(active)",
        // ── UUID Event Ledger (G3-0) ─────────────────────────────────────────
        "CREATE TABLE IF NOT EXISTS agent_event_ledger (
            id         TEXT PRIMARY KEY,   -- UUID
            session_id TEXT,
            event_type TEXT NOT NULL,
            payload    TEXT,               -- JSON-encoded event data
            created_at TEXT NOT NULL
        )",
        "CREATE INDEX IF NOT EXISTS idx_ledger_session  ON agent_event_ledger(session_id)",
        "CREATE INDEX IF NOT EXISTS idx_ledger_type     ON agent_event_ledger(event_type)",
        "CREATE INDEX IF NOT EXISTS idx_ledger_created  ON agent_event_ledger(created_at DESC)",
        // ── H2-1: Peer messages (agent → next agent) ──────────────────────────
        // Content written by one session, visible to the next.
        // Dismissed after the next agent acknowledges it.
        "CREATE TABLE IF NOT EXISTS peer_messages (
            id           TEXT PRIMARY KEY,
            content      TEXT NOT NULL,
            from_session TEXT,
            created_at   TEXT NOT NULL,
            dismissed    INTEGER NOT NULL DEFAULT 0
        )",
        "CREATE INDEX IF NOT EXISTS idx_pm_dismissed ON peer_messages(dismissed)",
    ];

    for stmt in ddl {
        sqlx::query(stmt)
            .execute(&pool)
            .await
            .map_err(|e| format!("Schema DDL failed: {e}\nSQL: {stmt}"))?;
    }

    // ── H1-2: Add note_type column to working_memory (upgrade path for existing DBs) ──
    // SQLite does not support ADD COLUMN IF NOT EXISTS — we issue the ALTER TABLE
    // and silently ignore the error when the column already exists.
    let _ =
        sqlx::query("ALTER TABLE working_memory ADD COLUMN note_type TEXT NOT NULL DEFAULT 'note'")
            .execute(&pool)
            .await;
    // (Error "duplicate column name: note_type" is expected on existing DBs — ignored above)

    // ── L1-1 / Sprint 8: Collaboration Intelligence — sync metrics on session_summaries ─
    // Three new columns; silently ignored on existing DBs where they already exist.
    let _ = sqlx::query(
        "ALTER TABLE session_summaries ADD COLUMN sync_score INTEGER NOT NULL DEFAULT 0",
    )
    .execute(&pool)
    .await;
    let _ = sqlx::query(
        "ALTER TABLE session_summaries ADD COLUMN clarification_count INTEGER NOT NULL DEFAULT 0",
    )
    .execute(&pool)
    .await;
    let _ = sqlx::query(
        "ALTER TABLE session_summaries ADD COLUMN backtrack_count INTEGER NOT NULL DEFAULT 0",
    )
    .execute(&pool)
    .await;

    // ── Operational Scars: non-decaying institutional survival memory ─────────
    // Scars are catastrophic events that must never repeat — they never decay.
    // Constitutional (not informational): "this once corrupted state" = scar.
    let _ =
        sqlx::query("ALTER TABLE long_term_lessons ADD COLUMN is_scar INTEGER NOT NULL DEFAULT 0")
            .execute(&pool)
            .await;
    let _ = sqlx::query("ALTER TABLE long_term_lessons ADD COLUMN scar_date TEXT")
        .execute(&pool)
        .await;
    // (Errors expected on existing DBs — ignored)

    // ── Phase AI-and-Me: Momentum, Reorientation, Audit Quality ──────────────
    let _ = sqlx::query(
        "ALTER TABLE session_summaries ADD COLUMN momentum_score INTEGER NOT NULL DEFAULT 0",
    )
    .execute(&pool)
    .await;
    let _ = sqlx::query(
        "ALTER TABLE session_summaries ADD COLUMN reorientation_count INTEGER NOT NULL DEFAULT 0",
    )
    .execute(&pool)
    .await;
    let _ = sqlx::query(
        "ALTER TABLE session_summaries ADD COLUMN audit_quality INTEGER NOT NULL DEFAULT 0",
    )
    .execute(&pool)
    .await;
    let _ = sqlx::query("ALTER TABLE session_summaries ADD COLUMN messages_json TEXT")
        .execute(&pool)
        .await;
    // (Errors expected on existing DBs — ignored)

    // ── Debate outcomes table ─────────────────────────────────────────────────
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS debate_outcomes (
            id             TEXT PRIMARY KEY,
            session_id     TEXT NOT NULL,
            model_a        TEXT NOT NULL,
            model_b        TEXT NOT NULL,
            claim_text     TEXT NOT NULL,
            outcome        TEXT NOT NULL,  -- 'upheld' | 'revised' | 'withdrawn' | 'disproved'
            revision_note  TEXT,
            created_at     TEXT NOT NULL
        )",
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("debate_outcomes DDL: {e}"))?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_do_session ON debate_outcomes(session_id)")
        .execute(&pool)
        .await
        .map_err(|e| format!("debate_outcomes index: {e}"))?;

    // ── Session messages archive for history browser ──────────────────────────
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS session_messages (
            session_id  TEXT PRIMARY KEY,
            messages    TEXT NOT NULL,  -- JSON array
            created_at  TEXT NOT NULL
        )",
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("session_messages DDL: {e}"))?;

    println!("[agent_memory] Database initialized: {}", db_path.display());
    Ok(pool)
}

// ── Ledger operations ─────────────────────────────────────────────────────────

/// Append an event to the UUID ledger. Returns the new event UUID.
pub async fn append_ledger_event(
    session_id: Option<&str>,
    event_type: &str,
    payload: Option<serde_json::Value>,
) -> String {
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let payload_str = payload.map(|v| v.to_string());

    let Ok(pool) = try_get_memory_pool() else {
        eprintln!(
            "[More AI] agent_memory: ledger append skipped because agent_memory.db is unavailable"
        );
        return id;
    };
    let _ = sqlx::query(
        "INSERT INTO agent_event_ledger (id, session_id, event_type, payload, created_at)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(session_id)
    .bind(event_type)
    .bind(&payload_str)
    .bind(&now)
    .execute(pool)
    .await;

    id
}

/// Query the event ledger between two optional UUID anchors.
/// If from_uuid is None → from the beginning.
/// If to_uuid is None → up to now.
/// event_type filter is optional.
pub async fn query_ledger(
    from_uuid: Option<&str>,
    to_uuid: Option<&str>,
    event_type: Option<&str>,
    limit: i64,
) -> Vec<LedgerEvent> {
    let Ok(pool) = try_get_memory_pool() else {
        eprintln!(
            "[More AI] agent_memory: ledger query skipped because agent_memory.db is unavailable"
        );
        return Vec::new();
    };

    // Resolve anchor timestamps from UUIDs
    let from_ts: Option<String> = if let Some(uid) = from_uuid {
        sqlx::query_scalar("SELECT created_at FROM agent_event_ledger WHERE id = ?")
            .bind(uid)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    let to_ts: Option<String> = if let Some(uid) = to_uuid {
        sqlx::query_scalar("SELECT created_at FROM agent_event_ledger WHERE id = ?")
            .bind(uid)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
    } else {
        None
    };

    let rows = sqlx::query(
        "SELECT id, session_id, event_type, payload, created_at
         FROM agent_event_ledger
         WHERE (? IS NULL OR created_at >= ?)
           AND (? IS NULL OR created_at <= ?)
           AND (? IS NULL OR event_type = ?)
         ORDER BY created_at ASC
         LIMIT ?",
    )
    .bind(&from_ts)
    .bind(&from_ts)
    .bind(&to_ts)
    .bind(&to_ts)
    .bind(event_type)
    .bind(event_type)
    .bind(limit)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    rows.iter()
        .map(|r| LedgerEvent {
            id: r.try_get("id").unwrap_or_default(),
            session_id: r.try_get("session_id").ok().flatten(),
            event_type: r.try_get("event_type").unwrap_or_default(),
            payload: r.try_get("payload").ok().flatten(),
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect()
}

// ── Working memory ────────────────────────────────────────────────────────────

/// Store a Tier-1 working memory note (from agent_note tool call).
/// Convenience wrapper — uses note_type = "note". Fire-and-forget.
pub async fn store_working_memory(session_id: &str, note: &str) {
    store_working_memory_typed(session_id, note, "note").await;
}

/// Store a Tier-1 working memory note with explicit type (H1-2).
/// note_type: "note" | "warning" | "lesson" | "discovery" | "reminder" | "confirmed"
/// Also appends to the ledger. Fire-and-forget.
pub async fn store_working_memory_typed(session_id: &str, note: &str, note_type: &str) {
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let Ok(pool) = try_get_memory_pool() else {
        eprintln!(
            "[More AI] agent_memory: working memory write skipped because agent_memory.db is unavailable"
        );
        return;
    };

    let _ = sqlx::query(
        "INSERT INTO working_memory (id, session_id, note, note_type, created_at)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(session_id)
    .bind(note)
    .bind(note_type)
    .bind(&now)
    .execute(pool)
    .await;

    let _ = append_ledger_event(
        Some(session_id),
        EV_AGENT_NOTE_POSTED,
        Some(serde_json::json!({ "note": note, "note_type": note_type })),
    )
    .await;
}

// ── H1-3: Context-aware note surfacing ───────────────────────────────────────

/// Get active long-term lessons that mention the given file path.
/// Used to prepend relevant warnings/lessons to read_file / outline_file results.
pub async fn get_notes_for_file(file_path: &str) -> Vec<String> {
    if file_path.is_empty() {
        return Vec::new();
    }
    let Ok(pool) = try_get_memory_pool() else {
        eprintln!(
            "[More AI] agent_memory: file note lookup skipped because agent_memory.db is unavailable"
        );
        return Vec::new();
    };

    // Extract the bare filename for a looser search (e.g. "lib.rs" matches "src-tauri/src/lib.rs")
    let filename = std::path::Path::new(file_path)
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_else(|| file_path.to_string());

    let like_path = format!("%{file_path}%");
    let like_filename = format!("%{filename}%");

    let rows = sqlx::query(
        "SELECT lesson FROM long_term_lessons
         WHERE active = 1
           AND (files_relevant LIKE ? OR lesson LIKE ? OR lesson LIKE ?)
         ORDER BY confidence_score DESC
         LIMIT 5",
    )
    .bind(&like_path)
    .bind(&like_path)
    .bind(&like_filename)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    rows.iter()
        .map(|r| r.try_get::<String, _>("lesson").unwrap_or_default())
        .filter(|s| !s.is_empty())
        .collect()
}

// ── H2-1: Peer messages ───────────────────────────────────────────────────────

/// Store a peer message for the next agent session to see.
/// Returns the new message UUID.
pub async fn store_peer_message(content: &str, from_session: Option<&str>) -> String {
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let Ok(pool) = try_get_memory_pool() else {
        eprintln!(
            "[More AI] agent_memory: peer message write skipped because agent_memory.db is unavailable"
        );
        return id;
    };

    let _ = sqlx::query(
        "INSERT INTO peer_messages (id, content, from_session, created_at, dismissed)
         VALUES (?, ?, ?, ?, 0)",
    )
    .bind(&id)
    .bind(content)
    .bind(from_session)
    .bind(&now)
    .execute(pool)
    .await;

    let _ = append_ledger_event(
        from_session,
        EV_PEER_MESSAGE,
        Some(serde_json::json!({ "content": content })),
    )
    .await;

    id
}

/// Fetch all undismissed peer messages, newest first.
pub async fn get_pending_peer_messages() -> Vec<PeerMessage> {
    let Ok(pool) = try_get_memory_pool() else {
        eprintln!(
            "[More AI] agent_memory: peer message lookup skipped because agent_memory.db is unavailable"
        );
        return Vec::new();
    };

    let rows = sqlx::query(
        "SELECT id, content, from_session, created_at, dismissed
         FROM peer_messages
         WHERE dismissed = 0
         ORDER BY created_at DESC
         LIMIT 20",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    rows.iter()
        .map(|r| PeerMessage {
            id: r.try_get("id").unwrap_or_default(),
            content: r.try_get("content").unwrap_or_default(),
            from_session: r.try_get("from_session").ok().flatten(),
            created_at: r.try_get("created_at").unwrap_or_default(),
            dismissed: r.try_get::<i64, _>("dismissed").unwrap_or(0) != 0,
        })
        .collect()
}

/// Build the peer messages system prompt block.
/// Returns an empty string if there are no pending messages.
pub async fn build_peer_message_context() -> String {
    let msgs = get_pending_peer_messages().await;
    if msgs.is_empty() {
        return String::new();
    }

    let lines: Vec<String> = msgs
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let ts = m.created_at.split('T').next().unwrap_or(&m.created_at);
            let from = m
                .from_session
                .as_deref()
                .map(|s| &s[..s.len().min(8)])
                .unwrap_or("agent");
            format!("{}. [{}|{}] {}", i + 1, ts, from, m.content)
        })
        .collect();

    format!(
        "\n\n---\n## ✉ Messages From Previous Agent Sessions\n\
         A prior session left you these notes. Read them now and decide how to act:\n\
         {}\n\
         (Use `dismiss_peer_message` when done, or handle them in your work.)\n---",
        lines.join("\n")
    )
}

// ── Session summary ───────────────────────────────────────────────────────────

/// Write a Tier-2 session summary at session end.
/// Also: persists agent_notes to .more_ai/project_memory.md in the workspace.
/// Also: appends SESSION_END to the ledger.
/// Fire-and-forget — called from agent:done handler.
pub async fn write_session_summary(input: SessionSummaryInput) {
    let Ok(pool) = try_get_memory_pool() else {
        eprintln!(
            "[More AI] agent_memory: session summary write skipped because agent_memory.db is unavailable"
        );
        return;
    };
    let now = chrono::Utc::now();
    let now_str = now.to_rfc3339();
    // 90-day expiry
    let expires = (now + chrono::Duration::days(90)).to_rfc3339();
    let date_str = now.format("%Y-%m-%d").to_string();

    let findings_json = serde_json::to_string(&input.key_findings).unwrap_or_default();
    let files_json = serde_json::to_string(&input.files_modified).unwrap_or_default();

    // Build a readable summary from the task + findings
    let summary = if input.key_findings.is_empty() {
        format!(
            "Task: {}. {} turns, {} tool calls.",
            input.task, input.turn_count, input.tool_call_count
        )
    } else {
        let findings_preview = input
            .key_findings
            .iter()
            .take(5)
            .enumerate()
            .map(|(i, f)| format!("{}. {f}", i + 1))
            .collect::<Vec<_>>()
            .join("\n");
        format!(
            "Task: {}. {} turns, {} tool calls.\nKey findings:\n{findings_preview}",
            input.task, input.turn_count, input.tool_call_count
        )
    };

    let _ = sqlx::query(
        "INSERT INTO session_summaries
           (session_id, date, task, model, workspace_path, files_modified, key_findings,
            outcome, summary, turn_count, tool_call_count, sync_score,
            clarification_count, backtrack_count, momentum_score, reorientation_count,
            audit_quality, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           key_findings         = excluded.key_findings,
           files_modified       = excluded.files_modified,
           summary              = excluded.summary,
           turn_count           = excluded.turn_count,
           tool_call_count      = excluded.tool_call_count,
           sync_score           = excluded.sync_score,
           clarification_count  = excluded.clarification_count,
           backtrack_count      = excluded.backtrack_count,
           momentum_score       = excluded.momentum_score,
           reorientation_count  = excluded.reorientation_count,
           audit_quality        = excluded.audit_quality",
    )
    .bind(&input.session_id)
    .bind(&date_str)
    .bind(&input.task)
    .bind(&input.model)
    .bind(&input.workspace_path)
    .bind(&files_json)
    .bind(&findings_json)
    .bind(&summary)
    .bind(input.turn_count as i64)
    .bind(input.tool_call_count as i64)
    .bind(input.sync_score as i64)
    .bind(input.clarification_count as i64)
    .bind(input.backtrack_count as i64)
    .bind(input.momentum_score as i64)
    .bind(input.reorientation_count as i64)
    .bind(input.audit_quality as i64)
    .bind(&now_str)
    .bind(&expires)
    .execute(pool)
    .await;

    // Save full messages archive for session history browser (fire-and-forget)
    if let Some(ref msgs_json) = input.messages_json {
        let _ = sqlx::query(
            "INSERT OR REPLACE INTO session_messages (session_id, messages, created_at)
             VALUES (?, ?, ?)",
        )
        .bind(&input.session_id)
        .bind(msgs_json)
        .bind(&now_str)
        .execute(pool)
        .await;
    }

    // Append SESSION_END to ledger
    let _ = append_ledger_event(
        Some(&input.session_id),
        EV_SESSION_END,
        Some(serde_json::json!({
            "task":               input.task,
            "model":              input.model,
            "turns":              input.turn_count,
            "tool_calls":         input.tool_call_count,
            "files_modified":     input.files_modified,
            "sync_score":         input.sync_score,
            "clarification_count":input.clarification_count,
            "backtrack_count":    input.backtrack_count,
        })),
    )
    .await;

    // Auto-promote lessons: if the same finding text appears in 3+ recent summaries
    // → promote it to long_term_lessons (or reinforce existing one)
    promote_repeated_findings(pool, &input.key_findings, &input.session_id).await;

    // Prune expired Tier-2 summaries (after the lessons have been extracted above)
    let _ = sqlx::query("DELETE FROM session_summaries WHERE expires_at < ?")
        .bind(&now_str)
        .execute(pool)
        .await;

    // Persist agent_notes to .more_ai/project_memory.md in the workspace
    if !input.key_findings.is_empty() && !input.workspace_path.is_empty() {
        persist_project_memory(&input.workspace_path, &input.key_findings, &date_str).await;
    }
}

/// Auto-promote: if a finding from this session matches an existing lesson text closely,
/// increment its confirmation. Otherwise, check if it appeared in 2+ prior summaries
/// and create a new lesson at confidence 0.70.
async fn promote_repeated_findings(pool: &SqlitePool, findings: &[String], session_id: &str) {
    if findings.is_empty() {
        return;
    }
    let now = chrono::Utc::now().to_rfc3339();

    for finding in findings {
        let finding_lower = finding.to_lowercase();

        // Check if an existing active lesson has overlapping text (50%+ token match)
        let lessons: Vec<(String, String, f64, i64, i64)> = sqlx::query(
            "SELECT id, lesson, confidence_score, times_confirmed, times_contradicted
             FROM long_term_lessons WHERE active = 1",
        )
        .fetch_all(pool)
        .await
        .unwrap_or_default()
        .iter()
        .map(|r| {
            (
                r.try_get::<String, _>("id").unwrap_or_default(),
                r.try_get::<String, _>("lesson").unwrap_or_default(),
                r.try_get::<f64, _>("confidence_score").unwrap_or(0.70),
                r.try_get::<i64, _>("times_confirmed").unwrap_or(1),
                r.try_get::<i64, _>("times_contradicted").unwrap_or(0),
            )
        })
        .collect();

        let mut matched_lesson_id: Option<String> = None;
        for (lid, ltext, _, _, _) in &lessons {
            if text_overlap_score(&finding_lower, &ltext.to_lowercase()) > 0.40 {
                matched_lesson_id = Some(lid.clone());
                break;
            }
        }

        if let Some(lid) = matched_lesson_id {
            // Reinforce existing lesson: raise confidence
            let _ = sqlx::query(
                "UPDATE long_term_lessons
                 SET times_confirmed  = times_confirmed + 1,
                     confidence_score = MIN(1.0, confidence_score + 0.10),
                     last_validated   = ?
                 WHERE id = ?",
            )
            .bind(&now)
            .bind(&lid)
            .execute(pool)
            .await;
        } else {
            // Count how many prior summaries contain similar text
            let prior_count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM session_summaries
                 WHERE session_id != ? AND key_findings LIKE ?",
            )
            .bind(session_id)
            .bind(format!("%{}%", &finding[..finding.len().min(40)]))
            .fetch_one(pool)
            .await
            .unwrap_or(0);

            if prior_count >= 2 {
                // Promote to long-term lesson
                let new_id = Uuid::new_v4().to_string();
                let _ = sqlx::query(
                    "INSERT INTO long_term_lessons
                       (id, lesson, source_session, times_confirmed, times_contradicted,
                        confidence_score, last_validated, created_at, active)
                     VALUES (?, ?, ?, 1, 0, 0.70, ?, ?, 1)",
                )
                .bind(&new_id)
                .bind(finding)
                .bind(session_id)
                .bind(&now)
                .bind(&now)
                .execute(pool)
                .await;
            }
        }
    }

    // Expire lessons whose confidence has dropped too low
    let _ = sqlx::query(
        "UPDATE long_term_lessons SET active = 0
         WHERE confidence_score < 0.25 AND active = 1",
    )
    .execute(pool)
    .await;
}

/// Very simple overlap heuristic: count shared lowercase words / max(len_a, len_b)
fn text_overlap_score(a: &str, b: &str) -> f64 {
    let words_a: std::collections::HashSet<&str> = a.split_whitespace().collect();
    let words_b: std::collections::HashSet<&str> = b.split_whitespace().collect();
    if words_a.is_empty() || words_b.is_empty() {
        return 0.0;
    }
    let shared = words_a.intersection(&words_b).count();
    shared as f64 / words_a.len().max(words_b.len()) as f64
}

// ── Project memory file (C3-1) ────────────────────────────────────────────────

/// Persist key findings from this session to `.more_ai/project_memory.md`
/// in the workspace. Human-readable, version-controlled, editable.
async fn persist_project_memory(workspace_path: &str, findings: &[String], date_str: &str) {
    let sep = if workspace_path.contains('/') && !workspace_path.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let dir = format!("{workspace_path}{sep}.more_ai");
    let path = format!("{dir}{sep}project_memory.md");

    let _ = std::fs::create_dir_all(&dir);

    // Read existing content
    let existing = std::fs::read_to_string(&path).unwrap_or_default();

    // Append new findings block
    let new_block = format!(
        "\n## Session {} findings\n{}\n",
        date_str,
        findings
            .iter()
            .map(|f| format!("- {f}"))
            .collect::<Vec<_>>()
            .join("\n")
    );

    // Cap file at ~8000 chars to prevent unbounded growth
    let combined = format!("{existing}{new_block}");
    let capped = if combined.len() > 8_000 {
        // Keep the header (first 200 chars) + the most recent content
        let header = &combined[..combined.len().min(200)];
        let tail = &combined[combined.len().saturating_sub(7_800)..];
        format!("{header}\n\n[... older entries truncated ...]\n\n{tail}")
    } else {
        combined
    };

    let _ = std::fs::write(&path, capped);
}

// ── Memory injection (G2-1) ───────────────────────────────────────────────────

/// Build the memory injection block for the agent system prompt.
/// Includes all three tiers. Capped to avoid bloating context.
pub async fn inject_memory_context(workspace_path: &str) -> String {
    let Ok(pool) = try_get_memory_pool() else {
        return "\n\n---\n## Memory Store Status\n\nAgent memory is degraded because agent_memory.db is unavailable. Do not claim prior memory was loaded; continue with current workspace context and mention the degraded memory store if memory matters.\n---".to_string();
    };
    let mut parts: Vec<String> = Vec::new();

    // ── Operational Scars (constitutional — never decay, always surface first) ──
    let scars: Vec<(String, Option<String>)> = sqlx::query(
        "SELECT lesson, scar_date FROM long_term_lessons
         WHERE active = 1 AND is_scar = 1
         ORDER BY created_at ASC",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .iter()
    .map(|r| {
        (
            r.try_get::<String, _>("lesson").unwrap_or_default(),
            r.try_get::<Option<String>, _>("scar_date").ok().flatten(),
        )
    })
    .collect();

    if !scars.is_empty() {
        let block = scars
            .iter()
            .enumerate()
            .map(|(i, (lesson, date))| {
                let date_str = date
                    .as_deref()
                    .map(|d| format!(" [{d}]"))
                    .unwrap_or_default();
                format!("{}. ⚠️ SCAR{date_str}: {lesson}", i + 1)
            })
            .collect::<Vec<_>>()
            .join("\n");
        parts.push(format!(
            "### ⚠️ OPERATIONAL SCARS — Non-Negotiable. These must NEVER repeat:\n{block}\n\
             These are constitutional constraints — not preferences. Treat any action that risks \
             repeating a scar as a hard stop."
        ));
    }

    // ── Tier 3: Permanent lessons ──────────────────────────────────────────────
    let lessons: Vec<String> = sqlx::query(
        "SELECT lesson FROM long_term_lessons
         WHERE active = 1 AND is_scar = 0
         ORDER BY confidence_score DESC, times_confirmed DESC
         LIMIT 10",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .iter()
    .map(|r| r.try_get::<String, _>("lesson").unwrap_or_default())
    .collect();

    if !lessons.is_empty() {
        let block = lessons
            .iter()
            .enumerate()
            .map(|(i, l)| format!("{}. {l}", i + 1))
            .collect::<Vec<_>>()
            .join("\n");
        parts.push(format!(
            "### Permanent Lessons (always apply to this project):\n{block}"
        ));
    }

    // ── Tier 2: Recent sessions (last 5) ──────────────────────────────────────
    let summaries: Vec<(String, String, String, i64)> = sqlx::query(
        "SELECT date, task, summary, turn_count FROM session_summaries
         WHERE (workspace_path = ? OR workspace_path IS NULL)
         ORDER BY date DESC
         LIMIT 5",
    )
    .bind(workspace_path)
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .iter()
    .map(|r| {
        (
            r.try_get::<String, _>("date").unwrap_or_default(),
            r.try_get::<String, _>("task").unwrap_or_default(),
            r.try_get::<String, _>("summary").unwrap_or_default(),
            r.try_get::<i64, _>("turn_count").unwrap_or(0),
        )
    })
    .collect();

    if !summaries.is_empty() {
        let mut lines = vec!["### Recent Sessions (last 5):".to_string()];
        for (date, task, summary, turns) in &summaries {
            // Cap each summary at 300 chars
            let sum_preview = if summary.len() > 300 {
                format!("{}…", &summary[..300])
            } else {
                summary.clone()
            };
            lines.push(format!(
                "[{date}] Task: {task} ({turns} turns)\n{sum_preview}"
            ));
        }
        parts.push(lines.join("\n\n"));
    }

    // ── C1: Design Philosophy Layer (.more_ai/philosophy.md) ──────────────────
    // Human-authored architectural values. Never decays. Injected before lessons
    // so the agent's value system is established before tactical knowledge.
    let sep = if workspace_path.contains('/') && !workspace_path.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let phil_path = format!("{workspace_path}{sep}.more_ai{sep}philosophy.md");
    if let Ok(phil_content) = std::fs::read_to_string(&phil_path) {
        if !phil_content.trim().is_empty() {
            let capped: String = phil_content.chars().take(3_000).collect();
            parts.push(format!(
                "### Project Design Philosophy (.more_ai/philosophy.md):\n{capped}\n\
                 These are the governing values of this project. They override convenience, \
                 speed, or any conflicting heuristic. When in doubt, apply them."
            ));
        }
    }

    // ── Project memory file (C3-2) ─────────────────────────────────────────────
    let pm_path = format!("{workspace_path}{sep}.more_ai{sep}project_memory.md");
    if let Ok(pm_content) = std::fs::read_to_string(&pm_path) {
        if !pm_content.trim().is_empty() {
            let capped = if pm_content.len() > 2_000 {
                format!(
                    "[Project memory truncated to last 2000 chars]\n{}",
                    &pm_content[pm_content.len() - 2_000..]
                )
            } else {
                pm_content
            };
            parts.push(format!(
                "### Project Memory File (.more_ai/project_memory.md):\n{capped}"
            ));
        }
    }

    if parts.is_empty() {
        return String::new();
    }

    let body = parts.join("\n\n");
    // FAIL-07: Cap total memory context at 6,000 chars — prevents 9K+ char system prompt bloat
    // that exhausts context on local models and wastes budget on API models.
    const MAX_MEMORY_CHARS: usize = 6_000;
    let body = if body.len() > MAX_MEMORY_CHARS {
        format!(
            "{}…\n[Memory truncated to {}K chars — oldest entries omitted]",
            &body[..MAX_MEMORY_CHARS],
            MAX_MEMORY_CHARS / 1000
        )
    } else {
        body
    };

    format!(
        "\n\n---\n## Your Memory of This Project\n\n{body}\n\n\
         Use this memory to avoid repeating past mistakes and to build on prior work.\n\
         When a lesson contradicts something you're about to do, stop and explain why.\n---"
    )
}

// ── "What changed while you were gone" briefing (G2-6) ───────────────────────

/// Generate a briefing about what happened since the last session.
/// Pulls from: ledger events + git log.
pub async fn what_changed_briefing(workspace_path: &str) -> String {
    let Ok(pool) = try_get_memory_pool() else {
        return "Agent memory is degraded because agent_memory.db is unavailable; no prior-session briefing could be loaded.".to_string();
    };

    // Find the last SESSION_END timestamp
    let last_session_ts: Option<String> = sqlx::query_scalar(
        "SELECT created_at FROM agent_event_ledger
         WHERE event_type = 'SESSION_END'
         ORDER BY created_at DESC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();

    let Some(ref last_ts) = last_session_ts else {
        return String::new(); // First session — no briefing needed
    };

    // Get events since last session
    let events: Vec<LedgerEvent> = sqlx::query(
        "SELECT id, session_id, event_type, payload, created_at
         FROM agent_event_ledger
         WHERE created_at > ?
         ORDER BY created_at ASC
         LIMIT 50",
    )
    .bind(last_ts)
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .iter()
    .map(|r| LedgerEvent {
        id: r.try_get("id").unwrap_or_default(),
        session_id: r.try_get("session_id").ok().flatten(),
        event_type: r.try_get("event_type").unwrap_or_default(),
        payload: r.try_get("payload").ok().flatten(),
        created_at: r.try_get("created_at").unwrap_or_default(),
    })
    .collect();

    if events.is_empty() {
        return String::new();
    }

    // Count events by type
    let mut files_modified: Vec<String> = Vec::new();
    let mut cargo_results: Vec<String> = Vec::new();
    let mut git_commits: Vec<String> = Vec::new();

    for ev in &events {
        match ev.event_type.as_str() {
            EV_FILE_MODIFIED => {
                if let Some(ref p) = ev.payload {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(p) {
                        if let Some(f) = v["file"].as_str() {
                            files_modified.push(f.to_string());
                        }
                    }
                }
            }
            EV_CARGO_CHECK => {
                if let Some(ref p) = ev.payload {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(p) {
                        let result = v["result"].as_str().unwrap_or("unknown");
                        cargo_results.push(result.to_string());
                    }
                }
            }
            EV_GIT_COMMIT => {
                if let Some(ref p) = ev.payload {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(p) {
                        let msg = v["message"].as_str().unwrap_or("").to_string();
                        git_commits.push(msg);
                    }
                }
            }
            _ => {}
        }
    }

    // Also pull recent git log from the workspace directly
    // AGCAT-2: Validate workspace_path is an existing directory before passing to git
    let git_log = if !workspace_path.is_empty() && std::path::Path::new(workspace_path).is_dir() {
        // is_dir() above already rejects flag-like strings (e.g. "--upload-pack=x")
        // since they won't resolve to actual directories.
        let mut git_cmd = std::process::Command::new("git");
        crate::commands::process_utils::hide_window(&mut git_cmd);
        let output = git_cmd
            .args([
                "-C",
                workspace_path,
                "log",
                "--oneline",
                "-5",
                "--pretty=format:%h %s (%an)",
            ])
            .output();
        match output {
            Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_string(),
            _ => String::new(),
        }
    } else {
        String::new()
    };

    // Parse last session date from timestamp
    let last_date = last_ts.split('T').next().unwrap_or(last_ts);

    let mut lines = vec![format!("### Since your last session ({last_date}):")];

    if !files_modified.is_empty() {
        files_modified.dedup();
        let preview = files_modified
            .iter()
            .take(6)
            .map(|f| f.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let extra = if files_modified.len() > 6 {
            format!(" (+{})", files_modified.len() - 6)
        } else {
            String::new()
        };
        lines.push(format!(
            "- {} file(s) modified: {preview}{extra}",
            files_modified.len()
        ));
    }

    if !git_log.is_empty() {
        lines.push(format!(
            "- Recent git commits:\n{}",
            git_log
                .lines()
                .map(|l| format!("  {l}"))
                .collect::<Vec<_>>()
                .join("\n")
        ));
    }

    let last_cargo = cargo_results.last().cloned().unwrap_or_default();
    if !last_cargo.is_empty() {
        let emoji = if last_cargo.contains("PASS") || last_cargo.contains("pass") {
            "✅"
        } else {
            "❌"
        };
        lines.push(format!("- Last cargo check: {emoji} {last_cargo}"));
    }

    if lines.len() <= 1 {
        return String::new();
    }

    let briefing = lines.join("\n");
    // FAIL-11: Cap briefing at 2,000 chars to prevent large git histories bloating the system prompt
    let briefing = if briefing.len() > 2_000 {
        format!("{}…[truncated]", &briefing[..2_000])
    } else {
        briefing
    };
    format!("\n\n---\n{briefing}\n---")
}

// ── P1-1 / Sprint 9: Project Temperament Inference ───────────────────────────

/// Temperament options — inferred from session history signals.
/// Written to `.more_ai/project_personality.json` after each session.
pub const TEMPERAMENTS: &[&str] = &[
    "experimental",
    "conservative",
    "safety-critical",
    "velocity-focused",
    "audit-heavy",
    "exploratory",
];

/// Compute project temperament from accumulated session history and write
/// `.more_ai/project_personality.json`. Requires ≥ 5 sessions.
/// Called fire-and-forget at the end of every agent session.
pub async fn compute_project_temperament(workspace_path: &str) {
    let Ok(pool) = try_get_memory_pool() else {
        eprintln!(
            "[More AI] agent_memory: temperament calculation skipped because agent_memory.db is unavailable"
        );
        return;
    };
    if workspace_path.is_empty() {
        return;
    }

    // Need at least 5 sessions before we can make meaningful inferences
    let session_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM session_summaries WHERE workspace_path = ?")
            .bind(workspace_path)
            .fetch_one(pool)
            .await
            .unwrap_or(0);

    if session_count < 5 {
        return;
    }

    // Gather signals from the last 20 sessions for this workspace
    let rows = sqlx::query(
        "SELECT task, turn_count, tool_call_count, sync_score
         FROM session_summaries
         WHERE workspace_path = ?
         ORDER BY date DESC
         LIMIT 20",
    )
    .bind(workspace_path)
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    let total = rows.len() as f64;
    if total < 1.0 {
        return;
    }

    let mut audit_count = 0u32;
    let mut write_count = 0u32;
    let mut total_sync = 0u32;
    let mut total_tools = 0u32;

    for row in &rows {
        let task: String = row.try_get("task").unwrap_or_default();
        let tool_count: i64 = row.try_get("tool_call_count").unwrap_or(0);
        let sync: i64 = row.try_get("sync_score").unwrap_or(50);

        let task_lower = task.to_lowercase();
        if [
            "audit",
            "review",
            "check",
            "analyze",
            "scan",
            "inspect",
            "find bugs",
        ]
        .iter()
        .any(|kw| task_lower.contains(kw))
        {
            audit_count += 1;
        }
        if [
            "write",
            "implement",
            "add",
            "create",
            "build",
            "fix",
            "refactor",
        ]
        .iter()
        .any(|kw| task_lower.contains(kw))
        {
            write_count += 1;
        }
        total_sync += sync as u32;
        total_tools += tool_count as u32;
    }

    let scar_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM long_term_lessons WHERE active = 1 AND is_scar = 1",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    let audit_to_write_ratio = if write_count > 0 {
        audit_count as f64 / write_count as f64
    } else {
        audit_count as f64
    };
    let avg_sync_score = total_sync as f64 / total;
    let avg_tool_calls = total_tools as f64 / total;

    // Vote on temperament — highest vote wins
    let mut votes: std::collections::HashMap<&str, u32> = std::collections::HashMap::new();

    if audit_to_write_ratio > 2.0 {
        *votes.entry("audit-heavy").or_default() += 3;
    }
    if scar_count >= 3 {
        *votes.entry("safety-critical").or_default() += 3;
    }
    if avg_sync_score < 60.0 {
        *votes.entry("conservative").or_default() += 2;
    }
    if avg_tool_calls > 80.0 {
        *votes.entry("exploratory").or_default() += 2;
    }
    if avg_tool_calls < 20.0 {
        *votes.entry("velocity-focused").or_default() += 2;
    }
    if audit_to_write_ratio < 0.5 && avg_tool_calls > 30.0 {
        *votes.entry("experimental").or_default() += 1;
    }
    *votes.entry("experimental").or_default() += 0; // ensure it exists as fallback

    let temperament = votes
        .iter()
        .max_by_key(|(_, v)| *v)
        .map(|(k, _)| *k)
        .unwrap_or("experimental");

    let total_votes: u32 = votes.values().sum();
    let win_votes = votes.get(temperament).copied().unwrap_or(0);
    let confidence = if total_votes > 0 {
        (win_votes as f64 / total_votes as f64).min(1.0)
    } else {
        0.5
    };

    let personality = serde_json::json!({
        "temperament": temperament,
        "confidence":  (confidence * 100.0).round() as u32,
        "signals": {
            "audit_to_write_ratio":  (audit_to_write_ratio * 10.0).round() / 10.0,
            "avg_sync_score":        avg_sync_score.round() as u32,
            "avg_tool_calls":        avg_tool_calls.round() as u32,
            "scar_count":            scar_count,
            "session_count":         session_count,
        },
        "inferred_at": chrono::Utc::now().format("%Y-%m-%d").to_string(),
    });

    let sep = if workspace_path.contains('/') && !workspace_path.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let dir = format!("{workspace_path}{sep}.more_ai");
    let path = format!("{dir}{sep}project_personality.json");

    // Read existing to preserve any human override
    let existing: Option<serde_json::Value> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());

    // If a human override exists and was set within the last 30 days, respect it
    let should_write = match &existing {
        Some(v) if v.get("human_override").and_then(|o| o.as_bool()) == Some(true) => {
            // Check override date
            let override_date = v["inferred_at"].as_str().unwrap_or("");
            let days_old = chrono::Utc::now()
                .signed_duration_since(
                    chrono::NaiveDate::parse_from_str(override_date, "%Y-%m-%d")
                        .ok()
                        .and_then(|d| d.and_hms_opt(0, 0, 0))
                        .map(|dt| chrono::DateTime::from_naive_utc_and_offset(dt, chrono::Utc))
                        .unwrap_or_else(chrono::Utc::now),
                )
                .num_days();
            days_old > 30 // override expires after 30 days → re-infer
        }
        _ => true,
    };

    if should_write {
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(json_str) = serde_json::to_string_pretty(&personality) {
            let _ = std::fs::write(&path, json_str);
        }
    }
}

/// Read the current project personality from `.more_ai/project_personality.json`.
/// Returns None if the file doesn't exist or has < 5 sessions (not enough data).
pub fn read_project_personality(workspace_path: &str) -> Option<serde_json::Value> {
    if workspace_path.is_empty() {
        return None;
    }
    let sep = if workspace_path.contains('/') && !workspace_path.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let path = format!("{workspace_path}{sep}.more_ai{sep}project_personality.json");
    let content = std::fs::read_to_string(&path).ok()?;
    serde_json::from_str(&content).ok()
}

// ── Lesson contradiction (for future outcome signals) ─────────────────────────

/// Mark a lesson as contradicted. Drops confidence_score by 0.20.
/// Called when an outcome signal shows the lesson was wrong.
pub async fn contradict_lesson(lesson_id: &str) {
    let Ok(pool) = try_get_memory_pool() else {
        eprintln!("[More AI] agent_memory: skipped contradict_lesson because agent_memory.db is unavailable");
        return;
    };
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "UPDATE long_term_lessons
         SET times_contradicted  = times_contradicted + 1,
             confidence_score    = MAX(0.0, confidence_score - 0.20),
             last_validated      = ?,
             active              = CASE WHEN (confidence_score - 0.20) < 0.25 THEN 0 ELSE active END
         WHERE id = ?",
    )
    .bind(&now)
    .bind(lesson_id)
    .execute(pool)
    .await;
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// List the last N session summaries for this workspace.
#[tauri::command]
pub async fn list_session_summaries(
    workspace_path: String,
    limit: Option<i64>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = try_get_memory_pool()?;
    let limit = limit.unwrap_or(20).min(100);

    let rows = sqlx::query(
        "SELECT session_id, date, task, model, outcome, summary,
                turn_count, tool_call_count, sync_score,
                clarification_count, backtrack_count, created_at
         FROM session_summaries
         WHERE workspace_path = ? OR workspace_path IS NULL
         ORDER BY date DESC
         LIMIT ?",
    )
    .bind(&workspace_path)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let result = rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "session_id":          r.try_get::<String, _>("session_id").unwrap_or_default(),
                "date":                r.try_get::<String, _>("date").unwrap_or_default(),
                "task":                r.try_get::<String, _>("task").unwrap_or_default(),
                "model":               r.try_get::<String, _>("model").unwrap_or_default(),
                "outcome":             r.try_get::<String, _>("outcome").unwrap_or_default(),
                "summary":             r.try_get::<String, _>("summary").unwrap_or_default(),
                "turn_count":          r.try_get::<i64, _>("turn_count").unwrap_or(0),
                "tool_call_count":     r.try_get::<i64, _>("tool_call_count").unwrap_or(0),
                "sync_score":          r.try_get::<i64, _>("sync_score").unwrap_or(0),
                "clarification_count": r.try_get::<i64, _>("clarification_count").unwrap_or(0),
                "backtrack_count":     r.try_get::<i64, _>("backtrack_count").unwrap_or(0),
                "created_at":          r.try_get::<String, _>("created_at").unwrap_or_default(),
            })
        })
        .collect();

    Ok(result)
}

/// List active long-term lessons.
#[tauri::command]
pub async fn list_long_term_lessons() -> Result<Vec<serde_json::Value>, String> {
    let pool = try_get_memory_pool()?;

    let rows = sqlx::query(
        "SELECT id, lesson, times_confirmed, times_contradicted,
                confidence_score, last_validated, created_at
         FROM long_term_lessons
         WHERE active = 1
         ORDER BY confidence_score DESC, times_confirmed DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let result = rows.iter().map(|r| serde_json::json!({
        "id":                 r.try_get::<String, _>("id").unwrap_or_default(),
        "lesson":             r.try_get::<String, _>("lesson").unwrap_or_default(),
        "times_confirmed":    r.try_get::<i64, _>("times_confirmed").unwrap_or(1),
        "times_contradicted": r.try_get::<i64, _>("times_contradicted").unwrap_or(0),
        "confidence_score":   r.try_get::<f64, _>("confidence_score").unwrap_or(0.7),
        "last_validated":     r.try_get::<Option<String>, _>("last_validated").ok().flatten(),
        "created_at":         r.try_get::<String, _>("created_at").unwrap_or_default(),
        "is_scar":            r.try_get::<i64, _>("is_scar").unwrap_or(0) != 0,
        "scar_date":          r.try_get::<Option<String>, _>("scar_date").ok().flatten(),
    })).collect();

    Ok(result)
}

/// Mark a lesson as an Operational Scar — it will never decay and always surfaces first.
/// Use for catastrophic events: data corruption, migration failures, security incidents.
#[tauri::command]
pub async fn mark_as_scar(lesson_id: String, scar_date: Option<String>) -> Result<(), String> {
    let pool = try_get_memory_pool()?;
    let date = scar_date.unwrap_or_else(|| chrono::Utc::now().format("%Y-%m-%d").to_string());
    sqlx::query(
        "UPDATE long_term_lessons
         SET is_scar = 1, scar_date = ?, confidence_score = 1.0, active = 1
         WHERE id = ?",
    )
    .bind(&date)
    .bind(&lesson_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Remove the scar designation from a lesson (it reverts to a normal lesson).
#[tauri::command]
pub async fn unmark_scar(lesson_id: String) -> Result<(), String> {
    let pool = try_get_memory_pool()?;
    sqlx::query("UPDATE long_term_lessons SET is_scar = 0, scar_date = NULL WHERE id = ?")
        .bind(&lesson_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Write a new philosophy.md template if none exists in the workspace.
/// Returns the template text so the frontend can show it for editing.
#[tauri::command]
pub async fn create_philosophy_template(workspace_path: String) -> Result<String, String> {
    let sep = if workspace_path.contains('/') && !workspace_path.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let dir = format!("{workspace_path}{sep}.more_ai");
    let path = format!("{dir}{sep}philosophy.md");

    if std::path::Path::new(&path).exists() {
        return std::fs::read_to_string(&path).map_err(|e| e.to_string());
    }

    let template = format!(
        "# Project Design Philosophy — {}\n\
         # Edit this file to capture your architectural values.\n\
         # The agent reads it at the start of every session.\n\n\
         ## Purpose\n\
         <!-- One sentence: what is this project for? -->\n\n\
         ## Non-Negotiable Priorities (in order)\n\
         1. <!-- e.g. Auditability over convenience -->\n\
         2. <!-- e.g. Real connections, no mocks, ever -->\n\
         3. <!-- e.g. Zero warnings before any commit -->\n\n\
         ## Rejected Approaches (and why)\n\
         - <!-- e.g. Runtime pip install in production: rejected — offline installer is the product promise -->\n\n\
         ## Tolerated Risks\n\
         - <!-- e.g. Deferred graceful migration for minor schema additions on fresh installs -->\n\n\
         ## The Real Target\n\
         <!-- What are we actually optimizing for? e.g. Lower entropy collaboration -->\n",
        workspace_path.split(sep).last().unwrap_or("this project")
    );

    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(&path, &template).map_err(|e| e.to_string())?;
    Ok(template)
}

/// Query the UUID event ledger.
#[tauri::command]
pub async fn query_agent_ledger(
    from_uuid: Option<String>,
    to_uuid: Option<String>,
    event_type: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<LedgerEvent>, String> {
    Ok(query_ledger(
        from_uuid.as_deref(),
        to_uuid.as_deref(),
        event_type.as_deref(),
        limit.unwrap_or(100).min(500),
    )
    .await)
}

/// Add a lesson manually (human-authored).
#[tauri::command]
pub async fn add_long_term_lesson(lesson: String) -> Result<String, String> {
    let pool = try_get_memory_pool()?;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO long_term_lessons
           (id, lesson, source_session, times_confirmed, times_contradicted,
            confidence_score, last_validated, created_at, active)
         VALUES (?, ?, NULL, 1, 0, 0.90, ?, ?, 1)",
    )
    .bind(&id)
    .bind(&lesson)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

/// Delete a lesson (sets active = 0).
#[tauri::command]
pub async fn retire_long_term_lesson(lesson_id: String) -> Result<(), String> {
    let pool = try_get_memory_pool()?;
    sqlx::query("UPDATE long_term_lessons SET active = 0 WHERE id = ?")
        .bind(&lesson_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Fetch working memory (Tier-1 notes) for a specific session (H1-1).
#[tauri::command]
pub async fn get_working_memory(session_id: String) -> Result<Vec<WorkingNote>, String> {
    let pool = try_get_memory_pool()?;

    let rows = sqlx::query(
        "SELECT id, session_id, note, note_type, created_at
         FROM working_memory
         WHERE session_id = ?
         ORDER BY created_at ASC",
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let result = rows
        .iter()
        .map(|r| WorkingNote {
            id: r.try_get("id").unwrap_or_default(),
            session_id: r.try_get("session_id").unwrap_or_default(),
            note: r.try_get("note").unwrap_or_default(),
            note_type: r
                .try_get("note_type")
                .unwrap_or_else(|_| "note".to_string()),
            created_at: r.try_get("created_at").unwrap_or_default(),
        })
        .collect();

    Ok(result)
}

/// List all undismissed peer messages (H2-1 — for the Notes panel).
#[tauri::command]
pub async fn list_peer_messages() -> Result<Vec<PeerMessage>, String> {
    let pool = try_get_memory_pool()?;

    let rows = sqlx::query(
        "SELECT id, content, from_session, created_at, dismissed
         FROM peer_messages
         ORDER BY dismissed ASC, created_at DESC
         LIMIT 50",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let result = rows
        .iter()
        .map(|r| PeerMessage {
            id: r.try_get("id").unwrap_or_default(),
            content: r.try_get("content").unwrap_or_default(),
            from_session: r.try_get("from_session").ok().flatten(),
            created_at: r.try_get("created_at").unwrap_or_default(),
            dismissed: r.try_get::<i64, _>("dismissed").unwrap_or(0) != 0,
        })
        .collect();

    Ok(result)
}

/// Mark a peer message as dismissed (H2-1).
#[tauri::command]
pub async fn dismiss_peer_message(id: String) -> Result<(), String> {
    let pool = try_get_memory_pool()?;
    sqlx::query("UPDATE peer_messages SET dismissed = 1 WHERE id = ?")
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// P1-3: Read the current project personality JSON for the Notes panel UI.
#[tauri::command]
pub async fn get_project_personality(
    workspace_path: String,
) -> Result<Option<serde_json::Value>, String> {
    Ok(read_project_personality(&workspace_path))
}

/// P1-3: Human override of the inferred temperament.
/// Sets `human_override: true` so the inference engine respects the choice for 30 days.
#[tauri::command]
pub async fn set_project_temperament_override(
    workspace_path: String,
    temperament: String,
) -> Result<(), String> {
    if !crate::agent_memory::TEMPERAMENTS.contains(&temperament.as_str()) {
        return Err(format!("Unknown temperament: {temperament}"));
    }
    let sep = if workspace_path.contains('/') && !workspace_path.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let dir = format!("{workspace_path}{sep}.more_ai");
    let path = format!("{dir}{sep}project_personality.json");

    // Build override JSON
    let personality = serde_json::json!({
        "temperament":   temperament,
        "confidence":    100,
        "human_override": true,
        "signals":       {},
        "inferred_at":   chrono::Utc::now().format("%Y-%m-%d").to_string(),
    });

    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json_str = serde_json::to_string_pretty(&personality).map_err(|e| e.to_string())?;
    std::fs::write(&path, json_str).map_err(|e| e.to_string())?;
    Ok(())
}

/// C3-4: Summary counts for the 🧠 memory badge in the IDE header.
#[derive(serde::Serialize)]
pub struct MemoryBadgeCounts {
    pub lessons: u32,
    pub scars: u32,
    pub summaries: u32,
}

#[tauri::command]
pub async fn get_memory_badge() -> Result<MemoryBadgeCounts, String> {
    let pool = try_get_memory_pool()?;
    let lessons: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM long_term_lessons WHERE active = 1")
            .fetch_one(pool)
            .await
            .map_err(|e| e.to_string())?;
    let scars: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM long_term_lessons WHERE active = 1 AND is_scar = 1",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;
    let summaries: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_summaries")
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(MemoryBadgeCounts {
        lessons: lessons as u32,
        scars: scars as u32,
        summaries: summaries as u32,
    })
}

// ── 1-B: SyncScore history for sparkline ─────────────────────────────────────

#[derive(serde::Serialize)]
pub struct SyncHistoryEntry {
    pub date: String,
    pub sync_score: u32,
    pub momentum_score: u32,
    pub reorientation_count: u32,
    pub audit_quality: u32,
    pub task: String,
    pub outcome: String,
}

/// Return the last 10 session summaries for the current workspace, newest first.
/// Used by the sparkline and session quality panel in the Notes tab.
#[tauri::command]
pub async fn get_sync_history(
    workspace_path: String,
    limit: Option<i64>,
) -> Result<Vec<SyncHistoryEntry>, String> {
    let pool = try_get_memory_pool()?;
    let lim = limit.unwrap_or(10).min(50);
    let rows = sqlx::query(
        "SELECT date, sync_score, momentum_score, reorientation_count, audit_quality, task, outcome
         FROM session_summaries
         WHERE workspace_path = ?
         ORDER BY created_at DESC
         LIMIT ?",
    )
    .bind(&workspace_path)
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let result = rows
        .iter()
        .map(|r| SyncHistoryEntry {
            date: r.try_get("date").unwrap_or_default(),
            sync_score: r.try_get::<i64, _>("sync_score").unwrap_or(0) as u32,
            momentum_score: r.try_get::<i64, _>("momentum_score").unwrap_or(0) as u32,
            reorientation_count: r.try_get::<i64, _>("reorientation_count").unwrap_or(0) as u32,
            audit_quality: r.try_get::<i64, _>("audit_quality").unwrap_or(0) as u32,
            task: r.try_get("task").unwrap_or_default(),
            outcome: r.try_get("outcome").unwrap_or_default(),
        })
        .collect();

    Ok(result)
}

// ── 3-A: Session history browser ─────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct SessionHistoryEntry {
    pub session_id: String,
    pub date: String,
    pub task: String,
    pub model: String,
    pub turn_count: u32,
    pub tool_call_count: u32,
    pub sync_score: u32,
    pub momentum_score: u32,
    pub audit_quality: u32,
    pub outcome: String,
    pub files_modified: Vec<String>,
    pub key_findings: Vec<String>,
    pub workspace_path: String,
    pub has_messages: bool,
}

/// Return paginated session history. If workspace_path is empty, returns all workspaces.
#[tauri::command]
pub async fn get_session_history(
    workspace_path: Option<String>,
    search: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<SessionHistoryEntry>, String> {
    let pool = try_get_memory_pool()?;
    let lim = limit.unwrap_or(20).min(100);
    let off = offset.unwrap_or(0);

    let rows = if let Some(ref wp) = workspace_path {
        if wp.is_empty() {
            sqlx::query(
                "SELECT ss.session_id, ss.date, ss.task, ss.model, ss.turn_count,
                        ss.tool_call_count, ss.sync_score, ss.momentum_score, ss.audit_quality,
                        ss.outcome, ss.files_modified, ss.key_findings, ss.workspace_path,
                        CASE WHEN sm.session_id IS NOT NULL THEN 1 ELSE 0 END as has_messages
                 FROM session_summaries ss
                 LEFT JOIN session_messages sm USING(session_id)
                 ORDER BY ss.created_at DESC LIMIT ? OFFSET ?",
            )
            .bind(lim)
            .bind(off)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?
        } else {
            sqlx::query(
                "SELECT ss.session_id, ss.date, ss.task, ss.model, ss.turn_count,
                        ss.tool_call_count, ss.sync_score, ss.momentum_score, ss.audit_quality,
                        ss.outcome, ss.files_modified, ss.key_findings, ss.workspace_path,
                        CASE WHEN sm.session_id IS NOT NULL THEN 1 ELSE 0 END as has_messages
                 FROM session_summaries ss
                 LEFT JOIN session_messages sm USING(session_id)
                 WHERE ss.workspace_path = ?
                 ORDER BY ss.created_at DESC LIMIT ? OFFSET ?",
            )
            .bind(wp)
            .bind(lim)
            .bind(off)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?
        }
    } else {
        sqlx::query(
            "SELECT ss.session_id, ss.date, ss.task, ss.model, ss.turn_count,
                    ss.tool_call_count, ss.sync_score, ss.momentum_score, ss.audit_quality,
                    ss.outcome, ss.files_modified, ss.key_findings, ss.workspace_path,
                    CASE WHEN sm.session_id IS NOT NULL THEN 1 ELSE 0 END as has_messages
             FROM session_summaries ss
             LEFT JOIN session_messages sm USING(session_id)
             ORDER BY ss.created_at DESC LIMIT ? OFFSET ?",
        )
        .bind(lim)
        .bind(off)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    // Apply search filter in Rust (SQLite LIKE is enough but we keep it simple)
    let search_lower = search.as_deref().map(|s| s.to_lowercase());

    let result = rows
        .iter()
        .filter_map(|r| {
            let task: String = r.try_get("task").unwrap_or_default();
            if let Some(ref q) = search_lower {
                if !task.to_lowercase().contains(q.as_str()) {
                    return None;
                }
            }
            let files_json: String = r.try_get("files_modified").unwrap_or_default();
            let findings_json: String = r.try_get("key_findings").unwrap_or_default();
            let files: Vec<String> = serde_json::from_str(&files_json).unwrap_or_default();
            let findings: Vec<String> = serde_json::from_str(&findings_json).unwrap_or_default();
            Some(SessionHistoryEntry {
                session_id: r.try_get("session_id").unwrap_or_default(),
                date: r.try_get("date").unwrap_or_default(),
                task,
                model: r.try_get("model").unwrap_or_default(),
                turn_count: r.try_get::<i64, _>("turn_count").unwrap_or(0) as u32,
                tool_call_count: r.try_get::<i64, _>("tool_call_count").unwrap_or(0) as u32,
                sync_score: r.try_get::<i64, _>("sync_score").unwrap_or(0) as u32,
                momentum_score: r.try_get::<i64, _>("momentum_score").unwrap_or(0) as u32,
                audit_quality: r.try_get::<i64, _>("audit_quality").unwrap_or(0) as u32,
                outcome: r.try_get("outcome").unwrap_or_default(),
                files_modified: files,
                key_findings: findings,
                workspace_path: r.try_get("workspace_path").unwrap_or_default(),
                has_messages: r.try_get::<i64, _>("has_messages").unwrap_or(0) != 0,
            })
        })
        .collect();

    Ok(result)
}

/// Get the full messages JSON for a specific session (for the replay view).
#[tauri::command]
pub async fn get_session_messages(session_id: String) -> Result<Option<String>, String> {
    let pool = try_get_memory_pool()?;
    let row: Option<String> =
        sqlx::query_scalar("SELECT messages FROM session_messages WHERE session_id = ?")
            .bind(&session_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;
    Ok(row)
}

// ── 1-F: Outcome signal collector ────────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct OutcomeCheckResult {
    pub checked: u32,
    pub confirmed: u32,
    pub regressed: u32,
}

/// Check sessions older than 24h with outcome='unknown'.
/// Signals: did cargo check pass in a subsequent session? Were the agent's files
/// later reverted by a human git commit? Did the user open a follow-up session?
/// This is called at app startup (fire-and-forget).
#[tauri::command]
pub async fn check_pending_outcomes(workspace_path: String) -> Result<OutcomeCheckResult, String> {
    let pool = try_get_memory_pool()?;
    let now = chrono::Utc::now();
    let cutoff = (now - chrono::Duration::hours(24)).to_rfc3339();

    // Find sessions older than 24h with unknown outcome for this workspace
    let rows = sqlx::query(
        "SELECT session_id, files_modified, date FROM session_summaries
         WHERE workspace_path = ? AND outcome = 'unknown' AND created_at < ?
         LIMIT 20",
    )
    .bind(&workspace_path)
    .bind(&cutoff)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut checked = 0u32;
    let mut confirmed = 0u32;
    let mut regressed = 0u32;
    let now_str = now.to_rfc3339();

    for row in &rows {
        let session_id: String = row.try_get("session_id").unwrap_or_default();
        let files_json: String = row.try_get("files_modified").unwrap_or_default();
        let date: String = row.try_get("date").unwrap_or_default();
        let files: Vec<String> = serde_json::from_str(&files_json).unwrap_or_default();

        checked += 1;

        // Signal 1: Check if a follow-up session exists on this workspace after this session
        let follow_up_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM session_summaries
             WHERE workspace_path = ? AND date > ? AND session_id != ?",
        )
        .bind(&workspace_path)
        .bind(&date)
        .bind(&session_id)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        // Signal 2: Check for CARGO_CHECK pass event after this session
        let cargo_pass: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_event_ledger
             WHERE event_type = 'CARGO_CHECK' AND created_at > ?
             AND payload LIKE '%PASS%'
             LIMIT 1",
        )
        .bind(&date)
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        // Determine outcome
        let outcome = if cargo_pass > 0 || follow_up_count > 0 {
            confirmed += 1;
            if follow_up_count > 0 && cargo_pass == 0 {
                "followed_up"
            } else {
                "confirmed"
            }
        } else if !files.is_empty() {
            // Check git log for reverts of our files (simple heuristic)
            let git_revert = check_git_revert(&workspace_path, &files, &date).await;
            if git_revert {
                regressed += 1;
                "regressed"
            } else {
                "unknown"
            }
        } else {
            "unknown"
        };

        if outcome != "unknown" {
            let _ = sqlx::query("UPDATE session_summaries SET outcome = ? WHERE session_id = ?")
                .bind(outcome)
                .bind(&session_id)
                .execute(pool)
                .await;

            // Log to ledger
            let _ = append_ledger_event(
                Some(&session_id),
                if outcome == "confirmed" || outcome == "followed_up" {
                    "OUTCOME_CONFIRMED"
                } else {
                    "OUTCOME_REGRESSION"
                },
                Some(serde_json::json!({ "outcome": outcome, "checked_at": now_str })),
            )
            .await;
        }
    }

    Ok(OutcomeCheckResult {
        checked,
        confirmed,
        regressed,
    })
}

async fn check_git_revert(workspace_path: &str, files: &[String], since_date: &str) -> bool {
    // Run `git log --oneline --since=DATE -- FILES` and check for "revert" in commit messages
    // AGCAT-2: Validate workspace_path is a real directory before using as current_dir
    if files.is_empty() {
        return false;
    }
    if !std::path::Path::new(workspace_path).is_dir() {
        return false;
    }
    let since_arg = format!("--since={since_date}");
    let file_args: Vec<&str> = files.iter().take(5).map(|f| f.as_str()).collect();
    let mut args = vec!["log", "--oneline", &since_arg, "--"];
    args.extend_from_slice(&file_args);
    let mut git_cmd = tokio::process::Command::new("git");
    #[cfg(windows)]
    {
        git_cmd.creation_flags(0x0800_0000);
    }
    let out = git_cmd
        .current_dir(workspace_path)
        .args(&args)
        .output()
        .await;
    match out {
        Ok(o) => {
            let text = String::from_utf8_lossy(&o.stdout).to_lowercase();
            text.contains("revert") || text.contains("rollback") || text.contains("undo")
        }
        Err(_) => false,
    }
}

// ── 1-A: Debate outcome storage ───────────────────────────────────────────────

#[derive(serde::Deserialize)]
pub struct DebateOutcomeInput {
    pub session_id: String,
    pub model_a: String,
    pub model_b: String,
    pub claims: Vec<DebateClaimInput>,
}

#[derive(serde::Deserialize)]
pub struct DebateClaimInput {
    pub claim_text: String,
    pub outcome: String, // 'upheld' | 'revised' | 'withdrawn' | 'disproved'
    pub revision_note: Option<String>,
}

#[tauri::command]
pub async fn store_debate_outcome(input: DebateOutcomeInput) -> Result<(), String> {
    let pool = try_get_memory_pool()?;
    let now = chrono::Utc::now().to_rfc3339();

    for claim in &input.claims {
        let id = uuid::Uuid::new_v4().to_string();
        let _ = sqlx::query(
            "INSERT INTO debate_outcomes
               (id, session_id, model_a, model_b, claim_text, outcome, revision_note, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&input.session_id)
        .bind(&input.model_a)
        .bind(&input.model_b)
        .bind(&claim.claim_text)
        .bind(&claim.outcome)
        .bind(&claim.revision_note)
        .bind(&now)
        .execute(pool)
        .await;

        // Upheld claims → auto-promote to long_term_lessons at 0.85 confidence
        if claim.outcome == "upheld" {
            let lid = uuid::Uuid::new_v4().to_string();
            let lesson = format!("[Debate-validated] {}", claim.claim_text);
            let _ = sqlx::query(
                "INSERT OR IGNORE INTO long_term_lessons
                   (id, lesson, source_session, times_confirmed, times_contradicted,
                    confidence_score, files_relevant, last_validated, created_at, active)
                 VALUES (?, ?, ?, 2, 0, 0.85, NULL, ?, ?, 1)",
            )
            .bind(&lid)
            .bind(&lesson)
            .bind(&input.session_id)
            .bind(&now)
            .bind(&now)
            .execute(pool)
            .await;

            // Log to ledger
            let _ = append_ledger_event(
                Some(&input.session_id),
                "OUTCOME_CONFIRMED",
                Some(serde_json::json!({
                    "type": "debate_upheld",
                    "claim": claim.claim_text,
                    "model_a": input.model_a,
                    "model_b": input.model_b,
                })),
            )
            .await;
        } else if claim.outcome == "disproved" || claim.outcome == "withdrawn" {
            let _ = append_ledger_event(
                Some(&input.session_id),
                "OUTCOME_REGRESSION",
                Some(serde_json::json!({
                    "type": format!("debate_{}", claim.outcome),
                    "claim": claim.claim_text,
                })),
            )
            .await;
        }
    }

    Ok(())
}

// ── 1-E: Post-session retrospective ──────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct RetrospectiveResult {
    pub text: String,
    pub file_path: String,
}

/// Save a retrospective to .more_ai/retrospectives/YYYY-MM-DD_HH-MM.md
pub async fn save_retrospective(
    workspace_path: &str,
    text: &str,
) -> Result<RetrospectiveResult, String> {
    let now = chrono::Utc::now();
    let name = now.format("%Y-%m-%d_%H-%M").to_string();
    let sep = if workspace_path.contains('/') && !workspace_path.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let dir = format!("{workspace_path}{sep}.more_ai{sep}retrospectives");
    let file = format!("{dir}{sep}{name}.md");

    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(&file, text).map_err(|e| e.to_string())?;

    Ok(RetrospectiveResult {
        text: text.to_string(),
        file_path: file,
    })
}

/// Get the most recent retrospective file for this workspace.
#[tauri::command]
pub async fn get_latest_retrospective(
    workspace_path: String,
) -> Result<Option<RetrospectiveResult>, String> {
    let sep = if workspace_path.contains('/') && !workspace_path.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let dir = format!("{workspace_path}{sep}.more_ai{sep}retrospectives");
    let path = std::path::Path::new(&dir);
    if !path.is_dir() {
        return Ok(None);
    }

    let mut entries: Vec<_> = std::fs::read_dir(path)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map(|x| x == "md").unwrap_or(false))
        .collect();

    entries.sort_by_key(|e| std::cmp::Reverse(e.file_name()));

    if let Some(entry) = entries.first() {
        let file_path = entry.path().to_string_lossy().to_string();
        let text = std::fs::read_to_string(&entry.path()).map_err(|e| e.to_string())?;
        Ok(Some(RetrospectiveResult { text, file_path }))
    } else {
        Ok(None)
    }
}

// ── 3-B: HTML session export ──────────────────────────────────────────────────

#[tauri::command]
pub async fn export_session_html(session_id: String) -> Result<String, String> {
    let pool = try_get_memory_pool()?;

    // Get summary
    let summary_row = sqlx::query(
        "SELECT date, task, model, turn_count, tool_call_count, sync_score,
                momentum_score, audit_quality, outcome, key_findings, files_modified
         FROM session_summaries WHERE session_id = ?",
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let Some(row) = summary_row else {
        return Err(format!("Session {session_id} not found"));
    };

    let date: String = row.try_get("date").unwrap_or_default();
    let task: String = row.try_get("task").unwrap_or_default();
    let model: String = row.try_get("model").unwrap_or_default();
    let turns: i64 = row.try_get("turn_count").unwrap_or(0);
    let tools: i64 = row.try_get("tool_call_count").unwrap_or(0);
    let sync: i64 = row.try_get("sync_score").unwrap_or(0);
    let momentum: i64 = row.try_get("momentum_score").unwrap_or(0);
    let audit_q: i64 = row.try_get("audit_quality").unwrap_or(0);
    let outcome: String = row.try_get("outcome").unwrap_or_default();
    let findings_json: String = row.try_get("key_findings").unwrap_or_default();
    let findings: Vec<String> = serde_json::from_str(&findings_json).unwrap_or_default();

    // Get messages
    let msgs_json: Option<String> =
        sqlx::query_scalar("SELECT messages FROM session_messages WHERE session_id = ?")
            .bind(&session_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?
            .flatten();

    // Build HTML
    let findings_html = if findings.is_empty() {
        "<p style='color:#888'>No notes recorded in this session.</p>".to_string()
    } else {
        findings
            .iter()
            .map(|f| format!("<li>{}</li>", html_escape(f)))
            .collect::<Vec<_>>()
            .join("\n")
    };

    let outcome_color = match outcome.as_str() {
        "confirmed" => "#4ade80",
        "regressed" => "#f87171",
        "followed_up" => "#60a5fa",
        _ => "#9ca3af",
    };
    let outcome_label = match outcome.as_str() {
        "confirmed" => "✅ Confirmed working",
        "regressed" => "⚠ Possibly regressed",
        "followed_up" => "🔄 Followed up",
        _ => "❓ Unknown",
    };

    let messages_section = if let Some(ref msgs) = msgs_json {
        let msgs_val: Vec<serde_json::Value> = serde_json::from_str(msgs).unwrap_or_default();
        let mut html = String::from("<div class='messages'>");
        for msg in &msgs_val {
            let role = msg["role"].as_str().unwrap_or("unknown");
            let content = msg["content"].as_str().unwrap_or("");
            if role == "user" && !content.is_empty() {
                html.push_str(&format!(
                    "<div class='msg msg-user'><span class='msg-role'>You</span><div class='msg-body'>{}</div></div>",
                    html_escape(content)
                ));
            } else if role == "assistant" {
                let text = if content.is_empty() {
                    // Anthropic format: extract text blocks
                    msg["content"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter(|b| b["type"].as_str() == Some("text"))
                                .filter_map(|b| b["text"].as_str())
                                .collect::<Vec<_>>()
                                .join("\n\n")
                        })
                        .unwrap_or_default()
                } else {
                    content.to_string()
                };
                if !text.is_empty() {
                    html.push_str(&format!(
                        "<div class='msg msg-agent'><span class='msg-role'>Agent</span><div class='msg-body'>{}</div></div>",
                        html_escape(&text)
                    ));
                }
            }
        }
        html.push_str("</div>");
        html
    } else {
        "<p style='color:#888;font-style:italic'>Full conversation not available for this session.</p>".to_string()
    };

    let html = format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>More AI Session — {date}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
         background:#0f172a; color:#e2e8f0; margin:0; padding:24px; }}
  .header {{ border-bottom:1px solid #334155; padding-bottom:16px; margin-bottom:24px; }}
  h1 {{ font-size:20px; color:#f1f5f9; margin:0 0 8px; }}
  .meta {{ display:flex; gap:16px; flex-wrap:wrap; margin-top:8px; }}
  .meta span {{ font-size:12px; color:#94a3b8; }}
  .meta strong {{ color:#e2e8f0; }}
  .scores {{ display:flex; gap:12px; margin:16px 0; }}
  .score-pill {{ padding:4px 12px; border-radius:12px; font-size:12px; font-weight:600; }}
  .section-title {{ font-size:14px; color:#94a3b8; text-transform:uppercase; letter-spacing:0.08em;
                    margin:24px 0 8px; border-top:1px solid #1e293b; padding-top:12px; }}
  ul {{ margin:0; padding-left:20px; }}
  li {{ margin:4px 0; font-size:13px; line-height:1.5; }}
  .messages {{ margin-top:8px; }}
  .msg {{ margin:12px 0; padding:12px 16px; border-radius:8px; }}
  .msg-user {{ background:#1e3a5f; border-left:3px solid #3b82f6; }}
  .msg-agent {{ background:#1e2a1e; border-left:3px solid #22c55e; }}
  .msg-role {{ font-size:11px; font-weight:700; text-transform:uppercase;
               letter-spacing:0.08em; color:#94a3b8; display:block; margin-bottom:6px; }}
  .msg-body {{ font-size:13px; line-height:1.6; white-space:pre-wrap; }}
  .outcome-badge {{ display:inline-block; padding:3px 10px; border-radius:10px;
                    font-size:12px; font-weight:600; color:#0f172a; }}
  footer {{ margin-top:40px; padding-top:16px; border-top:1px solid #1e293b;
            font-size:11px; color:#475569; text-align:center; }}
</style>
</head>
<body>
<div class="header">
  <h1>More AI Agent Session — {date}</h1>
  <div class="meta">
    <span><strong>Model:</strong> {model}</span>
    <span><strong>Turns:</strong> {turns}</span>
    <span><strong>Tool Calls:</strong> {tools}</span>
    <span><strong>Outcome:</strong> <span class="outcome-badge" style="background:{outcome_color}">{outcome_label}</span></span>
  </div>
  <div class="scores">
    <span class="score-pill" style="background:#1e3a5f;color:#93c5fd">Sync {sync}/100</span>
    <span class="score-pill" style="background:#1a2e1a;color:#86efac">Momentum {momentum}/100</span>
    {audit_section}
  </div>
</div>
<div class="section-title">Task</div>
<p style="font-size:14px;line-height:1.6">{task_escaped}</p>
<div class="section-title">Agent Notes ({findings_count})</div>
<ul>{findings_html}</ul>
<div class="section-title">Conversation</div>
{messages_section}
<footer>Exported from More AI — {date}</footer>
</body>
</html>"#,
        date = html_escape(&date),
        model = html_escape(&model),
        turns = turns,
        tools = tools,
        sync = sync,
        momentum = momentum,
        outcome_color = outcome_color,
        outcome_label = outcome_label,
        audit_section = if audit_q > 0 {
            format!("<span class=\"score-pill\" style=\"background:#2d1f00;color:#fbbf24\">Audit {}/10</span>", audit_q)
        } else {
            String::new()
        },
        task_escaped = html_escape(&task),
        findings_count = findings.len(),
        findings_html = findings_html,
        messages_section = messages_section,
    );

    Ok(html)
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
