// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/cli_operator.rs — Phase 2: Human Operator Terminal WebSocket Bridge
//! =============================================================================
//! Hosts a WebSocket server on port 7876.
//! Accepts connections from the `more-ai` CLI binary and any external tool that
//! speaks the CLI Bus protocol.
//!
//! Protocol (JSON over WebSocket):
//!
//! Client → Server:
//!   { "type": "auth",    "token": "<cli_auth_token>" }
//!   { "type": "command", "target_agent": "...", "intent": "...",
//!     "command": "...", "flags": {...}, "permissions": [...] }
//!   { "type": "status" }
//!   { "type": "roster" }
//!   { "type": "mode_get" }
//!   { "type": "mode_set", "mode": "trusted" }
//!   { "type": "ping" }
//!
//! Server → Client:
//!   { "type": "auth_ok",  "mode": "trusted" }
//!   { "type": "auth_err", "reason": "..." }
//!   { "type": "response", "command_id": "...", "status": "...",
//!     "result": "...", "error": "..." }
//!   { "type": "event",   "event": "mode_changed", "data": {...} }
//!   { "type": "pong" }
//!   { "type": "error",   "reason": "..." }

use crate::commands::cli_bus::{ActionTier, CLIBusState, CLIMode, TrustDomain};
use crate::key_store;
use crate::AppState;
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Arc;
use tauri::State;
use tokio::sync::Mutex;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

// ─── Auth token reference (keys.db) ──────────────────────────────────────────

const CLI_AUTH_TOKEN_REF: &str = "cli_auth_token";

/// Generate a new random CLI auth token and persist it to keys.db.
pub async fn generate_cli_auth_token() -> Result<String, String> {
    let token = format!("mact-{}", Uuid::new_v4().simple());
    key_store::store_key(CLI_AUTH_TOKEN_REF, &token)
        .await
        .map_err(|e| format!("Failed to store CLI auth token: {e}"))?;
    Ok(token)
}

/// Retrieve the current CLI auth token from keys.db.
/// Generates a new one if none exists.
pub async fn get_or_create_cli_auth_token() -> Result<String, String> {
    let existing = key_store::retrieve_key(CLI_AUTH_TOKEN_REF)
        .await
        .unwrap_or_default();
    if existing.is_empty() {
        generate_cli_auth_token().await
    } else {
        Ok(existing)
    }
}

// ─── Server State ─────────────────────────────────────────────────────────────

pub struct OperatorTerminalState {
    pub running: Arc<AtomicBool>,
    /// Preferred port is 7876; actual bound port may differ if 7876 is blocked
    /// by a ghost socket — read with `.load(Ordering::SeqCst)`.
    pub port: Arc<AtomicU16>,
    /// Connected client count (best-effort, for status reporting)
    pub client_count: Arc<Mutex<u32>>,
}

impl OperatorTerminalState {
    pub fn new() -> Self {
        OperatorTerminalState {
            running: Arc::new(AtomicBool::new(false)),
            port: Arc::new(AtomicU16::new(7876)),
            client_count: Arc::new(Mutex::new(0)),
        }
    }
}

// ─── WS Message Types ─────────────────────────────────────────────────────────

/// Build a JSON response to send back over the WS connection.
fn make_msg(payload: Value) -> Message {
    Message::Text(payload.to_string().into())
}

// ─── Per-Connection Handler ───────────────────────────────────────────────────

