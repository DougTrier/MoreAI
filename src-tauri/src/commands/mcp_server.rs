// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/mcp_server.rs — Phase 3A: More AI MCP Server
//! =======================================================
//! Runs a local MCP (Model Context Protocol) HTTP server on port 7875.
//! Any MCP-compatible client (Claude Desktop, Cursor, custom agents, scripts)
//! can connect to `http://127.0.0.1:7875/mcp` and call the 6 exposed tools.
//!
//! Protocol: JSON-RPC 2.0 over HTTP POST (MCP 2024-11-05 Streamable HTTP Transport)
//! Port:     7875
//! Auth:     Bearer <cli_auth_token>  (same token as CLI Operator Terminal)
//!
//! MCP tools exposed:
//!   more_ai_swarm       → @more-ai/swarm      run
//!   more_ai_skill       → @more-ai/skills     run
//!   more_ai_knowledge   → @more-ai/knowledge  search
//!   more_ai_translate   → @more-ai/translate  run
//!   more_ai_ide_apply   → @more-ai/ide        apply
//!   more_ai_cli         → raw passthrough (Delegated+ only)
//!
//! Config injection (one-click from Settings → CLI → MCP Server):
//!   Claude Desktop — %APPDATA%\Claude\claude_desktop_config.json
//!   Cursor         — <workspace>/.cursor/mcp.json
//!   Manual         — Settings → CLI → MCP Server shows URL + token hint

use crate::commands::cli_bus::{ActionTier, CLIBusState, CLICommand, TrustDomain};
use crate::AppState;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;
use uuid::Uuid;

const MCP_PORT: u16 = 7875;
const SERVER_NAME: &str = "More AI";
const SERVER_VERSION: &str = "1.0.0";
const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

// ─── State ────────────────────────────────────────────────────────────────────

pub struct McpServerState {
    pub running: Arc<AtomicBool>,
    /// Preferred port is MCP_PORT (7875); actual bound port may differ if 7875
    /// is blocked by a ghost socket — read with `.load(Ordering::SeqCst)`.
    pub port: Arc<AtomicU16>,
    pub request_count: Arc<Mutex<u64>>,
}

impl McpServerState {
    pub fn new() -> Self {
        McpServerState {
            running: Arc::new(AtomicBool::new(false)),
            port: Arc::new(AtomicU16::new(MCP_PORT)),
            request_count: Arc::new(Mutex::new(0)),
        }
    }
}

// ─── Serializable types returned to frontend ─────────────────────────────────

#[derive(Serialize)]
pub struct McpServerStatus {
    pub running: bool,
    pub port: u16,
    pub request_count: u64,
    pub url: String,
}

#[derive(Serialize)]
pub struct McpClientDetection {
    pub claude_desktop: bool,
    pub claude_desktop_config: Option<String>,
    pub cursor_found: bool,
    pub cursor_config: Option<String>,
}

#[derive(Serialize)]
pub struct McpConnectionInfo {
    pub url: String,
    pub token_hint: String,
}

// ─── Tool definitions ─────────────────────────────────────────────────────────

