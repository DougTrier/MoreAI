// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! startup.rs — Post-DB Startup Task Lifecycle (AUDIT-MED-023)
//! ============================================================
//! Extracted from `lib.rs` to reduce its size and make the startup sequence
//! explicit and auditable.  Three logical phases after DB init succeeds:
//!
//! 1. **Seeding tasks** (`spawn_seeding_tasks`): Fire-and-forget catalog/model
//!    seeding, pricing refresh, BitNet pre-extract, provider-flag reconcile,
//!    and daily model health probe.  All are idempotent and safe to re-run.
//!
//! 2. **Background loops** (`spawn_invariant_scanner`, `spawn_runtime_watchdog`):
//!    Long-lived loops that run until the process-wide shutdown token fires.
//!    Both use `tokio::select!` on `crate::shutdown_token()` per AUDIT-CRIT-014.
//!
//! 3. **Server init** (`spawn_server_init`): CLI Bus, Operator Terminal (WS),
//!    MCP Server (HTTP), Mesh Router, and Browser CLI.  Each retrieves its
//!    managed state from `AppHandle` and spawns a network-serving task.

use tauri::{AppHandle, Emitter, Manager};
use sqlx::SqlitePool;

// ─── Provider flag reconciliation ────────────────────────────────────────────

/// Disable models for any direct provider whose API key is absent from keys.db.
///
/// Cleans up `enabled = 1` rows left behind when a key was cleared via old
/// code paths that did not also set `enabled = 0`.  Called with a short delay
/// so key-store migration completes first.
pub(crate) async fn reconcile_provider_enabled_flags(pool: &SqlitePool) {
    const DIRECT_PROVIDERS: &[&str] = &[
        "anthropic", "openai", "google", "deepseek", "xai", "groq", "mistral",
    ];
    let now = chrono::Utc::now().to_rfc3339();

    for &provider in DIRECT_PROVIDERS {
        let key_ref = format!("direct_key_{provider}");
        let key = crate::key_store::retrieve_key(&key_ref).await.unwrap_or_default();
        if key.is_empty() {
            let _ = sqlx::query(
                "UPDATE models SET enabled = 0, updated_at = ?
                 WHERE provider_type = ? AND api_key_ref = ?",
            )
            .bind(&now)
            .bind(provider)
            .bind(&key_ref)
            .execute(pool)
            .await;
        }
    }

    // OpenRouter: disable all OR-routed models if no key is stored.
    let or_key = crate::key_store::retrieve_key("openrouter_api_key").await.unwrap_or_default();
    if or_key.is_empty() {
        let _ = sqlx::query(
            "UPDATE models SET enabled = 0, updated_at = ?
             WHERE api_key_ref = 'openrouter_api_key'",
        )
        .bind(&now)
        .execute(pool)
        .await;
    }
}

// ─── Phase 1: Seeding tasks ───────────────────────────────────────────────────

/// Spawn all fire-and-forget seeding and one-shot background tasks.
///
/// Every task here is idempotent (`INSERT OR IGNORE`, `UPDATE WHERE needed`).
/// Failure of any individual seed does not affect the others.
pub fn spawn_seeding_tasks(pool: SqlitePool, app: AppHandle) {
    // BitNet engine pre-extract (first launch only; cached thereafter)
    let app_for_bitnet = app.clone();
    tauri::async_runtime::spawn(async move {
        match crate::commands::bitnet_server::ensure_engine_available(&app_for_bitnet).await {
            Ok(()) => println!("[More AI] BitNet engine ready."),
            Err(e) => println!("[More AI] BitNet pre-extract (dev): {e}"),
        }
    });

    // Enforce llama.cpp routing for all BitNet/TriLM models
    let pool_for_bitnet_routing = pool.clone();
    tauri::async_runtime::spawn(async move {
        crate::commands::bitnet_server::enforce_bitnet_routing(&pool_for_bitnet_routing).await;
    });

    // Back-fill pricing for API models still missing context/cost data
    let pool_for_pricing = pool.clone();
    tauri::async_runtime::spawn(async move {
        let n = crate::commands::models::apply_known_pricing_bulk(&pool_for_pricing).await;
        if n > 0 {
            println!("[More AI] Applied pricing to {n} previously unpriced model(s)");
        }
    });

    // Refresh OpenRouter catalog + re-price OR models
    let pool_for_or = pool.clone();
    tauri::async_runtime::spawn(async move {
        match crate::commands::openrouter::refresh_openrouter_pricing_pool(&pool_for_or).await {
            Ok(n) => println!("[More AI] OpenRouter pricing refresh: {n} model(s) updated"),
            Err(e) => println!("[More AI] OpenRouter pricing refresh skipped (offline?): {e}"),
        }
    });

    // Seed curated API catalog + swarm preset templates
    let pool_for_catalog = pool.clone();
    tauri::async_runtime::spawn(async move {
        crate::api_catalog::seed(&pool_for_catalog).await;
        let _ = crate::commands::swarm_presets::ensure_swarm_templates_seeded(&pool_for_catalog).await;
    });

    // Seed agent skill catalog
    let pool_for_skills = pool.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::commands::agent_skills::seed_skill_catalog(&pool_for_skills).await {
            eprintln!("[agent_skills] Seed failed: {e}");
        }
    });

    // O1 — Seed intent decomposition catalog (INSERT OR IGNORE)
    let pool_for_decomp = pool.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::commands::intent_decomposer::seed_decomposition_catalog(&pool_for_decomp).await {
            eprintln!("[intent_decomposer] Seed failed: {e}");
        }
    });

    // Reconcile model enabled flags with current key presence (800 ms delay so
    // key-store migration has time to complete first)
    let pool_for_reconcile = pool.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        reconcile_provider_enabled_flags(&pool_for_reconcile).await;
    });

    // Daily model health probe (5 s delay so catalog seed + key migration finish first)
    let pool_for_probe = pool.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        crate::model_health::run_daily_probe_if_due(&pool_for_probe).await;
    });
}

