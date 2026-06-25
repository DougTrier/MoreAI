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

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::io::Write;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};

/// Return the native startup log path used before the React UI is available.
///
/// This log is intentionally small and append-only. It exists for installed
/// machines where the process exits during DB migration, resource extraction,
/// WebView2/bootstrap setup, or first-run runtime checks before the normal UI
/// can show diagnostics.
fn native_startup_log_path(app: &AppHandle) -> Option<PathBuf> {
    crate::db::resolve_database_app_data_dir(app)
        .ok()
        .map(|dir| dir.join("logs").join("startup.log"))
}

pub fn append_native_startup_log(app: &AppHandle, stage: &str, detail: &str) -> Option<PathBuf> {
    let path = native_startup_log_path(app)?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .ok()?;
    let _ = writeln!(
        file,
        "{}\t{}\t{}",
        chrono::Utc::now().to_rfc3339(),
        stage,
        detail.replace('\n', " ")
    );
    Some(path)
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendStartupReadyReport {
    pub app_shell_mounted: bool,
    pub dugbee_mounted: bool,
    pub talk_to_mounted: bool,
    pub tts_status: String,
    pub tts_engine_label: String,
    pub active_tab: String,
    #[serde(default)]
    pub location_href: Option<String>,
    #[serde(default)]
    pub location_origin: Option<String>,
    #[serde(default)]
    pub is_dev_url: bool,
    pub reason: String,
    pub phase_snapshot: serde_json::Value,
}

fn frontend_startup_ready_marker_path(app: &AppHandle) -> Option<PathBuf> {
    native_startup_log_path(app).and_then(|path| {
        path.parent()
            .map(|parent| parent.join("frontend-startup-ready.json"))
    })
}

#[tauri::command]
pub fn mark_frontend_startup_ready(
    app: AppHandle,
    report: FrontendStartupReadyReport,
) -> Result<(), String> {
    if !report.app_shell_mounted || !report.dugbee_mounted || !report.talk_to_mounted {
        return Err(
            "frontend startup marker requires app shell, DugBee, and Talk To selector to be mounted"
                .to_string(),
        );
    }
    if report.tts_status.trim().is_empty() || report.tts_status == "unknown" {
        return Err("frontend startup marker requires a DugBee TTS status".to_string());
    }

    let marker_path = frontend_startup_ready_marker_path(&app)
        .ok_or_else(|| "Cannot resolve frontend startup ready marker path".to_string())?;
    if let Some(parent) = marker_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            format!(
                "Cannot create frontend startup marker dir {}: {e}",
                parent.display()
            )
        })?;
    }
    let marker_json = serde_json::to_vec_pretty(&report)
        .map_err(|e| format!("Cannot serialize frontend startup report: {e}"))?;
    std::fs::write(&marker_path, marker_json).map_err(|e| {
        format!(
            "Cannot write frontend startup ready marker {}: {e}",
            marker_path.display()
        )
    })?;

    let _ = append_native_startup_log(
        &app,
        "frontend_shell_ready",
        &format!(
            "app_shell_mounted={} dugbee_mounted={} talk_to_mounted={} tts_status={} tts_engine_label={} active_tab={} is_dev_url={} location_origin={} reason={} marker={}",
            report.app_shell_mounted,
            report.dugbee_mounted,
            report.talk_to_mounted,
            report.tts_status,
            report.tts_engine_label,
            report.active_tab,
            report.is_dev_url,
            report.location_origin.as_deref().unwrap_or("unknown"),
            report.reason,
            marker_path.display()
        ),
    );
    let _ = app.emit("more-ai:frontend-startup-ready", &report);
    Ok(())
}

#[cfg(not(test))]
pub fn show_native_startup_recovery_dialog(
    app: &AppHandle,
    title: &str,
    phase: &str,
    detail: &str,
) {
    let log_path = append_native_startup_log(app, phase, detail)
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| "the More AI app data logs folder".to_string());
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .message(format!(
            "More AI could not finish startup during {phase}.\n\n{detail}\n\nA startup log was written to:\n{log_path}\n\nTry launching More AI again. If this repeats after an update or installer repair, keep the log file for diagnostics."
        ))
        .title(title)
        .blocking_show();
}