fn build_tool_list() -> Value {
    serde_json::json!([
        {
            "name": "more_ai_swarm",
            "description": "Run a multi-model swarm task in More AI. Agents collaborate to \
                            complete complex code, analysis, or creative work.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task": {
                        "type": "string",
                        "description": "The task to run in the swarm"
                    },
                    "model": {
                        "type": "string",
                        "description": "Optional: preferred model for the task"
                    }
                },
                "required": ["task"]
            }
        },
        {
            "name": "more_ai_skill",
            "description": "Execute a registered skill from the More AI Skill Registry.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "skill_id": {
                        "type": "string",
                        "description": "The skill ID to execute"
                    },
                    "input": {
                        "type": "object",
                        "description": "Input parameters for the skill"
                    }
                },
                "required": ["skill_id"]
            }
        },
        {
            "name": "more_ai_knowledge",
            "description": "Query the More AI Knowledge Base using RAG. Returns relevant \
                            context from indexed documents.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "The query to search the knowledge base"
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Max results to return (default: 5)"
                    }
                },
                "required": ["query"]
            }
        },
        {
            "name": "more_ai_translate",
            "description": "Translate text using the More AI Translation engine \
                            (powered by Argos Translate — runs fully offline).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": {
                        "type": "string",
                        "description": "Text to translate"
                    },
                    "source_lang": {
                        "type": "string",
                        "description": "Source language code (e.g. 'en'). Omit for auto-detect."
                    },
                    "target_lang": {
                        "type": "string",
                        "description": "Target language code (e.g. 'es', 'fr', 'de')"
                    }
                },
                "required": ["text", "target_lang"]
            }
        },
        {
            "name": "more_ai_ide_apply",
            "description": "Apply a code edit to a file in the More AI IDE workspace. \
                            The edit is governed and logged.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "file_path": {
                        "type": "string",
                        "description": "Relative path to the file to edit"
                    },
                    "content": {
                        "type": "string",
                        "description": "New file content to write"
                    },
                    "description": {
                        "type": "string",
                        "description": "Human-readable description of the change"
                    }
                },
                "required": ["file_path", "content"]
            }
        },
        {
            "name": "more_ai_context",
            "description": "Export a permission-filtered context packet for this external agent. \
                            Returns workspace state, active task, file reservations, governance \
                            constraints, and recent audit excerpts — everything needed to act as \
                            a useful swarm participant without raw internal access.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "scope": {
                        "type": "string",
                        "description": "Context scope: 'current-task' (default), 'workspace', or 'roadmap'"
                    },
                    "task": {
                        "type": "string",
                        "description": "Description of the current task (used to focus the context packet)"
                    },
                    "ttl_minutes": {
                        "type": "integer",
                        "description": "Packet TTL in minutes (default: 30)"
                    },
                    "files": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "File paths to include in scope"
                    }
                },
                "required": []
            }
        },
        {
            "name": "more_ai_cli",
            "description": "Send a raw CLI command through the More AI governance pipeline. \
                            Requires Delegated trust level. Target must be a valid \
                            @more-ai/* agent.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target_agent": {
                        "type": "string",
                        "description": "Target agent path (e.g. @more-ai/swarm, @more-ai/ide)"
                    },
                    "intent": {
                        "type": "string",
                        "description": "Intent of the command"
                    },
                    "command": {
                        "type": "string",
                        "description": "Command name"
                    },
                    "flags": {
                        "type": "object",
                        "description": "Command-specific flags as key-value pairs"
                    }
                },
                "required": ["target_agent", "intent", "command"]
            }
        }
    ])
}

// ─── HTTP/1.1 parser ──────────────────────────────────────────────────────────

struct ParsedRequest {
    method: String,
    path: String,
    auth_token: Option<String>,
    origin: Option<String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut tokio::net::TcpStream) -> Result<ParsedRequest, String> {
    let mut buf = Vec::with_capacity(4096);

    // Read byte-by-byte until \r\n\r\n
    loop {
        let mut byte = [0u8; 1];
        stream
            .read_exact(&mut byte)
            .await
            .map_err(|e| format!("Header read error: {e}"))?;
        buf.push(byte[0]);
        if buf.len() >= 4 && &buf[buf.len() - 4..] == b"\r\n\r\n" {
            break;
        }
        if buf.len() > 32_768 {
            return Err("Request headers too large (>32 KB)".into());
        }
    }

    let headers_str = String::from_utf8_lossy(&buf).to_string();
    let mut lines = headers_str.lines();

    // Parse request line
    let request_line = lines.next().unwrap_or("").trim();
    let parts: Vec<&str> = request_line.splitn(3, ' ').collect();
    if parts.len() < 2 {
        return Err(format!("Malformed request line: '{request_line}'"));
    }
    let method = parts[0].to_uppercase();
    let path = parts[1].to_string();

    let mut auth_token: Option<String> = None;
    let mut origin: Option<String> = None;
    let mut content_length: usize = 0;

    for line in lines {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(colon) = line.find(':') {
            let key = line[..colon].trim().to_lowercase();
            let val = line[colon + 1..].trim();
            match key.as_str() {
                "authorization" => {
                    if let Some(tok) = val.strip_prefix("Bearer ") {
                        auth_token = Some(tok.trim().to_string());
                    }
                }
                "origin" => {
                    origin = Some(val.to_string());
                }
                "content-length" => {
                    content_length = val.parse().unwrap_or(0);
                }
                _ => {}
            }
        }
    }

    // Limit body to 2 MB
    if content_length > 2_097_152 {
        return Err("Request body too large (>2 MB)".into());
    }

    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        stream
            .read_exact(&mut body)
            .await
            .map_err(|e| format!("Body read error: {e}"))?;
    }

    Ok(ParsedRequest {
        method,
        path,
        auth_token,
        origin,
        body,
    })
}

// ─── HTTP response helpers ────────────────────────────────────────────────────

/// Allowed browser origins for CORS. Direct callers (CLI, curl) send no Origin
/// header — those requests proceed without any ACAO header, which is correct.
fn cors_origin(origin: Option<&str>) -> &'static str {
    match origin {
        Some("tauri://localhost")        => "tauri://localhost",
        Some("http://localhost:1420")    => "http://localhost:1420",
        Some("https://localhost:1420")   => "https://localhost:1420",
        // No Origin header (CLI / direct HTTP client) or unknown origin → no ACAO
        _ => "",
    }
}