// ─── Phase 2: Background loops ────────────────────────────────────────────────

/// Spawn the invariant-scanner background loop (30-minute interval).
///
/// Walks `~/.more_ai/workspace` for governance/invariant violations and logs
/// any error-severity findings.  Exits on process-wide shutdown token.
pub fn spawn_invariant_scanner(pool: SqlitePool) {
    tauri::async_runtime::spawn(async move {
        tracing::info!("startup::invariant_scanner: background loop starting (30-min interval)");
        loop {
            tokio::select! {
                _ = crate::shutdown_token().cancelled() => {
                    tracing::info!("startup::invariant_scanner: shutdown signal received");
                    break;
                }
                _ = tokio::time::sleep(std::time::Duration::from_secs(1800)) => {
                    if let Some(home) = dirs::home_dir() {
                        let workspace = home.join(".more_ai").join("workspace");
                        if workspace.exists() {
                            let count = crate::commands::invariant_scanner::scan_workspace_for_violations(
                                &workspace, &pool,
                            ).await;
                            if count > 0 {
                                println!(
                                    "[More AI] Invariant Scanner: {count} error-severity violation(s) found in workspace"
                                );
                            }
                        }
                    }
                }
            }
        }
    });
}

/// Spawn the runtime-watchdog loop (60-second interval).
///
/// Pauses any `conductor_sessions` whose elapsed time exceeds `max_runtime_secs`
/// and emits `conductor:runtime_exceeded` so the UI can alert the user.
/// Exits on process-wide shutdown token (AUDIT-CRIT-014).
pub fn spawn_runtime_watchdog(pool: SqlitePool, app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tracing::info!("startup::runtime_watchdog: background loop starting (60s interval)");
        loop {
            tokio::select! {
                _ = crate::shutdown_token().cancelled() => {
                    tracing::info!("startup::runtime_watchdog: shutdown signal received");
                    break;
                }
                _ = tokio::time::sleep(std::time::Duration::from_secs(60)) => {
                    let now = chrono::Utc::now();
                    let overdue = sqlx::query!(
                        r#"SELECT id, name, max_runtime_secs, created_at
                           FROM conductor_sessions
                           WHERE status = 'active' AND max_runtime_secs > 0"#
                    )
                    .fetch_all(&pool)
                    .await
                    .unwrap_or_default();

                    for row in overdue {
                        let created_str = row.created_at;
                        if let Ok(created) = chrono::DateTime::parse_from_rfc3339(&created_str)
                            .or_else(|_| {
                                // SQLite datetime() omits the T separator — try space form
                                chrono::DateTime::parse_from_str(
                                    &format!("{}+00:00", created_str.replace(' ', "T")),
                                    "%Y-%m-%dT%H:%M:%S%z",
                                )
                            })
                        {
                            let elapsed = (now - created.with_timezone(&chrono::Utc)).num_seconds();
                            if elapsed > row.max_runtime_secs as i64 {
                                let _ = sqlx::query!(
                                    "UPDATE conductor_sessions SET status = 'paused' WHERE id = ?",
                                    row.id
                                )
                                .execute(&pool)
                                .await;
                                let _ = app.emit(
                                    "conductor:runtime_exceeded",
                                    serde_json::json!({
                                        "session_id":       row.id,
                                        "session_name":     row.name,
                                        "elapsed_secs":     elapsed,
                                        "max_runtime_secs": row.max_runtime_secs,
                                        "paused_at":        now.to_rfc3339()
                                    }),
                                );
                            }
                        }
                    }
                }
            }
        }
    });
}

