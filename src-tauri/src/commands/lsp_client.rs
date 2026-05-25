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

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::Mutex;
use uuid::Uuid;
use crate::AppState;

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

/// Pending textDocument/references requests: id → (from_file, symbol, from_line)
type PendingRefs = Arc<Mutex<HashMap<u64, (String, String, u32)>>>;

struct ServerHandle {
    // AUDIT-CRIT-012: child is stored (not forgotten) so kill_on_drop(true) fires on shutdown
    child: tokio::process::Child,
    writer: Arc<Mutex<tokio::process::ChildStdin>>,
    next_id: Arc<AtomicU64>,
    pending_refs: PendingRefs,
    server_path: String,
    workspace_root: String,
}

pub struct LspClientState {
    servers: Mutex<HashMap<String, ServerHandle>>,
}

impl LspClientState {
    pub fn new() -> Self {
        LspClientState { servers: Mutex::new(HashMap::new()) }
    }
}

// ── JSON-RPC framing ──────────────────────────────────────────────────────────

async fn write_rpc(writer: &Arc<Mutex<tokio::process::ChildStdin>>, msg: serde_json::Value) -> Result<(), String> {
    let body = serde_json::to_string(&msg).map_err(|e| e.to_string())?;
    let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
    let mut w = writer.lock().await;
    w.write_all(frame.as_bytes()).await.map_err(|e| e.to_string())?;
    w.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}

fn path_to_uri(path: &str) -> String {
    let norm = path.replace('\\', "/");
    if norm.starts_with('/') { format!("file://{norm}") } else { format!("file:///{norm}") }
}

// ── Background notification / response reader ─────────────────────────────────