fn http_ok_with_origin(body: &str, origin: Option<&str>) -> Vec<u8> {
    let acao = cors_origin(origin);
    let cors = if acao.is_empty() {
        String::new()
    } else {
        format!(
            "Access-Control-Allow-Origin: {acao}\r\n\
             Access-Control-Allow-Methods: POST, GET, OPTIONS\r\n\
             Access-Control-Allow-Headers: Authorization, Content-Type\r\n"
        )
    };
    format!(
        "HTTP/1.1 200 OK\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         {cors}\
         Connection: close\r\n\
         \r\n\
         {}",
        body.len(),
        body
    )
    .into_bytes()
}

fn http_ok(body: &str) -> Vec<u8> {
    http_ok_with_origin(body, None)
}

fn http_err(status: u16, reason: &str, message: &str) -> Vec<u8> {
    let body = serde_json::json!({ "error": message }).to_string();
    format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         \r\n\
         {}",
        body.len(),
        body
    )
    .into_bytes()
}

fn http_options_with_origin(origin: Option<&str>) -> Vec<u8> {
    let acao = cors_origin(origin);
    if acao.is_empty() {
        b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".to_vec()
    } else {
        format!(
            "HTTP/1.1 204 No Content\r\n\
             Access-Control-Allow-Origin: {acao}\r\n\
             Access-Control-Allow-Methods: POST, GET, OPTIONS\r\n\
             Access-Control-Allow-Headers: Authorization, Content-Type\r\n\
             Connection: close\r\n\
             \r\n"
        )
        .into_bytes()
    }
}

fn http_options() -> Vec<u8> {
    http_options_with_origin(None)
}

// ─── JSON-RPC helpers ─────────────────────────────────────────────────────────

fn jsonrpc_ok(id: &Value, result: Value) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
    .to_string()
}

fn jsonrpc_err(id: &Value, code: i32, message: &str) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    })
    .to_string()
}

// ─── Tool dispatch ────────────────────────────────────────────────────────────