async fn handle_connection(
    stream: tokio::net::TcpStream,
    addr: SocketAddr,
    pool: sqlx::SqlitePool,
    cli_bus: Arc<CLIBusState>,
    client_count: Arc<Mutex<u32>>,
) {
    // Upgrade TCP → WebSocket
    let ws_stream = match accept_async(stream).await {
        Ok(ws) => ws,
        Err(e) => {
            eprintln!("[CLI Operator] WS handshake failed from {addr}: {e}");
            return;
        }
    };

    eprintln!("[CLI Operator] New connection: {addr}");
    {
        let mut cnt = client_count.lock().await;
        *cnt += 1;
    }

    let (mut ws_tx, mut ws_rx) = ws_stream.split();

    let mut authenticated = false;

    while let Some(msg) = ws_rx.next().await {
        let msg = match msg {
            Ok(m) => m,
            Err(e) => {
                eprintln!("[CLI Operator] WS read error from {addr}: {e}");
                break;
            }
        };

        let text = match msg {
            Message::Text(t) => t.to_string(),
            Message::Close(_) => break,
            Message::Ping(d) => {
                let _ = ws_tx.send(Message::Pong(d)).await;
                continue;
            }
            _ => continue,
        };

        let parsed: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(e) => {
                let _ = ws_tx
                    .send(make_msg(serde_json::json!({
                        "type": "error",
                        "reason": format!("Invalid JSON: {e}")
                    })))
                    .await;
                continue;
            }
        };

        let msg_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");

        // ── Auth gate ────────────────────────────────────────────────────────
        if !authenticated && msg_type != "auth" {
            let _ = ws_tx.send(make_msg(serde_json::json!({
                "type": "auth_err",
                "reason": "Must authenticate first. Send: {\"type\":\"auth\",\"token\":\"<cli_auth_token>\"}"
            }))).await;
            continue;
        }

        match msg_type {
            // ── Auth ──────────────────────────────────────────────────────────
            "auth" => {
                let provided = parsed.get("token").and_then(|v| v.as_str()).unwrap_or("");
                let expected = get_or_create_cli_auth_token().await.unwrap_or_default();

                if !provided.is_empty() && provided == expected.as_str() {
                    authenticated = true;
                    let mode = cli_bus.mode.read().await.to_string();
                    let _ = ws_tx
                        .send(make_msg(serde_json::json!({
                            "type": "auth_ok",
                            "mode": mode,
                            "session_id": Uuid::new_v4().to_string()
                        })))
                        .await;
                } else {
                    let _ = ws_tx
                        .send(make_msg(serde_json::json!({
                            "type": "auth_err",
                            "reason": "Invalid CLI auth token"
                        })))
                        .await;
                }
            }

            // ── Command dispatch ──────────────────────────────────────────────
            "command" => {
                let target_agent = parsed
                    .get("target_agent")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let intent = parsed
                    .get("intent")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let command = parsed
                    .get("command")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let flags: HashMap<String, String> = parsed
                    .get("flags")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                let permissions: Vec<String> = parsed
                    .get("permissions")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                let trace_id = parsed
                    .get("trace_id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());

                if target_agent.is_empty() {
                    let _ = ws_tx
                        .send(make_msg(serde_json::json!({
                            "type": "error",
                            "reason": "target_agent is required"
                        })))
                        .await;
                    continue;
                }

                // Build CLICommand directly (Operator trust domain)
                let now = chrono::Utc::now();
                let cmd = crate::commands::cli_bus::CLICommand {
                    command_id: Uuid::new_v4().to_string(),
                    trace_id: trace_id.unwrap_or_else(|| Uuid::new_v4().to_string()),
                    session_id: Uuid::new_v4().to_string(),
                    source_agent: format!("operator@{addr}"),
                    target_agent: target_agent.clone(),
                    trust_domain: TrustDomain::Operator,
                    intent: intent.clone(),
                    command: command.clone(),
                    flags,
                    payload: None,
                    permissions,
                    permission_ceiling: ActionTier::Transactional,
                    governance_hash: crate::commands::audit_chain::resolve_governance_hash(&pool)
                        .await,
                    provenance_sig: None,
                    timestamp: now.to_rfc3339(),
                    expires_at: (now + chrono::Duration::seconds(60)).to_rfc3339(),
                };

                // Route through operator_dispatch (governance pipeline)
                let result = dispatch_operator_command(cmd, &pool, &cli_bus).await;

                let response = match result {
                    Ok(resp) => serde_json::json!({
                        "type": "response",
                        "command_id": resp.command_id,
                        "trace_id":   resp.trace_id,
                        "status":     resp.status,
                        "result":     resp.result,
                        "error":      resp.error,
                        "completed_at": resp.completed_at,
                    }),
                    Err(e) => serde_json::json!({
                        "type": "error",
                        "reason": e,
                    }),
                };

                let _ = ws_tx.send(make_msg(response)).await;
            }

            // ── Status ────────────────────────────────────────────────────────
            "status" => {
                let mode = cli_bus.mode.read().await.to_string();
                let transport = cli_bus.transport.read().await.clone();
                let pending_count = cli_bus.pending_approvals.lock().await.len();
                let _ = ws_tx
                    .send(make_msg(serde_json::json!({
                        "type": "status",
                        "mode": mode,
                        "transport": {
                            "internal_bus":       transport.internal_bus,
                            "operator_terminal":  transport.operator_terminal,
                            "websocket_bridge":   transport.websocket_bridge,
                            "mcp_server":         transport.mcp_server,
                            "p2p_channel":        transport.p2p_channel,
                            "remote_cli_governance_available": transport.remote_cli_governance_available,
                        },
                        "pending_approvals": pending_count,
                        "connected_from": addr.to_string(),
                    })))
                    .await;
            }

            // ── Roster ────────────────────────────────────────────────────────
            "roster" => match get_roster_json(&pool).await {
                Ok(roster) => {
                    let _ = ws_tx
                        .send(make_msg(serde_json::json!({
                            "type": "roster",
                            "agents": roster,
                        })))
                        .await;
                }
                Err(e) => {
                    let _ = ws_tx
                        .send(make_msg(serde_json::json!({
                            "type": "error",
                            "reason": e,
                        })))
                        .await;
                }
            },

            // ── Mode get ──────────────────────────────────────────────────────
            "mode_get" => {
                let mode = cli_bus.mode.read().await.to_string();
                let _ = ws_tx
                    .send(make_msg(serde_json::json!({
                        "type": "mode",
                        "mode": mode,
                    })))
                    .await;
            }

            // ── Mode set ──────────────────────────────────────────────────────
            "mode_set" => {
                let new_mode_str = parsed.get("mode").and_then(|v| v.as_str()).unwrap_or("");
                let new_mode_result: Result<CLIMode, _> = new_mode_str.parse();
                match new_mode_result {
                    Err(_) => {
                        let _ = ws_tx
                            .send(make_msg(serde_json::json!({
                                "type": "error",
                                "reason": format!("Unknown mode: '{new_mode_str}'"),
                            })))
                            .await;
                    }
                    Ok(new_mode) => {
                        if let Err(reason) =
                            crate::commands::cli_bus::ensure_supported_cli_mode(&new_mode)
                        {
                            let _ = ws_tx
                                .send(make_msg(serde_json::json!({
                                    "type": "error",
                                    "reason": reason,
                                })))
                                .await;
                            continue;
                        }
                        if new_mode == CLIMode::FullAuto {
                            // Same guard as cli_set_mode Tauri command
                            let ready = cli_simulator_ready_check(&pool).await;
                            if !ready {
                                let _ = ws_tx.send(make_msg(serde_json::json!({
                                    "type": "error",
                                    "reason": "FULL AUTO requires the Command Simulator (Phase 6B). Build Phase 6B first."
                                }))).await;
                                continue;
                            }
                        }
                        let mode_str = new_mode.to_string();
                        {
                            let mut m = cli_bus.mode.write().await;
                            *m = new_mode;
                        }
                        // Persist
                        let _ = sqlx::query(
                            "INSERT INTO app_config (key, value) VALUES ('cli_mode', ?)
                             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        )
                        .bind(&mode_str)
                        .execute(&pool)
                        .await;

                        let _ = ws_tx
                            .send(make_msg(serde_json::json!({
                                "type": "mode",
                                "mode": mode_str,
                                "changed": true,
                            })))
                            .await;
                    }
                }
            }

            // ── Ping ──────────────────────────────────────────────────────────
            "ping" => {
                let _ = ws_tx
                    .send(make_msg(serde_json::json!({ "type": "pong" })))
                    .await;
            }

            other => {
                let _ = ws_tx
                    .send(make_msg(serde_json::json!({
                        "type": "error",
                        "reason": format!("Unknown message type: '{other}'"),
                    })))
                    .await;
            }
        }
    }

    eprintln!("[CLI Operator] Connection closed: {addr}");
    {
        let mut cnt = client_count.lock().await;
        if *cnt > 0 {
            *cnt -= 1;
        }
    }
}

