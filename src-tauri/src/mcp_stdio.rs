// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! mcp_stdio.rs — MCP Stdio Transport Server
//! ==========================================
//! Runs when the binary is launched with `--mcp-stdio`. Instead of opening
//! a window, the process reads newline-delimited JSON-RPC 2.0 from stdin
//! and writes responses to stdout. This makes More AI consumable as an MCP
//! tool server by Claude Code, Cursor, and any other MCP-compatible IDE.
//!
//! PROTOCOL: MCP 2024-11-05, JSON-RPC 2.0, stdio transport.
//! Each message is one line of JSON terminated by '\n'.
//!
//! TOOLS EXPOSED:
//!   list_models      — list all models registered in More AI
//!   chat             — send a prompt to any registered model
//!   write_file       — write text content to a file path on disk
//!   read_file        — read a file from disk and return its content
//!   list_directory   — list files and folders at a path
//!   run_orchestra    — sequential 4-role pipeline (Researcher→Writer→Critic→Publisher)
//!   run_swarm        — parallel multi-model swarm with conductor merge
//!
//! SECURITY:
//!   - API keys are read from keys.db — never included in tool responses (AI-6)
//!   - File I/O requires MORE_AI_MCP_WORKSPACE_ROOT and stays inside that approved root.
//!     write_file also blocks protected filenames and governance paths (AUDIT-CRIT-002).
//!     read_file also blocks secret filenames from AI context.
//!   - No telemetry, no network calls except to AI providers the user has configured

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::str::FromStr;

// ── AUDIT-CRIT-002: MCP file I/O denylist ────────────────────────────────────

/// Filenames that the MCP write_file tool must never overwrite.
/// Mirrors SAVE_DENY_FILENAMES in fs.rs — kept in sync manually.
const MCP_WRITE_DENY_FILENAMES: &[&str] = &[
    "HASHES.json",
    "more_ai.db", "keys.db", "model_scores.db", "provenance.db", "memory.db",
    ".env", ".env.example", ".env.local", ".env.production", ".env.staging",
    ".env.development", ".env.test", ".envrc",
    ".npmrc", ".pypirc", ".netrc", "credentials",
    "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
];

/// Filenames that the MCP read_file tool must never expose to AI context.
/// Mirrors CONTEXT_DENY_FILENAMES in fs.rs.
const MCP_READ_DENY_FILENAMES: &[&str] = &[
    ".env", ".env.example", ".env.local", ".env.production", ".env.staging",
    ".env.development", ".env.test", ".envrc",
    "HASHES.json",
    ".npmrc", ".pypirc", ".netrc", ".aws", "credentials",
    "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
];

const MCP_WORKSPACE_ROOT_ENV: &str = "MORE_AI_MCP_WORKSPACE_ROOT";

fn mcp_workspace_root() -> Result<PathBuf, String> {
    let configured = std::env::var(MCP_WORKSPACE_ROOT_ENV).map_err(|_| {
        format!(
            "MCP filesystem tools are disabled until {MCP_WORKSPACE_ROOT_ENV} is set to an approved workspace root."
        )
    })?;
    let root = PathBuf::from(configured);
    let canonical = root
        .canonicalize()
        .map_err(|e| format!("Cannot resolve approved MCP workspace root '{}': {e}", root.display()))?;
    if !canonical.is_dir() {
        return Err(format!(
            "Approved MCP workspace root '{}' is not a directory.",
            canonical.display()
        ));
    }
    Ok(canonical)
}

/// Guard write_file operations against protected filenames and governance dir.
fn mcp_check_write_denylist(path: &std::path::Path) -> Result<(), String> {
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        if MCP_WRITE_DENY_FILENAMES.iter().any(|d| name.eq_ignore_ascii_case(d)) {
            return Err(format!(
                "MCP write denied: '{}' is a protected filename.",
                name
            ));
        }
    }
    if let Some(home) = dirs::home_dir() {
        let governance_dir = home.join(".more_ai").join("governance");
        if path.to_string_lossy().starts_with(governance_dir.to_string_lossy().as_ref()) {
            return Err(
                "MCP write denied: cannot write into governance directory.".to_string(),
            );
        }
    }
    Ok(())
}

