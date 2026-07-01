// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// Legacy clippy debt is allowlisted so `cargo clippy -- -D warnings` remains a
// useful regression gate for unsuppressed warnings introduced by remediation work.
#![allow(
    clippy::assertions_on_constants,
    clippy::assign_op_pattern,
    clippy::bind_instead_of_map,
    clippy::collapsible_if,
    clippy::collapsible_match,
    clippy::collapsible_str_replace,
    clippy::derivable_impls,
    clippy::doc_lazy_continuation,
    clippy::doc_overindented_list_items,
    clippy::explicit_auto_deref,
    clippy::format_in_format_args,
    clippy::get_first,
    clippy::if_same_then_else,
    clippy::implicit_saturating_sub,
    clippy::io_other_error,
    clippy::len_zero,
    clippy::let_and_return,
    clippy::let_underscore_future,
    clippy::manual_checked_ops,
    clippy::manual_clamp,
    clippy::manual_contains,
    clippy::manual_div_ceil,
    clippy::manual_find,
    clippy::manual_inspect,
    clippy::manual_is_multiple_of,
    clippy::manual_pattern_char_comparison,
    clippy::manual_range_contains,
    clippy::manual_range_patterns,
    clippy::manual_split_once,
    clippy::manual_strip,
    clippy::map_identity,
    clippy::match_result_ok,
    clippy::needless_borrow,
    clippy::needless_borrows_for_generic_args,
    clippy::needless_lifetimes,
    clippy::needless_range_loop,
    clippy::needless_return,
    clippy::new_without_default,
    clippy::only_used_in_recursion,
    clippy::option_map_unit_fn,
    clippy::ptr_arg,
    clippy::redundant_closure,
    clippy::redundant_field_names,
    clippy::redundant_guards,
    clippy::redundant_pattern_matching,
    clippy::regex_creation_in_loops,
    clippy::result_large_err,
    clippy::should_implement_trait,
    clippy::single_char_add_str,
    clippy::single_match,
    clippy::too_many_arguments,
    clippy::type_complexity,
    clippy::unnecessary_cast,
    clippy::unnecessary_lazy_evaluations,
    clippy::unnecessary_map_or,
    clippy::unnecessary_min_or_max,
    clippy::unnecessary_sort_by,
    clippy::unwrap_or_default,
    clippy::useless_conversion,
    clippy::useless_format,
    clippy::while_let_loop,
    clippy::wildcard_in_or_patterns
)]
//! lib.rs — More AI by Trier OS — Tauri Application Entry Point
//! =============================================================
//! This is the Rust crate root. It wires together the app and is the only
//! place that touches Tauri's builder API.
//!
//! BOOTSTRAP SEQUENCE (inside `run()`)
//! -------------------------------------
//! 1. WebView2 GPU flags are set (Windows only) before the WebView starts.
//! 2. `tauri::Builder::default()` registers plugins (opener, dialog).
//! 3. `.setup()` runs synchronously on the main thread; async init is done
//!    via `block_on` so all managed state is ready before the first command arrives:
//!    a. `EngineState`, `AntigravityState`, `ExtractorState`, `VoiceTrainerState`
//!       are managed first (no DB dependency).
//!    b. `db::init_db` opens (or creates) the SQLite file and runs all pending
//!       migrations via `sqlx::migrate!`. On failure the process exits — there is
//!       no meaningful app without a DB.
//!    c. `AppState { pool }` is managed after a successful DB init.
//!    d. Background workers are started: health poller, telemetry poller,
//!       Ollama watchdog, and a one-shot zombie port checker (3 s delay).
//! 4. `.invoke_handler(tauri::generate_handler![...])` registers every Rust function
//!    callable from the TypeScript frontend via `invoke("command_name", args)`.
//!    Adding a new command requires BOTH implementing it in `commands/` AND listing
//!    it here — the macro does not auto-discover.
//!
//! DATABASE MIGRATION PATTERN
//! ---------------------------
//! `db::init_db` calls `sqlx::migrate!("../migrations")` which applies all
//! `migrations/NNNN_*.sql` files in order, skipping ones already recorded in
//! `_sqlx_migrations`. New columns/tables always go in a new numbered migration file;
//! never edit existing migration files.
//!
//! ANTIGRAVITY GATE
//! -----------------
//! Before any `execute_prompt` or `retry_prompt` call is processed, the engine
//! validates an antigravity compliance proof. The frontend first calls
//! `issue_antigravity_challenge` to obtain a nonce tied to the session, then
//! embeds a signed `ANTIGRAVITY_COMPLIANCE` block in the execute request.
//! The backend verifies the nonce matches, the MoreAI Governance.md hash is current,
//! and the challenge hasn't expired (60 s TTL). This rejects responses that
//! would waste tokens without producing concrete artifacts — the mechanism
//! forces the model to acknowledge the efficiency contract before each execution.
//!
//! -- MANAGED STATE --
//!   AppState.pool — SqlitePool, available to all commands via
//!                   tauri::State<'_, AppState>

pub mod adapters;
pub mod agent_kernel;
pub mod agent_memory;
pub mod antigravity_gate;
pub mod api_catalog;
pub mod calibration;
#[cfg(test)]
mod codex_remediation_tests;
pub mod commands;
mod db;
pub mod error;
mod key_store;
#[cfg(test)]
mod lopdf_security_tests;
pub mod maintenance;
pub mod memory;
pub mod model_health;
pub mod operation_status;
pub mod path_boundary;
pub mod phase0_redaction_tests;
pub mod phase0_schema_snapshot;
pub mod phase10_swarm_assignment;
pub mod phase1_probe_classification;
pub mod phase2_credential_resolver;
pub mod phase2_windows_dpapi;
pub mod phase6_execution_gateway;
pub mod provenance_store;
pub mod rolling_summary;
pub mod score_store;
pub mod server_auth; // CAT-5-002: per-session token for Python server auth
pub mod startup;
pub mod swarm_builder;
pub mod telemetry;
pub mod text_utils;
pub mod tls;
pub mod vram_guard;

use sqlx::SqlitePool;
use std::collections::HashMap;
use tauri::{Emitter, Manager};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use tracing::Instrument;

/// Global application shutdown token — AUDIT-CRIT-014.
///
/// Cancelled when the main window receives a `CloseRequested` event.  All
/// long-running background loops MUST `tokio::select!` on this token so they
/// exit cleanly before the Tokio runtime is torn down, rather than being
/// dropped mid-operation.
///
/// One-shot initialisation tasks (catalog seed, pricing refresh, etc.) do NOT
/// need to poll this token — they either complete quickly or are safely
/// interrupted without data loss because SQLite rolls back any open transaction
/// when the process exits.
static SHUTDOWN_TOKEN: std::sync::OnceLock<CancellationToken> = std::sync::OnceLock::new();

/// Returns the process-wide shutdown `CancellationToken`.
///
/// # Usage (in background loops)
/// ```rust,ignore
/// loop {
///     tokio::select! {
///         _ = crate::shutdown_token().cancelled() => break,
///         _ = tokio::time::sleep(Duration::from_secs(60)) => { /* work */ }
///     }
/// }
/// ```
pub fn shutdown_token() -> &'static CancellationToken {
    SHUTDOWN_TOKEN.get_or_init(CancellationToken::new)
}

#[cfg(test)]
mod shutdown_token_tests {
    /// DS4P-Low-005: Verify shutdown_token initializes without Tauri context and
    /// starts in the non-cancelled state. Catches breaking changes to the shutdown
    /// lifecycle (e.g. accidental early cancel, wrong static initializer).
    #[test]
    fn shutdown_token_initializes_not_cancelled() {
        let token = super::shutdown_token();
        assert!(
            !token.is_cancelled(),
            "shutdown_token should be non-cancelled at initialization"
        );
    }
}

/// Lazily-initialized pool wrapper managed immediately on startup (before DB init
/// completes). Derefs transparently to `SqlitePool`, so existing command code can
/// keep using `State<AppState>` while startup finishes in the background.
///
/// Some release launches can mount the WebView and issue IPC before the main DB is
/// ready. Early callers wait on this readiness gate instead of panicking and taking
/// down the process.
pub struct PoolSlot {
    pool: std::sync::OnceLock<SqlitePool>,
    failure: std::sync::OnceLock<String>,
    ready: std::sync::Mutex<bool>,
    ready_changed: std::sync::Condvar,
}

impl PoolSlot {
    fn new() -> Self {
        PoolSlot {
            pool: std::sync::OnceLock::new(),
            failure: std::sync::OnceLock::new(),
            ready: std::sync::Mutex::new(false),
            ready_changed: std::sync::Condvar::new(),
        }
    }
    /// Called exactly once, after `db::init_db` succeeds.
    pub fn init(&self, pool: SqlitePool) {
        if self.pool.set(pool).is_ok() {
            if let Ok(mut ready) = self.ready.lock() {
                *ready = true;
                self.ready_changed.notify_all();
            }
        }
    }

    /// Called when startup proves the pool cannot be initialized. This wakes any
    /// early IPC calls so the app can stay open on the recovery screen instead
    /// of silently waiting until the readiness timeout.
    pub fn fail(&self, reason: String) {
        let _ = self.failure.set(reason);
        if let Ok(mut ready) = self.ready.lock() {
            *ready = true;
            self.ready_changed.notify_all();
        }
    }

    /// Returns the pool, waiting up to 30 s for DB initialization to complete.
    /// Returns `Err` instead of panicking so callers can surface a user-visible
    /// error via `?` propagation in `#[tauri::command]` handlers.
    pub fn try_pool(&self) -> Result<&SqlitePool, String> {
        if let Some(pool) = self.pool.get() {
            return Ok(pool);
        }
        if let Some(reason) = self.failure.get() {
            return Err(format!(
                "DB pool unavailable — startup initialization failed: {reason}"
            ));
        }

        let mut ready = self.ready.lock().unwrap_or_else(|e| {
            eprintln!("[More AI] DB pool readiness mutex poisoned; recovering");
            e.into_inner()
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while !*ready {
            let now = std::time::Instant::now();
            if now >= deadline {
                break;
            }
            let wait_for = deadline.saturating_duration_since(now);
            let (guard, _) = self
                .ready_changed
                .wait_timeout(ready, wait_for)
                .unwrap_or_else(|e| {
                    eprintln!(
                        "[More AI] DB pool readiness wait failed after mutex poison; recovering"
                    );
                    e.into_inner()
                });
            ready = guard;
        }
        drop(ready);

        if let Some(reason) = self.failure.get() {
            return Err(format!(
                "DB pool unavailable — startup initialization failed: {reason}"
            ));
        }

        self.pool.get().ok_or_else(|| {
            "DB pool not yet initialized — startup ordering bug; ensure init_db completes before AppState is accessed".to_string()
        })
    }
}

impl std::ops::Deref for PoolSlot {
    type Target = SqlitePool;
    /// Returns a reference to the pool, blocking until ready (max 30 s).
    /// Prefer `try_pool()` in `#[tauri::command]` handlers to get a `Result`
    /// instead of a panic on DB init failure.
    fn deref(&self) -> &SqlitePool {
        self.try_pool()
            .expect("[More AI] DB pool unavailable — see try_pool() error for details")
    }
}

/// Shared database pool injected into every Tauri command handler via `tauri::State<'_, AppState>`.
/// Managed before DB init so commands always see valid state; the pool is populated once
/// `db::init_db` completes. The pool is connection-pool backed (SQLite WAL mode).
pub struct AppState {
    pub pool: PoolSlot,
    // AUDIT-CRIT-007: threed_model_manager and threed_pause_channels removed —
    // 3D/Avatar/Game permanently removed per CLAUDE.md.
    pub memory_pool: PoolSlot,
    pub memory_session_usage: std::sync::Arc<tokio::sync::Mutex<HashMap<String, u32>>>,
    pub active_swarm_roles: std::sync::Arc<tokio::sync::Mutex<HashMap<String, String>>>,
}

// reconcile_provider_enabled_flags was extracted to startup.rs (AUDIT-MED-023).

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // AUDIT-LOW-009: Initialize tracing subscriber so span/event records are visible
    // in stderr. Uses RUST_LOG env var for filtering (e.g. RUST_LOG=warn).
    // Silently ignored if a subscriber is already set (e.g. in tests).
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .try_init();

    // GPU flags are set via tauri.conf.json `additionalBrowserArgs` — do NOT also set
    // WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS here. Both mechanisms apply independently
    // and duplicate/conflicting flags cause STATUS_ACCESS_VIOLATION on startup.

    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(not(test))]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    let builder = builder
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            let app_handle = app.handle().clone();
            crate::startup::append_native_startup_log(
                &app_handle,
                "tauri_setup_entered",
                "Tauri setup started before the React/WebView diagnostics layer is available.",
            );

            // GCAT-4: Open devtools only in debug builds — production stays closed
            #[cfg(debug_assertions)]
            if let Some(win) = app_handle.get_webview_window("main") {
                win.open_devtools();
            }

            // Initialize EngineState
            app_handle.manage(commands::engine::EngineState {
                cancel_tokens: Mutex::new(HashMap::new()),
            });

            // Initialize AntigravityState
            app_handle.manage(antigravity_gate::AntigravityState::new());

            // Initialize ExtractorState (Gate 13.1 vocal isolation)
            app_handle.manage(commands::voice_extractor::ExtractorState::new());

            // Initialize VoiceTrainerState (Gate 13.2 voice profile builder)
            app_handle.manage(commands::voice_trainer::VoiceTrainerState::new());

            // Initialize VoiceConverterState (Gate 13.3 voice conversion)
            app_handle.manage(commands::voice_converter::VoiceConverterState::new());

            // Initialize DriverDeployerState (Phase 40 driver compilation)
            app_handle.manage(commands::driver_deployer::DriverDeployerState::new());

            // Initialize DMARC server state
            app_handle.manage(commands::email_reputation::DmarcServerState::new());

            // Initialize Folder Watcher state
            app_handle.manage(commands::folder_watcher_service::WatcherState::new());

            // Initialize VramGuard state
            app_handle.manage(crate::vram_guard::VramGuardState::new());

            // Initialize SwarmRunStateStore
            app_handle.manage(swarm_builder::SwarmRunStateStore::new());

            // Initialize P2P LAN SDP server state + start the server
            let lan_sdp_state = std::sync::Arc::new(tokio::sync::Mutex::new(commands::p2p::lan_server::LanSdpState::new()));
            let lan_sdp_state_task = std::sync::Arc::clone(&lan_sdp_state);
            app_handle.manage(lan_sdp_state);
            tauri::async_runtime::spawn(async move {
                match commands::p2p::lan_server::start_lan_sdp_server(lan_sdp_state_task).await {
                    Ok(port) => eprintln!("[P2P] LAN SDP server listening on port {}", port),
                    Err(e) => eprintln!("[P2P] LAN SDP server failed to start: {}", e),
                }
            });

            // Initialize P2P DiscoveryState
            app_handle.manage(std::sync::Arc::new(tokio::sync::Mutex::new(commands::p2p::discovery::DiscoveryState::new())));

            // Initialize P2P DhtState
            app_handle.manage(std::sync::Arc::new(tokio::sync::Mutex::new(commands::p2p::discovery::DhtState::new())));

            // Initialize P2P TransportState
            app_handle.manage(std::sync::Arc::new(tokio::sync::Mutex::new(commands::p2p::transport::TransportState::new())));

            // Initialize P2P AudioState
            app_handle.manage(std::sync::Arc::new(tokio::sync::Mutex::new(commands::p2p::audio::AudioState::new())));

            // Initialize AI WebView W1 state (governed WebView2 command surface)
            app_handle.manage(commands::ai_webview::new_shared_state());
            // JS→Rust eval result bridge (W2 DOM inspection commands)
            app_handle.manage(commands::ai_webview::new_eval_callback_state());

            // Initialize CLI Bus state (Phase 1 — Internal Agent CLI Fabric)
            app_handle.manage(commands::cli_bus::CLIBusState::new());

            // Initialize Operator Terminal state (Phase 2 — WebSocket bridge on port 7876)
            app_handle.manage(commands::cli_operator::OperatorTerminalState::new());

            // Initialize MCP Server state (Phase 3A — More AI MCP Server on port 7875)
            app_handle.manage(commands::mcp_server::McpServerState::new());
            app_handle.manage(commands::terminal::TerminalCommandState::new());

            // Agent inject queue — per-session message injection for running loops
            app_handle.manage(commands::agent_tools::AgentInjectState::new());
            // Agent cancel flags — per-session stop button support
            // C2: COE ambient workspace context store — updated by frontend, read each turn
            app_handle.manage(commands::agent_tools::WorkspaceContextStore::new());
            // J1: Session tool registry — per-session dynamic tool authoring (define_session_tool)
            app_handle.manage(commands::agent_tools::SessionToolState::new());
            // 2-D: Per-file write confirmation state
            app_handle.manage(commands::agent_tools::WriteConfirmState::new());
            // Resumable command approvals
            app_handle.manage(commands::agent_tools::CmdApprovalState::new());
            // Shared governed execution kernel — cancel registry
            app_handle.manage(agent_kernel::KernelCancelRegistry::new());