/// Route an Operator-domain command through the CLI Bus governance pipeline.
/// Mirrors the logic in cli_bus::cli_send but for the Operator trust domain.
async fn dispatch_operator_command(
    cmd: crate::commands::cli_bus::CLICommand,
    pool: &sqlx::SqlitePool,
    bus: &CLIBusState,
) -> Result<crate::commands::cli_bus::CLIResponse, String> {
    use crate::commands::cli_bus::CLIResponse;

    let mode = bus.mode.read().await.clone();

    if mode == CLIMode::Off {
        return Err("CLI Bus is OFF".into());
    }

    if let Err(reason) = crate::commands::cli_bus::run_governance_pipeline(&cmd, &mode, pool).await
    {
        log_operator_command(&cmd, "blocked", None, Some(&reason), pool).await;
        return Ok(CLIResponse {
            command_id: cmd.command_id.clone(),
            trace_id: cmd.trace_id.clone(),
            status: "blocked".into(),
            result: None,
            error: Some(reason),
            audit_entry: None,
            completed_at: chrono::Utc::now().to_rfc3339(),
        });
    }

    // Log command as received
    log_operator_command(&cmd, "dispatched", None, None, pool).await;

    // Build minimal AppHandle-less dispatch: Operator commands are routed through
    // the same dispatch table in cli_bus. For Phase 2, we call the
    // dispatch_internal helper — but since it's private, we mirror its logic here
    // for the @more-ai/audit and @more-ai/ide targets that need the app handle.
    //
    // Phase 5 will integrate this fully into the mesh router.
    let result = dispatch_operator_target(&cmd, pool).await;

    match result {
        Ok((status, message)) => {
            update_operator_command(&cmd.command_id, status, Some(&message), None, pool).await;
            Ok(CLIResponse {
                command_id: cmd.command_id.clone(),
                trace_id: cmd.trace_id.clone(),
                status: status.into(),
                result: Some(message),
                error: None,
                audit_entry: None,
                completed_at: chrono::Utc::now().to_rfc3339(),
            })
        }
        Err(e) => {
            update_operator_command(&cmd.command_id, "failed", None, Some(&e), pool).await;
            Ok(CLIResponse {
                command_id: cmd.command_id.clone(),
                trace_id: cmd.trace_id.clone(),
                status: "failed".into(),
                result: None,
                error: Some(e),
                audit_entry: None,
                completed_at: chrono::Utc::now().to_rfc3339(),
            })
        }
    }
}