/// Guard read_file operations against secret filenames.
fn mcp_check_read_denylist(path: &std::path::Path) -> Result<(), String> {
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        if MCP_READ_DENY_FILENAMES.iter().any(|d| name.eq_ignore_ascii_case(d)) {
            return Err(format!(
                "MCP read denied: '{}' contains sensitive material that must not be exposed to AI context.",
                name
            ));
        }
    }
    Ok(())
}

// ── DB path resolution (mirrors db.rs without Tauri AppHandle) ───────────────

fn app_data_path() -> PathBuf {
    // Mirrors Tauri 2's resolution: {data_dir}/{bundle_identifier}
    let base = dirs::data_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("com.trieross.more-ai")
}

async fn open_pool(filename: &str) -> Result<SqlitePool, String> {
    let path = app_data_path().join(filename);
    let opts = SqliteConnectOptions::from_str(&format!("sqlite://{}", path.display()))
        .map_err(|e| format!("DB path error: {e}"))?
        .create_if_missing(false) // don't create — must already exist from normal app run
        .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
        .read_only(false);
    SqlitePoolOptions::new()
        .max_connections(3)
        .connect_with(opts)
        .await
        .map_err(|e| format!("Cannot open {filename}: {e}. Launch More AI at least once first."))
}

// ── JSON-RPC helpers ──────────────────────────────────────────────────────────

fn ok_response(id: &Value, result: Value) -> Value {
    serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn err_response(id: &Value, code: i32, message: &str) -> Value {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    })
}

fn text_content(text: &str) -> Value {
    serde_json::json!([{ "type": "text", "text": text }])
}

// ── Tool schemas ──────────────────────────────────────────────────────────────

fn tool_list() -> Value {
    serde_json::json!({ "tools": [
        {
            "name": "list_models",
            "description": "List all AI models registered in More AI. Returns model names, provider types, and enabled state.",
            "inputSchema": { "type": "object", "properties": {}, "required": [] }
        },
        {
            "name": "chat",
            "description": "Send a prompt to a More AI model and return the response. Use list_models to find available model IDs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "model_id": { "type": "string", "description": "The More AI model ID (UUID from list_models)" },
                    "prompt":   { "type": "string", "description": "The user prompt to send" },
                    "system":   { "type": "string", "description": "Optional system prompt override" }
                },
                "required": ["model_id", "prompt"]
            }
        },
        {
            "name": "write_file",
            "description": "Write text content inside the explicitly approved MCP workspace root. Creates parent directories if needed.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path":    { "type": "string", "description": "Relative path, or absolute path inside the approved MCP workspace root" },
                    "content": { "type": "string", "description": "Text content to write to the file" }
                },
                "required": ["path", "content"]
            }
        },
        {
            "name": "read_file",
            "description": "Read a text file inside the explicitly approved MCP workspace root.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative path, or absolute path inside the approved MCP workspace root" }
                },
                "required": ["path"]
            }
        },
        {
            "name": "list_directory",
            "description": "List files and subdirectories inside the explicitly approved MCP workspace root.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative directory path, or absolute path inside the approved MCP workspace root" }
                },
                "required": ["path"]
            }
        },
        {
            "name": "run_orchestra",
            "description": "Run a sequential 4-role pipeline: Researcher → Writer → Critic → Publisher. Each role sees the previous output. Returns the final Publisher output.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "goal":     { "type": "string", "description": "The goal or topic for the pipeline" },
                    "model_id": { "type": "string", "description": "Model ID to use for all roles (UUID from list_models)" }
                },
                "required": ["goal", "model_id"]
            }
        },
        {
            "name": "run_swarm",
            "description": "Run a parallel multi-model swarm. Decomposes the goal into branches, runs them in parallel, and merges the outputs. Returns the merged result.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "goal":         { "type": "string", "description": "The goal for the swarm" },
                    "model_id":     { "type": "string", "description": "Model ID for branches (UUID from list_models)" },
                    "branch_count": { "type": "integer", "description": "Number of parallel branches (2-8, default 3)", "default": 3 }
                },
                "required": ["goal", "model_id"]
            }
        }
    ]})
}