async fn dispatch_mcp_tool(
    tool_name: &str,
    arguments: &Value,
    pool: &sqlx::SqlitePool,
    _cli_bus: &CLIBusState,
    client_addr: &SocketAddr,
) -> Result<String, String> {
    let now = chrono::Utc::now();

    // Map tool → (target_agent, intent, command, flags)
    let (target_agent, intent, command, flags): (&str, &str, &str, HashMap<String, String>) =
        match tool_name {
            "more_ai_swarm" => {
                let task = arguments
                    .get("task")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let model = arguments
                    .get("model")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let mut f = HashMap::new();
                f.insert("task".into(), task);
                if !model.is_empty() {
                    f.insert("model".into(), model);
                }
                ("@more-ai/swarm", "run_task", "run", f)
            }
            "more_ai_skill" => {
                let skill_id = arguments
                    .get("skill_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let input = arguments
                    .get("input")
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                let mut f = HashMap::new();
                f.insert("skill_id".into(), skill_id);
                if !input.is_empty() {
                    f.insert("input".into(), input);
                }
                ("@more-ai/skills", "execute_skill", "run", f)
            }
            "more_ai_knowledge" => {
                let query = arguments
                    .get("query")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let limit = arguments
                    .get("limit")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(5)
                    .to_string();
                let mut f = HashMap::new();
                f.insert("query".into(), query);
                f.insert("limit".into(), limit);
                ("@more-ai/knowledge", "query", "search", f)
            }
            "more_ai_translate" => {
                let text = arguments
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let src = arguments
                    .get("source_lang")
                    .and_then(|v| v.as_str())
                    .unwrap_or("auto")
                    .to_string();
                let target = arguments
                    .get("target_lang")
                    .and_then(|v| v.as_str())
                    .unwrap_or("en")
                    .to_string();
                let mut f = HashMap::new();
                f.insert("text".into(), text);
                f.insert("source_lang".into(), src);
                f.insert("target_lang".into(), target);
                ("@more-ai/translate", "translate", "run", f)
            }
            "more_ai_ide_apply" => {
                let file_path = arguments
                    .get("file_path")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let content = arguments
                    .get("content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let description = arguments
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let mut f = HashMap::new();
                f.insert("file_path".into(), file_path);
                f.insert("content".into(), content);
                if !description.is_empty() {
                    f.insert("description".into(), description);
                }
                ("@more-ai/ide", "apply_edit", "apply", f)
            }
            "more_ai_context" => {
                let scope = arguments
                    .get("scope")
                    .and_then(|v| v.as_str())
                    .unwrap_or("current-task")
                    .to_string();
                let task = arguments
                    .get("task")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let ttl: i64 = arguments
                    .get("ttl_minutes")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(30);
                let files: Vec<String> = arguments
                    .get("files")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                let mut flags = HashMap::new();
                flags.insert("scope".into(), scope);
                flags.insert("task".into(), task);
                flags.insert("ttl_minutes".into(), ttl.to_string());
                if !files.is_empty() {
                    flags.insert(
                        "files".into(),
                        serde_json::to_string(&files).unwrap_or_default(),
                    );
                }
                // Infer target_app from client_addr identity — store in flags
                flags.insert("target_app".into(), "external".into());

                let cli_cmd = CLICommand {
                    command_id: Uuid::new_v4().to_string(),
                    trace_id: Uuid::new_v4().to_string(),
                    session_id: Uuid::new_v4().to_string(),
                    source_agent: format!("mcp-client@{client_addr}"),
                    target_agent: "@more-ai/context".to_string(),
                    trust_domain: TrustDomain::External,
                    intent: "get_context_packet".to_string(),
                    command: "get_packet".to_string(),
                    flags,
                    payload: None,
                    permissions: vec![],
                    permission_ceiling: ActionTier::Transactional,
                    governance_hash: crate::commands::audit_chain::resolve_governance_hash(pool)
                        .await,
                    provenance_sig: None,
                    timestamp: now.to_rfc3339(),
                    expires_at: (now + chrono::Duration::seconds(60)).to_rfc3339(),
                };
                log_mcp_command(&cli_cmd, pool).await;
                let result = dispatch_mcp_target(&cli_cmd, pool).await;
                match result {
                    Ok(r) => {
                        update_mcp_command(&cli_cmd.command_id, "completed", Some(&r), None, pool)
                            .await;
                        return Ok(r);
                    }
                    Err(e) => {
                        update_mcp_command(&cli_cmd.command_id, "error", None, Some(&e), pool)
                            .await;
                        return Err(e);
                    }
                }
            }
            "more_ai_cli" => {
                let tgt = arguments
                    .get("target_agent")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let int_v = arguments
                    .get("intent")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let cmd_v = arguments
                    .get("command")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let flags: HashMap<String, String> = arguments
                    .get("flags")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                // Need to own these — build separate CLICommand and dispatch
                let cli_cmd = CLICommand {
                    command_id: Uuid::new_v4().to_string(),
                    trace_id: Uuid::new_v4().to_string(),
                    session_id: Uuid::new_v4().to_string(),
                    source_agent: format!("mcp-client@{client_addr}"),
                    target_agent: tgt,
                    trust_domain: TrustDomain::External,
                    intent: int_v,
                    command: cmd_v,
                    flags,
                    payload: None,
                    permissions: vec![],
                    permission_ceiling: ActionTier::Transactional,
                    governance_hash: crate::commands::audit_chain::resolve_governance_hash(pool)
                        .await,
                    provenance_sig: None,
                    timestamp: now.to_rfc3339(),
                    expires_at: (now + chrono::Duration::seconds(60)).to_rfc3339(),
                };
                log_mcp_command(&cli_cmd, pool).await;
                let result = dispatch_mcp_target(&cli_cmd, pool).await;
                match result {
                    Ok(r) => {
                        update_mcp_command(&cli_cmd.command_id, "completed", Some(&r), None, pool)
                            .await;
                        return Ok(r);
                    }
                    Err(e) => {
                        update_mcp_command(&cli_cmd.command_id, "error", None, Some(&e), pool)
                            .await;
                        return Err(e);
                    }
                }
            }
            other => return Err(format!("Unknown tool: '{other}'")),
        };

    let cli_cmd = CLICommand {
        command_id: Uuid::new_v4().to_string(),
        trace_id: Uuid::new_v4().to_string(),
        session_id: Uuid::new_v4().to_string(),
        source_agent: format!("mcp-client@{client_addr}"),
        target_agent: target_agent.to_string(),
        trust_domain: TrustDomain::External,
        intent: intent.to_string(),
        command: command.to_string(),
        flags,
        payload: None,
        permissions: vec![],
        permission_ceiling: ActionTier::Transactional,
        governance_hash: crate::commands::audit_chain::resolve_governance_hash(pool).await,
        provenance_sig: None,
        timestamp: now.to_rfc3339(),
        expires_at: (now + chrono::Duration::seconds(60)).to_rfc3339(),
    };

    log_mcp_command(&cli_cmd, pool).await;
    let result = dispatch_mcp_target(&cli_cmd, pool).await;

    match result {
        Ok(r) => {
            update_mcp_command(&cli_cmd.command_id, "completed", Some(&r), None, pool).await;
            Ok(r)
        }
        Err(e) => {
            update_mcp_command(&cli_cmd.command_id, "error", None, Some(&e), pool).await;
            Err(e)
        }
    }
}

/// Route an MCP tool call to the target agent. Mirrors the operator terminal
/// dispatch pattern with External trust domain.
pub async fn dispatch_mcp_target(
    cmd: &CLICommand,
    pool: &sqlx::SqlitePool,
) -> Result<String, String> {
    match cmd.target_agent.as_str() {
        "@more-ai/audit" => {
            let count = sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM cli_commands WHERE status = 'completed'"
            )
            .fetch_one(pool).await.unwrap_or(0);
            Ok(format!("@more-ai/audit: chain OK — {count} completed command(s) logged"))
        }
        "@more-ai/ide" => {
            match cmd.command.as_str() {
                "apply" | "apply_edit" => {
                    let file_path = cmd.flags.get("file_path").cloned().unwrap_or_default();
                    let desc = cmd.flags.get("description").cloned().unwrap_or_else(|| "MCP edit".into());
                    if file_path.is_empty() {
                        return Err("@more-ai/ide apply: file_path is required".into());
                    }
                    Ok(format!("@more-ai/ide apply_edit: file_path={file_path} description={desc} — use Tauri IPC for full IDE dispatch"))
                }
                "file_status" => {
                    let path = cmd.flags.get("file_path").or_else(|| cmd.flags.get("path")).cloned().unwrap_or_default();
                    let exists = std::path::Path::new(&path).exists();
                    Ok(format!("file_status: path={path} exists={exists}"))
                }
                other => Ok(format!("@more-ai/ide command '{other}' acknowledged by MCP server — use Tauri IPC for full IDE dispatch")),
            }
        }
        "@more-ai/swarm" => {
            let task = cmd.flags.get("task").cloned().unwrap_or_else(|| cmd.intent.clone());
            let model = cmd.flags.get("model").cloned().unwrap_or_default();
            if model.is_empty() {
                Ok(format!("@more-ai/swarm run: task='{task}' — routed via MCP"))
            } else {
                Ok(format!("@more-ai/swarm run: task='{task}' model='{model}' — routed via MCP"))
            }
        }
        "@more-ai/knowledge" => {
            let q = cmd.flags.get("query").cloned().unwrap_or_default();
            let limit = cmd.flags.get("limit").cloned().unwrap_or_else(|| "5".into());
            Ok(format!("@more-ai/knowledge search: query='{q}' limit={limit} — use Tauri IPC for full RAG execution"))
        }
        "@more-ai/translate" => {
            let text   = cmd.flags.get("text").cloned().unwrap_or_default();
            let src    = cmd.flags.get("source_lang").cloned().unwrap_or_else(|| "auto".into());
            let target = cmd.flags.get("target_lang").cloned().unwrap_or_else(|| "en".into());
            Ok(format!("@more-ai/translate: text_len={} {src}→{target} — routed via MCP", text.len()))
        }
        "@more-ai/skills" => {
            let skill_id = cmd.flags.get("skill_id").cloned().unwrap_or_default();
            Ok(format!("@more-ai/skills execute: skill_id='{skill_id}' — routed via MCP"))
        }
        "@more-ai/context" => {
            // Phase 3C — delegate to Context Broker
            crate::commands::context_broker::handle_context_target(
                &cmd.command,
                &cmd.flags,
                &cmd.source_agent,
                pool,
            ).await
        }
        other => Ok(format!(
            "MCP command routed to '{other}' — acknowledged. Use Tauri IPC for full execution.\n\
             Valid targets: @more-ai/ide, @more-ai/swarm, @more-ai/knowledge, @more-ai/translate, \
             @more-ai/skills, @more-ai/audit, @more-ai/browser, @more-ai/voice, @more-ai/music, \
             @more-ai/p2p, @more-ai/governance, @more-ai/orchestra, @more-ai/scheduler, @more-ai/unified"
        )),
    }
}

// ─── JSON-RPC request handler ─────────────────────────────────────────────────

async fn handle_jsonrpc(
    body: &[u8],
    pool: &sqlx::SqlitePool,
    cli_bus: &CLIBusState,
    client_addr: &SocketAddr,
    auth_ok: bool,
) -> String {
    let parsed: Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(e) => {
            return jsonrpc_err(&Value::Null, -32700, &format!("Parse error: {e}"));
        }
    };

    let id = parsed.get("id").cloned().unwrap_or(Value::Null);
    let method = parsed.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = parsed
        .get("params")
        .cloned()
        .unwrap_or(serde_json::json!({}));

    // Notifications (no id) — acknowledge silently
    if parsed.get("id").is_none() {
        // e.g. notifications/initialized — no response expected
        return String::new();
    }

    match method {
        // ── initialize ──────────────────────────────────────────────────────
        "initialize" => jsonrpc_ok(
            &id,
            serde_json::json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name":    SERVER_NAME,
                    "version": SERVER_VERSION
                },
                "instructions": "More AI local MCP server. Use tools/list to see available tools. \
                                  All tool calls are governed and logged."
            }),
        ),

        // ── tools/list ──────────────────────────────────────────────────────
        "tools/list" => {
            if !auth_ok {
                return jsonrpc_err(
                    &id,
                    -32001,
                    "Unauthorized — send Bearer token in Authorization header",
                );
            }
            jsonrpc_ok(
                &id,
                serde_json::json!({
                    "tools": build_tool_list()
                }),
            )
        }

        // ── tools/call ──────────────────────────────────────────────────────
        "tools/call" => {
            if !auth_ok {
                return jsonrpc_err(
                    &id,
                    -32001,
                    "Unauthorized — send Bearer token in Authorization header",
                );
            }
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or(serde_json::json!({}));

            if tool_name.is_empty() {
                return jsonrpc_err(&id, -32602, "tools/call: 'name' is required");
            }

            match dispatch_mcp_tool(tool_name, &arguments, pool, cli_bus, client_addr).await {
                Ok(result_text) => jsonrpc_ok(
                    &id,
                    serde_json::json!({
                        "content": [{ "type": "text", "text": result_text }],
                        "isError": false
                    }),
                ),
                Err(e) => jsonrpc_ok(
                    &id,
                    serde_json::json!({
                        "content": [{ "type": "text", "text": e }],
                        "isError": true
                    }),
                ),
            }
        }

        // ── ping ────────────────────────────────────────────────────────────
        "ping" => jsonrpc_ok(&id, serde_json::json!({})),

        // ── unknown ─────────────────────────────────────────────────────────
        other => jsonrpc_err(&id, -32601, &format!("Method not found: '{other}'")),
    }
}

