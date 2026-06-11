// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! lsp_client.rs — Predictive LSP Integration (Phase 6 Task 1)
//!
//! Spawns and manages language server processes (rust-analyzer, tsserver),
//! captures diagnostics/references notifications, persists them to the
//! lsp_* tables and the Operational Knowledge Graph, and integrates with
//! the Predictive Prewarmer (Task 1.6) and KG recall (Task 1.7).
//!
//! Communication uses JSON-RPC 2.0 over process stdio with
//! Content-Length framing per the LSP specification.

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::Mutex;
use uuid::Uuid;

// ── Response types ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspDiagnosticRecord {
    pub id: String,
    pub file_path: String,
    pub start_line: i64,
    pub start_char: i64,
    pub end_line: i64,
    pub end_char: i64,
    pub severity: i64,
    pub code: Option<String>,
    pub message: String,
    pub source: Option<String>,
    pub language_server: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspSymbolRecord {
    pub id: String,
    pub file_path: String,
    pub name: String,
    pub kind: i64,
    pub start_line: i64,
    pub container_name: Option<String>,
    pub language_server: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspReferenceRecord {
    pub id: String,
    pub from_file: String,
    pub from_line: i64,
    pub to_file: String,
    pub to_line: i64,
    pub to_symbol: String,
    pub language_server: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspServerStatus {
    pub language: String,
    pub running: bool,
    pub server_path: String,
    pub workspace_root: String,
    pub diagnostic_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KgRecallResult {
    pub id: String,
    pub label: String,
    pub node_type: String,
    pub confidence: f64,
    pub properties: String,
}

// ── Managed state ─────────────────────────────────────────────────────────────

/// Pending fire-and-forget references: id → (from_file, symbol, from_line)
type PendingRefs = Arc<Mutex<HashMap<u64, (String, String, u32)>>>;

/// Pending synchronous requests: id → oneshot sender for the JSON result value
type PendingSync = Arc<Mutex<HashMap<u64, tokio::sync::oneshot::Sender<serde_json::Value>>>>;

pub struct ServerHandle {
    // AUDIT-CRIT-012: child is stored (not forgotten) so kill_on_drop(true) fires on shutdown
    child: tokio::process::Child,
    writer: Arc<Mutex<tokio::process::ChildStdin>>,
    next_id: Arc<AtomicU64>,
    pending_refs: PendingRefs,
    pending_sync: PendingSync,
    server_path: String,
    workspace_root: String,
}

pub struct LspClientState {
    pub servers: Mutex<HashMap<String, ServerHandle>>,
}

impl LspClientState {
    pub fn new() -> Self {
        LspClientState {
            servers: Mutex::new(HashMap::new()),
        }
    }
}

// ── JSON-RPC framing ──────────────────────────────────────────────────────────

async fn write_rpc(
    writer: &Arc<Mutex<tokio::process::ChildStdin>>,
    msg: serde_json::Value,
) -> Result<(), String> {
    let body = serde_json::to_string(&msg).map_err(|e| e.to_string())?;
    let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
    let mut w = writer.lock().await;
    w.write_all(frame.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    w.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}

fn path_to_uri(path: &str) -> String {
    let norm = path.replace('\\', "/");
    if norm.starts_with('/') {
        format!("file://{norm}")
    } else {
        format!("file:///{norm}")
    }
}

// ── Background notification / response reader ─────────────────────────────────

async fn notification_loop(
    stdout: tokio::process::ChildStdout,
    pool: sqlx::SqlitePool,
    app: AppHandle,
    language: String,
    pending_refs: PendingRefs,
    pending_sync: PendingSync,
) {
    let mut reader = BufReader::new(stdout);
    let mut line_buf = String::new();

    loop {
        let mut content_length: Option<usize> = None;
        loop {
            line_buf.clear();
            match reader.read_line(&mut line_buf).await {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            let line = line_buf.trim_end_matches(['\r', '\n']);
            if line.is_empty() {
                break;
            }
            if let Some(val) = line.strip_prefix("Content-Length: ") {
                content_length = val.trim().parse::<usize>().ok();
            }
        }
        let Some(len) = content_length else {
            continue;
        };

        let mut body = vec![0u8; len];
        if reader.read_exact(&mut body).await.is_err() {
            return;
        }

        let Ok(msg) = serde_json::from_slice::<serde_json::Value>(&body) else {
            continue;
        };

        // Notifications have "method"; responses have "id" but no "method"
        if let Some(method) = msg.get("method").and_then(|m| m.as_str()) {
            match method {
                "textDocument/publishDiagnostics" => {
                    if let Some(params) = msg.get("params") {
                        on_publish_diagnostics(params, &pool, &app, &language).await;
                    }
                }
                "window/showMessage" | "window/logMessage" => {}
                _ => {
                    let _ = app.emit(
                        "lsp:notification",
                        serde_json::json!({
                            "language": &language,
                            "method": method,
                        }),
                    );
                }
            }
        } else if let Some(id) = msg.get("id").and_then(|i| i.as_u64()) {
            // JSON-RPC response — check pending_sync first (synchronous agent tools)
            if let Some(tx) = pending_sync.lock().await.remove(&id) {
                let result = msg
                    .get("result")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                let _ = tx.send(result);
            // Then check fire-and-forget references
            } else if let Some((from_file, symbol, from_line)) =
                pending_refs.lock().await.remove(&id)
            {
                if let Some(result) = msg.get("result") {
                    persist_references(result, &from_file, from_line, &symbol, &pool, &language)
                        .await;
                }
            }
        }
    }
}

// ── Task 1.4: publishDiagnostics handler ──────────────────────────────────────

async fn on_publish_diagnostics(
    params: &serde_json::Value,
    pool: &sqlx::SqlitePool,
    app: &AppHandle,
    language: &str,
) {
    let uri = params.get("uri").and_then(|u| u.as_str()).unwrap_or("");
    let file_path = uri
        .trim_start_matches("file:///")
        .trim_start_matches("file://");

    let _ = sqlx::query("DELETE FROM lsp_diagnostics WHERE file_path = ? AND language_server = ?")
        .bind(file_path)
        .bind(language)
        .execute(pool)
        .await;

    let diags = match params.get("diagnostics").and_then(|d| d.as_array()) {
        Some(d) => d,
        None => return,
    };
    let mut error_count: usize = 0;

    for d in diags {
        let id = Uuid::new_v4().to_string();
        let range = d.get("range");
        let start = range.and_then(|r| r.get("start"));
        let end = range.and_then(|r| r.get("end"));
        let sl = start
            .and_then(|s| s.get("line"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let sc = start
            .and_then(|s| s.get("character"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let el = end
            .and_then(|s| s.get("line"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let ec = end
            .and_then(|s| s.get("character"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let sev = d.get("severity").and_then(|v| v.as_i64()).unwrap_or(1);
        let code = d.get("code").and_then(|v| v.as_str()).map(String::from);
        let msg = d
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let src = d.get("source").and_then(|v| v.as_str()).map(String::from);
        if sev == 1 {
            error_count += 1;
        }

        let _ = sqlx::query(
            "INSERT INTO lsp_diagnostics \
             (id, file_path, start_line, start_char, end_line, end_char, \
              severity, code, message, source, language_server) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(file_path)
        .bind(sl)
        .bind(sc)
        .bind(el)
        .bind(ec)
        .bind(sev)
        .bind(&code)
        .bind(&msg)
        .bind(&src)
        .bind(language)
        .execute(pool)
        .await;

        // KG node for graph-based recall (Task 1.4)
        let short_msg: String = msg.chars().take(80).collect();
        let node_label = format!("{file_path}:{sl} — {short_msg}");
        let props = serde_json::json!({
            "file_path": file_path, "line": sl,
            "severity": sev, "code": code, "message": msg, "language_server": language,
        })
        .to_string();
        let confidence: f64 = if sev == 1 { 0.95 } else { 0.70 };
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_nodes \
             (id, node_type, label, properties, confidence) \
             VALUES (?, 'LSP_Diagnostic', ?, ?, ?)",
        )
        .bind(&id)
        .bind(&node_label)
        .bind(&props)
        .bind(confidence)
        .execute(pool)
        .await;
    }

    let _ = app.emit(
        "lsp:diagnostics_updated",
        serde_json::json!({
            "language": language, "file_path": file_path,
            "total": diags.len(), "errors": error_count,
        }),
    );
    // Task 1.7 signal
    if error_count > 0 {
        let _ = app.emit(
            "lsp:suggest_kg_recall",
            serde_json::json!({
                "file_path": file_path, "error_count": error_count,
            }),
        );
    }
}

// ── Task 1.5: persist reference result into lsp_references + KG edges ─────────

async fn persist_references(
    refs: &serde_json::Value,
    from_file: &str,
    from_line: u32,
    symbol: &str,
    pool: &sqlx::SqlitePool,
    language: &str,
) {
    let locations = match refs.as_array() {
        Some(l) => l,
        None => return,
    };
    let fl = from_line as i64;

    for loc in locations {
        let uri = loc.get("uri").and_then(|u| u.as_str()).unwrap_or("");
        let to_file = uri
            .trim_start_matches("file:///")
            .trim_start_matches("file://");
        let to_line = loc
            .get("range")
            .and_then(|r| r.get("start"))
            .and_then(|s| s.get("line"))
            .and_then(|l| l.as_i64())
            .unwrap_or(0);

        let ref_id = Uuid::new_v4().to_string();
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO lsp_references \
             (id, from_file, from_line, to_file, to_line, to_symbol, language_server) \
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&ref_id)
        .bind(from_file)
        .bind(fl)
        .bind(to_file)
        .bind(to_line)
        .bind(symbol)
        .bind(language)
        .execute(pool)
        .await;

        // KG file nodes + caller→callee edge
        let from_nid = Uuid::new_v4().to_string();
        let to_nid = Uuid::new_v4().to_string();
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_nodes (id, node_type, label, properties, confidence) \
             VALUES (?, 'LspFile', ?, ?, 0.85)",
        )
        .bind(&from_nid)
        .bind(from_file)
        .bind(serde_json::json!({"file": from_file}).to_string())
        .execute(pool)
        .await;
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_nodes (id, node_type, label, properties, confidence) \
             VALUES (?, 'LspFile', ?, ?, 0.85)",
        )
        .bind(&to_nid)
        .bind(to_file)
        .bind(serde_json::json!({"file": to_file}).to_string())
        .execute(pool)
        .await;
        let edge_id = Uuid::new_v4().to_string();
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_edges \
             (id, from_node_id, to_node_id, edge_type, properties) \
             VALUES (?, ?, ?, 'LSP_Reference', ?)",
        )
        .bind(&edge_id)
        .bind(&from_nid)
        .bind(&to_nid)
        .bind(serde_json::json!({"symbol": symbol, "language_server": language}).to_string())
        .execute(pool)
        .await;
    }
}

// ── Tauri commands ─────────────────────────────────────────────────────────────

/// Task 1.2: Spawn language server, initialize, start background reader.
#[tauri::command]
pub async fn start_lsp_client(
    app: AppHandle,
    state: State<'_, AppState>,
    lsp_state: State<'_, LspClientState>,
    language: String,
    server_path: String,
    workspace_root: String,
    extra_args: Option<Vec<String>>,
) -> Result<LspServerStatus, String> {
    let pool = (*state.pool).clone();
    let mut servers = lsp_state.servers.lock().await;
    if servers.contains_key(&language) {
        return Err(format!("LSP server for '{language}' is already running"));
    }

    let mut cmd = Command::new(&server_path);
    crate::commands::process_utils::hide_window_tokio(&mut cmd);
    if let Some(args) = extra_args {
        cmd.args(args);
    }
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn '{server_path}': {e}"))?;
    let stdin = child.stdin.take().ok_or("No stdin")?;
    let stdout = child.stdout.take().ok_or("No stdout")?;

    let writer = Arc::new(Mutex::new(stdin));
    let next_id = Arc::new(AtomicU64::new(1));
    let pending_refs: PendingRefs = Arc::new(Mutex::new(HashMap::new()));
    let pending_sync: PendingSync = Arc::new(Mutex::new(HashMap::new()));

    // Initialize handshake
    let id = next_id.fetch_add(1, Ordering::SeqCst);
    write_rpc(
        &writer,
        serde_json::json!({
            "jsonrpc": "2.0", "id": id, "method": "initialize",
            "params": {
                "processId": std::process::id(),
                "clientInfo": { "name": "MoreAI-LSP", "version": "1.0.0" },
                "rootUri": path_to_uri(&workspace_root),
                "capabilities": {
                    "textDocument": {
                        "publishDiagnostics": { "relatedInformation": true },
                        "references": { "dynamicRegistration": false }
                    },
                    "workspace": { "symbol": {} }
                }
            }
        }),
    )
    .await?;
    write_rpc(
        &writer,
        serde_json::json!({
            "jsonrpc": "2.0", "method": "initialized", "params": {}
        }),
    )
    .await?;

    // AUDIT-CRIT-012: Do NOT forget child — store it in ServerHandle so kill_on_drop(true)
    // fires when the handle is removed, and we can explicitly kill on stop_lsp_client.
    let bg_pending = Arc::clone(&pending_refs);
    let bg_pending_sync = Arc::clone(&pending_sync);
    let bg_pool = pool.clone();
    let bg_app = app.clone();
    let bg_lang = language.clone();
    tauri::async_runtime::spawn(async move {
        notification_loop(
            stdout,
            bg_pool,
            bg_app,
            bg_lang,
            bg_pending,
            bg_pending_sync,
        )
        .await;
    });

    servers.insert(
        language.clone(),
        ServerHandle {
            child,
            writer,
            next_id,
            pending_refs,
            pending_sync,
            server_path: server_path.clone(),
            workspace_root: workspace_root.clone(),
        },
    );

    let _ = app.emit(
        "lsp:server_started",
        serde_json::json!({
            "language": &language, "server_path": &server_path, "workspace_root": &workspace_root,
        }),
    );

    Ok(LspServerStatus {
        language,
        running: true,
        server_path,
        workspace_root,
        diagnostic_count: 0,
    })
}

/// Graceful LSP shutdown.
#[tauri::command]
pub async fn stop_lsp_client(
    app: AppHandle,
    lsp_state: State<'_, LspClientState>,
    language: String,
) -> Result<(), String> {
    let mut servers = lsp_state.servers.lock().await;
    if let Some(mut handle) = servers.remove(&language) {
        let id = handle.next_id.fetch_add(1, Ordering::SeqCst);
        let _ = write_rpc(
            &handle.writer,
            serde_json::json!({
                "jsonrpc": "2.0", "id": id, "method": "shutdown", "params": null
            }),
        )
        .await;
        let _ = write_rpc(
            &handle.writer,
            serde_json::json!({
                "jsonrpc": "2.0", "method": "exit", "params": null
            }),
        )
        .await;
        // AUDIT-CRIT-012: Explicit kill + wait after graceful shutdown messages.
        // kill_on_drop(true) would also fire on drop, but explicit is clearer.
        let _ = handle.child.kill().await;
        let _ = handle.child.wait().await;
    }
    let _ = app.emit(
        "lsp:server_stopped",
        serde_json::json!({ "language": &language }),
    );
    Ok(())
}

/// Notify the language server of an opened document; trigger prewarmer (Task 1.6).
#[tauri::command]
pub async fn open_lsp_document(
    state: State<'_, AppState>,
    lsp_state: State<'_, LspClientState>,
    language: String,
    file_path: String,
    content: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    {
        let servers = lsp_state.servers.lock().await;
        let Some(handle) = servers.get(&language) else {
            return Err(format!("No active LSP server for '{language}'"));
        };
        let lang_id = if language.to_lowercase().contains("rust") {
            "rust"
        } else {
            "typescript"
        };
        write_rpc(
            &handle.writer,
            serde_json::json!({
                "jsonrpc": "2.0", "method": "textDocument/didOpen",
                "params": { "textDocument": {
                    "uri": path_to_uri(&file_path),
                    "languageId": lang_id, "version": 1, "text": content
                }}
            }),
        )
        .await?;
    }

    // Task 1.6: find callers of this file and emit prewarm hints into KG
    let callers: Vec<(String,)> =
        sqlx::query_as("SELECT DISTINCT from_file FROM lsp_references WHERE to_file = ? LIMIT 20")
            .bind(&file_path)
            .fetch_all(pool)
            .await
            .unwrap_or_default();

    for (caller_file,) in callers {
        let node_id = Uuid::new_v4().to_string();
        let props = serde_json::json!({
            "trigger_file": &file_path, "caller_file": &caller_file, "action": "prewarm_on_open"
        })
        .to_string();
        let label = format!("prewarm:{caller_file}");
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_nodes \
             (id, node_type, label, properties, confidence) \
             VALUES (?, 'PrewarmHint', ?, ?, 0.80)",
        )
        .bind(&node_id)
        .bind(&label)
        .bind(&props)
        .execute(pool)
        .await;
    }

    Ok(())
}

/// Send textDocument/references request; response handled by notification_loop (Task 1.5).
#[tauri::command]
pub async fn request_lsp_references(
    lsp_state: State<'_, LspClientState>,
    language: String,
    file_path: String,
    symbol_name: String,
    line: u32,
    character: u32,
) -> Result<(), String> {
    let servers = lsp_state.servers.lock().await;
    let Some(handle) = servers.get(&language) else {
        return Err(format!("No active LSP server for '{language}'"));
    };
    let id = handle.next_id.fetch_add(1, Ordering::SeqCst);
    handle
        .pending_refs
        .lock()
        .await
        .insert(id, (file_path.clone(), symbol_name.clone(), line));
    write_rpc(
        &handle.writer,
        serde_json::json!({
            "jsonrpc": "2.0", "id": id, "method": "textDocument/references",
            "params": {
                "textDocument": { "uri": path_to_uri(&file_path) },
                "position": { "line": line, "character": character },
                "context": { "includeDeclaration": true }
            }
        }),
    )
    .await
}

#[tauri::command]
pub async fn get_lsp_diagnostics(
    state: State<'_, AppState>,
    file_path: Option<String>,
    language: Option<String>,
    max_severity: Option<i64>,
    limit: Option<i64>,
) -> Result<Vec<LspDiagnosticRecord>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(200);
    let sev = max_severity.unwrap_or(4);

    let rows = sqlx::query(
        "SELECT id, file_path, start_line, start_char, end_line, end_char, \
                severity, code, message, source, language_server, created_at \
         FROM lsp_diagnostics \
         WHERE (? IS NULL OR file_path = ?) \
           AND (? IS NULL OR language_server = ?) \
           AND severity <= ? \
         ORDER BY severity ASC, created_at DESC LIMIT ?",
    )
    .bind(&file_path)
    .bind(&file_path)
    .bind(&language)
    .bind(&language)
    .bind(sev)
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            LspDiagnosticRecord {
                id: r.get("id"),
                file_path: r.get("file_path"),
                start_line: r.get("start_line"),
                start_char: r.get("start_char"),
                end_line: r.get("end_line"),
                end_char: r.get("end_char"),
                severity: r.get("severity"),
                code: r.get("code"),
                message: r.get("message"),
                source: r.get("source"),
                language_server: r.get("language_server"),
                created_at: r.get("created_at"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn get_lsp_symbols(
    state: State<'_, AppState>,
    file_path: Option<String>,
    language: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<LspSymbolRecord>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(500);

    let rows = sqlx::query(
        "SELECT id, file_path, name, kind, start_line, container_name, language_server, created_at \
         FROM lsp_symbols \
         WHERE (? IS NULL OR file_path = ?) \
           AND (? IS NULL OR language_server = ?) \
         ORDER BY start_line ASC LIMIT ?"
    )
    .bind(&file_path).bind(&file_path)
    .bind(&language).bind(&language)
    .bind(lim)
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            LspSymbolRecord {
                id: r.get("id"),
                file_path: r.get("file_path"),
                name: r.get("name"),
                kind: r.get("kind"),
                start_line: r.get("start_line"),
                container_name: r.get("container_name"),
                language_server: r.get("language_server"),
                created_at: r.get("created_at"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn get_lsp_references(
    state: State<'_, AppState>,
    to_file: Option<String>,
    to_symbol: Option<String>,
    from_file: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<LspReferenceRecord>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(200);

    let rows = sqlx::query(
        "SELECT id, from_file, from_line, to_file, to_line, to_symbol, language_server, created_at \
         FROM lsp_references \
         WHERE (? IS NULL OR to_file = ?) \
           AND (? IS NULL OR to_symbol = ?) \
           AND (? IS NULL OR from_file = ?) \
         ORDER BY created_at DESC LIMIT ?"
    )
    .bind(&to_file).bind(&to_file)
    .bind(&to_symbol).bind(&to_symbol)
    .bind(&from_file).bind(&from_file)
    .bind(lim)
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            LspReferenceRecord {
                id: r.get("id"),
                from_file: r.get("from_file"),
                from_line: r.get("from_line"),
                to_file: r.get("to_file"),
                to_line: r.get("to_line"),
                to_symbol: r.get("to_symbol"),
                language_server: r.get("language_server"),
                created_at: r.get("created_at"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn get_lsp_status(
    state: State<'_, AppState>,
    lsp_state: State<'_, LspClientState>,
) -> Result<Vec<LspServerStatus>, String> {
    let pool = &*state.pool;
    let servers = lsp_state.servers.lock().await;
    let mut out = vec![];
    for (lang, handle) in servers.iter() {
        let row: (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM lsp_diagnostics WHERE language_server = ?")
                .bind(lang)
                .fetch_one(pool)
                .await
                .unwrap_or((0,));
        out.push(LspServerStatus {
            language: lang.clone(),
            running: true,
            server_path: handle.server_path.clone(),
            workspace_root: handle.workspace_root.clone(),
            diagnostic_count: row.0,
        });
    }
    Ok(out)
}

/// Task 1.7: Query KG for historical patches resolving similar diagnostics.
#[tauri::command]
pub async fn recall_kg_for_diagnostic(
    state: State<'_, AppState>,
    file_path: String,
    error_message: String,
) -> Result<Vec<KgRecallResult>, String> {
    let pool = &*state.pool;
    let kw = format!("%{}%", error_message.chars().take(50).collect::<String>());
    let fkw = format!("%{file_path}%");

    let rows = sqlx::query(
        "SELECT id, node_type, label, properties, confidence FROM kg_nodes \
         WHERE node_type IN ('LSP_Diagnostic', 'ExecutionTrace', 'PatchRecord') \
           AND (properties LIKE ? OR label LIKE ? OR properties LIKE ?) \
         ORDER BY confidence DESC LIMIT 15",
    )
    .bind(&kw)
    .bind(&kw)
    .bind(&fkw)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            KgRecallResult {
                id: r.get("id"),
                label: r.get("label"),
                node_type: r.get("node_type"),
                confidence: r.get("confidence"),
                properties: r.get("properties"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn clear_lsp_file_data(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM lsp_diagnostics WHERE file_path = ?")
        .bind(&file_path)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM lsp_symbols WHERE file_path = ?")
        .bind(&file_path)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM lsp_references WHERE from_file = ? OR to_file = ?")
        .bind(&file_path)
        .bind(&file_path)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ── Synchronous request helper (for agent tools) ──────────────────────────────

/// Sends a JSON-RPC request and waits up to `timeout_secs` for the response.
/// Registers a oneshot sender in `pending_sync`; the notification_loop sends the
/// result back when the matching response arrives.
async fn send_sync_request(
    handle: &ServerHandle,
    method: &str,
    params: serde_json::Value,
    timeout_secs: u64,
) -> Result<serde_json::Value, String> {
    let id = handle
        .next_id
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let (tx, rx) = tokio::sync::oneshot::channel::<serde_json::Value>();
    handle.pending_sync.lock().await.insert(id, tx);

    write_rpc(
        &handle.writer,
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }),
    )
    .await?;

    tokio::time::timeout(std::time::Duration::from_secs(timeout_secs), rx)
        .await
        .map_err(|_| format!("LSP {method} timed out after {timeout_secs}s"))?
        .map_err(|_| "LSP sender dropped before response arrived".to_string())
}

/// Format a location array from LSP into a readable string for the agent.
fn format_locations(locs: &serde_json::Value, label: &str) -> String {
    let arr = match locs.as_array() {
        Some(a) if !a.is_empty() => a,
        _ => return format!("No {label} found."),
    };
    let mut out = format!("{} location(s) found:\n", arr.len());
    for loc in arr.iter().take(20) {
        let uri = loc
            .get("uri")
            .or_else(|| loc.get("targetUri"))
            .and_then(|u| u.as_str())
            .unwrap_or("")
            .trim_start_matches("file:///")
            .trim_start_matches("file://");
        let line = loc
            .get("range")
            .or_else(|| loc.get("targetRange"))
            .and_then(|r| r.get("start"))
            .and_then(|s| s.get("line"))
            .and_then(|l| l.as_u64())
            .unwrap_or(0)
            + 1; // LSP is 0-based, display 1-based
        out.push_str(&format!("  {uri}:{line}\n"));
    }
    out
}

// ── 4-A: Internal (non-Tauri) helpers for agent_tools.rs ────────────────────

/// Internal find_definition — takes &LspClientState directly (no Tauri State wrapper).
pub async fn find_definition_internal(
    lsp_state: &LspClientState,
    language: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<String, String> {
    let servers = lsp_state.servers.lock().await;
    let handle = servers
        .get(&language)
        .ok_or_else(|| format!("No active LSP server for '{language}'."))?;
    let result = send_sync_request(
        handle,
        "textDocument/definition",
        serde_json::json!({
            "textDocument": { "uri": path_to_uri(&file_path) },
            "position": { "line": line, "character": character },
        }),
        15,
    )
    .await?;
    Ok(format_locations(&result, "definition"))
}

/// Internal find_references — takes &LspClientState directly.
pub async fn find_references_internal(
    lsp_state: &LspClientState,
    language: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<String, String> {
    let servers = lsp_state.servers.lock().await;
    let handle = servers
        .get(&language)
        .ok_or_else(|| format!("No active LSP server for '{language}'."))?;
    let result = send_sync_request(
        handle,
        "textDocument/references",
        serde_json::json!({
            "textDocument": { "uri": path_to_uri(&file_path) },
            "position": { "line": line, "character": character },
            "context": { "includeDeclaration": true },
        }),
        15,
    )
    .await?;
    Ok(format_locations(&result, "reference"))
}

/// Internal get_hover — takes &LspClientState directly.
pub async fn get_hover_internal(
    lsp_state: &LspClientState,
    language: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<String, String> {
    let servers = lsp_state.servers.lock().await;
    let handle = servers
        .get(&language)
        .ok_or_else(|| format!("No active LSP server for '{language}'."))?;
    let result = send_sync_request(
        handle,
        "textDocument/hover",
        serde_json::json!({
            "textDocument": { "uri": path_to_uri(&file_path) },
            "position": { "line": line, "character": character },
        }),
        10,
    )
    .await?;
    if result.is_null() {
        return Ok("No hover information available for that position.".to_string());
    }
    let contents = result.get("contents");
    let text = if let Some(c) = contents {
        if let Some(val) = c.get("value").and_then(|v| v.as_str()) {
            val.to_string()
        } else if let Some(s) = c.as_str() {
            s.to_string()
        } else if let Some(arr) = c.as_array() {
            arr.iter()
                .filter_map(|e| {
                    e.get("value")
                        .and_then(|v| v.as_str())
                        .or_else(|| e.as_str())
                })
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            serde_json::to_string(c).unwrap_or_default()
        }
    } else {
        "No hover content returned.".to_string()
    };
    Ok(text)
}

// ── 4-A: Agent-tool Tauri commands ───────────────────────────────────────────

/// Agent tool: find definition of a symbol at a given file position.
/// Returns file path + line number of the declaration.
#[tauri::command]
pub async fn lsp_find_definition(
    lsp_state: State<'_, LspClientState>,
    language: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<String, String> {
    let servers = lsp_state.servers.lock().await;
    let handle = servers.get(&language).ok_or_else(|| {
        format!("No active LSP server for '{language}'. Start it first with start_lsp_client.")
    })?;

    let result = send_sync_request(
        handle,
        "textDocument/definition",
        serde_json::json!({
            "textDocument": { "uri": path_to_uri(&file_path) },
            "position": { "line": line, "character": character },
        }),
        15,
    )
    .await?;

    Ok(format_locations(&result, "definition"))
}

/// Agent tool: find all references to a symbol at a given file position.
/// Synchronous variant — waits for the LSP response directly.
#[tauri::command]
pub async fn lsp_find_references_sync(
    lsp_state: State<'_, LspClientState>,
    language: String,
    file_path: String,
    line: u32,
    character: u32,
    include_declaration: Option<bool>,
) -> Result<String, String> {
    let servers = lsp_state.servers.lock().await;
    let handle = servers
        .get(&language)
        .ok_or_else(|| format!("No active LSP server for '{language}'."))?;

    let result = send_sync_request(
        handle,
        "textDocument/references",
        serde_json::json!({
            "textDocument": { "uri": path_to_uri(&file_path) },
            "position": { "line": line, "character": character },
            "context": { "includeDeclaration": include_declaration.unwrap_or(true) },
        }),
        15,
    )
    .await?;

    Ok(format_locations(&result, "reference"))
}

/// Agent tool: get hover information (type + docs) for a symbol at a file position.
#[tauri::command]
pub async fn lsp_get_hover(
    lsp_state: State<'_, LspClientState>,
    language: String,
    file_path: String,
    line: u32,
    character: u32,
) -> Result<String, String> {
    let servers = lsp_state.servers.lock().await;
    let handle = servers
        .get(&language)
        .ok_or_else(|| format!("No active LSP server for '{language}'."))?;

    let result = send_sync_request(
        handle,
        "textDocument/hover",
        serde_json::json!({
            "textDocument": { "uri": path_to_uri(&file_path) },
            "position": { "line": line, "character": character },
        }),
        10,
    )
    .await?;

    if result.is_null() {
        return Ok("No hover information available for that position.".to_string());
    }

    // LSP hover returns { contents: MarkupContent | MarkedString | ... }
    let contents = result.get("contents");
    let text = if let Some(c) = contents {
        if let Some(val) = c.get("value").and_then(|v| v.as_str()) {
            val.to_string()
        } else if let Some(s) = c.as_str() {
            s.to_string()
        } else if let Some(arr) = c.as_array() {
            arr.iter()
                .filter_map(|e| {
                    e.get("value")
                        .and_then(|v| v.as_str())
                        .or_else(|| e.as_str())
                })
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            serde_json::to_string(c).unwrap_or_default()
        }
    } else {
        "No hover content returned.".to_string()
    };

    Ok(text)
}

/// Detect which language server to use based on workspace contents.
/// Returns "rust" if Cargo.toml present, "typescript" if tsconfig.json or package.json present.
#[tauri::command]
pub fn detect_lsp_language(workspace_root: String) -> Result<Option<String>, String> {
    let ws = std::path::Path::new(&workspace_root);
    if ws.join("Cargo.toml").exists() {
        return Ok(Some("rust".to_string()));
    }
    if ws.join("tsconfig.json").exists() || ws.join("package.json").exists() {
        return Ok(Some("typescript".to_string()));
    }
    Ok(None)
}

/// One-shot: detect language → discover binary → start LSP. Called by the
/// IDE workspace whenever `workspacePath` changes. Returns Ok(true) if the
/// server started, Ok(false) if not applicable (no recognised project type or
/// binary not found on PATH — both are silent, no user error).
#[tauri::command]
pub async fn auto_start_lsp(
    app: AppHandle,
    state: State<'_, AppState>,
    lsp_state: State<'_, LspClientState>,
    workspace_root: String,
) -> Result<bool, String> {
    let ws = std::path::Path::new(&workspace_root);

    // 1. Detect language
    let (language, candidates): (&str, &[&str]) = if ws.join("Cargo.toml").exists() {
        ("rust", &["rust-analyzer", "rust-analyzer.exe"])
    } else if ws.join("tsconfig.json").exists() || ws.join("package.json").exists() {
        (
            "typescript",
            &[
                "typescript-language-server",
                "typescript-language-server.cmd",
                "tsserver",
            ],
        )
    } else {
        return Ok(false); // unrecognised project — silently skip
    };

    // 2. Find binary on PATH
    let server_path = {
        let mut found: Option<String> = None;
        for candidate in candidates {
            let which = if cfg!(target_os = "windows") {
                let mut where_cmd = std::process::Command::new("where");
                crate::commands::process_utils::hide_window(&mut where_cmd);
                where_cmd.arg(candidate).output().ok()
            } else {
                std::process::Command::new("which")
                    .arg(candidate)
                    .output()
                    .ok()
            };
            if let Some(out) = which {
                if out.status.success() {
                    let path = String::from_utf8_lossy(&out.stdout)
                        .lines()
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if !path.is_empty() {
                        found = Some(path);
                        break;
                    }
                }
            }
        }
        match found {
            Some(p) => p,
            None => {
                // Language server not installed — skip silently
                return Ok(false);
            }
        }
    };

    // 3. Start (reuse existing start_lsp_client logic)
    let extra_args: Option<Vec<String>> = if language == "typescript" {
        Some(vec!["--stdio".to_string()])
    } else {
        None
    };

    start_lsp_client(
        app,
        state,
        lsp_state,
        language.to_string(),
        server_path,
        workspace_root,
        extra_args,
    )
    .await
    .map(|_| true)
    .or_else(|e| {
        // Already running is fine — treat as success
        if e.contains("already running") {
            Ok(true)
        } else {
            Err(e)
        }
    })
}