/// Dispatch operator command to target. Handles the commands that don't need
/// the AppHandle (the IDE commands that need `cargo build` use a subprocess path).
async fn dispatch_operator_target(
    cmd: &crate::commands::cli_bus::CLICommand,
    pool: &sqlx::SqlitePool,
) -> Result<(&'static str, String), String> {
    match cmd.target_agent.as_str() {
        "@more-ai/audit" => {
            let verification = crate::commands::audit_chain::verify_internal(pool).await?;
            if !verification.chain_valid {
                return Err(format!(
                    "@more-ai/audit: chain verification failed at position {:?}",
                    verification.first_broken_link
                ));
            }
            Ok((
                "completed",
                format!(
                    "@more-ai/audit: chain verified — {} audit entrie(s)",
                    verification.total_entries
                ),
            ))
        }
        "@more-ai/ide" => {
            match cmd.command.as_str() {
                "cargo_check" => {
                    let mut cargo_check = tokio::process::Command::new("cargo");
                    crate::commands::process_utils::hide_window_tokio(&mut cargo_check);
                    let output = cargo_check
                        .arg("check")
                        .output()
                        .await
                        .map_err(|e| format!("cargo check failed to spawn: {e}"))?;
                    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                    if output.status.success() {
                        Ok(("completed", format!("cargo_check: OK\n{stderr}")))
                    } else {
                        Err(format!("cargo_check: FAILED\n{stderr}"))
                    }
                }
                "file_status" => {
                    let path = cmd.flags.get("path").cloned().unwrap_or_default();
                    let exists = std::path::Path::new(&path).exists();
                    Ok((
                        "completed",
                        format!("file_status: path={path} exists={exists}"),
                    ))
                }
                other => Ok((
                    "unavailable",
                    format!(
                        "@more-ai/ide: command '{other}' unavailable through operator terminal; use Tauri IPC for the supported IDE path"
                    ),
                )),
            }
        }
        "@more-ai/swarm" => {
            let task = cmd.flags.get("task").cloned().unwrap_or_else(|| cmd.intent.clone());
            Ok((
                "unavailable",
                format!(
                    "@more-ai/swarm: operator-terminal bridge unavailable; task='{task}' was not routed"
                ),
            ))
        }
        "@more-ai/knowledge" => {
            let q = cmd.flags.get("query").cloned().unwrap_or_default();
            Ok((
                "unavailable",
                format!(
                    "@more-ai/knowledge: operator-terminal bridge unavailable; query '{q}' was not executed"
                ),
            ))
        }
        other => Ok((
            "unavailable",
            format!(
                "Operator-terminal dispatch unavailable for '{other}'. Use Tauri IPC for a supported target."
            ),
        )),
    }
}