// ─── Pipeline executor ───────────────────────────────────────────────────────

/// Spawn the DugBee alarm ticker — checks every 30 s and fires `bee:alarm_fired` events.
pub fn spawn_alarm_ticker(app: AppHandle) {
    crate::commands::dugbee_skills::start_alarm_ticker(app);
}

/// Spawn the background pipeline execution bridge.
///
/// Polls pipeline_runs for 'approved' status every 5 s and dispatches each
/// step to the correct internal worker (music/video/voice/sfx/translation/Ollama)
/// or external app CLI, walking the DAG in dependency order.
pub fn spawn_pipeline_executor(pool: SqlitePool, app: AppHandle) {
    crate::commands::pipeline_executor::spawn_pipeline_executor(pool, app);
}

// ─── Phase 3: Server init ─────────────────────────────────────────────────────

/// Spawn CLI Bus, Operator Terminal, MCP Server, Mesh Router, and Browser CLI.
///
/// All five retrieve their managed state from `app` and run as long-lived
/// network-serving tasks.  The CLI Bus and Operator Terminal share the same
/// `CLIBusState` Arc clones so they see consistent mode/transport state.
pub fn spawn_server_init(pool: SqlitePool, app: AppHandle) {
    // CLI Bus — seed roster, restore persisted mode
    {
        let pool_for_cli = pool.clone();
        let cli_bus = app.state::<crate::commands::cli_bus::CLIBusState>();
        let cli_bus_arc = crate::commands::cli_bus::CLIBusState {
            mode:              cli_bus.mode.clone(),
            transport:         cli_bus.transport.clone(),
            pending_approvals: cli_bus.pending_approvals.clone(),
            active_commands:   cli_bus.active_commands.clone(),
        };
        tauri::async_runtime::spawn(async move {
            crate::commands::cli_bus::init_cli_bus(&pool_for_cli, &cli_bus_arc).await;
        });
    }

    // Operator Terminal — WS bridge on port 7876
    {
        let pool_for_op = pool.clone();
        let cli_bus  = app.state::<crate::commands::cli_bus::CLIBusState>();
        let op_state = app.state::<crate::commands::cli_operator::OperatorTerminalState>();
        let bus_for_op = std::sync::Arc::new(crate::commands::cli_bus::CLIBusState {
            mode:              cli_bus.mode.clone(),
            transport:         cli_bus.transport.clone(),
            pending_approvals: cli_bus.pending_approvals.clone(),
            active_commands:   cli_bus.active_commands.clone(),
        });
        let op_running = op_state.running.clone();
        let op_port    = op_state.port.clone();
        let op_cnt     = op_state.client_count.clone();
        tauri::async_runtime::spawn(async move {
            let op_ref = crate::commands::cli_operator::OperatorTerminalState {
                running:      op_running,
                port:         op_port,
                client_count: op_cnt,
            };
            crate::commands::cli_operator::init_operator_terminal(
                pool_for_op, bus_for_op, &op_ref,
            ).await;
        });
    }

    // MCP Server — HTTP server on port 7875
    {
        let pool_for_mcp = pool.clone();
        let cli_bus   = app.state::<crate::commands::cli_bus::CLIBusState>();
        let mcp_state = app.state::<crate::commands::mcp_server::McpServerState>();
        let bus_for_mcp = std::sync::Arc::new(crate::commands::cli_bus::CLIBusState {
            mode:              cli_bus.mode.clone(),
            transport:         cli_bus.transport.clone(),
            pending_approvals: cli_bus.pending_approvals.clone(),
            active_commands:   cli_bus.active_commands.clone(),
        });
        let mcp_running = mcp_state.running.clone();
        let mcp_port    = mcp_state.port.clone();
        let mcp_cnt     = mcp_state.request_count.clone();
        tauri::async_runtime::spawn(async move {
            let mcp_ref = crate::commands::mcp_server::McpServerState {
                running:       mcp_running,
                port:          mcp_port,
                request_count: mcp_cnt,
            };
            crate::commands::mcp_server::init_mcp_server(
                pool_for_mcp, bus_for_mcp, &mcp_ref,
            ).await;
        });
    }

    // AI Application Mesh Router (Phase 5)
    {
        let pool_for_mesh = pool.clone();
        tauri::async_runtime::spawn(async move {
            crate::commands::mesh_router::init_mesh_router(&pool_for_mesh).await;
        });
    }

    // Browser CLI — seed browser skills + mesh nodes (Phase 7)
    {
        let pool_for_browser = pool.clone();
        tauri::async_runtime::spawn(async move {
            crate::commands::browser_cli::init_browser_cli(&pool_for_browser).await;
        });
    }
}