#[cfg(test)]
pub fn show_native_startup_recovery_dialog(
    app: &AppHandle,
    _title: &str,
    phase: &str,
    detail: &str,
) {
    let _ = append_native_startup_log(app, phase, detail);
}

// ─── Provider flag reconciliation ────────────────────────────────────────────

/// Disable models for any direct provider whose API key is absent from keys.db.
///
/// Cleans up `enabled = 1` rows left behind when a key was cleared via old
/// code paths that did not also set `enabled = 0`.  Called with a short delay
/// so key-store migration completes first.
pub(crate) async fn reconcile_provider_enabled_flags(pool: &SqlitePool) {
    const DIRECT_PROVIDERS: &[&str] = &[
        "anthropic",
        "openai",
        "google",
        "deepseek",
        "xai",
        "groq",
        "mistral",
    ];
    let now = chrono::Utc::now().to_rfc3339();

    if !crate::key_store::key_store_available() {
        let reason = crate::key_store::key_store_health()
            .degraded_reason
            .unwrap_or_else(|| "keys.db is unavailable".to_string());
        let _ = sqlx::query(
            "UPDATE models SET
                enabled = 0,
                availability_status = 'unavailable',
                auth_status = 'missing',
                health_status = 'key_store_degraded',
                deprecated_reason = ?,
                updated_at = ?
             WHERE provider_type IN ('anthropic', 'openai', 'google', 'deepseek', 'xai', 'groq', 'mistral', 'openrouter', 'custom_openai')
                OR api_key_ref = 'openrouter_api_key'
                OR api_key_ref LIKE 'direct_key_%'",
        )
        .bind(format!("Key store degraded: {reason}"))
        .bind(&now)
        .execute(pool)
        .await;
        return;
    }

    for &provider in DIRECT_PROVIDERS {
        let key_ref = format!("direct_key_{provider}");
        let key = crate::key_store::retrieve_key(&key_ref)
            .await
            .unwrap_or_default();
        if key.is_empty() {
            let _ = sqlx::query(
                "UPDATE models SET
                    enabled = 0,
                    availability_status = 'unavailable',
                    auth_status = 'missing',
                    health_status = 'key_missing',
                    updated_at = ?
                 WHERE provider_type = ? AND api_key_ref = ?",
            )
            .bind(&now)
            .bind(provider)
            .bind(&key_ref)
            .execute(pool)
            .await;
        } else {
            let _ = sqlx::query(
                "UPDATE models SET
                    enabled = 1,
                    api_key_ref = CASE
                        WHEN source_class = 'online_api' AND COALESCE(api_key_ref, '') = '' THEN ?
                        ELSE api_key_ref
                    END,
                    availability_status = CASE
                        WHEN availability_status = 'deprecated' THEN availability_status
                        ELSE 'available'
                    END,
                    auth_status = CASE
                        WHEN auth_status IN ('missing', 'invalid') THEN 'unknown'
                        ELSE auth_status
                    END,
                    health_status = CASE
                        WHEN health_status IN ('offline', 'error', 'timeout', 'key_missing') THEN NULL
                        ELSE health_status
                    END,
                    updated_at = ?
                 WHERE provider_type = ?
                   AND source_class = 'online_api'
                   AND COALESCE(user_deleted, 0) = 0",
            )
            .bind(&key_ref)
            .bind(&now)
            .bind(provider)
            .execute(pool)
            .await;
        }
    }

    // OpenRouter: disable all OR-routed models if no key is stored.
    let mut or_key = crate::key_store::retrieve_key("openrouter_api_key")
        .await
        .unwrap_or_default();
    if or_key.is_empty() {
        or_key = crate::key_store::retrieve_key("direct_key_openrouter")
            .await
            .unwrap_or_default();
    }
    if or_key.is_empty() {
        let _ = sqlx::query(
            "UPDATE models SET
                enabled = 0,
                availability_status = 'unavailable',
                auth_status = 'missing',
                health_status = 'key_missing',
                updated_at = ?
             WHERE api_key_ref = 'openrouter_api_key'",
        )
        .bind(&now)
        .execute(pool)
        .await;
    } else {
        let _ = sqlx::query(
            "UPDATE models SET
                enabled = 1,
                api_key_ref = CASE
                    WHEN source_class = 'online_api' AND COALESCE(api_key_ref, '') = '' THEN 'openrouter_api_key'
                    ELSE api_key_ref
                END,
                availability_status = CASE
                    WHEN availability_status = 'deprecated' THEN availability_status
                    ELSE 'available'
                END,
                auth_status = CASE
                    WHEN auth_status IN ('missing', 'invalid') THEN 'unknown'
                    ELSE auth_status
                END,
                health_status = CASE
                    WHEN health_status IN ('offline', 'error', 'timeout', 'key_missing') THEN NULL
                    ELSE health_status
                END,
                updated_at = ?
             WHERE (api_key_ref = 'openrouter_api_key' OR provider_type IN ('openrouter', 'custom_openai') OR endpoint_url LIKE '%openrouter.ai%')
               AND source_class = 'online_api'
               AND COALESCE(user_deleted, 0) = 0",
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
        let _ =
            crate::commands::swarm_presets::ensure_swarm_templates_seeded(&pool_for_catalog).await;
    });

    // Seed agent skill catalog
    let pool_for_skills = pool.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_error = None;
        for attempt in 1..=6 {
            match crate::commands::agent_skills::seed_skill_catalog(&pool_for_skills).await {
                Ok(()) => return,
                Err(e) => {
                    last_error = Some(e);
                    tokio::time::sleep(std::time::Duration::from_millis(250 * attempt)).await;
                }
            }
        }
        if let Some(e) = last_error {
            eprintln!("[agent_skills] Seed failed after retries: {e}");
        }
    });

    // O1 — Seed intent decomposition catalog (INSERT OR IGNORE)
    let pool_for_decomp = pool.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) =
            crate::commands::intent_decomposer::seed_decomposition_catalog(&pool_for_decomp).await
        {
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
            mode: cli_bus.mode.clone(),
            transport: cli_bus.transport.clone(),
            pending_approvals: cli_bus.pending_approvals.clone(),
            active_commands: cli_bus.active_commands.clone(),
        };
        tauri::async_runtime::spawn(async move {
            crate::commands::cli_bus::init_cli_bus(&pool_for_cli, &cli_bus_arc).await;
        });
    }

    // Operator Terminal — WS bridge on port 7876
    {
        let pool_for_op = pool.clone();
        let cli_bus = app.state::<crate::commands::cli_bus::CLIBusState>();
        let op_state = app.state::<crate::commands::cli_operator::OperatorTerminalState>();
        let bus_for_op = std::sync::Arc::new(crate::commands::cli_bus::CLIBusState {
            mode: cli_bus.mode.clone(),
            transport: cli_bus.transport.clone(),
            pending_approvals: cli_bus.pending_approvals.clone(),
            active_commands: cli_bus.active_commands.clone(),
        });
        let op_running = op_state.running.clone();
        let op_port = op_state.port.clone();
        let op_cnt = op_state.client_count.clone();
        tauri::async_runtime::spawn(async move {
            let op_ref = crate::commands::cli_operator::OperatorTerminalState {
                running: op_running,
                port: op_port,
                client_count: op_cnt,
            };
            crate::commands::cli_operator::init_operator_terminal(pool_for_op, bus_for_op, &op_ref)
                .await;
        });
    }

    // MCP Server — HTTP server on port 7875
    {
        let pool_for_mcp = pool.clone();
        let cli_bus = app.state::<crate::commands::cli_bus::CLIBusState>();
        let mcp_state = app.state::<crate::commands::mcp_server::McpServerState>();
        let bus_for_mcp = std::sync::Arc::new(crate::commands::cli_bus::CLIBusState {
            mode: cli_bus.mode.clone(),
            transport: cli_bus.transport.clone(),
            pending_approvals: cli_bus.pending_approvals.clone(),
            active_commands: cli_bus.active_commands.clone(),
        });
        let mcp_running = mcp_state.running.clone();
        let mcp_port = mcp_state.port.clone();
        let mcp_cnt = mcp_state.request_count.clone();
        tauri::async_runtime::spawn(async move {
            let mcp_ref = crate::commands::mcp_server::McpServerState {
                running: mcp_running,
                port: mcp_port,
                request_count: mcp_cnt,
            };
            crate::commands::mcp_server::init_mcp_server(pool_for_mcp, bus_for_mcp, &mcp_ref).await;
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