// ─── DB helpers ───────────────────────────────────────────────────────────────

async fn log_operator_command(
    cmd: &crate::commands::cli_bus::CLICommand,
    status: &str,
    result: Option<&str>,
    error: Option<&str>,
    pool: &sqlx::SqlitePool,
) {
    let flags_json = serde_json::to_string(&cmd.flags).unwrap_or_else(|_| "{}".into());
    let perms_json = serde_json::to_string(&cmd.permissions).unwrap_or_else(|_| "[]".into());
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO cli_commands
         (id, trace_id, session_id, from_agent, target_agent, trust_domain,
          intent, command, flags_json, payload, permissions_json,
          permission_ceiling, governance_hash, provenance_sig,
          result, status, error_message, issued_at, completed_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(&cmd.command_id)
    .bind(&cmd.trace_id)
    .bind(&cmd.session_id)
    .bind(&cmd.source_agent)
    .bind(&cmd.target_agent)
    .bind("operator")
    .bind(&cmd.intent)
    .bind(&cmd.command)
    .bind(&flags_json)
    .bind(&cmd.payload)
    .bind(&perms_json)
    .bind("transactional")
    .bind(&cmd.governance_hash)
    .bind(&cmd.provenance_sig)
    .bind(result)
    .bind(status)
    .bind(error.unwrap_or(""))
    .bind(&cmd.timestamp)
    .bind(&now)
    .execute(pool)
    .await
    .ok();
}

async fn update_operator_command(
    command_id: &str,
    status: &str,
    result: Option<&str>,
    error: Option<&str>,
    pool: &sqlx::SqlitePool,
) {
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "UPDATE cli_commands SET status = ?, result = ?, error_message = ?, completed_at = ?
         WHERE id = ?",
    )
    .bind(status)
    .bind(result)
    .bind(error.unwrap_or(""))
    .bind(&now)
    .bind(command_id)
    .execute(pool)
    .await;
}