            // 4-A: LSP client state — must be managed or lsp_* commands panic
            app_handle.manage(commands::lsp_client::LspClientState::new());
            // 4-C-2: Agent orchestrator in-memory session state
            app_handle.manage(commands::agent_orchestrator::OrchestratorState::new());

            // AppState is managed immediately so commands never see "state not managed".
            // The pool slot is empty until db::init_db completes (< 500 ms in practice;
            // the frontend takes 2+ s to mount, so the slot is always populated before
            // any command can be invoked).
            app_handle.manage(AppState {
                pool: PoolSlot::new(),
                // AUDIT-CRIT-007: threed_model_manager / threed_pause_channels removed
                memory_pool: PoolSlot::new(),
                memory_session_usage: std::sync::Arc::new(tokio::sync::Mutex::new(HashMap::new())),
                active_swarm_roles: std::sync::Arc::new(tokio::sync::Mutex::new(HashMap::new())),
            });

            // ── WebView2 microphone permission grant ───────────────────────────────
            // Mic access for getUserMedia is granted through Windows Privacy Settings.
            // The app surfaces "Open Windows Mic Privacy Settings" in VCC → Audio Test
            // when getUserMedia returns NotAllowedError.  No unsafe COM handler needed;
            // the previous async COM approach caused a WebView2 renderer crash due to
            // the PermissionRequested double-fire race (handler registered 2 s after the
            // first getUserMedia call, which WebView2 had already resolved internally).
            // ── removed 2026-05-26 ─────────────────────────────────────────────────

            // IMPORTANT: DB init must NOT block the main thread via block_on.
            // setup() runs on the main UI thread, which is also the COM STA message loop
            // that WebView2 needs to complete CreateCoreWebView2ControllerAsync. Blocking
            // it prevents the COM callback from firing, leaving the controller at a sentinel
            // value (0x1) that crashes on the first put_Bounds call (window drag / resize).
            tauri::async_runtime::spawn(async move {
                // Initialize keys.db first — independent of main DB migrations.
                // On failure, log and continue; main DB is still usable without keys.
                crate::startup::append_native_startup_log(
                    &app_handle,
                    "async_startup_entered",
                    "Native async startup tasks began.",
                );
                let startup_started = std::time::Instant::now();
                match db::init_keys_db(&app_handle).await {
                    Ok(keys_pool) => {
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "keys_db_ready",
                            &format!("keys.db initialized after {} ms.", startup_started.elapsed().as_millis()),
                        );
                        key_store::set_keys_pool(keys_pool);
                        println!("[More AI] Keys database initialized successfully");
                        match key_store::migrate_legacy_keys_to_dpapi().await {
                            Ok(0) => {
                                crate::startup::append_native_startup_log(
                                    &app_handle,
                                    "keys_dpapi_migration_ok",
                                    "No isolated legacy keys needed DPAPI migration.",
                                );
                            }
                            Ok(count) => {
                                crate::startup::append_native_startup_log(
                                    &app_handle,
                                    "keys_dpapi_migration_ok",
                                    &format!("Rewrapped {count} isolated key(s) with Windows DPAPI."),
                                );
                                println!("[More AI] Rewrapped {count} isolated key(s) with Windows DPAPI");
                            }
                            Err(e) => {
                                key_store::record_health_warning(format!("DPAPI key migration failed: {e}"));
                                crate::startup::append_native_startup_log(
                                    &app_handle,
                                    "keys_dpapi_migration_warning",
                                    &format!("DPAPI key migration failed: {e}"),
                                );
                                eprintln!("[More AI] WARNING: DPAPI key migration failed: {e}");
                            }
                        }
                    }
                    Err(e) => {
                        key_store::record_init_error(e.clone());
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "keys_db_warning",
                            &format!("keys.db initialization failed but startup can continue: {e}"),
                        );
                        eprintln!("[More AI] WARNING: Keys database initialization failed: {e}");
                    }
                }
                let _ = app_handle.emit("more-ai:key-store-health", key_store::key_store_health());