async fn notification_loop(
    stdout: tokio::process::ChildStdout,
    pool: sqlx::SqlitePool,
    app: AppHandle,
    language: String,
    pending_refs: PendingRefs,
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
            if line.is_empty() { break; }
            if let Some(val) = line.strip_prefix("Content-Length: ") {
                content_length = val.trim().parse::<usize>().ok();
            }
        }
        let Some(len) = content_length else { continue; };

        let mut body = vec![0u8; len];
        if reader.read_exact(&mut body).await.is_err() { return; }

        let Ok(msg) = serde_json::from_slice::<serde_json::Value>(&body) else { continue; };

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
                    let _ = app.emit("lsp:notification", serde_json::json!({
                        "language": &language,
                        "method": method,
                    }));
                }
            }
        } else if let Some(id) = msg.get("id").and_then(|i| i.as_u64()) {
            // JSON-RPC response — check if it resolves a pending references request
            if let Some((from_file, symbol, from_line)) = pending_refs.lock().await.remove(&id) {
                if let Some(result) = msg.get("result") {
                    persist_references(result, &from_file, from_line, &symbol, &pool, &language).await;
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
        .bind(file_path).bind(language).execute(pool).await;

    let diags = match params.get("diagnostics").and_then(|d| d.as_array()) {
        Some(d) => d,
        None => return,
    };
    let mut error_count: usize = 0;

    for d in diags {
        let id = Uuid::new_v4().to_string();
        let range = d.get("range");
        let start = range.and_then(|r| r.get("start"));
        let end   = range.and_then(|r| r.get("end"));
        let sl  = start.and_then(|s| s.get("line")).and_then(|v| v.as_i64()).unwrap_or(0);
        let sc  = start.and_then(|s| s.get("character")).and_then(|v| v.as_i64()).unwrap_or(0);
        let el  = end.and_then(|s| s.get("line")).and_then(|v| v.as_i64()).unwrap_or(0);
        let ec  = end.and_then(|s| s.get("character")).and_then(|v| v.as_i64()).unwrap_or(0);
        let sev = d.get("severity").and_then(|v| v.as_i64()).unwrap_or(1);
        let code = d.get("code").and_then(|v| v.as_str()).map(String::from);
        let msg  = d.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let src  = d.get("source").and_then(|v| v.as_str()).map(String::from);
        if sev == 1 { error_count += 1; }

        let _ = sqlx::query(
            "INSERT INTO lsp_diagnostics \
             (id, file_path, start_line, start_char, end_line, end_char, \
              severity, code, message, source, language_server) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(&id).bind(file_path)
        .bind(sl).bind(sc).bind(el).bind(ec)
        .bind(sev).bind(&code).bind(&msg).bind(&src).bind(language)
        .execute(pool).await;

        // KG node for graph-based recall (Task 1.4)
        let short_msg: String = msg.chars().take(80).collect();
        let node_label = format!("{file_path}:{sl} — {short_msg}");
        let props = serde_json::json!({
            "file_path": file_path, "line": sl,
            "severity": sev, "code": code, "message": msg, "language_server": language,
        }).to_string();
        let confidence: f64 = if sev == 1 { 0.95 } else { 0.70 };
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_nodes \
             (id, node_type, label, properties, confidence) \
             VALUES (?, 'LSP_Diagnostic', ?, ?, ?)"
        )
        .bind(&id).bind(&node_label).bind(&props).bind(confidence)
        .execute(pool).await;
    }

    let _ = app.emit("lsp:diagnostics_updated", serde_json::json!({
        "language": language, "file_path": file_path,
        "total": diags.len(), "errors": error_count,
    }));
    // Task 1.7 signal
    if error_count > 0 {
        let _ = app.emit("lsp:suggest_kg_recall", serde_json::json!({
            "file_path": file_path, "error_count": error_count,
        }));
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
    let locations = match refs.as_array() { Some(l) => l, None => return };
    let fl = from_line as i64;

    for loc in locations {
        let uri = loc.get("uri").and_then(|u| u.as_str()).unwrap_or("");
        let to_file = uri.trim_start_matches("file:///").trim_start_matches("file://");
        let to_line = loc.get("range")
            .and_then(|r| r.get("start"))
            .and_then(|s| s.get("line"))
            .and_then(|l| l.as_i64())
            .unwrap_or(0);

        let ref_id = Uuid::new_v4().to_string();
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO lsp_references \
             (id, from_file, from_line, to_file, to_line, to_symbol, language_server) \
             VALUES (?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(&ref_id).bind(from_file).bind(fl)
        .bind(to_file).bind(to_line).bind(symbol).bind(language)
        .execute(pool).await;

        // KG file nodes + caller→callee edge
        let from_nid = Uuid::new_v4().to_string();
        let to_nid   = Uuid::new_v4().to_string();
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_nodes (id, node_type, label, properties, confidence) \
             VALUES (?, 'LspFile', ?, ?, 0.85)"
        )
        .bind(&from_nid).bind(from_file)
        .bind(serde_json::json!({"file": from_file}).to_string())
        .execute(pool).await;
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_nodes (id, node_type, label, properties, confidence) \
             VALUES (?, 'LspFile', ?, ?, 0.85)"
        )
        .bind(&to_nid).bind(to_file)
        .bind(serde_json::json!({"file": to_file}).to_string())
        .execute(pool).await;
        let edge_id = Uuid::new_v4().to_string();
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_edges \
             (id, from_node_id, to_node_id, edge_type, properties) \
             VALUES (?, ?, ?, 'LSP_Reference', ?)"
        )
        .bind(&edge_id).bind(&from_nid).bind(&to_nid)
        .bind(serde_json::json!({"symbol": symbol, "language_server": language}).to_string())
        .execute(pool).await;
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
    if let Some(args) = extra_args { cmd.args(args); }
    cmd.stdin(std::process::Stdio::piped())
       .stdout(std::process::Stdio::piped())
       .stderr(std::process::Stdio::null())
       .kill_on_drop(true);

    let mut child = cmd.spawn()
        .map_err(|e| format!("Failed to spawn '{server_path}': {e}"))?;
    let stdin  = child.stdin.take().ok_or("No stdin")?;
    let stdout = child.stdout.take().ok_or("No stdout")?;

    let writer      = Arc::new(Mutex::new(stdin));
    let next_id     = Arc::new(AtomicU64::new(1));
    let pending_refs: PendingRefs = Arc::new(Mutex::new(HashMap::new()));

    // Initialize handshake
    let id = next_id.fetch_add(1, Ordering::SeqCst);
    write_rpc(&writer, serde_json::json!({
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
    })).await?;
    write_rpc(&writer, serde_json::json!({
        "jsonrpc": "2.0", "method": "initialized", "params": {}
    })).await?;

    // AUDIT-CRIT-012: Do NOT forget child — store it in ServerHandle so kill_on_drop(true)
    // fires when the handle is removed, and we can explicitly kill on stop_lsp_client.
    let bg_pending = Arc::clone(&pending_refs);
    let bg_pool    = pool.clone();
    let bg_app     = app.clone();
    let bg_lang    = language.clone();
    tauri::async_runtime::spawn(async move {
        notification_loop(stdout, bg_pool, bg_app, bg_lang, bg_pending).await;
    });

    servers.insert(language.clone(), ServerHandle {
        child,
        writer,
        next_id,
        pending_refs,
        server_path: server_path.clone(),
        workspace_root: workspace_root.clone(),
    });

    let _ = app.emit("lsp:server_started", serde_json::json!({
        "language": &language, "server_path": &server_path, "workspace_root": &workspace_root,
    }));

    Ok(LspServerStatus {
        language, running: true, server_path, workspace_root, diagnostic_count: 0,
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
        let _ = write_rpc(&handle.writer, serde_json::json!({
            "jsonrpc": "2.0", "id": id, "method": "shutdown", "params": null
        })).await;
        let _ = write_rpc(&handle.writer, serde_json::json!({
            "jsonrpc": "2.0", "method": "exit", "params": null
        })).await;
        // AUDIT-CRIT-012: Explicit kill + wait after graceful shutdown messages.
        // kill_on_drop(true) would also fire on drop, but explicit is clearer.
        let _ = handle.child.kill().await;
        let _ = handle.child.wait().await;
    }
    let _ = app.emit("lsp:server_stopped", serde_json::json!({ "language": &language }));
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
        let lang_id = if language.to_lowercase().contains("rust") { "rust" } else { "typescript" };
        write_rpc(&handle.writer, serde_json::json!({
            "jsonrpc": "2.0", "method": "textDocument/didOpen",
            "params": { "textDocument": {
                "uri": path_to_uri(&file_path),
                "languageId": lang_id, "version": 1, "text": content
            }}
        })).await?;
    }

    // Task 1.6: find callers of this file and emit prewarm hints into KG
    let callers: Vec<(String,)> = sqlx::query_as(
        "SELECT DISTINCT from_file FROM lsp_references WHERE to_file = ? LIMIT 20"
    )
    .bind(&file_path).fetch_all(pool).await.unwrap_or_default();

    for (caller_file,) in callers {
        let node_id = Uuid::new_v4().to_string();
        let props = serde_json::json!({
            "trigger_file": &file_path, "caller_file": &caller_file, "action": "prewarm_on_open"
        }).to_string();
        let label = format!("prewarm:{caller_file}");
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO kg_nodes \
             (id, node_type, label, properties, confidence) \
             VALUES (?, 'PrewarmHint', ?, ?, 0.80)"
        )
        .bind(&node_id).bind(&label).bind(&props).execute(pool).await;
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
    handle.pending_refs.lock().await.insert(id, (file_path.clone(), symbol_name.clone(), line));
    write_rpc(&handle.writer, serde_json::json!({
        "jsonrpc": "2.0", "id": id, "method": "textDocument/references",
        "params": {
            "textDocument": { "uri": path_to_uri(&file_path) },
            "position": { "line": line, "character": character },
            "context": { "includeDeclaration": true }
        }
    })).await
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
         ORDER BY severity ASC, created_at DESC LIMIT ?"
    )
    .bind(&file_path).bind(&file_path)
    .bind(&language).bind(&language)
    .bind(sev).bind(lim)
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(|r| {
        use sqlx::Row;
        LspDiagnosticRecord {
            id: r.get("id"), file_path: r.get("file_path"),
            start_line: r.get("start_line"), start_char: r.get("start_char"),
            end_line: r.get("end_line"), end_char: r.get("end_char"),
            severity: r.get("severity"), code: r.get("code"),
            message: r.get("message"), source: r.get("source"),
            language_server: r.get("language_server"), created_at: r.get("created_at"),
        }
    }).collect())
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

    Ok(rows.into_iter().map(|r| {
        use sqlx::Row;
        LspSymbolRecord {
            id: r.get("id"), file_path: r.get("file_path"),
            name: r.get("name"), kind: r.get("kind"),
            start_line: r.get("start_line"), container_name: r.get("container_name"),
            language_server: r.get("language_server"), created_at: r.get("created_at"),
        }
    }).collect())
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

    Ok(rows.into_iter().map(|r| {
        use sqlx::Row;
        LspReferenceRecord {
            id: r.get("id"), from_file: r.get("from_file"),
            from_line: r.get("from_line"), to_file: r.get("to_file"),
            to_line: r.get("to_line"), to_symbol: r.get("to_symbol"),
            language_server: r.get("language_server"), created_at: r.get("created_at"),
        }
    }).collect())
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
        let row: (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM lsp_diagnostics WHERE language_server = ?"
        ).bind(lang).fetch_one(pool).await.unwrap_or((0,));
        out.push(LspServerStatus {
            language: lang.clone(), running: true,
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
    let kw   = format!("%{}%", error_message.chars().take(50).collect::<String>());
    let fkw  = format!("%{file_path}%");

    let rows = sqlx::query(
        "SELECT id, node_type, label, properties, confidence FROM kg_nodes \
         WHERE node_type IN ('LSP_Diagnostic', 'ExecutionTrace', 'PatchRecord') \
           AND (properties LIKE ? OR label LIKE ? OR properties LIKE ?) \
         ORDER BY confidence DESC LIMIT 15"
    )
    .bind(&kw).bind(&kw).bind(&fkw)
    .fetch_all(pool).await.map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(|r| {
        use sqlx::Row;
        KgRecallResult {
            id: r.get("id"), label: r.get("label"),
            node_type: r.get("node_type"), confidence: r.get("confidence"),
            properties: r.get("properties"),
        }
    }).collect())
}

#[tauri::command]
pub async fn clear_lsp_file_data(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM lsp_diagnostics WHERE file_path = ?")
        .bind(&file_path).execute(pool).await.map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM lsp_symbols WHERE file_path = ?")
        .bind(&file_path).execute(pool).await.map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM lsp_references WHERE from_file = ? OR to_file = ?")
        .bind(&file_path).bind(&file_path)
        .execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}