async fn get_roster_json(pool: &sqlx::SqlitePool) -> Result<Vec<Value>, String> {
    let rows = sqlx::query_as::<_, (String, String, String, String, String, i64, Option<i64>)>(
        "SELECT id, agent_label, target_prefix, transport, trust_domain, online, latency_ms
         FROM cli_roster ORDER BY trust_domain, target_prefix",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("roster query failed: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|(id, label, prefix, transport, domain, online, latency)| {
            serde_json::json!({
                "id": id, "label": label, "target_prefix": prefix,
                "transport": transport, "trust_domain": domain,
                "online": online == 1, "latency_ms": latency,
            })
        })
        .collect())
}

/// Mirror of cli_bus::cli_simulator_ready without pool coercion issues.
async fn cli_simulator_ready_check(pool: &sqlx::SqlitePool) -> bool {
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='cli_simulations'",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0)
        > 0
}

// ─── Server start/stop ────────────────────────────────────────────────────────

/// Start the WebSocket operator terminal on port 7876.
/// No-op if already running. Emits log on startup.
pub async fn start_operator_server(
    op_state: &OperatorTerminalState,
    pool: sqlx::SqlitePool,
    cli_bus: Arc<CLIBusState>,
) -> Result<String, String> {
    let preferred = op_state.port.load(Ordering::SeqCst);
    if op_state.running.load(Ordering::SeqCst) {
        return Ok(format!(
            "Operator terminal already running on port {preferred}"
        ));
    }

    // Try preferred port (7876); fall back to next free port if a ghost socket
    // from a previous crashed session is blocking it.
    let (listener, actual_port) =
        crate::commands::port_manager::bind_with_fallback(preferred, "CLI Operator")
            .await
            .map_err(|e| format!("Failed to bind operator terminal: {e}"))?;

    // Store the actual port so status queries return the real address
    op_state.port.store(actual_port, Ordering::SeqCst);
    let addr = format!("127.0.0.1:{actual_port}");

    op_state.running.store(true, Ordering::SeqCst);

    // Register with the central port registry
    crate::commands::port_registry::register(
        "CLI Operator",
        preferred,
        actual_port,
        "Operator terminal bridge — WebSocket-based CLI relay for Claude Code and IDE agents",
    );
    let running = op_state.running.clone();
    let client_count = op_state.client_count.clone();

    tokio::spawn(async move {
        eprintln!("[CLI Operator] WebSocket server listening on ws://{addr}");
        while running.load(Ordering::SeqCst) {
            match tokio::time::timeout(std::time::Duration::from_millis(500), listener.accept())
                .await
            {
                Ok(Ok((stream, addr))) => {
                    let pool_clone = pool.clone();
                    let bus_clone = Arc::clone(&cli_bus);
                    let cnt_clone = Arc::clone(&client_count);
                    tokio::spawn(handle_connection(
                        stream, addr, pool_clone, bus_clone, cnt_clone,
                    ));
                }
                Ok(Err(e)) => {
                    eprintln!("[CLI Operator] Accept error: {e}");
                }
                Err(_) => { /* timeout — check running flag */ }
            }
        }
        eprintln!("[CLI Operator] WebSocket server stopped.");
    });

    // Ensure the auth token exists on server start so `more-ai auth` works immediately
    let _ = get_or_create_cli_auth_token().await;

    let bound = op_state.port.load(Ordering::SeqCst);
    Ok(format!(
        "CLI Operator Terminal started on ws://127.0.0.1:{bound}"
    ))
}