                match db::init_memory_db(&app_handle).await {
                    Ok(mem_pool) => {
                        app_handle.state::<AppState>().memory_pool.init(mem_pool);
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "memory_db_ready",
                            &format!("operational_memory.db initialized after {} ms.", startup_started.elapsed().as_millis()),
                        );
                        println!("[More AI] Memory database initialized successfully");
                    }
                    Err(e) => {
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "memory_db_warning",
                            &format!("operational_memory.db initialization failed but startup can continue: {e}"),
                        );
                        eprintln!("[More AI] WARNING: Memory database initialization failed: {e}");
                    }
                }

                match score_store::init_score_db(&app_handle).await {
                    Ok(score_pool) => {
                        score_store::set_score_pool(score_pool);
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "score_db_ready",
                            &format!("model_scores.db initialized after {} ms.", startup_started.elapsed().as_millis()),
                        );
                        println!("[More AI] Score database initialized successfully");
                    }
                    Err(e) => {
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "score_db_warning",
                            &format!("model_scores.db initialization failed but startup can continue: {e}"),
                        );
                        eprintln!("[More AI] WARNING: Score database initialization failed: {e}");
                    }
                }

                match provenance_store::init_provenance_db(&app_handle).await {
                    Ok(prov_pool) => {
                        provenance_store::set_provenance_pool(prov_pool);
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "provenance_db_ready",
                            &format!("provenance.db initialized after {} ms.", startup_started.elapsed().as_millis()),
                        );
                        println!("[More AI] Provenance database initialized successfully");
                    }
                    Err(e) => {
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "provenance_db_warning",
                            &format!("provenance.db initialization failed but startup can continue: {e}"),
                        );
                        eprintln!("[More AI] WARNING: Provenance database initialization failed: {e}");
                    }
                }

                match agent_memory::init_agent_memory_db(&app_handle).await {
                    Ok(mem_pool) => {
                        agent_memory::set_memory_pool(mem_pool);
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "agent_memory_db_ready",
                            &format!("agent_memory.db initialized after {} ms.", startup_started.elapsed().as_millis()),
                        );
                        println!("[More AI] Agent memory database initialized successfully");
                    }
                    Err(e) => {
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "agent_memory_db_warning",
                            &format!("agent_memory.db initialization failed but startup can continue: {e}"),
                        );
                        eprintln!("[More AI] WARNING: Agent memory database initialization failed: {e}");
                    }
                }

                crate::startup::append_native_startup_log(
                    &app_handle,
                    "main_db_start",
                    "Opening main database and running migrations.",
                );
                match db::init_db(&app_handle).await {
                    Ok(pool) => {
                        // One-time migration: copy existing keys from main DB → keys.db
                        key_store::migrate_keys_from_main(&pool).await;
                        match key_store::migrate_legacy_keys_to_dpapi().await {
                            Ok(0) => {
                                crate::startup::append_native_startup_log(
                                    &app_handle,
                                    "imported_keys_dpapi_migration_ok",
                                    "No imported legacy keys needed DPAPI migration.",
                                );
                            }
                            Ok(count) => {
                                crate::startup::append_native_startup_log(
                                    &app_handle,
                                    "imported_keys_dpapi_migration_ok",
                                    &format!("Rewrapped {count} imported key(s) with Windows DPAPI."),
                                );
                                println!("[More AI] Rewrapped {count} imported key(s) with Windows DPAPI");
                            }
                            Err(e) => {
                                key_store::record_health_warning(format!("Imported-key DPAPI migration failed: {e}"));
                                crate::startup::append_native_startup_log(
                                    &app_handle,
                                    "imported_keys_dpapi_migration_warning",
                                    &format!("Imported-key DPAPI migration failed: {e}"),
                                );
                                eprintln!("[More AI] WARNING: imported-key DPAPI migration failed: {e}");
                            }
                        }
                        let _ = app_handle.emit("more-ai:key-store-health", key_store::key_store_health());

                        app_handle.state::<AppState>().pool.init(pool.clone());
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "main_db_ready",
                            &format!(
                                "Main database initialized and migrations completed after {} ms.",
                                startup_started.elapsed().as_millis()
                            ),
                        );
                        println!("[More AI] Database initialized successfully");

                        // D2: Seed default shell skills if table is empty
                        let pool_for_skills = pool.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = commands::shell_skill_registry::seed_default_skills(&pool_for_skills).await {
                                eprintln!("[More AI] Shell skill seeding failed: {e}");
                            }
                        });

                        // D3: Replay unread briefings from DB into conductor queue
                        let pool_for_briefings = pool.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = commands::dugbee_briefing_bus::load_unread_briefings_to_queue(&pool_for_briefings).await {
                                eprintln!("[More AI] Briefing bus startup replay failed: {e}");
                            }
                        });

                        // D5: Wire Work Assist module pool for pool-free voice invocations
                        commands::work_assist::init_module_pool(pool.clone());

                        // D10: Wire Ambient Context module pool for pool-free "catch me up" voice intents
                        commands::ambient_context::init_module_pool(pool.clone());

                        // COE-4: Wire COE session module pool for pool-free turn logging
                        commands::coe_session::init_module_pool(pool.clone());

                        // DugBee Brain: restore saved default brain (or auto-select Claude/ChatGPT)
                        // Must run after keys.db is ready (above) so key detection works.
                        {
                            let pool_for_brain = pool.clone();
                            tauri::async_runtime::spawn(async move {
                                commands::dugbee_brain::restore_default_brain_on_startup(&pool_for_brain).await;
                            });
                        }

                        commands::health::start_health_poller(app_handle.clone(), pool.clone());
                        telemetry::start_telemetry_poller(app_handle.clone());

                        let pool_clone = pool.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = crate::maintenance::run_session_state_transitions(&pool_clone).await;
                        }.instrument(tracing::info_span!("startup::session_state_transitions")));
                        // Watchdog removed — Ollama must be started explicitly by the user.
                        // Auto-restart was causing race conditions when adding models.

                        // Warm the repo index on startup so agents have immediate access.
                        // Runs in background — does not block app launch.
                        {
                            let pool_for_index = pool.clone();
                            tauri::async_runtime::spawn(async move {
                                let root = std::env::current_dir()
                                    .map(|p| p.to_string_lossy().to_string())
                                    .unwrap_or_else(|_| ".".to_string());
                                let _ = commands::repo_index::run_index_repo_background(root, pool_for_index).await;
                            }.instrument(tracing::info_span!("startup::repo_index")));
                        }
                        commands::governance_pack::ensure_governance_file_deployed(&app_handle);
                        // AUDIT-MED-019: Write default swarm_topology.json if not present.
                        // Operators can edit this file to customise swarm roles without recompiling.
                        swarm_builder::ensure_topology_file();
                        let pool_for_gov = pool.clone();
                        tauri::async_runtime::spawn(async move {
                            commands::governance_pack::save_governance_defaults_to_db(&pool_for_gov).await;
                        }.instrument(tracing::info_span!("startup::governance_defaults")));
                        commands::hardware_bridge::launch_hardware_monitor(app_handle.clone(), pool.clone());
                        // Startup cleanup — two-pass kill for stale server processes from a
                        // previous crashed or force-killed run.
                        //
                        // TIMING RATIONALE:
                        //   Pass 1 (immediate): kill stale PIDs before our own services bind.
                        //   Pass 2 (500ms later): retry any ports that survived pass 1.
                        //   Zombie alert (1700ms total): only fire if a port is STILL blocked
                        //   after two kill attempts AND is not held by our own child processes.
                        //   This prevents false positives from our own MCP Server / CLI Operator
                        //   which bind 7875/7876 during startup and would otherwise trip the check.
                        let app_for_cleanup = app_handle.clone();
                        let our_pid = std::process::id();
                        tauri::async_runtime::spawn(async move {
                            tracing::info!("startup::port_cleanup: starting two-pass stale-port eviction");
                            // Ports we never kill: user-managed and our own newly-started services.
                            // MCP Server (7875) and CLI Operator (7876) are auto-started by this
                            // session — if they're occupied after pass 1, they're ours, not zombies.
                            const USER_MANAGED_PORTS: &[u16] = &[11434, 11435];
                            const OWN_SERVICE_PORTS:  &[u16] = &[7875, 7876];

                            // ── Pass 1: kill everything before our servers bind ────────────────
                            let killed1 = commands::port_manager::kill_all_app_ports();
                            if killed1 > 0 {
                                println!("[More AI] Startup cleanup pass 1: evicted {killed1} stale process(es)");
                            }

                            // Wait for OS to release sockets and for our own services to start
                            // (init_mcp_server + init_operator_terminal bind within ~300ms).
                            tokio::time::sleep(std::time::Duration::from_millis(500)).await;

                            // ── Pass 2: retry stubborn ports ──────────────────────────────────
                            let statuses1 = commands::port_manager::check_all_ports();
                            let pass2_ports: Vec<u16> = statuses1.iter()
                                .filter(|s| {
                                    s.in_use
                                    && !USER_MANAGED_PORTS.contains(&s.port)
                                    && !OWN_SERVICE_PORTS.contains(&s.port)
                                    // Skip ports whose PID is our own process or its children
                                    && s.pid.map_or(true, |pid| pid != our_pid)
                                    && commands::port_manager::can_kill_port(s.port, s.pid)
                                })
                                .map(|s| s.port)
                                .collect();

                            if !pass2_ports.is_empty() {
                                println!("[More AI] Startup cleanup pass 2: retrying ports {pass2_ports:?}");
                                for &port in &pass2_ports {
                                    commands::port_manager::kill_port_direct(port);
                                }
                            }

                            // CAT-7-003: Increased from 1200ms to 2500ms so slow-starting
                            // Python processes have time to die before the zombie alert fires.
                            tokio::time::sleep(std::time::Duration::from_millis(2500)).await;

                            // ── Pass 3: force-kill prior-session orphans silently ─────────────
                            // Passes 1 and 2 only kill session-owned processes.  Orphans from a
                            // previous crash reach here.  force_kill_stale_port clears them
                            // without a toast — the user should never see a zombie alert for
                            // their own app's ports just because a prior session didn't clean up.
                            let statuses_pre3 = commands::port_manager::check_all_ports();
                            let pass3_ports: Vec<u16> = statuses_pre3.iter()
                                .filter(|s| {
                                    s.in_use
                                    && !USER_MANAGED_PORTS.contains(&s.port)
                                    && !OWN_SERVICE_PORTS.contains(&s.port)
                                    && s.pid.map_or(true, |pid| pid != our_pid)
                                })
                                .map(|s| s.port)
                                .collect();

                            if !pass3_ports.is_empty() {
                                println!("[More AI] Startup cleanup pass 3: force-killing prior-session orphans on {pass3_ports:?}");
                                for &port in &pass3_ports {
                                    commands::port_manager::force_kill_stale_port(port);
                                }
                                // Brief wait for OS to release sockets
                                tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                            }

                            // ── Final check: alert only for genuinely stuck ports ─────────────
                            let statuses2 = commands::port_manager::check_all_ports();
                            let still_blocked: Vec<u16> = statuses2.iter()
                                .filter(|s| {
                                    s.in_use
                                    && !USER_MANAGED_PORTS.contains(&s.port)
                                    && !OWN_SERVICE_PORTS.contains(&s.port)
                                    && s.pid.map_or(true, |pid| pid != our_pid)
                                })
                                .map(|s| s.port)
                                .collect();

                            if still_blocked.is_empty() {
                                if killed1 > 0 {
                                    let _ = app_for_cleanup.emit("services:log", serde_json::json!({
                                        "msg": "Startup: all stale server processes cleared successfully."
                                    }));
                                }
                            } else {
                                eprintln!("[More AI] WARNING: ports still blocked after 2 kill passes: {still_blocked:?}");
                                let _ = app_for_cleanup.emit("services:zombie_alert",
                                    serde_json::json!({ "ports": still_blocked }));
                            }
                        });
                        // AUDIT-MED-023: Startup lifecycle extracted to startup.rs.
                        // Phase 1: fire-and-forget seeding tasks (catalog, pricing, keys, health).
                        crate::startup::spawn_seeding_tasks(pool.clone(), app_handle.clone());

                        // Browser server — 3-second delayed start (distinct from browser_cli mesh init).
                        // Browser server is intentionally lazy-started by the browser
                        // feature. Starting a dropped Python helper at app launch
                        // causes false positives in EDR/antivirus products.

                        // Bee TTS server: start immediately so DugBee's polished voice is ready
                        // before the first spoken startup response.
                        // Downloads Piper binary + voice model on first run (~100 MB total).
                        let app_for_bee_tts      = app_handle.clone();
                        let app_for_bee_watchdog = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = commands::bee_tts::start_bee_tts_server(app_for_bee_tts).await {
                                eprintln!("[More AI] Bee TTS server failed to start: {e}");
                            }
                        });
                        // Bee TTS watchdog — polls every 30 s; auto-restarts if the server dies.
                        tauri::async_runtime::spawn(async move {
                            commands::bee_tts::bee_tts_watchdog(app_for_bee_watchdog).await;
                        });

                        // Ollama watchdog — polls /api/tags every 30 s; auto-recovers crashes.
                        commands::ollama_server::start_ollama_watchdog(app_handle.clone());

                        // BitNet watchdog — polls /health every 30 s; auto-recovers llama-server crashes.
                        commands::bitnet_server::start_bitnet_watchdog(app_handle.clone());

                        // Phase 3: CLI Bus, Operator Terminal, MCP Server, Mesh Router, Browser CLI.
                        crate::startup::spawn_server_init(pool.clone(), app_handle.clone());

                        // Phase 2: long-lived background loops (invariant scanner + runtime watchdog).
                        crate::startup::spawn_invariant_scanner(pool.clone());
                        crate::startup::spawn_runtime_watchdog(pool.clone(), app_handle.clone());

                        // Pipeline execution bridge — picks up approved runs and dispatches steps.
                        crate::startup::spawn_pipeline_executor(pool.clone(), app_handle.clone());

                        // DugBee alarm ticker — fires bee:alarm_fired events on schedule.
                        crate::startup::spawn_alarm_ticker(app_handle.clone());
                        crate::startup::append_native_startup_log(
                            &app_handle,
                            "post_db_startup_spawned",
                            &format!(
                                "Post-database background startup tasks were spawned after {} ms.",
                                startup_started.elapsed().as_millis()
                            ),
                        );

                        // CAT-5-001: Pre-load doc_creator master key into MASTER_KEY cache
                        // so sync encrypt_bytes/decrypt_bytes work without blocking
                        tauri::async_runtime::spawn(async {
                            if let Err(e) = crate::commands::doc_creator::ensure_master_key().await {
                                eprintln!("[More AI] Warning: doc_creator master key init failed: {e}");
                            }
                        });
                    }
                    Err(e) => {
                        eprintln!("[More AI] FATAL: Database initialization failed: {e}");
                        app_handle.state::<AppState>().pool.fail(e.to_string());
                        let _ = app_handle.emit(
                            "more-ai:startup-db-failed",
                            serde_json::json!({
                                "phase": "database migration",
                                "detail": e.to_string(),
                            }),
                        );
                        crate::startup::show_native_startup_recovery_dialog(
                            &app_handle,
                            "More AI Startup Recovery",
                            "database migration",
                            &format!("The main database could not be opened or migrated: {e}"),
                        );
                    }
                }
            });
            Ok(())
        })
        // Every Rust function callable from the TypeScript frontend must be listed here.
        // `tauri::generate_handler!` macro-expands these into the IPC dispatch table.
        // If a command is implemented in Rust but not listed here, `invoke()` on the
        // frontend will return a "command not found" error at runtime.
        .invoke_handler(tauri::generate_handler![
            calibration::estimate_calibration_cost,
            calibration::run_smoke_calibration,
            calibration::get_calibration_scores,
            calibration::get_total_calibration_cost,
            calibration::get_all_trust_labels,
            model_health::ping_model_health,
            model_health::get_model_health_status,
            model_health::ping_all_models_health,
            commands::models::list_models,
            key_store::get_key_store_health,
            commands::benchmark_metrics::refresh_benchmark_metrics,
            commands::models::create_model,
            commands::models::update_model,
            commands::models::set_model_context_override,
            commands::models::delete_model,
            commands::models::delete_provider_models,
            commands::models::clear_all_api_keys,
            commands::models::clear_all_models,
            commands::models::toggle_model_enabled,
            commands::models::test_model_connection,
            commands::models::fetch_available_models,
            commands::models::probe_models,
            commands::enterprise_diagnostics::export_enterprise_diagnostic_bundle,
            commands::models::store_hf_token,
            commands::models::get_hf_token_hint,
            commands::models::clear_hf_token,
            commands::models::list_configured_providers,
            commands::models::apply_known_model_pricing,
            commands::first_run_bootstrap::run_first_run_ai_bootstrap,
            commands::runtime_dependencies::list_runtime_dependency_status,
            commands::easy_swarm::list_bitnet_browser_models,
            commands::easy_swarm::list_bitnet_candidates,
            commands::easy_swarm::check_local_swarm_config,
            commands::easy_swarm::start_local_swarm,
            commands::easy_swarm::stop_local_swarm,
            commands::easy_swarm::resume_local_swarm,
            commands::easy_swarm::start_full_swarm,
            commands::easy_swarm::stop_full_swarm,
            swarm_builder::build_swarm_config,
            swarm_builder::activate_easy_swarm,
            swarm_builder::stop_easy_swarm,
            swarm_builder::restore_vram_lane,
            swarm_builder::get_last_swarm_config,
            swarm_builder::evaluate_lane_correction,
            score_store::get_calibration_recommendations,
            score_store::get_value_ledger_summary,
            commands::engine::execute_prompt,
            commands::engine::estimate_local_prompt_tokens,
            commands::engine::evaluate_boundaries,
            commands::engine::retry_prompt,
            commands::engine::cancel_prompt,
            commands::engine::cancel_model,
            commands::engine::record_correction_event,
            commands::engine::mark_session_gate_passed,
            commands::sessions::get_sessions_by_state,
            commands::sessions::list_sessions,
            commands::sessions::get_session_responses,
            commands::sessions::delete_session,
            commands::sessions::clear_all_sessions,
            commands::sessions::list_conversations,
            commands::sessions::get_conversation_sessions,
            commands::sessions::delete_conversation,
            commands::sessions::get_model_instance_count,
            commands::sessions::set_model_instance_count,
            commands::sessions::export_conversation_md,
            commands::sessions::list_conversations_with_preview,
            commands::fs::read_dir,
            commands::fs::read_file_content,
            commands::fs::read_workspace_image_data_url,
            commands::fs::write_file_content,
            commands::fs::import_workspace_file_base64,
            commands::fs::import_workspace_file_from_path,
            commands::fs::read_conductor_file,
            commands::fs::write_conductor_file,
            commands::fs::delete_conductor_file,
            commands::fs::list_workspace_tree,
            commands::fs::save_text_file,
            commands::fs::save_binary_file,
            commands::fs::collect_workspace_context,
            commands::fs::delete_file,
            commands::fs::reveal_in_explorer,
            commands::fs::rename_file,
            commands::fs::create_dir,
            commands::governance::get_governance_state,
            commands::governance::create_default_governance_folder,
            commands::governance::open_governance_folder_in_os,
            commands::governance::get_model_trust_state,
            commands::metrics::get_metrics_dashboard,
            commands::metrics::get_model_intelligence,
            commands::compression::compress_preview,
            commands::compression::get_compression_summary,
            commands::tasks::parse_workspace_task_list,
            commands::evidence::collect_file_exists,
            commands::evidence::collect_file_changed,
            commands::evidence::collect_build_passed,
            commands::evidence::collect_test_passed,
            commands::evidence::collect_lint_passed,
            commands::verification::evaluate_verification_run,
            commands::verification::guard_task_completion,
            commands::verification::get_pending_verifications,
            commands::verification::submit_human_verification_decision,
            commands::verification::submit_model_verification_decision,
            commands::verification::mark_task_complete,
            antigravity_gate::issue_antigravity_challenge,
            antigravity_gate::validate_antigravity_compliance,
            commands::p2p::generate_bridge_invite,
            commands::p2p::parse_bridge_invite,
            commands::p2p::import_bridge_invite,
            commands::p2p::revoke_bridge_pairing,
            commands::p2p::crdt::apply_crdt_change,
            commands::p2p::crdt::get_crdt_change,
            commands::p2p::crdt::set_crdt_text,
            commands::p2p::crdt::get_crdt_text,
            commands::p2p::crdt::splice_crdt_text,
            commands::p2p::crdt::broadcast_crdt_changes,
            commands::p2p::documents::create_shared_document,
            commands::p2p::documents::get_document_versions,
            commands::p2p::documents::sync_document_change,
            commands::p2p::documents::save_document_content,
            commands::p2p::documents::export_shared_document_html,
            commands::p2p::documents::export_shared_document_pdf,
            commands::p2p::sandbox::create_sandbox,
            commands::p2p::sandbox::add_to_workspace,
            commands::p2p::sandbox::list_sandbox_files,
            commands::p2p::sandbox::destroy_sandbox,
            commands::p2p::sandbox::archive_sandbox,
            commands::p2p::sync::get_sync_status,
            commands::p2p::sync::pick_sync_target,
            commands::p2p::snapshot::save_session_snapshot,
            commands::p2p::snapshot::get_snapshots_with_peer,
            commands::p2p::merge::start_merge_session,
            commands::p2p::merge::apply_merge_resolution,
            commands::p2p::merge::finalize_merge,
            commands::p2p::streaming::save_stream_key,
            commands::p2p::streaming::get_configured_platforms,
            commands::p2p::streaming::delete_stream_key,
            commands::p2p::streaming::start_stream,
            commands::p2p::streaming::stop_stream,
            commands::p2p::streaming::get_stream_status,
            commands::p2p::streaming::mute_stream_mic,
            commands::p2p::streaming::unmute_stream_mic,
            commands::p2p::streaming::get_app_hwnd,
            commands::p2p::recording::start_recording,
            commands::p2p::recording::stop_recording,
            commands::p2p::recording::get_recording_status,
            commands::p2p::recording::list_recordings,
            commands::p2p::recording::ensure_ffmpeg_available,
            commands::p2p::recording::import_video_file,
            commands::p2p::recording::remove_recording,
            commands::p2p::recording::transcribe_recording,
            commands::p2p::recording::analyze_recording,
            commands::p2p::recording::generate_instrumental_track,
            commands::p2p::recording::apply_video_edits,
            commands::p2p::recording::export_highlight_clip,
            commands::p2p::recording::export_audio_only,
            commands::video_editor::list_video_plugins,
            commands::video_editor::assign_video_plugin,
            commands::video_editor::remove_video_plugin,
            commands::image_editor::start_image_server,
            commands::image_editor::stop_image_server,
            commands::image_editor::image_server_health,
            commands::image_editor::get_image_gpu_info,
            commands::image_editor::get_image_generation_capabilities,
            commands::image_editor::install_image_generation_runtime,
            commands::image_editor::remove_background,
            commands::image_editor::upscale_image,
            commands::image_editor::adjust_image,
            commands::image_editor::image_file_data_url,
            commands::image_editor::generate_image,
            commands::image_editor::generate_online_image,
            commands::image_editor::list_image_models,
            commands::image_editor::download_image_model,
            commands::image_editor::capture_screen_to_temp,
            commands::image_editor::capture_app_window,
            commands::image_editor::get_app_data_dir,
            commands::doc_creator::list_doc_profiles,
            commands::doc_creator::create_doc_profile,
            commands::doc_creator::unlock_doc_profile,
            commands::doc_creator::update_doc_profile,
            commands::doc_creator::delete_doc_profile,
            commands::doc_creator::save_doc_signature,
            commands::doc_creator::get_doc_signature,
            commands::doc_creator::list_doc_documents,
            commands::doc_creator::create_doc_document,
            commands::doc_creator::get_doc_document,
            commands::doc_creator::save_doc_document,
            commands::doc_creator::delete_doc_document,
            commands::doc_creator::list_doc_versions,
            commands::doc_creator::restore_doc_version,
            commands::doc_creator::doc_creator_ai_message,
            commands::doc_creator::detect_document_patterns,
            commands::doc_creator::save_doc_playbook,
            commands::doc_creator::list_doc_playbooks,
            commands::doc_creator::delete_doc_playbook,
            commands::doc_creator::get_type_sources,
            commands::doc_creator::save_type_sources,
            commands::doc_creator::create_company_profile,
            commands::doc_creator::list_company_profiles,
            commands::doc_creator::link_company_profile,
            commands::doc_creator::get_linked_company,
            commands::doc_creator::get_facts_vault,
            commands::doc_creator::save_facts_vault,
            commands::doc_creator::add_vault_fact,
            commands::site_survey::import_site_photos,
            commands::site_survey::import_network_scan,
            commands::site_survey::fuse_site_data,
            commands::site_survey::save_schematic,
            commands::site_survey::list_schematics,
            commands::site_survey::get_schematic,
            commands::site_survey::compare_schematics,
            commands::p2p::recording::youtube_oauth_start,
            commands::p2p::recording::upload_to_youtube,
            commands::catalogue::list_catalogue_models,
            commands::catalogue::dugbee_recommend_models_for_system,
            commands::catalogue::dugbee_recommend_model_cards_for_system,
            commands::catalogue::get_ide_model_tool_readiness,
            commands::catalogue::run_local_model_certification,
            commands::catalogue::list_local_model_registry_refresh_runs,
            commands::catalogue::verify_catalogue_model_source,
            commands::catalogue::run_model_registry_refresh_jobs,
            commands::catalogue::refresh_catalogue_category,
            commands::catalogue::refresh_curated_model_manifest,
            commands::catalogue::search_ollama_library,
            // Phase 6 / 0300: normalized catalog query commands
            commands::route_catalog::list_vendors,
            commands::route_catalog::list_provider_accounts,
            commands::route_catalog::list_routes,
            commands::route_catalog::list_model_offerings,
            commands::route_catalog::list_credential_refs,
            commands::route_catalog::get_route_aware_selection_view,
            commands::route_catalog::cancel_gateway_execution,
            commands::hf_download::download_hf_model,
            commands::hf_download::cancel_hf_model_download,
            commands::hf_download::download_bitnet_gguf,
            commands::hf_download::cancel_bitnet_gguf_download,
            commands::gguf_manager::scan_local_gguf_files,
            commands::gguf_manager::import_gguf_to_ollama,
            commands::gguf_manager::search_hf_gguf_catalog,
            commands::gguf_manager::list_gguf_files_for_repo,
            commands::gguf_manager::download_and_import_gguf,
            commands::gguf_manager::get_lmstudio_scan_paths,
            commands::ollama::pull_ollama_model,
            commands::ollama::cancel_ollama_pull,
            commands::ollama::pull_ollama_model_queue,
            commands::ollama::check_ollama_status,
            commands::ollama::launch_ollama,
            commands::ollama::list_local_ollama_models,
            commands::ollama::chat_ollama_model,
            commands::ollama::probe_ollama_model_generation,
            commands::ollama::get_ollama_ps,
            commands::ollama::open_ollama_models_folder,
            commands::ollama::open_external_url,
            commands::ollama::run_ollama_pull_in_terminal,
            commands::ollama::get_ollama_models_path,
            commands::ollama::set_ollama_models_path,
            commands::gpu::list_gpu_adapters,
            commands::gpu::get_vram_detail,
            commands::gpu::get_gpu_preference,
            commands::gpu::set_gpu_preference,
            commands::terminal::execute_terminal_command,
            commands::terminal::execute_terminal_command_session,
            commands::terminal::cancel_terminal_command,
            commands::music::ensure_musicgen_server,
            commands::music::restart_music_server,
            commands::music::generate_music,
            commands::music::get_generation_log,
            commands::music::chat_music_server,
            commands::music::generate_lyrics_music_server,
            commands::music::generate_styles_music_server,
            commands::music::get_music_dir,
            commands::music::list_loras,
            commands::music::import_lora,
            commands::music::delete_lora,
            commands::music::check_model_cached,
            commands::ollama_server::start_ollama_server,
            commands::ollama_server::stop_ollama_server,
            commands::ollama_server::get_ollama_server_running,
            commands::ollama_server::restart_ollama_service,
            commands::ollama_server::force_stop_all_ollama,
            commands::ollama_server::download_and_install_ollama,
            commands::ollama_server::prewarm_ollama_model,
            commands::ollama_server::release_ollama_model,
            commands::port_manager::check_all_ports,
            commands::port_manager::kill_port,
            commands::port_manager::force_kill_managed_port,
            commands::port_manager::kill_all_servers,
            commands::style_trainer::analyze_audio_files,
            commands::style_trainer::start_style_training,
            commands::style_trainer::get_training_progress,
            commands::style_trainer::cancel_training,
            commands::style_trainer::list_sound_styles,
            commands::style_trainer::delete_sound_style,
            commands::style_trainer::get_style_lora_path,
            commands::style_trainer::detect_training_pythons,
            commands::style_trainer::test_training_python,
            commands::style_trainer::install_training_deps,
            commands::voice::list_voice_profiles,
            commands::voice::save_voice_profile,
            commands::voice::delete_voice_profile,
            commands::voice::get_voice_profiles_dir,
            commands::location_profile::get_location_profile,
            commands::location_profile::save_location_profile,
            commands::location_profile::clear_location_profile,
            commands::location_profile::get_location_profile_storage_path,
            commands::live_context::lookup_weather_live_context,
            commands::live_context::lookup_weather_alerts_live_context,
            commands::live_context::lookup_news_live_context,
            commands::live_context::lookup_sports_live_context,
            commands::voice::generate_voice_clone,
            commands::voice::stop_voice_server,
            // Gate 13.4 — music integration
            commands::voice::get_voice_model_music_ref,
            // Gate 13.5 — Chatterbox TTS unavailable until isolated runtime ships.
            commands::voice::generate_chatterbox_clone,
            commands::voice_extractor::extract_vocals,
            commands::voice_extractor::get_extract_progress,
            commands::voice_extractor::cancel_extract,
            commands::voice_extractor::list_cached_vocal_models,
            commands::voice_trainer::train_voice_model,
            commands::voice_trainer::get_train_progress,
            commands::voice_trainer::cancel_train,
            commands::voice_trainer::list_trained_voice_models,
            commands::voice_trainer::delete_trained_voice_model,
            // Gate 13.3 — voice conversion
            commands::voice_converter::convert_voice,
            commands::voice_converter::get_convert_progress,
            commands::voice_converter::cancel_convert,
            commands::voice_converter::list_voice_conversions,
            commands::voice_converter::delete_voice_conversion,
            commands::video::generate_video,
            commands::video::stop_video_server,
            commands::provider_sync::sync_provider_models,
            commands::provider_sync::sync_all_provider_models,
            commands::provider_sync::save_direct_provider_key,
            commands::provider_sync::clear_direct_provider_key,
            commands::provider_sync::get_provider_key_hints,
            commands::openrouter::sync_openrouter_catalog,
            commands::openrouter::get_openrouter_catalog,
            commands::openrouter::get_openrouter_catalog_count,
            commands::openrouter::add_openrouter_model,
            commands::openrouter::remove_openrouter_model,
            commands::openrouter::get_added_openrouter_models,
            commands::openrouter::save_openrouter_key,
            commands::openrouter::get_openrouter_key_hint,
            commands::openrouter::clear_openrouter_key,
            commands::openrouter::test_model_key,
            commands::openrouter::refresh_openrouter_pricing,
            commands::openrouter::health_check_models,
            commands::openrouter::smoke_test_openrouter,
            commands::openrouter::smoke_test_my_models,
            commands::pricing::refresh_model_pricing,
            commands::pricing::set_pricing_url,
            commands::pricing::refresh_all_pricing,
            commands::marketing::validate_campaign_plan,
            commands::marketing::compile_campaign_plan,
            commands::marketing::execute_campaign_plan,
            commands::marketing::get_campaign_status,
            commands::voice_changer::get_audio_devices,
            commands::voice_changer::start_voice_changer,
            commands::voice_changer::stop_voice_changer,
            commands::voice_changer::kill_voice_changer_server,
            commands::sfx::generate_sfx,
            commands::sfx::stop_sfx_server,
            // AUDIT-CRIT-007: threed / threed_pipeline commands removed — permanently deleted features
            commands::orchestrator::get_service_registry,
            commands::orchestrator::get_vram_budget,
            commands::orchestrator::set_vram_budget,
            commands::orchestrator::init_orchestrator_settings,
            commands::orchestrator::request_start_service,
            commands::orchestrator::notify_service_stopped,
            commands::orchestrator::submit_job,
            commands::orchestrator::get_job_queue,
            commands::orchestrator::cancel_job,
            commands::orchestrator::get_concurrency_limits,
            commands::orchestrator::set_concurrency_limits,
            commands::orchestrator::get_version_drift,
            commands::orchestrator::fix_version_drift,
            commands::secrets::scan_for_secrets,
            commands::secrets::scan_file_for_secrets,
            commands::workflow::get_workflow_presets,
            commands::git::git_install_status,
            commands::git::get_git_status,
            commands::git::git_file_diff,
            commands::git::git_stage_file,
            commands::git::git_unstage_file,
            commands::git::git_discard_file,
            commands::git::git_commit_staged,
            commands::git::git_list_branches,
            commands::git::git_switch_branch,
            commands::git::git_create_branch,
            commands::git::git_init_repo,
            commands::git::git_get_local_identity,
            commands::git::git_set_local_identity,
            commands::git::git_ensure_starter_gitignore,
            commands::git::git_create_local_backup_commit,
            commands::git::git_tool_availability,
            commands::git::git_remote_status,
            commands::git::git_set_remote,
            commands::git::git_push_preflight,
            commands::git::git_fetch_remote,
            commands::git::git_pull_current,
            commands::git::git_push_current,
            commands::git::git_github_token_status,
            commands::git::git_store_github_token,
            commands::git::git_clear_github_token,
            commands::git::git_create_github_pull_request,
            commands::git::commit_ai_changes,
            commands::replay::create_replay_scenario,
            commands::replay::execute_replay,
            commands::task_graph::get_task_graph,
            commands::context_suggestions::suggest_context_files,
            commands::cost::get_session_cost,
            commands::cost::track_cost,
            commands::prompt_versioning::get_prompt_history,
            commands::fabric::get_fabric_nodes,
            commands::fabric::route_to_fabric,
            commands::validation_harness::run_validation_suite,
            commands::validation_harness::run_ui_regression_suite,
            commands::knowledge::query_knowledge_index,
            commands::knowledge::ingest_document,
            commands::knowledge::index_workspace_directory,
            commands::knowledge::get_knowledge_stats,
            commands::knowledge::list_indexed_files,
            commands::knowledge::remove_indexed_file,
            commands::knowledge::rag_chat,
            commands::knowledge::research_agent,
            commands::knowledge::extract_file_text_for_chat,
            commands::worker_registry::get_worker_registry,
            commands::worker_registry::register_worker,
            commands::pipeline_engine::execute_pipeline,
            commands::pipeline_engine::get_pipeline_presets,
            commands::brand_memory::get_brand_profile,
            commands::channel_presets::get_channel_presets,
            commands::writing_studio::generate_screenplay,
            commands::writing_studio::expand_screenplay_scene,
            commands::writing_studio::generate_presentation,
            commands::writing_studio::transcribe_audio,
            commands::writing_studio::save_transcript,
            commands::writing_studio::continue_writing,
            commands::writing_studio::rewrite_passage,
            commands::writing_studio::save_writing_document,
            commands::translation::ensure_translation_server,
            commands::translation::stop_translation_server,
            commands::translation::translate_text,
            commands::translation::translate_bulk,
            commands::translation::detect_language,
            commands::translation::list_installed_packs,
            commands::translation::list_available_packs,
            commands::translation::install_language_pack,
            commands::translation::translate_document,
            commands::translation::get_translation_history,
            // AUDIT-CRIT-007: game_studio / avatar_studio commands removed — permanently deleted features
            commands::bridge_agent::list_bridge_nodes,
            commands::bridge_agent::add_bridge_node,
            commands::bridge_agent::remove_bridge_node,
            commands::bridge_agent::test_bridge_connection,
            commands::bridge_agent::refresh_bridge_node,
            commands::bridge_agent::start_local_bridge,
            commands::bridge_agent::stop_local_bridge,
            commands::bridge_agent::get_local_bridge_status,
            commands::mcp::list_mcp_connections,
            commands::mcp::add_mcp_connection,
            commands::mcp::remove_mcp_connection,
            commands::mcp::toggle_mcp_connection,
            commands::mcp::test_mcp_connection,
            commands::mcp::list_mcp_tools,
            commands::mcp::call_mcp_tool,
            commands::autonomy::list_execution_profiles,
            commands::autonomy::get_active_profile,
            commands::autonomy::set_active_profile,
            commands::autonomy::update_profile_timeout,
            commands::autonomy::list_users,
            commands::autonomy::add_user,
            commands::autonomy::update_user_role,
            commands::autonomy::remove_user,
            commands::autonomy::get_sharing_policy,
            commands::autonomy::update_sharing_policy,
            commands::autonomy::generate_compliance_report,
            commands::federation::share_model_access,
            commands::federation::start_collaborative_workspace,
            commands::federation::configure_enterprise_auth,
            commands::agent_layer::list_agent_tokens,
            commands::agent_layer::generate_agent_token,
            commands::agent_layer::revoke_agent_token,
            commands::agent_layer::validate_agent_token,
            commands::agent_layer::start_agent_mcp_server,
            commands::agent_layer::generate_headless_api_token,
            commands::performance_monitor::get_runtime_metrics,
            commands::performance_monitor::query_plugin_marketplace,
            commands::performance_monitor::get_live_token_stats,
            commands::swarm_gate::get_swarm_gate_config,
            commands::swarm_gate::set_swarm_project_root,
            commands::swarm_gate::update_swarm_gate_flags,
            commands::swarm_gate::deactivate_swarm_gate,
            commands::swarm_gate::validate_swarm_path,
            commands::swarm_gate::get_swarm_gate_status,
            commands::swarm_dispatch::list_swarm_modes,
            commands::swarm_dispatch::run_swarm_dispatch,
            commands::swarm_presets::list_swarm_presets,
            commands::swarm_presets::get_swarm_preset,
            commands::swarm_presets::save_swarm_preset,
            commands::swarm_presets::update_swarm_preset,
            commands::swarm_presets::rename_swarm_preset,
            commands::swarm_presets::delete_swarm_preset,
            commands::swarm_presets::get_swarm_templates,
            commands::executor::start_workflow_run,
            commands::executor::get_workflow_run,
            commands::executor::get_run_steps,
            commands::executor::list_workflow_runs,
            commands::executor::abort_workflow_run,
            commands::executor::get_intent_log,
            commands::skill_registry::register_skill,
            commands::skill_registry::list_skills,
            commands::skill_registry::get_skill,
            commands::skill_registry::deprecate_skill,
            commands::executor::replay_workflow_run,
            commands::executor::get_run_report,
            commands::context_registry::save_context_object,
            commands::context_registry::list_context_objects,
            commands::context_registry::get_context_object,
            commands::context_registry::delete_context_object,
            commands::context_registry::save_session_summary,
            commands::context_registry::list_audience_profiles,
            commands::hardware_scanner::get_hardware_scan,
            commands::hardware_scanner::get_recommended_stack,
            commands::hardware_scanner::check_launch_requirements,
            commands::lockfile::lock_server_deps,
            commands::lockfile::get_lock_status,
            commands::lockfile::check_server_drift,
            commands::lockfile::check_all_server_drift,
            commands::lockfile::restore_locked_deps,
            commands::policy_schema::load_governance_policies,
            commands::policy_schema::list_active_policies,
            commands::policy_schema::apply_static_preflight,
            commands::policy_schema::apply_dynamic_check,
            commands::policy_schema::set_policy_active,
            commands::goal_drift::declare_goal,
            commands::goal_drift::check_goal_drift,
            commands::goal_drift::complete_goal,
            commands::goal_drift::get_goal_status,
            commands::goal_drift::list_goals,
            commands::model_fabric::get_fabric_status,
            commands::model_fabric::select_fabric_node,
            commands::model_fabric::register_fabric_node,
            commands::model_fabric::deregister_fabric_node,
            commands::skill_validator::validate_skill_plan,
            commands::skill_compiler::compile_skill_plan,
            commands::skill_compiler::generate_skill_plan,
            commands::skill_executor::run_skill,
            commands::skill_executor::get_skill_run,
            commands::skill_executor::list_skill_runs,
            commands::skill_executor::uninstall_skill,
            commands::skill_executor::get_skill_status,
            commands::project_context::scan_project_files,
            commands::project_context::save_project_context,
            commands::project_context::get_active_project_context,
            commands::project_context::list_project_context_versions,
            commands::project_context::deactivate_project_context,
            commands::project_context::activate_project_context_version,
            commands::social::get_social_accounts,
            commands::social::add_social_account,
            commands::social::remove_social_account,
            commands::social::sync_social_posts,
            commands::social::import_manual_posts,
            commands::social::get_social_posts,
            commands::social::get_style_profiles,
            commands::social::save_style_profile,
            commands::social::set_active_style_profile,
            commands::social::get_active_style_profile,
            commands::social::delete_style_profile,
            commands::growth::keyword_research,
            commands::growth::optimize_seo,
            commands::growth::repurpose_content,
            commands::growth::score_content,
            commands::growth::generate_variants,
            commands::growth::export_growth_package,
            commands::growth::create_growth_run,
            commands::growth::update_growth_run,
            commands::growth::list_growth_runs,
            commands::growth::add_growth_feedback,
            commands::growth::generate_content,
            commands::growth::open_export_folder,
            commands::intelligence_feed::get_model_suggestions,
            commands::intelligence_feed::dismiss_suggestion,
            commands::intelligence_feed::scan_for_model_upgrades,
            commands::intelligence_feed::get_ai_digest,
            commands::learning_pathway::get_user_progression,
            commands::orchestra_mode::get_orchestra_roles,
            commands::orchestra_mode::set_orchestra_role,
            commands::orchestra_mode::create_orchestra_run,
            commands::orchestra_mode::add_orchestra_step,
            commands::orchestra_mode::complete_orchestra_run,
            commands::orchestra_mode::list_orchestra_runs,
            commands::orchestra_mode::get_orchestra_steps,
            commands::swarm::start_swarm_run,
            commands::swarm::record_branch_output,
            commands::swarm::mark_branch_failed,
            commands::swarm::complete_swarm_run,
            commands::swarm::abort_swarm_run,
            commands::swarm::list_swarm_runs,
            commands::swarm::get_swarm_run,
            // Phase 24 — Execution Intelligence
            commands::execution_intelligence::diff_workflow_runs,
            commands::execution_intelligence::simulate_execution,
            commands::execution_intelligence::record_provenance_node,
            commands::execution_intelligence::get_provenance_tree,
            commands::execution_intelligence::compute_confidence_score,
            commands::execution_intelligence::get_confidence_score,
            // Phase 28B — Migration State
            commands::project_context::get_migration_state,
            // Phase 28C — Bootstrap Skill
            commands::bootstrap::bootstrap_module,
            // Phase 29 — Unified Agent Interface
            commands::unified_agent::resolve_intent,
            commands::unified_agent::store_intent_plan,
            commands::unified_agent::list_intent_plans,
            commands::unified_agent::approve_intent_plan,
            commands::unified_agent::cancel_intent_plan,
            commands::unified_agent::share_asset,
            commands::unified_agent::list_shared_assets,
            commands::unified_agent::delete_shared_asset,
            commands::unified_agent::get_quality_gate_config,
            commands::unified_agent::update_quality_gate_config,
            // Phase 30 — External Application Control Layer
            commands::external_apps::get_known_app_templates,
            commands::external_apps::detect_compatible_ai_desktop_apps,
            commands::external_apps::approve_desktop_ai_app_bridge,
            commands::external_apps::register_external_app,
            commands::external_apps::list_external_apps,
            commands::external_apps::get_external_app,
            commands::external_apps::test_external_app_connection,
            commands::external_apps::query_external_app_data,
            commands::external_apps::revoke_external_app,
            commands::external_apps::restore_external_app,
            commands::external_apps::delete_external_app,
            commands::external_apps::preflight_app_actions,
            commands::external_apps::log_app_execution,
            commands::external_apps::list_app_executions,
            commands::external_apps::list_all_app_executions,
            commands::external_apps::scan_installed_apps,
            // Phase 31 — Multi-App Workflow Engine
            commands::multi_app_pipeline::create_pipeline_definition,
            commands::multi_app_pipeline::list_pipeline_definitions,
            commands::multi_app_pipeline::get_pipeline_definition,
            commands::multi_app_pipeline::update_pipeline_definition,
            commands::multi_app_pipeline::delete_pipeline_definition,
            commands::multi_app_pipeline::preflight_pipeline,
            commands::multi_app_pipeline::approve_pipeline_run,
            commands::multi_app_pipeline::cancel_pipeline_run,
            commands::multi_app_pipeline::advance_pipeline_step,
            commands::multi_app_pipeline::list_pipeline_runs,
            commands::multi_app_pipeline::get_pipeline_run,
            commands::multi_app_pipeline::list_all_pipeline_runs,
            // Phase 32 — Reasoning Memory Layer
            commands::reasoning_memory::list_reasoning_patterns,
            commands::reasoning_memory::record_pattern,
            commands::reasoning_memory::confirm_pattern,
            commands::reasoning_memory::suppress_pattern,
            commands::reasoning_memory::restore_pattern,
            commands::reasoning_memory::delete_pattern,
            commands::reasoning_memory::get_patterns_for_context,
            commands::reasoning_memory::detect_workflow_failure,
            commands::reasoning_memory::detect_resource_conflict,
            commands::reasoning_memory::record_routing_outcome,
            // Phase 35 — Email Reputation
            commands::email_reputation::ensure_dmarc_server,
            commands::email_reputation::stop_dmarc_server,
            commands::email_reputation::add_domain,
            commands::email_reputation::list_domains,
            commands::email_reputation::remove_domain,
            commands::email_reputation::get_domain_dashboard,
            commands::email_reputation::check_domain_dns,
            commands::email_reputation::upload_rua_files,
            commands::email_reputation::get_domain_records,
            commands::email_reputation::get_domain_sources,
            commands::email_reputation::get_domain_reports,
            commands::email_reputation::get_domain_dns_history,
            commands::email_reputation::fetch_rua_from_imap,
            commands::email_reputation::generate_dns_recommendation,
            commands::email_reputation::authorize_source,
            commands::email_reputation::label_source,
            commands::email_reputation::get_domain_alerts,
            commands::email_reputation::dismiss_alert,
            commands::email_reputation::get_domain_summaries,
            commands::email_reputation::generate_domain_summary,
            commands::email_reputation::seed_demo_data,
            // Phase 25 — Workflow Calendar & Scheduler
            commands::scheduler::create_scheduled_job,
            commands::scheduler::list_scheduled_jobs,
            commands::scheduler::get_scheduled_job,
            commands::scheduler::update_scheduled_job,
            commands::scheduler::pause_scheduled_job,
            commands::scheduler::resume_scheduled_job,
            commands::scheduler::delete_scheduled_job,
            commands::scheduler::record_scheduled_run,
            commands::scheduler::list_scheduled_runs,
            commands::scheduler::check_due_jobs,
            commands::scheduler::check_circuit_breaker,
            commands::scheduler::approve_pending_run,
            // Phase 35 — Industrial Digital Twin Mirror
            commands::digital_twin::add_aas_connection,
            commands::digital_twin::list_aas_connections,
            commands::digital_twin::remove_aas_connection,
            commands::digital_twin::test_aas_connection,
            commands::digital_twin::sync_aas_assets,
            commands::digital_twin::create_manual_asset,
            commands::digital_twin::list_aas_assets,
            commands::digital_twin::activate_digital_twin,
            commands::digital_twin::deactivate_digital_twin,
            commands::digital_twin::get_active_digital_twin,
            commands::digital_twin::delete_aas_asset,
            // Phase 34 — Adversarial Security Swarm
            commands::adversarial_swarm::run_adversary_check,
            commands::adversarial_swarm::save_security_report,
            commands::adversarial_swarm::get_security_report,
            commands::adversarial_swarm::list_security_reports,
            commands::adversarial_swarm::delete_security_report,
            // Phase 33 — Pre-Execution Plan Simulation
            commands::plan_simulation::simulate_plan,
            commands::plan_simulation::save_simulation_report,
            commands::plan_simulation::get_simulation_report,
            commands::plan_simulation::list_simulation_reports,
            commands::plan_simulation::get_simulation_preference,
            commands::plan_simulation::set_simulation_preference,
            // Phase 36 — Negotiated Autonomy Protocol
            commands::negotiation::create_agent_proposal,
            commands::negotiation::list_pending_proposals,
            commands::negotiation::respond_to_proposal,
            commands::negotiation::get_proposal,
            commands::negotiation::list_negotiation_log,
            commands::negotiation::get_negotiation_preferences,
            commands::negotiation::update_negotiation_preferences,
            // Phase 37 — Cryptographic Audit Chain
            commands::audit_chain::append_audit_entry,
            commands::audit_chain::verify_audit_chain,
            commands::audit_chain::list_audit_entries,
            commands::audit_chain::get_audit_stats,
            commands::audit_chain::export_audit_chain,
            // Phase 38 — Multimodal Hardware Vision
            commands::hardware_vision::analyze_hardware_photo,
            commands::hardware_vision::list_hardware_parts,
            commands::hardware_vision::get_hardware_part,
            commands::hardware_vision::delete_hardware_part,
            commands::hardware_vision::confirm_hardware_part,
            commands::hardware_vision::inject_part_into_ide_context,
            // Phase 39 — Technical Schema Extractor
            commands::schema_extractor::extract_hardware_schema,
            commands::schema_extractor::list_hardware_schemas,
            commands::schema_extractor::get_hardware_schema,
            commands::schema_extractor::delete_hardware_schema,
            commands::schema_extractor::confirm_hardware_schema,
            commands::schema_extractor::link_schema_to_part,
            // Phase 40 — Legacy Protocol Bridge
            commands::legacy_protocol::register_protocol_adapter,
            commands::legacy_protocol::list_protocol_adapters,
            commands::legacy_protocol::delete_protocol_adapter,
            commands::legacy_protocol::test_protocol_adapter,
            commands::legacy_protocol::synthesize_driver,
            commands::legacy_protocol::review_driver,
            commands::legacy_protocol::approve_driver,
            commands::legacy_protocol::list_generated_drivers,
            commands::legacy_protocol::get_generated_driver,
            commands::legacy_protocol::delete_generated_driver,
            // Phase 42 — AI Firmware & Hardware Revival Engine
            commands::firmware_revival::register_revival_session,
            commands::firmware_revival::list_revival_sessions,
            commands::firmware_revival::get_revival_session,
            commands::firmware_revival::delete_revival_session,
            commands::firmware_revival::analyze_firmware,
            commands::firmware_revival::synthesize_firmware_plan,
            commands::firmware_revival::run_firmware_adversary_review,
            commands::firmware_revival::approve_firmware_plan,
            commands::firmware_revival::generate_flash_script,
            commands::firmware_revival::update_revival_status,
            // Phase 42 gaps — flash dump parsing + firmware build execution
            commands::firmware_revival::set_flash_dump_path,
            commands::firmware_revival::parse_flash_dump,
            commands::firmware_revival::execute_firmware_build,
            commands::firmware_revival::get_firmware_build_status,
            // Phase 40 gap — driver compilation + deployment
            commands::driver_deployer::compile_driver,
            commands::driver_deployer::get_driver_compile_status,
            commands::driver_deployer::cancel_driver_compile,
            commands::driver_deployer::list_compiled_drivers,
            // Phase 41 — Universal Hardware Bridge
            commands::hardware_bridge::start_hardware_monitor,
            commands::hardware_bridge::enumerate_devices,
            commands::hardware_bridge::list_detected_devices,
            commands::hardware_bridge::build_device_profile,
            commands::hardware_bridge::get_device_profile,
            commands::hardware_bridge::get_synthesis_templates,
            commands::hardware_bridge::synthesize_device_app,
            commands::hardware_bridge::sandbox_validate_app,
            commands::hardware_bridge::approve_synthesized_app,
            commands::hardware_bridge::list_synthesized_apps,
            commands::hardware_bridge::delete_detected_device,
            // Doc Extractor — document-to-Excel extraction pipeline
            commands::doc_extractor::ensure_doc_extractor_server,
            commands::doc_extractor::stop_doc_extractor_server,
            commands::doc_extractor::scan_doc_folder,
            commands::doc_extractor::read_excel_schema,
            commands::doc_extractor::create_extraction_job,
            commands::doc_extractor::run_extraction_job,
            commands::doc_extractor::get_extraction_job,
            commands::doc_extractor::get_extraction_results,
            commands::doc_extractor::update_extraction_result,
            commands::doc_extractor::save_correction_feedback,
            commands::doc_extractor::export_doc_excel,
            commands::doc_extractor::list_extraction_jobs,
            commands::doc_extractor::delete_extraction_job,
            commands::folder_watcher_service::add_folder_watcher,
            commands::folder_watcher_service::remove_folder_watcher,
            commands::folder_watcher_service::list_folder_watchers,
            commands::folder_watcher_service::toggle_folder_watcher,
            commands::folder_watcher_service::log_watcher_event,
            commands::folder_watcher_service::list_watcher_logs,
            // Consensus
            commands::consensus::synthesize_responses,
            commands::consensus::list_model_profiles,
            commands::consensus::save_model_profile,
            commands::consensus::delete_model_profile,
            commands::consensus::synthesize_consensus,
            // Workflow Patterns
            commands::workflow_pattern::get_pattern_suggestions,
            commands::workflow_pattern::dismiss_pattern,
            commands::workflow_pattern::turn_pattern_into_pipeline,
            // Project Memory
            commands::project_memory::list_projects,
            commands::project_memory::get_project,
            commands::project_memory::create_project,
            commands::project_memory::update_project,
            commands::project_memory::delete_project,
            // Onboarding
            commands::onboarding::is_onboarding_completed,
            commands::onboarding::set_onboarding_completed,
            commands::onboarding::generate_starter_workflows,
            commands::onboarding::get_app_config_value,
            commands::onboarding::set_app_config_value,
            // ARCE
            commands::arce_engine::generate_arce_manifest,
            commands::arce_engine::run_content_pipeline,
            commands::arce_engine::rerun_pipeline_step,
            commands::arce_engine::get_content_pipelines,
            // Living Pipelines
            commands::living_pipelines::record_pipeline_metrics,
            commands::living_pipelines::get_pending_proposals,
            commands::living_pipelines::respond_to_pipeline_proposal,
            commands::living_pipelines::rollback_pipeline,
            // Manual Agent
            commands::manual_agent::get_current_tab_context,
            commands::manual_agent::chat_with_manual,
            commands::manual_agent::emit_proactive_suggestion,
            commands::manual_agent::seed_manual_fts,
            commands::manual_agent::search_manual,
            // Workflow Templates
            commands::workflow_templates::save_pipeline_as_template,
            commands::workflow_templates::export_template_to_file,
            commands::workflow_templates::import_template_from_file,
            commands::workflow_templates::list_templates,
            commands::workflow_templates::delete_template,
            // Workflow Coach
            commands::workflow_coach::evaluate_coach_rules,
            commands::workflow_coach::get_coach_recommendations,
            commands::workflow_coach::dismiss_recommendation,
            commands::workflow_coach::snooze_recommendation,
            commands::workflow_coach::execute_coach_action,
            // Daily Briefing
            commands::daily_briefing::generate_daily_briefing,
            commands::daily_briefing::list_briefing_history,
            // Workflow Archaeology
            commands::workflow_archaeology::log_journal_entry,
            commands::workflow_archaeology::get_journal_entries,
            commands::workflow_archaeology::annotate_journal_entry,
            commands::workflow_archaeology::export_journal,
            commands::workflow_archaeology::export_journal_as_intent_training_data,
            // P2P Knowledge
            commands::p2p_knowledge::export_optimization_profile,
            commands::p2p_knowledge::import_optimization_profile,
            commands::p2p_knowledge::share_profile_with_peer,
            commands::p2p_knowledge::fetch_profiles_from_peer,
            // Repo Index
            commands::repo_index::index_repo,
            commands::repo_index::query_repo_symbols,
            commands::repo_index::get_index_status,
            // Role Hash
            commands::role_hash::get_role_library,
            commands::role_hash::get_role_manifest,
            commands::role_hash::run_role_hash,
            commands::role_hash::update_role_manifest,
            // Role Badges (Colosseum certification)
            commands::role_badges::award_role_badge,
            commands::role_badges::revoke_role_badge,
            commands::role_badges::get_model_role_badges,
            commands::role_badges::get_role_thresholds,
            commands::role_badges::set_role_threshold,
            // Colosseum Arena — read side
            commands::colosseum::execute_tool,
            commands::colosseum::quick_agent_call,
            commands::colosseum::list_colosseum_matches,
            commands::colosseum::list_agent_capability_cards,
            commands::colosseum::get_agent_capability_card,
            commands::colosseum::get_arena_stats,
            commands::colosseum::list_colosseum_games,
            commands::colosseum::open_games_folder,
            commands::colosseum::get_drift_curve_data,
            commands::colosseum::record_human_play_session,
            commands::colosseum::get_human_play_profile,
            commands::colosseum::clear_human_play_profile,
            // Phase G — Adaptive Collaboration Memory
            commands::colosseum::list_adaptive_collab_memories,
            commands::colosseum::get_adaptive_collab_memory,
            commands::colosseum::upsert_adaptive_collab_memory,
            commands::colosseum::clear_adaptive_collab_memories,
            // Phase H — Human Compatibility Scoring
            commands::colosseum::list_human_compatibility_scores,
            commands::colosseum::update_human_compatibility_score,
            // Phase M — Gauntlet Scheduler
            commands::colosseum::list_gauntlet_schedules,
            commands::colosseum::set_gauntlet_schedule,
            commands::colosseum::mark_gauntlet_ran,
            commands::colosseum::get_due_gauntlet_schedules,
            commands::colosseum::remove_gauntlet_schedule,
            // Phase N — P2P Human vs Human
            commands::colosseum::get_p2p_match_view,
            commands::colosseum::link_match_to_p2p_session,
            // Colosseum Arena — game engine (Phase A–C: all 5 games)
            commands::colosseum_engine::start_colosseum_match,
            commands::colosseum_engine::get_match_display_state,
            commands::colosseum_engine::run_next_turn,
            commands::colosseum_engine::submit_human_move,
            commands::colosseum_engine::deal_next_round,
            commands::colosseum_engine::abort_match,
            commands::colosseum_engine::get_agent_suggestion,
            commands::colosseum_engine::prepare_model_server,
            // Compile Loop
            commands::compile_loop::run_compile_loop,
            commands::compile_loop::get_compile_loop_status,
            // Connector Layer
            commands::connector_layer::create_connector,
            commands::connector_layer::list_connectors,
            commands::connector_layer::delete_connector,
            commands::connector_layer::test_connector,
            // Trace Writer
            commands::contract_validator::list_agent_contracts,
            commands::contract_validator::save_agent_contract,
            commands::contract_validator::delete_agent_contract,
            commands::contract_validator::validate_input,
            commands::contract_validator::validate_output,
            commands::contract_validator::seed_builtin_contracts,
            commands::trace_writer::get_execution_traces,
            commands::trace_writer::get_pipeline_traces,
            commands::trace_writer::get_swarm_traces,
            commands::trace_writer::get_agent_traces,
            commands::trace_writer::replay_execution,
            // Model Profiler (AI-1 fix — inferCap/inferCost moved to Rust)
            commands::model_profiler::get_model_cap_profile,
            commands::model_profiler::list_model_cap_profiles,
            commands::model_profiler::refresh_model_profile,
            commands::model_profiler::refresh_all_model_profiles,
            commands::model_profiler::list_model_profiles_by_capability,
            commands::model_profiler::recommend_model_for_task,
            // Execution Summary
            commands::execution_summary::get_session_execution_summary,
            // Flight Recorder
            commands::flight_recorder::get_flight_recorder_timeline,
            commands::flight_recorder::record_agent_trace,
            commands::flight_recorder::export_audit_package,
            // I5 Work Ledger
            commands::work_ledger::get_work_ledger_summary,
            commands::work_ledger::get_work_ledger_model_breakdown,
            commands::work_ledger::get_savings_vector_breakdown,
            commands::work_ledger::get_ledger_run_history,
            // I7 Execution Debt Tracker
            commands::execution_debt::scan_and_classify_debt,
            commands::execution_debt::get_debt_items,
            commands::execution_debt::get_debt_summary,
            commands::execution_debt::resolve_debt_item,
            // I12 Intent Clarity Engine
            commands::intent_clarity::score_intent_clarity,
            commands::intent_clarity::log_clarity_outcome,
            commands::intent_clarity::get_arch_lint_report,
            commands::intent_clarity::get_session_fatigue,
            // Chat Pipeline (Feature 1 — 02 Chat Features Roadmap)
            commands::chat_pipeline::create_pipeline_session,
            commands::chat_pipeline::update_pipeline_transcript,
            commands::chat_pipeline::get_pipeline_session,
            commands::chat_pipeline::list_pipeline_sessions,
            commands::chat_pipeline::delete_pipeline_session,
            commands::chat_pipeline::get_artifact_prompt,
            commands::chat_pipeline::save_artifact,
            commands::chat_pipeline::get_artifacts,
            commands::chat_pipeline::get_artifact,
            commands::chat_pipeline::lock_artifact,
            commands::chat_pipeline::compare_artifact_versions,
            commands::chat_pipeline::get_send_to_chat_text,
            commands::chat_pipeline::lock_and_send_to_orchestrator,
            commands::chat_pipeline::simulate_pipeline_handoff,
            // I4 Alignment Mirror
            commands::alignment_mirror::record_alignment_signal,
            commands::alignment_mirror::get_alignment_packet,
            commands::alignment_mirror::list_alignment_preferences,
            commands::alignment_mirror::dismiss_alignment_signal,
            commands::alignment_mirror::reset_alignment_mirror,
            commands::alignment_mirror::get_alignment_summary,
            // I1 Execution DNA
            commands::execution_dna::record_dna_trigger,
            commands::execution_dna::update_dna_outcome,
            commands::execution_dna::predict_next_action,
            commands::execution_dna::record_dna_model_outcome,
            commands::execution_dna::get_dna_model_recommendation,
            commands::execution_dna::get_dna_context_packet,
            commands::execution_dna::get_dna_summary,
            commands::execution_dna::reset_execution_dna,
            // I11 Convergence Verification Layer
            commands::convergence_verification::analyze_convergence,
            commands::convergence_verification::update_convergence_user_action,
            commands::convergence_verification::set_verifier_result,
            commands::convergence_verification::get_convergence_check,
            commands::convergence_verification::list_convergence_checks,
            commands::convergence_verification::get_convergence_summary,
            // I9 Cognitive Load Balancing
            commands::cognitive_load::compute_cognitive_load,
            commands::cognitive_load::get_load_directive,
            commands::cognitive_load::get_load_history,
            commands::cognitive_load::get_load_thresholds,
            commands::cognitive_load::set_load_thresholds,
            // I8 Signed Execution Contracts
            commands::signed_contracts::export_signed_contract,
            commands::signed_contracts::import_signed_contract,
            commands::signed_contracts::verify_contract_signature,
            commands::signed_contracts::revoke_contract,
            commands::signed_contracts::list_signed_contracts,
            // I3 Execution Topology Map
            commands::topology_map::upsert_topology_node,
            commands::topology_map::upsert_topology_edge,
            commands::topology_map::set_topology_node_state,
            commands::topology_map::set_topology_edge_state,
            commands::topology_map::get_current_topology,
            commands::topology_map::get_topology_history,
            commands::topology_map::prune_topology_ring_buffer,
            // I10 Patch Capsule
            commands::patch_capsule::create_patch_capsule,
            commands::patch_capsule::update_capsule_status,
            commands::patch_capsule::record_capsule_outcome,
            commands::patch_capsule::list_patch_capsules,
            commands::patch_capsule::get_patch_capsule,
            commands::patch_capsule::get_repair_memory,
            // I2 Shadow Swarm
            commands::shadow_swarm::register_shadow_run,
            commands::shadow_swarm::complete_shadow_run,
            commands::shadow_swarm::set_shadow_acceptance,
            commands::shadow_swarm::mark_primary_accepted,
            commands::shadow_swarm::get_shadow_runs_for_primary,
            commands::shadow_swarm::get_counterfactual_report,
            commands::shadow_swarm::get_shadow_summary,
            // I6 Temporal Context Windows
            commands::temporal_context::upsert_working_thread,
            commands::temporal_context::update_thread_status,
            commands::temporal_context::add_thread_problem,
            commands::temporal_context::resolve_thread_problem,
            commands::temporal_context::get_active_thread,
            commands::temporal_context::list_working_threads,
            commands::temporal_context::get_temporal_context_packet,
            commands::temporal_context::prune_inactive_threads,
            // Context Compressor
            commands::context_compressor::compress_context,
            commands::context_compressor::get_compression_stats,
            commands::context_compressor::update_context_tiers,
            // Context Bus
            commands::context_bus::publish_context_bus_message,
            commands::context_bus::query_context_bus,
            commands::context_bus::expire_context_bus_messages,
            commands::context_bus::get_context_bus_feed,
            // Semantic Cache
            commands::semantic_cache::query_semantic_cache,
            commands::semantic_cache::store_semantic_cache,
            commands::semantic_cache::invalidate_cache_entry,
            commands::semantic_cache::evict_expired_cache,
            commands::semantic_cache::get_cache_stats,
            // Agent Contracts
            commands::agent_contracts::get_agent_contract,
            commands::agent_contracts::upsert_agent_contract,
            commands::agent_contracts::validate_agent_tool_use,
            commands::agent_contracts::record_contract_violation,
            // Agent Skills & Permissions
            commands::agent_skills::list_skills_with_permissions,
            commands::agent_skills::update_skill_default,
            commands::agent_skills::update_agent_skill_override,
            commands::agent_skills::remove_agent_skill_override,
            commands::agent_skills::check_skill_permission,
            commands::agent_skills::record_skill_approval,
            commands::agent_skills::get_skill_approval_log,
            commands::agent_skills::reset_skill_defaults,
            // Workflow Reflector
            commands::workflow_reflector::reflect_on_session,
            commands::workflow_reflector::get_workflow_lessons,
            commands::workflow_reflector::annotate_workflow_lesson,
            // Learned Execution
            commands::learned_execution::get_learned_execution_params,
            commands::learned_execution::run_execution_learning_cycle,
            commands::learned_execution::list_learned_execution_params,
            // DAG Compiler
            commands::dag_compiler::compile_execution_dag,
            // Knowledge Graph
            commands::knowledge_graph::add_kg_node,
            commands::knowledge_graph::add_kg_edge,
            commands::knowledge_graph::get_related_kg_nodes,
            commands::knowledge_graph::query_kg_by_type,
            commands::knowledge_graph::list_kg_nodes,
            commands::knowledge_graph::delete_kg_node,
            commands::knowledge_graph::get_kg_stats,
            // Behavior Tracker
            commands::behavior_tracker::get_user_behavior_profile,
            commands::behavior_tracker::update_behavior_from_session,
            commands::behavior_tracker::set_behavior_preference,
            commands::behavior_tracker::reset_behavior_profile,
            // Federated Intelligence
            commands::federated_intelligence::export_execution_metrics_for_federation,
            commands::federated_intelligence::import_federated_metrics,
            commands::federated_intelligence::get_federated_insights,
            commands::federated_intelligence::list_federated_peer_nodes,
            commands::federated_intelligence::clear_federated_metrics_from_peer,
            // Autonomous Optimizer
            commands::autonomous_optimizer::run_optimization_cycle,
            commands::autonomous_optimizer::get_optimization_proposals,
            commands::autonomous_optimizer::accept_optimization_proposal,
            commands::autonomous_optimizer::decline_optimization_proposal,
            commands::autonomous_optimizer::get_optimization_configs,
            // Risk Predictor
            commands::risk_predictor::assess_pre_execution_risk,
            commands::risk_predictor::get_risk_history,
            commands::risk_predictor::record_risk_outcome,
            // Dynamic Router (Task 5)
            commands::dynamic_router::route_request,
            commands::dynamic_router::get_escalation_model,
            commands::dynamic_router::get_local_fallback_model,
            commands::dynamic_router::reroute_if_low_confidence,
            // Predictive Prewarmer (Task 16)
            commands::predictive_prewarmer::get_prewarm_prediction,
            commands::predictive_prewarmer::trigger_prewarming,
            commands::predictive_prewarmer::get_prewarming_status,
            commands::predictive_prewarmer::set_prewarming_enabled,
            // Adaptive Swarm Optimization (Task 17)
            commands::swarm::cluster_swarm_branches,
            commands::swarm::check_swarm_convergence,
            commands::swarm::reroute_low_confidence_branch,
            commands::swarm::record_swarm_branch_performance,
            // Turn Into Skill (Task 7)
            commands::session_skills::convert_session_to_skill,
            commands::session_skills::list_session_derived_skills,
            // Execution Mode
            commands::execution_mode::get_execution_mode,
            commands::execution_mode::set_execution_mode,
            // Clean Execution Mode (Task 8)
            commands::execution_mode::get_clean_mode_config,
            commands::execution_mode::set_clean_mode,
            // Sprint 1 — Tool Loop Detector (Task 6)
            commands::loop_detector::record_tool_call,
            commands::loop_detector::check_loop_status,
            commands::loop_detector::reset_loop_detector,
            // Sprint 1 — File Reservation System (Task 5)
            commands::file_reservation::claim_file_reservation,
            commands::file_reservation::release_file_reservation,
            commands::file_reservation::release_all_reservations,
            commands::file_reservation::get_file_reservations,
            commands::file_reservation::list_active_reservations,
            // Sprint 1 — Patch-Only Gate (Task 2)
            commands::patch_gate::validate_sprint_plan,
            commands::patch_gate::validate_patch_diff,
            commands::patch_gate::record_patch_attempt,
            commands::patch_gate::get_patch_history,
            // Sprint 1 — Invariant Scanner (Task 4)
            commands::invariant_scanner::scan_file_invariants,
            commands::invariant_scanner::scan_multiple_files,
            // Sprint 1 — Translation Layer (Task 9)
            commands::translation_layer::register_logic_id,
            commands::translation_layer::approve_logic_id,
            commands::translation_layer::deprecate_logic_id,
            commands::translation_layer::get_logic_id,
            commands::translation_layer::list_logic_ids,
            commands::translation_layer::add_implementation,
            commands::translation_layer::get_implementations,
            commands::translation_layer::add_test_case,
            commands::translation_layer::get_test_cases,
            commands::translation_layer::check_logic_gate,
            commands::translation_layer::record_failure,
            commands::translation_layer::get_failure_history,
            commands::translation_layer::record_validation_run,
            commands::translation_layer::get_validation_status,
            commands::translation_layer::run_validation_protocol,
            commands::translation_layer::seed_atomic_logic_ids,
            // Sprint 1 — Code Sprint Button (Task 7)
            commands::code_sprint::run_code_sprint,
            commands::code_sprint::get_sprint_history,
            // Provider Matrix
            commands::provider_matrix::list_provider_matrix,
            commands::provider_matrix::verify_provider_key,
            commands::provider_matrix::get_setup_wizard,
            commands::provider_matrix::refresh_health,
            commands::provider_matrix::test_provider_connection,
            // Catalog Refresh
            commands::catalog_refresh::refresh_model_catalog,
            commands::catalog_refresh::list_catalog_for_bucket,
            commands::catalog_refresh::get_catalog_refresh_state,
            commands::catalog_refresh::list_deprecation_impact,
            // Agent Router
            commands::agent_router::route_and_execute,
            commands::agent_router::record_user_rating,
            commands::agent_router::save_agent,
            commands::agent_router::list_saved_agents,
            commands::agent_router::load_agent,
            commands::agent_router::delete_saved_agent,
            // Router Learning
            commands::router_learning::aggregate_router_quality,
            commands::router_learning::get_router_quality_matrix,
            // Soft Budget Tracker
            commands::soft_budget_tracker::get_budget_config,
            commands::soft_budget_tracker::set_budget_config,
            commands::soft_budget_tracker::check_session_budget,
            commands::soft_budget_tracker::approve_budget_extension,
            commands::soft_budget_tracker::deny_budget_extension,
            commands::soft_budget_tracker::record_budget_checkpoint,
            commands::soft_budget_tracker::get_budget_checkpoints,
            commands::soft_budget_tracker::get_budget_negotiations,
            // Skill Distiller
            commands::skill_distiller::start_skill_compilation,
            commands::skill_distiller::get_skill_compilation_status,
            commands::skill_distiller::cancel_skill_compilation,
            commands::skill_distiller::finalize_skill_compilation,
            commands::skill_distiller::list_skill_compilations,
            commands::skill_distiller::delete_skill_compilation,
            // Playbook Parser
            commands::playbook_parser::compile_playbook_yaml,
            commands::playbook_parser::save_playbook,
            commands::playbook_parser::list_playbooks,
            commands::playbook_parser::get_playbook,
            commands::playbook_parser::delete_playbook,
            commands::playbook_parser::record_playbook_run,
            commands::playbook_parser::analyze_playbook_for_optimization,
            commands::playbook_parser::run_playbook_optimization_sweep,
            commands::playbook_parser::get_playbook_runs,
            // Code Brain
            commands::code_brain::check_solution_cache,
            commands::code_brain::save_solution_cache,
            commands::code_brain::scan_project_dna,
            commands::code_brain::update_solution_lifecycle,
            commands::code_brain::trigger_dependency_obsolescence,
            commands::code_brain::get_descriptive_solutions,
            commands::code_brain::report_pattern_failure,
            commands::code_brain::get_pattern_velocity,
            commands::code_brain::local_ast_fingerprint,
            commands::code_brain::get_contextual_failures,
            commands::code_brain::code_brain_record_usage,
            commands::code_brain::classify_failure_heuristic,
            commands::code_brain::submit_community_classification,
            commands::code_brain::get_classification_confidence,
            commands::code_brain::get_domain_credibility,
            commands::code_brain::update_domain_credibility,
            commands::code_brain::run_adversarial_verification,
            commands::code_brain::record_verification_verdict,
            commands::code_brain::get_verification_status,
            commands::code_brain::add_provenance_record,
            commands::code_brain::get_pattern_provenance,
            commands::code_brain::flag_provenance_dispute,
            commands::code_brain::allocate_contribution_credit,
            commands::code_brain::search_code_brain_bandit,
            commands::code_brain::track_experimental_pattern,
            commands::code_brain::create_justified_fork,
            commands::code_brain::get_variant_chain,
            commands::code_brain::record_deadline_mode_usage,
            commands::code_brain::follow_pattern,
            commands::code_brain::write_decision_log,
            commands::code_brain::get_pattern_drift_status,
            commands::code_brain::share_p2p_pattern_outcome,
            commands::code_brain::get_orchestra_context,
            commands::code_brain::code_brain_search,
            commands::code_brain::code_brain_get_pattern,
            commands::code_brain::code_brain_inject_context,
            // Governance Pack
            commands::governance_pack::verify_governance,
            commands::governance_pack::get_trust_posture,
            commands::governance_pack::opt_out_governance_file,
            commands::governance_pack::restore_governance_file,
            commands::governance_pack::get_governance_audit,
            commands::governance_pack::get_governance_folder_path,
            commands::governance_pack::open_governance_folder,
            commands::governance_pack::restore_governance_to_default,
            // Copilot
            commands::copilot::execute_copilot_single_turn,
            commands::copilot::copilot_is_available,
            commands::copilot::ask_local_confidence,
            commands::copilot::log_copilot_interaction,
            commands::copilot::get_user_review_mode,
            commands::copilot::set_user_review_mode,
            commands::copilot::run_shadow_review,
            commands::copilot::copilot_arbitrate,
            // Memory Layer
            memory::load_memory,
            memory::query_memory,
            memory::save_memory,
            memory::reinforce_memory,
            memory::decay_memory,
            memory::toggle_memory_lock,
            memory::toggle_memory_freeze,
            memory::rollback_memory,
            memory::get_scoped_layers,
            memory::export_memory,
            memory::import_memory,
            memory::check_memory_drift,
            memory::resolve_drift_event,
            memory::annotate_drift_event,
            memory::get_unread_session_narratives,
            memory::record_rejected_pattern,
            memory::get_eligible_reconsiderations,
            memory::unreject_pattern,
            memory::memory_db_size,
            memory::get_memory_health_score,
            memory::get_contradictions,
            memory::resolve_contradiction,
            memory::pipeline::run_learning_pipeline,
            memory::pipeline::acknowledge_pending_memory,
            memory::pipeline::reject_pending_memory,
            memory::pipeline::scan_for_pollution,
            // Agent Chatter
            commands::agent_chatter::start_chatter_session,
            commands::agent_chatter::get_chatter_session,
            commands::agent_chatter::list_chatter_history,
            commands::agent_chatter::cancel_chatter_session,
            commands::agent_chatter::list_chatter_policies,
            commands::agent_chatter::save_chatter_policy,
            commands::agent_chatter::get_role_catalog,
            // Causal Attribution
            commands::causal_attribution::compute_attribution,
            commands::causal_attribution::get_run_attribution,
            commands::causal_attribution::run_ablation_test,
            commands::causal_attribution::get_optimizer_attribution_feedback,
            // Confidence Scorer
            commands::confidence_scorer::run_confidence_decay_sweep,
            commands::confidence_scorer::propagate_downstream_failure,
            commands::confidence_scorer::propagate_replay_confidence,
            commands::confidence_scorer::get_confidence_events,
            commands::confidence_scorer::get_weighted_traces,
            // Context Compressor
            commands::context_compressor::roll_up_old_turns,
            // Decision Ledger
            commands::decision_ledger::get_decision_ledger,
            // Execution Replay
            commands::execution_replay::run_replay_sweep,
            commands::execution_replay::get_replay_status,
            commands::execution_replay::get_replay_step_results,
            commands::execution_replay::list_replay_scenarios,
            commands::execution_replay::list_nondeterministic_patterns,
            commands::execution_replay::get_fragility_downweights,
            commands::execution_replay::purge_old_replays,
            // Explainability
            commands::explainability::log_decision,
            commands::explainability::get_explainability_log,
            commands::explainability::comprehensibility_gate,
            commands::explainability::get_governance_audit_dashboard,
            // Federated Pool
            commands::federated_pool::get_federated_pool_config,
            commands::federated_pool::set_federated_pool_config,
            commands::federated_pool::list_federated_patterns,
            commands::federated_pool::submit_federated_pattern,
            // Invariant Engine
            commands::invariant_engine::list_invariant_rules,
            commands::invariant_engine::add_invariant_rule,
            commands::invariant_engine::toggle_invariant_rule,
            commands::invariant_engine::verify_run_invariants,
            commands::invariant_engine::get_verification_results,
            commands::invariant_engine::get_verification_stats,
            // Learned Execution Engine
            commands::learned_execution_engine::get_learned_params,
            commands::learned_execution_engine::run_learning_cycle,
            // Local Sandbox
            commands::local_sandbox::get_docker_status,
            commands::local_sandbox::run_sandbox_command,
            commands::local_sandbox::list_sandbox_runs,
            // LSP Client
            commands::lsp_client::start_lsp_client,
            commands::lsp_client::stop_lsp_client,
            commands::lsp_client::get_lsp_status,
            commands::lsp_client::open_lsp_document,
            commands::lsp_client::get_lsp_diagnostics,
            commands::lsp_client::get_lsp_symbols,
            commands::lsp_client::get_lsp_references,
            commands::lsp_client::request_lsp_references,
            commands::lsp_client::recall_kg_for_diagnostic,
            commands::lsp_client::clear_lsp_file_data,
            commands::lsp_client::lsp_find_definition,
            commands::lsp_client::lsp_find_references_sync,
            commands::lsp_client::lsp_get_hover,
            commands::lsp_client::detect_lsp_language,
            commands::lsp_client::auto_start_lsp,
            // 4-B: Embedding sidecar
            commands::embedding_sidecar::start_embedding_server,
            commands::embedding_sidecar::stop_embedding_server,
            commands::embedding_sidecar::embedding_server_status,
            commands::embedding_sidecar::build_embedding_index,
            // 4-C-2: Agent Orchestrator + Worker
            commands::agent_orchestrator::orchestrate_task,
            commands::agent_orchestrator::get_orchestration_status,
            commands::agent_orchestrator::execute_orchestration,
            commands::agent_orchestrator::cancel_orchestration,
            commands::agent_orchestrator::list_orchestration_sessions,
            commands::agent_orchestrator::set_approved_orchestrate_workspace,
            // Model Probe
            commands::model_probe::probe_all_online_models,
            commands::p2p::identity::get_p2p_public_key,
            commands::p2p::identity::get_p2p_peer_id,
            commands::p2p::discovery::start_lan_discovery,
            commands::p2p::discovery::stop_lan_discovery,
            commands::p2p::discovery::join_dht_room,
            commands::p2p::discovery::leave_dht_room,
            commands::p2p::discovery::publish_sdp_offer,
            commands::p2p::discovery::publish_sdp_answer,
            commands::p2p::discovery::publish_ice_candidate,
            commands::p2p::discovery::subscribe_to_signaling,
            commands::p2p::discovery::get_p2p_signaling_status,
            commands::p2p::session::generate_invite_code,
            commands::p2p::session::decode_invite_code,
            commands::p2p::transport::webrtc_create_offer,
            commands::p2p::transport::webrtc_create_answer,
            commands::p2p::transport::webrtc_add_ice_candidate,
            commands::p2p::transport::webrtc_set_remote_answer,
            commands::p2p::transport::p2p_set_remote_peer_id,
            commands::p2p::transport::get_p2p_wan_nat_status,
            commands::p2p::chat::send_human_message,
            commands::p2p::chat::send_agent_message,
            commands::p2p::presence::broadcast_cursor_position,
            commands::p2p::audio::p2p_get_audio_devices,
            commands::p2p::audio::set_audio_device,
            commands::p2p::audio::enable_ptt_audio,
            commands::p2p::audio::disable_ptt_audio,
            commands::p2p::audio::set_audio_mode,
            commands::p2p::identity::get_trusted_peers,
            commands::p2p::identity::connect_to_trusted_peer,
            commands::p2p::identity::remove_trusted_peer,
            commands::p2p::identity::trust_peer,
            // P2P LAN fast path (F2.7)
            commands::p2p::lan_server::register_lan_sdp_offer,
            commands::p2p::lan_server::poll_lan_sdp_answer,
            commands::p2p::lan_server::fetch_lan_sdp_offer,
            commands::p2p::lan_server::post_lan_sdp_answer,
            commands::p2p::lan_server::cleanup_lan_sdp,
            commands::p2p::discovery::get_discovered_lan_peers,
            // P2P trusted-peer reconnect (F3.6)
            commands::p2p::discovery::send_reconnect_request,
            commands::p2p::pooling::broadcast_available_models,
            commands::p2p::pooling::get_vram_status,
            commands::p2p::pooling::request_peer_resource,
            commands::p2p::pooling::grant_peer_resource,
            commands::p2p::pooling::deny_peer_resource,
            commands::p2p::pooling::invoke_peer_inference,
            commands::p2p::pooling::cancel_peer_inference,
            // Recursive Orchestration
            commands::recursive_orchestration::execute_nested_swarm_stage,
            // Red Team Swarm
            commands::red_team_swarm::run_red_team_sweep,
            commands::red_team_swarm::get_red_team_sweep_log,
            commands::red_team_swarm::list_vulnerability_patterns,
            commands::red_team_swarm::security_preflight_check,
            // Resource Governor
            commands::resource_governor::get_resource_quota,
            commands::resource_governor::set_resource_quota,
            commands::resource_governor::check_resource_headroom,
            commands::resource_governor::get_live_resource_snapshot,
            commands::resource_governor::sample_resource_snapshot,
            commands::resource_governor::get_resource_history,
            // Rigor
            commands::rigor::get_rigor_level,
            commands::rigor::set_rigor_level,
            // Trusted Peer
            commands::trusted_peer::list_trusted_peers,
            commands::trusted_peer::add_trusted_peer,
            commands::trusted_peer::dispatch_to_peer,
            commands::trusted_peer::record_peer_attestation,
            commands::trusted_peer::get_peer_ledger_entries,
            commands::trusted_peer::get_compute_ledger,
            // Unified Asset Graph
            commands::unified_asset_graph::list_entities,
            commands::unified_asset_graph::create_entity,
            commands::unified_asset_graph::get_entity_assets,
            commands::unified_asset_graph::link_asset_to_entity,
            // Memory — Events
            memory::events::record_event,
            memory::events::flush_event_buffer,
            // Memory — Patterns
            memory::patterns::extract_patterns,
            memory::patterns::list_extracted_patterns,
            memory::patterns::acknowledge_pattern,
            memory::patterns::reject_pattern,
            // Memory — Decay
            memory::decay::trigger_decay_job,
            memory::decay::contradict_memory,
            // Memory — Router
            memory::router::memory_router,
            memory::router::get_memory_metrics,
            // Memory — Audit Trail
            memory::audit::query_audit,
            memory::audit::export_audit,
            memory::audit::get_governance_health_report,
            memory::audit::rollback_governance_change,
            // Easy Button / Auto-Swarm (The Swarm Task List)
            commands::hardware_scan::scan_hardware,
            commands::hardware_scan::score_model_hardware_fit,
            commands::hardware_scan::get_shared_hardware_profile,
            commands::swarm_headroom::calculate_headroom,
            commands::swarm_headroom::get_conductor_team_recommendation,
            // BitNet Engine
            commands::bitnet_server::get_bitnet_engine_status,
            commands::bitnet_server::list_bitnet_model_files,
            commands::bitnet_server::download_bitnet_engine,
            commands::bitnet_server::start_bitnet_server,
            commands::bitnet_server::stop_bitnet_server,
            commands::bitnet_server::ensure_bitnet_engine,
            commands::bitnet_server::update_bitnet_engine,
            commands::bitnet_server::check_bitnet_engine_update,
            commands::bitnet_server::rollback_bitnet_engine,
            commands::bitnet_server::scan_local_bitnet_models,
            commands::bitnet_server::import_gguf_file,
            // Offline installer export
            commands::offline_export::estimate_offline_export,
            commands::offline_export::export_offline_installer,
            // API Catalog
            api_catalog::list_api_catalog,
            api_catalog::refresh_api_catalog_models,
            // DB Maintenance
            commands::db_health::get_database_health_report,
            commands::db_health::get_database_recovery_cleanup_plan,
            maintenance::get_db_maintenance_stats,
            maintenance::run_db_maintenance_now,
            // Browser Agent
            commands::browser::start_browser_server,
            commands::browser::stop_browser_server,
            commands::browser::browser_open_url,
            commands::browser::browser_observe_page,
            commands::browser::browser_extract_text,
            commands::browser::browser_screenshot,
            commands::browser::browser_close,
            commands::browser::browser_start_task,
            commands::browser::browser_run_agent,
            commands::browser::browser_stop_agent,
            commands::browser::browser_install_playwright,
            commands::browser::browser_scan_model,
            commands::browser::get_download_dir,
            commands::browser::browser_get_proof_report,
            commands::browser::get_browser_sessions,
            // Phase 2 Interactions
            commands::browser::browser_click,
            commands::browser::browser_type_text,
            commands::browser::browser_press_key,
            commands::browser::browser_scroll,
            commands::browser::browser_download_file,
            commands::browser::browser_save_session_profile,
            commands::browser::browser_load_session_profile,
            commands::browser::get_browser_session_profiles,
            commands::browser::browser_export_trace,
            // AI WebView W1
            commands::ai_webview::webview_get_status,
            commands::ai_webview::webview_navigate,
            commands::ai_webview::webview_go_back,
            commands::ai_webview::webview_go_forward,
            commands::ai_webview::webview_reload,
            commands::ai_webview::webview_hide_browser,
            commands::ai_webview::webview_show_browser,
            commands::ai_webview::webview_js_result,
            // W2 — Permission tier enforcer + DOM inspection + page state
            commands::ai_webview::webview_check_tier,
            commands::ai_webview::webview_set_permission_ceiling,
            commands::ai_webview::webview_find_elements,
            commands::ai_webview::webview_get_page_text,
            commands::ai_webview::webview_screenshot,
            commands::ai_webview::webview_get_interactive_elements,
            commands::ai_webview::webview_execute_script,
            commands::ai_webview::webview_get_page_state,
            // CLI Bus — Phase 1: Internal Agent CLI Fabric
            commands::cli_bus::cli_send,
            commands::cli_bus::cli_approve,
            commands::cli_bus::cli_deny,
            commands::cli_bus::cli_get_pending_approvals,
            commands::cli_bus::cli_get_mode,
            commands::cli_bus::cli_set_mode,
            commands::cli_bus::cli_get_log,
            commands::cli_bus::cli_get_roster,
            commands::cli_bus::cli_seed_roster,
            commands::cli_bus::cli_enable_transport,
            commands::cli_bus::cli_get_transport_config,
            commands::cli_bus::cli_get_integrations,
            commands::cli_bus::cli_detect_integrations,
            // CLI Operator Terminal — Phase 2: WebSocket Bridge (port 7876)
            commands::cli_operator::cli_operator_start,
            commands::cli_operator::cli_operator_stop,
            commands::cli_operator::cli_operator_status,
            commands::cli_operator::cli_operator_regenerate_token,
            commands::cli_operator::cli_operator_get_token_hint,
            // CLI Simulator — Phase 6B: Command Simulator
            commands::cli_simulator::cli_simulate,
            commands::cli_simulator::cli_get_simulation,
            commands::cli_simulator::cli_get_simulation_history,
            commands::cli_simulator::cli_record_sim_action,
            // MCP Server — Phase 3A: More AI MCP Server (HTTP port 7875)
            commands::mcp_server::mcp_server_start,
            commands::mcp_server::mcp_server_stop,
            commands::mcp_server::mcp_server_status,
            commands::mcp_server::mcp_detect_clients,
            commands::mcp_server::mcp_inject_config,
            commands::mcp_server::mcp_get_connection_info,
            // Startup Config Injection — Phase 3B-config (Copilot, ChatGPT) + 3D-config (AntiGravity)
            commands::cli_config_inject::cli_detect_startup_apps,
            commands::cli_config_inject::cli_preview_rules,
            commands::cli_config_inject::cli_inject_startup_rules,
            commands::cli_config_inject::cli_list_startup_injections,
            commands::cli_config_inject::cli_remove_startup_rules,
            commands::cli_config_inject::cli_regenerate_all_rules,
            // External Context Broker — Phase 3C (context packets for desktop agents)
            commands::context_broker::context_broker_export,
            commands::context_broker::context_broker_get_packet,
            commands::context_broker::context_broker_list_packets,
            commands::context_broker::context_broker_revoke,
            commands::context_broker::context_broker_revoke_all,
            commands::context_broker::context_broker_expire,
            // P2P CLI Federation — Phase 4 (governed cross-peer CLI commands)
            commands::p2p_cli_federation::p2p_cli_set_trust,
            commands::p2p_cli_federation::p2p_cli_get_trust,
            commands::p2p_cli_federation::p2p_cli_list_peers,
            commands::p2p_cli_federation::p2p_cli_receive,
            commands::p2p_cli_federation::p2p_cli_approve,
            commands::p2p_cli_federation::p2p_cli_reject,
            commands::p2p_cli_federation::p2p_cli_list_approvals,
            commands::p2p_cli_federation::p2p_cli_send,
            commands::p2p_cli_federation::p2p_cli_list_commands,
            commands::p2p_cli_federation::p2p_cli_compute_status,
            commands::p2p_cli_federation::p2p_cli_build_envelope,
            // AI Application Mesh — Phase 5 (cross-transport capability routing)
            commands::mesh_router::mesh_announce,
            commands::mesh_router::mesh_route,
            commands::mesh_router::mesh_get_topology,
            commands::mesh_router::mesh_get_agents,
            commands::mesh_router::mesh_set_online,
            commands::mesh_router::mesh_remove_agent,
            commands::mesh_router::mesh_discover,
            commands::mesh_router::mesh_get_routing_log,
            // Execution Contracts — Phase 6 (FULL AUTO contract gate)
            commands::execution_contracts::contract_create,
            commands::execution_contracts::contract_approve,
            commands::execution_contracts::contract_get,
            commands::execution_contracts::contract_list,
            commands::execution_contracts::contract_revoke,
            commands::execution_contracts::contract_stop_all,
            commands::execution_contracts::contract_check_command,
            // Phase 7 — Browser Intelligence Infrastructure
            commands::browser_cli::browser_get_auth_token,
            commands::browser_cli::browser_rotate_auth_token,
            commands::browser_cli::browser_extension_connected,
            commands::browser_cli::browser_extension_disconnected,
            commands::browser_cli::browser_get_governance_profiles,
            commands::browser_cli::browser_set_governance_profile,
            commands::browser_cli::browser_delete_governance_profile,
            commands::browser_cli::browser_check_url_governance,
            commands::browser_cli::browser_get_skills,
            commands::browser_cli::browser_record_visit,
            commands::browser_cli::browser_get_recent_context,
            commands::browser_cli::browser_get_research_trail,
            commands::browser_cli::browser_clear_domain_history,
            commands::browser_cli::browser_playbook_save,
            commands::browser_cli::browser_playbook_list,
            commands::browser_cli::browser_playbook_get,
            commands::browser_cli::browser_playbook_delete,
            commands::browser_cli::browser_playbook_start_replay,
            commands::browser_cli::browser_mesh_set_online,
            commands::browser_cli::browser_mesh_list,
            commands::browser_cli::browser_push_page_context,
            commands::browser_cli::browser_get_latest_context,
            commands::browser_cli::browser_proxy_enable,
            commands::browser_cli::browser_proxy_disable,
            commands::browser_cli::browser_proxy_status,
            // Phase 8 + 3E/3G — Integration Surfaces
            commands::integration_surfaces::integration_list,
            commands::integration_surfaces::integration_enable,
            commands::integration_surfaces::integration_disable,
            commands::integration_surfaces::integration_configure,
            commands::integration_surfaces::integration_test_connection,
            commands::integration_surfaces::integration_inject_ide_rules,
            commands::integration_surfaces::integration_webhook_receive,
            commands::integration_surfaces::integration_set_webhook_secret,
            commands::integration_surfaces::local_model_bridge_status,
            commands::integration_surfaces::os_get_system_context,
            commands::integration_surfaces::os_send_notification,
            // Phase 9 — Conductor Mode (Orchestrator-Worker IDE)
            commands::conductor_mode::conductor_create_session,
            commands::conductor_mode::conductor_assign_worker,
            commands::conductor_mode::conductor_remove_worker,
            commands::conductor_mode::conductor_get_session,
            commands::conductor_mode::conductor_get_events,
            commands::conductor_mode::conductor_send_to_worker,
            commands::conductor_mode::conductor_broadcast,
            commands::conductor_mode::conductor_pause_session,
            commands::conductor_mode::conductor_resume_session,
            commands::conductor_mode::conductor_abort_session,
            commands::conductor_mode::conductor_save_profile,
            commands::conductor_mode::conductor_load_profile,
            commands::conductor_mode::conductor_list_profiles,
            commands::conductor_mode::conductor_get_swarm_models,
            commands::conductor_mode::conductor_auto_assign,
            commands::conductor_mode::conductor_complete_session,
            // Phase 9B — Hardware-Adaptive Fractal Swarm Governance
            commands::fractal_swarm::conductor_get_governance_profile,
            commands::fractal_swarm::conductor_set_manual_ceiling,
            commands::fractal_swarm::conductor_heartbeat,
            commands::fractal_swarm::conductor_get_worker_leases,
            commands::fractal_swarm::conductor_abort_cascade,
            commands::fractal_swarm::conductor_get_resource_pressure,
            commands::fractal_swarm::conductor_p2p_elect_master,
            commands::fractal_swarm::conductor_p2p_federation_status,
            commands::fractal_swarm::conductor_p2p_reconcile,
            commands::fractal_swarm::conductor_p2p_peer_disconnected,
            // Phase 8 — Staged Conductor Execution
            commands::conductor_mode::execute_conductor_session,
            // Phase 9C — Swarm Fault Recovery System
            commands::fractal_swarm::conductor_record_cost,
            commands::fractal_swarm::conductor_get_health_report,
            commands::fractal_swarm::conductor_heal_session,
            commands::fractal_swarm::conductor_check_role_permission,
            commands::fractal_swarm::conductor_create_checkpoint,
            commands::fractal_swarm::conductor_list_checkpoints,
            // Phase 10 — Swarm Observatory (read-only visibility layer)
            commands::swarm_observatory::observatory_conductor_tree,
            commands::swarm_observatory::observatory_agent_lineage,
            commands::swarm_observatory::observatory_budget_heatmap,
            commands::swarm_observatory::observatory_execution_dag,
            commands::swarm_observatory::observatory_audit_timeline,
            commands::swarm_observatory::observatory_bottleneck_analysis,
            commands::swarm_observatory::observatory_live_summary,
            // O7 — Prompt Cache Maximizer
            commands::prompt_cache::get_prompt_cache_stats,
            commands::prompt_cache::get_cache_efficiency_summary,
            commands::prompt_cache::reset_prompt_cache_stats,
            // O10 — Sub-Query Deduplication
            commands::sub_query_cache::get_sub_query_stats,
            commands::sub_query_cache::get_sub_query_run_stats,
            commands::sub_query_cache::clear_sub_query_history,
            // O15 — Inference Result Micro-Cache
            commands::micro_cache::get_micro_cache_stats,
            commands::micro_cache::get_micro_cache_entries,
            commands::micro_cache::clear_micro_cache,
            commands::micro_cache::invalidate_micro_cache_source,
            // O11 — Token Efficiency Analyzer
            commands::token_efficiency::run_token_efficiency_analysis,
            commands::token_efficiency::get_token_efficiency_stats,
            commands::token_efficiency::get_token_efficiency_rules,
            commands::token_efficiency::apply_efficiency_rule,
            commands::token_efficiency::dismiss_efficiency_rule,
            commands::token_efficiency::delete_efficiency_rule,
            // O2 — Failure Pattern Memory
            commands::failure_patterns::analyze_failure_patterns,
            commands::failure_patterns::get_failure_patterns,
            commands::failure_patterns::get_corrections_for_context,
            commands::failure_patterns::record_pattern_application,
            commands::failure_patterns::record_pattern_outcome,
            commands::failure_patterns::dismiss_failure_pattern,
            commands::failure_patterns::delete_failure_pattern,
            // O14 — Prompt Template Learning
            commands::prompt_template_learning::analyze_prompt_templates,
            commands::prompt_template_learning::get_prompt_templates,
            commands::prompt_template_learning::get_templates_for_run,
            commands::prompt_template_learning::toggle_prompt_template,
            commands::prompt_template_learning::dismiss_prompt_template,
            commands::prompt_template_learning::delete_prompt_template,
            // O8 — Streaming Merge Pipeline
            commands::streaming_merge::get_partial_merge,
            commands::streaming_merge::list_merge_sessions,
            // O13 — Context Window Budget Manager
            commands::context_budget::analyze_context_budgets,
            commands::context_budget::get_context_budget,
            commands::context_budget::get_budget_stats,
            commands::context_budget::list_high_pressure_sessions,
            // O3 — Semantic Context Distillation
            commands::context_distillation::distill_context,
            commands::context_distillation::get_distillation_stats,
            commands::context_distillation::list_distillations,
            commands::context_distillation::check_distillation_model,
            // O9 — Local Model Hot Cache
            commands::model_hot_cache::warm_hot_cache,
            commands::model_hot_cache::get_hot_cache_status,
            commands::model_hot_cache::evict_hot_cache_model,
            commands::model_hot_cache::get_hot_cache_stats,
            // O12 — Adaptive Quantization Advisor
            commands::quant_advisor::analyze_quantization,
            commands::quant_advisor::get_quant_recommendations,
            commands::quant_advisor::dismiss_quant_recommendation,
            commands::quant_advisor::get_quant_advisor_stats,
            // O4 — Dynamic Skill Specialization
            commands::skill_specialization::build_specialization_profiles,
            commands::skill_specialization::get_specialization_profile,
            commands::skill_specialization::list_specialization_profiles,
            commands::skill_specialization::update_specialization_rule,
            commands::skill_specialization::reset_specialization_profile,
            commands::skill_specialization::toggle_specialization_profile,
            commands::skill_specialization::get_specialization_prompt,
            // O1 — Intent Decomposer + Parallel Router
            commands::intent_decomposer::get_decomposition_catalog,
            commands::intent_decomposer::get_decomposition_entry,
            commands::intent_decomposer::upsert_decomposition_entry,
            commands::intent_decomposer::decompose_intent,
            commands::intent_decomposer::get_decomposition_stats,
            commands::intent_decomposer::reset_decomposition_catalog,
            // O5 — Adaptive Replanning
            commands::adaptive_replanner::create_replan_session,
            commands::adaptive_replanner::generate_replan,
            commands::adaptive_replanner::approve_replan,
            commands::adaptive_replanner::reject_replan,
            commands::adaptive_replanner::list_replan_sessions,
            commands::adaptive_replanner::get_replan_session,
            commands::adaptive_replanner::get_replan_stats,
            // O6 — Speculative Execution Pipeline
            commands::speculative_executor::get_speculative_config,
            commands::speculative_executor::set_speculative_config,
            commands::speculative_executor::trigger_speculative_execution,
            commands::speculative_executor::claim_speculative_result,
            commands::speculative_executor::get_speculative_stats,
            commands::speculative_executor::list_speculative_executions,
            // IDE Agent Loop — VS Code / Cursor-style tool-calling for IDE models
            commands::agent_tools::grep_workspace,
            commands::agent_tools::index_workspace,   // C1-1
            commands::agent_tools::execute_agent_loop,
            commands::agent_tools::inject_agent_message,
            commands::agent_tools::cancel_agent_loop,
            // Agent Memory System — session summaries, lessons, UUID ledger
            agent_memory::list_session_summaries,
            agent_memory::list_long_term_lessons,
            agent_memory::query_agent_ledger,
            agent_memory::add_long_term_lesson,
            agent_memory::retire_long_term_lesson,
            // H1-1 / H2-1: Sprint 3 — working memory & peer messages
            agent_memory::get_working_memory,
            agent_memory::list_peer_messages,
            agent_memory::dismiss_peer_message,
            agent_memory::get_memory_badge,
            // C1 / Scars / Philosophy: Sprint 4
            agent_memory::mark_as_scar,
            agent_memory::unmark_scar,
            agent_memory::create_philosophy_template,
            // F3-1: Agent response ratings (👍 / 👎)
            score_store::rate_agent_response,
            // Q1-2 / Sprint 9: Domain reliability profile
            score_store::get_model_domain_profile,
            // P1-3 / Sprint 9: Project personality
            agent_memory::get_project_personality,
            agent_memory::set_project_temperament_override,
            // J1 / Sprint 10: Session tool approval
            commands::agent_tools::respond_to_tool_approval,
            commands::agent_tools::list_session_tools,
            commands::agent_tools::revoke_session_tool,
            commands::agent_tools::promote_session_tool,
            commands::agent_tools::import_workspace_tool,
            commands::agent_tools::set_session_tool_enabled,
            commands::agent_tools::delete_workspace_tool,
            commands::agent_tools::rollback_workspace_tool,
            commands::agent_tools::test_session_tool,
            // I0 / Sprint 10: Debate Mode sandbox
            commands::debate::create_debate_worktree,
            commands::debate::get_debate_diff,
            commands::debate::apply_debate_changes,
            commands::debate::cleanup_debate_worktree,
            // AI-and-Me Phase 1: Outcome, memory, retrospective
            agent_memory::store_debate_outcome,
            agent_memory::check_pending_outcomes,
            agent_memory::get_latest_retrospective,
            agent_memory::get_sync_history,
            agent_memory::get_session_history,
            agent_memory::get_session_messages,
            agent_memory::export_session_html,
            commands::agent_tools::run_session_retrospective,
            // AI-and-Me Phase 2: Write + command confirmation
            commands::agent_tools::respond_to_write_confirm,
            commands::agent_tools::respond_to_cmd_approval,
            // Shared execution kernel
            agent_kernel::kernel_cancel_session,
            agent_kernel::kernel_cancel_all_sessions,
            agent_kernel::kernel_session_is_cancelled,
            // C2: COE ambient workspace context
            commands::agent_tools::update_workspace_context,
            // ARCH-001: Agent command policy CRUD
            commands::agent_policy::list_agent_policies,
            commands::agent_policy::add_agent_policy,
            commands::agent_policy::update_agent_policy,
            commands::agent_policy::delete_agent_policy,
            commands::agent_policy::reset_agent_policies_to_defaults,
            // Bee Bot — Phase B1: template matching, conversation log, event log
            commands::bee::bee_get_response,
            commands::bee::bee_log_turn,
            commands::bee::bee_get_history,
            commands::bee::bee_log_event,
            commands::bee::bee_log_voice_event,
            commands::bee::bee_get_pending_events,
            commands::bee::bee_dismiss_event,
            commands::bee::open_win_settings,
            // Bee Bot — Piper TTS sidecar
            commands::bee_tts::start_bee_tts_server,
            commands::bee_tts::stop_bee_tts_server,
            commands::bee_tts::bee_tts_status,
            commands::bee_tts::bee_tts_port,
            commands::bee_tts::bee_tts_auth_headers,
            commands::bee_tts::bee_tts_live_diagnostics_gate,
            startup::mark_frontend_startup_ready,
            // Port Registry — centralized port management
            commands::port_registry::get_service_ports,
            commands::port_registry::get_service_port,
            commands::port_registry::kill_service_port,
            // Voice Conductor — DugBee Voice Bridge (Turn Manager, Panel Mode, Agent Routing)
            commands::voice_conductor::vc_get_state,
            commands::voice_conductor::vc_set_mode,
            commands::voice_conductor::vc_set_active_agent,
            commands::voice_conductor::vc_push_briefing,
            commands::voice_conductor::vc_peek_briefing,
            commands::voice_conductor::vc_pop_briefing,
            commands::voice_conductor::vc_dismiss_briefing,
            commands::voice_conductor::vc_set_speaking,
            commands::voice_conductor::vc_set_listening,
            commands::voice_conductor::vc_stop_all,
            commands::voice_conductor::vc_check_stop,
            commands::voice_conductor::vc_query_agent,
            commands::voice_conductor::vc_set_panel_agents,
            commands::voice_conductor::vc_clear_panel,
            commands::voice_conductor::vc_panel_turn,
            // DugBee Brain — intelligence layer + session management
            commands::dugbee_brain::dugbee_brain_get_state,
            commands::dugbee_brain::dugbee_brain_set_config,
            commands::dugbee_brain::dugbee_brain_set_default,
            commands::dugbee_brain::dugbee_brain_set_auto_escalate,
            commands::dugbee_brain::dugbee_brain_release_session,
            commands::dugbee_brain::dugbee_brain_start_session,
            commands::dugbee_brain::dugbee_brain_get_available,
            // DugBee Brain — Handoff session commands
            commands::dugbee_brain::dugbee_brain_get_handoff_proposal,
            commands::dugbee_brain::dugbee_brain_approve_handoff,
            commands::dugbee_brain::dugbee_brain_approve_handoff_provider,
            commands::dugbee_brain::dugbee_brain_prepare_one_shot_handoff,
            commands::dugbee_brain::dugbee_brain_decline_handoff,
            commands::dugbee_brain::dugbee_brain_end_premium_session,
            commands::dugbee_brain::dugbee_brain_query_premium,
            commands::dugbee_brain::dugbee_brain_get_session_cost,
            commands::dugbee_brain::dugbee_brain_get_full_state,
            commands::dugbee_brain::dugbee_brain_synthesize,
            // D-B2: Discovery engine + desktop app bridges
            commands::dugbee_brain::dugbee_discover_brains,
            commands::dugbee_brain::dugbee_get_brain_inventory,
            commands::dugbee_brain::dugbee_get_talk_to_list,
            commands::dugbee_brain::dugbee_resolve_catalog_model,
            commands::dugbee_brain::dugbee_ping_brain,
            commands::dugbee_brain::dugbee_start_local_brain,
            commands::dugbee_brain::dugbee_bridge_query,
            // D2: Shell Skill Registry — governed tier-based execution
            commands::shell_skill_registry::shell_skill_list,
            commands::shell_skill_registry::shell_skill_list_by_category,
            commands::shell_skill_registry::shell_skill_invoke,
            commands::shell_skill_registry::shell_skill_invoke_pending,
            commands::shell_skill_registry::shell_skill_enable,
            commands::shell_skill_registry::shell_skill_add,
            commands::shell_skill_registry::shell_skill_delete,
            commands::shell_skill_registry::shell_skill_pending_approval,
            // D3: Briefing Bus — agent → DugBee persistent briefing queue
            commands::dugbee_briefing_bus::briefing_push,
            commands::dugbee_briefing_bus::briefing_list,
            commands::dugbee_briefing_bus::briefing_acknowledge,
            commands::dugbee_briefing_bus::briefing_mark_spoken,
            commands::dugbee_briefing_bus::briefing_clear_read,
            commands::dugbee_briefing_bus::briefing_unread_count,
            commands::dugbee_briefing_bus::briefing_load_startup,
            // D5: Work Assist — diagnostic-and-repair workflow
            commands::work_assist::work_assist_start,
            commands::work_assist::work_assist_approve,
            commands::work_assist::work_assist_dismiss,
            commands::work_assist::work_assist_get,
            commands::work_assist::work_assist_list,
            // D6: Document Generation Agent
            commands::dugbee_doc_gen::doc_gen_start,
            commands::dugbee_doc_gen::doc_gen_list,
            commands::dugbee_doc_gen::doc_gen_open,
            // D7: Governed Social Campaign Automation
            commands::social_campaign::campaign_create,
            commands::social_campaign::campaign_list,
            commands::social_campaign::campaign_pause,
            commands::social_campaign::campaign_resume,
            commands::social_campaign::campaign_cancel,
            commands::social_campaign::campaign_draft_next,
            commands::social_campaign::campaign_post_list,
            commands::social_campaign::campaign_post_approve,
            commands::social_campaign::campaign_post_reject,
            // D8: "Assemble the Room" — Multi-Agent Meeting Facilitation
            commands::meeting_conductor::meeting_start,
            commands::meeting_conductor::meeting_add_turn,
            commands::meeting_conductor::meeting_end,
            commands::meeting_conductor::meeting_get,
            commands::meeting_conductor::meeting_list,
            // D9: Screen Awareness — Observe-Only contextual screen context
            commands::screen_observer::screen_get_context,
            commands::screen_observer::screen_set_mode,
            commands::screen_observer::screen_get_mode,
            commands::screen_observer::screen_ask_about,
            // D10: Ambient Operational Intelligence — synthesized situation awareness
            commands::ambient_context::ambient_get_config,
            commands::ambient_context::ambient_update_config,
            commands::ambient_context::ambient_get_context_packet,
            commands::ambient_context::ambient_get_situation,
            // COE-2: Full App Context Feed — global context for brain injection
            commands::coe_context::coe_set_enabled,
            commands::coe_context::coe_set_active_tab,
            commands::coe_context::coe_set_ide_context,
            commands::coe_context::get_coe_context,
            // COE-4: Spokesperson Session Persistence
            commands::coe_context::coe_start_session,
            commands::coe_session::coe_log_turn,
            commands::coe_session::coe_get_session_history,
            commands::coe_session::coe_clear_session,
        ])
        // On window close: signal background loops to exit cleanly (AUDIT-CRIT-014),
        // then synchronously kill every app-owned server process before exit.
        // This runs whether the user clicks ✕, uses Alt+F4, or the OS closes the window.
        .on_window_event(|_window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                // Cancel global shutdown token — all select!-based background loops will break.
                crate::shutdown_token().cancel();
                // Kill registered Python sidecars (music, voice, browser, etc.)
                let killed = commands::port_manager::kill_all_app_ports();
                if killed > 0 {
                    println!("[More AI] Window close: killed {killed} server process(es)");
                }
                // Kill BitNet engine if the app started it this session
                commands::bitnet_server::kill_bitnet_on_exit();
                // Kill Ollama only if the app started it this session (not a pre-existing instance)
                commands::ollama_server::kill_ollama_on_exit();
            }
        });
    if let Err(e) = builder.run(tauri::generate_context!()) {
        eprintln!("[More AI] error while running tauri application: {e}");
    }
}