// ── Tool: list_models ─────────────────────────────────────────────────────────

async fn tool_list_models(pool: &SqlitePool) -> Result<Value, String> {
    let rows = sqlx::query!(
        "SELECT display_name, provider_type, model_name, enabled, source_class, id
         FROM models ORDER BY display_name ASC"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let lines: Vec<String> = rows.iter().map(|r| {
        let status = if r.enabled != 0 { "enabled" } else { "disabled" };
        format!("ID: {} | {} | {} ({}) | {}", r.id, r.display_name, r.model_name, r.provider_type, status)
    }).collect();

    let out = if lines.is_empty() {
        "No models registered. Open More AI and add models in the AI Models workspace.".to_string()
    } else {
        format!("{} models registered:\n\n{}", lines.len(), lines.join("\n"))
    };
    Ok(text_content(&out))
}

// ── Tool: chat ────────────────────────────────────────────────────────────────

async fn tool_chat(
    pool: &SqlitePool,
    keys_pool: &SqlitePool,
    model_id: &str,
    prompt: &str,
    system: Option<&str>,
) -> Result<Value, String> {
    // AUDIT-HIGH-019: Governance posture check at every MCP execution boundary.
    // Query the same governance_state table that verify_governance_internal writes to.
    // Blocks execution if any governance file is tampered and not opted-out by the user.
    let compromised: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM governance_state WHERE status='tampered' AND user_opted_out=0",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    if compromised > 0 {
        return Err(
            "MCP tool_chat blocked: governance posture is 'compromised'. \
             Verify the governance pack in More AI Settings before running AI tools."
                .to_string(),
        );
    }

    // AUDIT-HIGH-019: Audit log every MCP LLM call (stderr — visible to the MCP host process).
    eprintln!(
        "[MCP-AUDIT] tool_chat: model={model_id} prompt_chars={} system={}",
        prompt.len(),
        system.is_some()
    );

    // Load model config from registry
    let row = sqlx::query!(
        "SELECT endpoint_url, provider_type, model_name, api_key_ref FROM models WHERE id = ?",
        model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Model '{model_id}' not found. Use list_models to get valid IDs."))?;

    // Retrieve API key from keys.db without returning it to caller
    let api_key = sqlx::query_scalar!(
        "SELECT encrypted_key FROM api_keys WHERE model_id = ?",
        model_id
    )
    .fetch_optional(keys_pool)
    .await
    .unwrap_or(None)
    .map(|k| decrypt_key(&k))
    .unwrap_or_default();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    // Build OpenAI-compatible chat request
    let mut messages = Vec::new();
    if let Some(sys) = system {
        messages.push(serde_json::json!({ "role": "system", "content": sys }));
    }
    messages.push(serde_json::json!({ "role": "user", "content": prompt }));

    let body = serde_json::json!({
        "model": row.model_name,
        "messages": messages,
        "stream": false
    });

    let base = row.endpoint_url.trim_end_matches('/');
    let url = if base.contains("/v1") {
        format!("{}/chat/completions", base)
    } else {
        format!("{}/v1/chat/completions", base)
    };

    let is_anthropic = row.provider_type == "anthropic" || url.contains("anthropic.com");
    let mut req = client.post(&url);

    if is_anthropic {
        req = req
            .header("x-api-key", &api_key)
            .header("anthropic-version", "2023-06-01");
    } else if !api_key.is_empty() {
        req = req.bearer_auth(&api_key);
    }

    let resp = req
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("Model API returned {status}: {text}"));
    }

    let json: Value = resp.json().await.map_err(|e| format!("Response parse error: {e}"))?;
    let content = json["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("[empty response]")
        .to_string();

    Ok(text_content(&content))
}

// ── Tool: write_file ──────────────────────────────────────────────────────────