/// Stop the WebSocket operator terminal.
pub fn stop_operator_server(op_state: &OperatorTerminalState) -> String {
    op_state.running.store(false, Ordering::SeqCst);
    "CLI Operator Terminal stopped".into()
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

/// Start the CLI Operator Terminal (WebSocket server on port 7876).
#[tauri::command]
pub async fn cli_operator_start(
    state: State<'_, AppState>,
    bus: State<'_, CLIBusState>,
    op: State<'_, OperatorTerminalState>,
) -> Result<String, String> {
    // Deref PoolSlot → SqlitePool (PoolSlot implements Deref<Target = SqlitePool>)
    let pool_ref: &sqlx::SqlitePool = &state.pool;
    let pool_clone = pool_ref.clone();
    let bus_arc = Arc::new(CLIBusState {
        mode: bus.mode.clone(),
        transport: bus.transport.clone(),
        pending_approvals: bus.pending_approvals.clone(),
        active_commands: bus.active_commands.clone(),
    });
    start_operator_server(&op, pool_clone, bus_arc).await
}

/// Stop the CLI Operator Terminal.
#[tauri::command]
pub async fn cli_operator_stop(op: State<'_, OperatorTerminalState>) -> Result<String, String> {
    Ok(stop_operator_server(&op))
}

/// Get CLI Operator Terminal status.
#[tauri::command]
pub async fn cli_operator_status(
    op: State<'_, OperatorTerminalState>,
    bus: State<'_, CLIBusState>,
) -> Result<serde_json::Value, String> {
    let running = op.running.load(Ordering::SeqCst);
    let client_count = *op.client_count.lock().await;
    let mode = bus.mode.read().await.to_string();

    let port = op.port.load(Ordering::SeqCst);
    Ok(serde_json::json!({
        "running":      running,
        "port":         port,
        "ws_url":       format!("ws://127.0.0.1:{port}"),
        "client_count": client_count,
        "mode":         mode,
    }))
}

/// Regenerate the CLI auth token (rotates the key, invalidates current connections).
#[tauri::command]
pub async fn cli_operator_regenerate_token() -> Result<String, String> {
    let token = generate_cli_auth_token().await?;
    // Return a masked version for display (first 8 chars + dots)
    let masked = format!("{}...", &token[..token.len().min(12)]);
    Ok(format!(
        "CLI auth token rotated. New token hint: {masked}. Copy from Settings → CLI → Auth Token."
    ))
}

/// Get the CLI auth token hint (last 4 chars) for display in Settings.
/// Never returns the full token over IPC — must be read from keys.db directly.
#[tauri::command]
pub async fn cli_operator_get_token_hint() -> Result<String, String> {
    let token = get_or_create_cli_auth_token().await?;
    if token.len() <= 4 {
        return Ok("••••".into());
    }
    let hint = &token[token.len() - 4..];
    Ok(format!("••••{hint}"))
}

/// Initialize the operator terminal at startup.
/// Starts the WS server if `operator_terminal` transport is enabled.
pub async fn init_operator_terminal(
    pool: sqlx::SqlitePool,
    cli_bus: Arc<CLIBusState>,
    op_state: &OperatorTerminalState,
) {
    // Start if operator_terminal transport is enabled
    let transport_enabled = cli_bus.transport.read().await.operator_terminal;
    if transport_enabled {
        match start_operator_server(op_state, pool, cli_bus).await {
            Ok(msg) => eprintln!("[CLI Operator] {msg}"),
            Err(e) => eprintln!("[CLI Operator] Failed to start on init: {e}"),
        }
    } else {
        eprintln!("[CLI Operator] Transport disabled — WebSocket server not started (enable via Settings → CLI)");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(target: &str, command: &str) -> crate::commands::cli_bus::CLICommand {
        crate::commands::cli_bus::CLICommand::new_internal(
            "operator-test",
            target,
            "test intent",
            command,
            HashMap::new(),
            vec![],
        )
    }

    #[tokio::test]
    async fn unwired_operator_targets_report_unavailable() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite");

        for target in ["@more-ai/swarm", "@more-ai/knowledge", "@more-ai/music"] {
            let (status, message) = dispatch_operator_target(&command(target, "run"), &pool)
                .await
                .expect("unavailable outcome");
            assert_eq!(status, "unavailable");
            assert!(message.contains("unavailable"));
        }
    }
}