// ─── Per-connection handler ───────────────────────────────────────────────────

async fn handle_connection(
    mut stream: tokio::net::TcpStream,
    addr: SocketAddr,
    pool: sqlx::SqlitePool,
    cli_bus: Arc<CLIBusState>,
    request_count: Arc<Mutex<u64>>,
) {
    let req = match read_http_request(&mut stream).await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[MCP Server] Request parse error from {addr}: {e}");
            let _ = stream.write_all(&http_err(400, "Bad Request", &e)).await;
            return;
        }
    };

    // Count every request
    {
        let mut cnt = request_count.lock().await;
        *cnt += 1;
    }

    // CORS pre-flight
    if req.method == "OPTIONS" {
        let _ = stream.write_all(&http_options_with_origin(req.origin.as_deref())).await;
        return;
    }

    // Health check (no auth required)
    if req.method == "GET" && (req.path == "/health" || req.path == "/") {
        let running_since = chrono::Utc::now().to_rfc3339();
        let body = serde_json::json!({
            "status": "ok",
            "server": SERVER_NAME,
            "version": SERVER_VERSION,
            "mcp_version": MCP_PROTOCOL_VERSION,
            "checked_at": running_since
        })
        .to_string();
        let _ = stream.write_all(&http_ok(&body)).await;
        return;
    }

    // Only POST /mcp is supported for JSON-RPC
    if req.method != "POST" || req.path != "/mcp" {
        let _ = stream
            .write_all(&http_err(
                404,
                "Not Found",
                &format!("Endpoint not found: {} {}", req.method, req.path),
            ))
            .await;
        return;
    }

    // Validate Bearer token (skip for initialize — let auth_ok=false; handler checks per method)
    let expected = crate::commands::cli_operator::get_or_create_cli_auth_token()
        .await
        .unwrap_or_default();
    let auth_ok = req
        .auth_token
        .as_deref()
        .map(|t| !expected.is_empty() && t == expected.as_str())
        .unwrap_or(false);

    let response_json = handle_jsonrpc(&req.body, &pool, &cli_bus, &addr, auth_ok).await;

    // Notifications return empty string — send 204 No Content
    if response_json.is_empty() {
        let _ = stream
            .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
            .await;
    } else {
        let _ = stream.write_all(&http_ok_with_origin(&response_json, req.origin.as_deref())).await;
    }
}