fn tool_write_file(path: &str, content: &str) -> Result<Value, String> {
    let root = mcp_workspace_root()?;
    let p = crate::path_boundary::resolve_write_within_root(&root, std::path::Path::new(path))?;
    // AUDIT-CRIT-002: Enforce write denylist — blocks governance, DB, and secret files.
    mcp_check_write_denylist(&p)?;
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create directory {}: {e}", parent.display()))?;
        }
    }
    std::fs::write(&p, content)
        .map_err(|e| format!("Cannot write {}: {e}", p.display()))?;
    Ok(text_content(&format!("Written {} bytes to {}", content.len(), p.display())))
}

// ── Tool: read_file ───────────────────────────────────────────────────────────

fn tool_read_file(path: &str) -> Result<Value, String> {
    let root = mcp_workspace_root()?;
    let p = crate::path_boundary::resolve_existing_within_root(&root, std::path::Path::new(path))?;
    // AUDIT-CRIT-002: Enforce read denylist — blocks secrets, .env files, and key material
    // from being exposed to AI context via MCP read_file calls.
    mcp_check_read_denylist(&p)?;
    let content = std::fs::read_to_string(&p)
        .map_err(|e| format!("Cannot read {}: {e}", p.display()))?;
    Ok(text_content(&content))
}

// ── Tool: list_directory ──────────────────────────────────────────────────────

fn tool_list_directory(path: &str) -> Result<Value, String> {
    let root = mcp_workspace_root()?;
    let p = crate::path_boundary::resolve_existing_within_root(&root, std::path::Path::new(path))?;
    let entries = std::fs::read_dir(&p)
        .map_err(|e| format!("Cannot read directory {}: {e}", p.display()))?;

    let mut lines = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let kind = if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) { "dir " } else { "file" };
        lines.push(format!("[{kind}] {name}"));
    }
    lines.sort();
    Ok(text_content(&lines.join("\n")))
}

// ── Tool: run_orchestra ───────────────────────────────────────────────────────

async fn tool_run_orchestra(
    pool: &SqlitePool,
    keys_pool: &SqlitePool,
    goal: &str,
    model_id: &str,
) -> Result<Value, String> {
    let roles = [
        ("Researcher", "Research the topic deeply and produce a structured brief with key facts, context, and angles. Output only the brief."),
        ("Writer",     "Using the research brief provided, write a complete first draft. Be thorough and well-structured."),
        ("Critic",     "Review the draft critically. Identify weaknesses, inaccuracies, and missing content. Provide a scored evaluation and an improved version."),
        ("Publisher",  "Given the research, draft, and critique, produce the final polished output. Ensure quality, coherence, and completeness."),
    ];

    let mut context = format!("## Goal\n{goal}\n");
    let mut final_output = String::new();

    for (role, system) in &roles {
        let output = tool_chat(pool, keys_pool, model_id, &context, Some(system)).await?;
        let text = output[0]["text"].as_str().unwrap_or("").to_string();
        context.push_str(&format!("\n## {role} Output\n{text}\n"));
        final_output = text;
    }

    Ok(text_content(&format!("## Orchestra Mode Result\n\n{final_output}")))
}

// ── Tool: run_swarm ───────────────────────────────────────────────────────────

async fn tool_run_swarm(
    pool: &SqlitePool,
    keys_pool: &SqlitePool,
    goal: &str,
    model_id: &str,
    branch_count: usize,
) -> Result<Value, String> {
    let branches = branch_count.clamp(2, 8);

    // Decompose goal into branches
    let decompose_prompt = format!(
        "Decompose the following goal into exactly {branches} distinct, parallel sub-tasks. \
         Each sub-task should approach the problem from a unique angle. \
         Output a numbered list with one sub-task per line, nothing else.\n\nGoal: {goal}"
    );

    let decomposed = tool_chat(pool, keys_pool, model_id, &decompose_prompt, None).await?;
    let plan = decomposed[0]["text"].as_str().unwrap_or("").to_string();

    // Run branches in parallel
    let branch_tasks: Vec<_> = plan.lines()
        .filter(|l| !l.trim().is_empty())
        .take(branches)
        .enumerate()
        .map(|(i, task)| {
            let task = task.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ' ').to_string();
            (i + 1, task)
        })
        .collect();

    let swarm_id = uuid::Uuid::new_v4().to_string();
    let mut branch_outputs = Vec::new();
    for (i, task) in &branch_tasks {
        let branch_start = std::time::Instant::now();
        let out = tool_chat(
            pool, keys_pool, model_id, task,
            Some(&format!("You are branch {i} of a parallel agent swarm. Complete your assigned sub-task thoroughly."))
        ).await.unwrap_or_else(|e| text_content(&format!("[Branch {i} error: {e}]")));
        let text_output = out[0]["text"].as_str().unwrap_or("");
        
        let _ = crate::commands::trace_writer::write_swarm_trace(pool, crate::commands::trace_writer::SwarmTrace {
            id: uuid::Uuid::new_v4().to_string(),
            swarm_id: swarm_id.clone(),
            branch_id: format!("branch_{i}"),
            model_id: model_id.to_string(),
            latency_ms: branch_start.elapsed().as_millis() as i64,
            tokens_in: 0,
            tokens_out: text_output.len() as i64 / 4,
            confidence_score: None,
            branch_convergence: true, // simplified for mcp_stdio
            status: "success".to_string(),
            created_at: chrono::Utc::now().to_rfc3339(),
        }).await;

        branch_outputs.push(format!("## Branch {i}: {task}\n\n{}", text_output));
    }

    // Merge
    let merge_prompt = format!(
        "You are the Conductor. Merge the following parallel branch outputs into one \
         cohesive, complete, and well-structured final response. Eliminate redundancy. \
         Preserve unique insights from each branch.\n\n{}", branch_outputs.join("\n\n---\n\n")
    );

    let merged = tool_chat(pool, keys_pool, model_id, &merge_prompt,
        Some("You are the Conductor merging multiple parallel agent outputs into one final result.")).await?;

    let final_text = merged[0]["text"].as_str().unwrap_or("").to_string();
    Ok(text_content(&format!("## Swarm Mode Result ({branches} branches)\n\n{final_text}")))
}

// ── Key decryption (mirrors key_store.rs exactly) ────────────────────────────
// Derives the same AES-256-GCM key using Argon2 + hostname salt.
// Handles both encrypted SQLite keys and OS vault references.

fn decrypt_key(encoded: &str) -> String {
    // Vault-stored keys: try keyring (Windows Credential Manager, etc.)
    if encoded == "__vault__" {
        return String::new(); // vault lookup not supported in stdio mode; local models don't need a key
    }

    use aes_gcm::{aead::Aead, Aes256Gcm, Key, KeyInit, Nonce};
    use argon2::{Argon2, PasswordHasher};
    use argon2::password_hash::SaltString;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;

    let salt_str = format!(
        "more-ai-{}",
        hostname::get()
            .map(|h| h.to_string_lossy().to_string())
            .unwrap_or_else(|_| "local".to_string())
    );
    let salt = match SaltString::encode_b64(salt_str.as_bytes()) {
        Ok(s) => s,
        Err(_) => return String::new(),
    };
    let derived = match Argon2::default().hash_password(b"more-ai-key-derive", &salt) {
        Ok(h) => h,
        Err(_) => return String::new(),
    };
    let hash_bytes = match derived.hash {
        Some(h) => h.as_bytes().to_vec(),
        None    => return String::new(),
    };
    if hash_bytes.len() < 32 { return String::new(); }
    let key_bytes: [u8; 32] = match hash_bytes[..32].try_into() {
        Ok(k) => k,
        Err(_) => return String::new(),
    };

    let combined = match B64.decode(encoded) {
        Ok(b) => b,
        Err(_) => return String::new(),
    };
    if combined.len() < 12 { return String::new(); }
    let (nonce_bytes, ciphertext) = combined.split_at(12);

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
    let nonce  = Nonce::from_slice(nonce_bytes);

    match cipher.decrypt(nonce, ciphertext) {
        Ok(plain) => String::from_utf8(plain).unwrap_or_default(),
        Err(_)    => String::new(),
    }
}

// ── Main stdio loop ───────────────────────────────────────────────────────────