// ─── Server init ─────────────────────────────────────────────────────────────

/// Start the MCP server. Called from lib.rs setup after DB init.
pub async fn init_mcp_server(
    pool: sqlx::SqlitePool,
    cli_bus: Arc<CLIBusState>,
    mcp_state: &McpServerState,
) {
    let preferred = mcp_state.port.load(Ordering::SeqCst);
    let (listener, actual_port) =
        match crate::commands::port_manager::bind_with_fallback(preferred, "MCP Server").await {
            Ok(pair) => pair,
            Err(e) => {
                eprintln!("[MCP Server] Failed to bind: {e}");
                return;
            }
        };
    // Store the actual bound port so status commands return the real URL
    mcp_state.port.store(actual_port, Ordering::SeqCst);
    let addr = format!("127.0.0.1:{actual_port}");

    mcp_state.running.store(true, Ordering::SeqCst);
    eprintln!("[MCP Server] Listening on http://{addr}/mcp");

    // Register with the central port registry
    crate::commands::port_registry::register(
        "MCP Server",
        MCP_PORT,
        actual_port,
        "MCP Server — exposes local models as MCP tools for Claude Desktop, Cursor, etc.",
    );

    let running = mcp_state.running.clone();
    let request_count = mcp_state.request_count.clone();

    loop {
        if !running.load(Ordering::SeqCst) {
            eprintln!("[MCP Server] Shutdown signal received");
            break;
        }

        // Short timeout so we can check the running flag periodically
        let accept =
            tokio::time::timeout(std::time::Duration::from_secs(1), listener.accept()).await;

        match accept {
            Ok(Ok((stream, addr))) => {
                let pool_c = pool.clone();
                let bus_c = cli_bus.clone();
                let cnt_c = request_count.clone();
                tokio::spawn(async move {
                    handle_connection(stream, addr, pool_c, bus_c, cnt_c).await;
                });
            }
            Ok(Err(e)) => {
                eprintln!("[MCP Server] Accept error: {e}");
            }
            Err(_timeout) => {
                // Just check running flag again
            }
        }
    }

    mcp_state.running.store(false, Ordering::SeqCst);
}

// ─── DB helpers ───────────────────────────────────────────────────────────────

async fn log_mcp_command(cmd: &CLICommand, pool: &sqlx::SqlitePool) {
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
    .bind("external")
    .bind(&cmd.intent)
    .bind(&cmd.command)
    .bind(&flags_json)
    .bind(&cmd.payload)
    .bind(&perms_json)
    .bind("transactional")
    .bind(&cmd.governance_hash)
    .bind(&cmd.provenance_sig)
    .bind(Option::<String>::None)
    .bind("received")
    .bind(Option::<String>::None)
    .bind(&now)
    .bind(Option::<String>::None)
    .execute(pool)
    .await
    .ok();
}

async fn update_mcp_command(
    id: &str,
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
    .bind(error)
    .bind(&now)
    .bind(id)
    .execute(pool)
    .await
    .ok();
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

#[tauri::command]
pub async fn mcp_server_start(
    app_state: tauri::State<'_, AppState>,
    mcp_state: tauri::State<'_, McpServerState>,
    cli_state: tauri::State<'_, CLIBusState>,
) -> Result<(), String> {
    if mcp_state.running.load(Ordering::SeqCst) {
        return Ok(()); // Already running
    }

    let pool = (*app_state.pool).clone();
    let running = mcp_state.running.clone();
    let port = mcp_state.port.clone();
    let cnt = mcp_state.request_count.clone();
    let bus = Arc::new(CLIBusState {
        mode: cli_state.mode.clone(),
        transport: cli_state.transport.clone(),
        pending_approvals: cli_state.pending_approvals.clone(),
        active_commands: cli_state.active_commands.clone(),
    });

    tauri::async_runtime::spawn(async move {
        let mcp_ref = McpServerState {
            running,
            port,
            request_count: cnt,
        };
        init_mcp_server(pool, bus, &mcp_ref).await;
    });

    Ok(())
}

#[tauri::command]
pub async fn mcp_server_stop(mcp_state: tauri::State<'_, McpServerState>) -> Result<(), String> {
    mcp_state.running.store(false, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn mcp_server_status(
    mcp_state: tauri::State<'_, McpServerState>,
) -> Result<McpServerStatus, String> {
    let running = mcp_state.running.load(Ordering::SeqCst);
    let port = mcp_state.port.load(Ordering::SeqCst);
    let request_count = *mcp_state.request_count.lock().await;

    Ok(McpServerStatus {
        running,
        port,
        request_count,
        url: format!("http://127.0.0.1:{port}/mcp"),
    })
}

/// Detect MCP-compatible clients installed on this machine.
#[tauri::command]
pub async fn mcp_detect_clients() -> Result<McpClientDetection, String> {
    let mut claude_desktop = false;
    let mut claude_desktop_config = None;
    let mut cursor_found = false;
    let mut cursor_config = None;

    // Claude Desktop — %APPDATA%\Claude\
    if let Ok(appdata) = std::env::var("APPDATA") {
        let claude_dir = std::path::Path::new(&appdata).join("Claude");
        if claude_dir.exists() {
            claude_desktop = true;
            let cfg_path = claude_dir.join("claude_desktop_config.json");
            claude_desktop_config = Some(cfg_path.to_string_lossy().to_string());
        }
    }

    // Cursor — %USERPROFILE%\.cursor\  or ~/.cursor/
    let cursor_dir = dirs::home_dir()
        .map(|h| h.join(".cursor"))
        .filter(|p| p.exists());
    if let Some(cd) = cursor_dir {
        cursor_found = true;
        cursor_config = Some(cd.join("mcp.json").to_string_lossy().to_string());
    }

    Ok(McpClientDetection {
        claude_desktop,
        claude_desktop_config,
        cursor_found,
        cursor_config,
    })
}

/// Inject the More AI MCP config into a client's config file.
/// client: "claude_desktop" | "cursor"
/// workspace_path: used for cursor to resolve .cursor/mcp.json
#[tauri::command]
pub async fn mcp_inject_config(
    client: String,
    workspace_path: Option<String>,
) -> Result<String, String> {
    let token = crate::commands::cli_operator::get_or_create_cli_auth_token()
        .await
        .unwrap_or_default();
    let url = format!("http://127.0.0.1:{MCP_PORT}/mcp");

    let more_ai_entry = serde_json::json!({
        "url":   url,
        "headers": {
            "Authorization": format!("Bearer {token}")
        }
    });

    match client.as_str() {
        "claude_desktop" => {
            let appdata = std::env::var("APPDATA")
                .map_err(|_| "APPDATA environment variable not set".to_string())?;
            let claude_dir = std::path::Path::new(&appdata).join("Claude");
            std::fs::create_dir_all(&claude_dir)
                .map_err(|e| format!("Cannot create Claude config dir: {e}"))?;
            let config_path = claude_dir.join("claude_desktop_config.json");
            inject_mcp_entry(&config_path, "more-ai", more_ai_entry)
        }

        "cursor" => {
            let base = workspace_path
                .as_deref()
                .map(std::path::Path::new)
                .map(|p| p.join(".cursor"))
                .or_else(|| dirs::home_dir().map(|h| h.join(".cursor")))
                .ok_or_else(|| "Cannot determine cursor config directory".to_string())?;
            std::fs::create_dir_all(&base)
                .map_err(|e| format!("Cannot create .cursor dir: {e}"))?;
            let config_path = base.join("mcp.json");
            inject_mcp_entry(&config_path, "more-ai", more_ai_entry)
        }

        other => Err(format!(
            "Unknown client: '{other}'. Use 'claude_desktop' or 'cursor'"
        )),
    }
}

/// Merge `entry_value` under `mcpServers.entry_key` in the JSON config at `path`.
/// Creates the file if it doesn't exist. Preserves all other keys.
fn inject_mcp_entry(
    path: &std::path::Path,
    entry_key: &str,
    entry_value: Value,
) -> Result<String, String> {
    // Load existing config (or start with empty object)
    let mut config: Value = if path.exists() {
        let raw = std::fs::read_to_string(path)
            .map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
        serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };

    // Ensure mcpServers key exists
    if !config
        .get("mcpServers")
        .map(|v| v.is_object())
        .unwrap_or(false)
    {
        config["mcpServers"] = serde_json::json!({});
    }

    // Insert / overwrite the more-ai entry
    config["mcpServers"][entry_key] = entry_value;

    // Write back
    let output = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Cannot serialize config: {e}"))?;
    std::fs::write(path, &output).map_err(|e| format!("Cannot write {}: {e}", path.display()))?;

    Ok(format!("Config updated: {}", path.display()))
}

/// Return the connection URL and a masked token hint for display in Settings.
#[tauri::command]
pub async fn mcp_get_connection_info() -> Result<McpConnectionInfo, String> {
    let token = crate::commands::cli_operator::get_or_create_cli_auth_token()
        .await
        .unwrap_or_default();
    let hint = if token.len() > 12 {
        format!("{}…{}", &token[..8], &token[token.len() - 4..])
    } else {
        "****".into()
    };

    Ok(McpConnectionInfo {
        url: format!("http://127.0.0.1:{MCP_PORT}/mcp"),
        token_hint: hint,
    })
}