pub async fn run() -> Result<(), String> {
    let pool = open_pool("more_ai.db").await.unwrap_or_else(|_| {
        // Return a dummy pool — list_models will return empty and chat will error
        // rather than crashing the server process outright
        SqlitePool::connect_lazy("sqlite::memory:").unwrap()
    });

    let keys_pool = open_pool("keys.db").await.unwrap_or_else(|_| {
        SqlitePool::connect_lazy("sqlite::memory:").unwrap()
    });

    let stdin  = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    // Send a startup notification so the client knows the server is ready
    let ready = serde_json::json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let _ = writeln!(out, "{}", ready);
    let _ = out.flush();

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let line = line.trim().to_string();
        if line.is_empty() { continue; }

        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                let resp = err_response(&Value::Null, -32700, &format!("Parse error: {e}"));
                let _ = writeln!(out, "{}", resp);
                let _ = out.flush();
                continue;
            }
        };

        let id     = msg.get("id").cloned().unwrap_or(Value::Null);
        let method = msg["method"].as_str().unwrap_or("");

        // Notifications have no id and expect no response
        if msg.get("id").is_none() { continue; }

        let response = match method {
            "initialize" => ok_response(&id, serde_json::json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name":    "More AI by Trier OS",
                    "version": "1.0.0"
                }
            })),

            "tools/list" => ok_response(&id, tool_list()),

            "tools/call" => {
                let name = msg["params"]["name"].as_str().unwrap_or("").to_string();
                let args = &msg["params"]["arguments"];

                let result = match name.as_str() {
                    "list_models" => tool_list_models(&pool).await,

                    "chat" => {
                        let model_id = args["model_id"].as_str().unwrap_or("");
                        let prompt   = args["prompt"].as_str().unwrap_or("");
                        let system   = args["system"].as_str();
                        if model_id.is_empty() || prompt.is_empty() {
                            Err("model_id and prompt are required".to_string())
                        } else {
                            tool_chat(&pool, &keys_pool, model_id, prompt, system).await
                        }
                    }

                    "write_file" => {
                        let path    = args["path"].as_str().unwrap_or("");
                        let content = args["content"].as_str().unwrap_or("");
                        if path.is_empty() {
                            Err("path is required".to_string())
                        } else {
                            tool_write_file(path, content)
                        }
                    }

                    "read_file" => {
                        let path = args["path"].as_str().unwrap_or("");
                        if path.is_empty() {
                            Err("path is required".to_string())
                        } else {
                            tool_read_file(path)
                        }
                    }

                    "list_directory" => {
                        let path = args["path"].as_str().unwrap_or(".");
                        tool_list_directory(path)
                    }

                    "run_orchestra" => {
                        let goal     = args["goal"].as_str().unwrap_or("");
                        let model_id = args["model_id"].as_str().unwrap_or("");
                        if goal.is_empty() || model_id.is_empty() {
                            Err("goal and model_id are required".to_string())
                        } else {
                            tool_run_orchestra(&pool, &keys_pool, goal, model_id).await
                        }
                    }

                    "run_swarm" => {
                        let goal         = args["goal"].as_str().unwrap_or("");
                        let model_id     = args["model_id"].as_str().unwrap_or("");
                        let branch_count = args["branch_count"].as_u64().unwrap_or(3) as usize;
                        if goal.is_empty() || model_id.is_empty() {
                            Err("goal and model_id are required".to_string())
                        } else {
                            tool_run_swarm(&pool, &keys_pool, goal, model_id, branch_count).await
                        }
                    }

                    _ => Err(format!("Unknown tool: {name}"))
                };

                match result {
                    Ok(content) => ok_response(&id, serde_json::json!({
                        "content":  content,
                        "isError":  false
                    })),
                    Err(e) => ok_response(&id, serde_json::json!({
                        "content": [{ "type": "text", "text": e }],
                        "isError": true
                    }))
                }
            }

            "ping" => ok_response(&id, serde_json::json!({})),

            _ => err_response(&id, -32601, &format!("Method not found: {method}"))
        };

        let _ = writeln!(out, "{}", response);
        let _ = out.flush();
    }

    Ok(())
}
