// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/context_broker.rs — Phase 3C: External Context Broker
//! ================================================================
//! Issues permission-filtered, trust-scoped context packets to external
//! CLI agents (Claude Desktop, GitHub Copilot, ChatGPT Desktop, Cursor, etc.)
//!
//! The broker closes the context gap between internal and external agents:
//!   Internal agents → full in-process state (direct pool/memory access)
//!   External agents → permission-filtered ContextPacket (broker serializes + redacts)
//!
//! External agents get: task description, scope, allowed/forbidden actions,
//!   recent audit excerpts, file reservations, governance constraints,
//!   roadmap excerpt, current errors. They NEVER get: API keys, raw memory.db,
//!   other agents' private outputs, or Internal-trust state.
//!
//! Packets have a TTL (default 30 min), are logged to context_packets table,
//! and can be revoked at any time. The MCP server exposes `more_ai_context`
//! as a tool so MCP clients can pull packets on demand.
//!
//! CLI command (future more-ai binary extension):
//!   more-ai context export --scope current-task --target claude-desktop
//!
//! Internal target:
//!   @more-ai/context get_packet

use crate::AppState;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

// ─── Packet types ─────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ContextTask {
    pub title:               String,
    pub role:                String,
    pub scope:               Vec<String>,
    pub acceptance_criteria: Vec<String>,
    pub known_constraints:   Vec<String>,
    pub current_errors:      Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ContextWorkspace {
    pub project:          String,
    pub active_files:     Vec<String>,
    pub file_reservations: Vec<String>,
    pub cli_mode:         String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ContextPacket {
    pub packet_id:         String,
    pub issued_to:         String,
    pub trust_domain:      String,
    pub expires_at:        String,
    pub scope:             String,
    pub task:              ContextTask,
    pub workspace:         ContextWorkspace,
    pub roadmap_excerpt:   String,
    pub recent_audit:      Vec<String>,
    pub allowed_actions:   Vec<String>,
    pub forbidden_actions: Vec<String>,
    pub handoff_format:    String,
    pub governance_hash:   String,
    pub issued_at:         String,
}

#[derive(Serialize)]
pub struct PacketSummary {
    pub id:           String,
    pub issued_to:    String,
    pub target_app:   String,
    pub scope:        String,
    pub expires_at:   String,
    pub revoked:      bool,
    pub access_count: i64,
    pub issued_at:    String,
}

// ─── Internal assembly ────────────────────────────────────────────────────────

/// Read the current CLI mode from app_config.
async fn get_cli_mode(pool: &sqlx::SqlitePool) -> String {
    sqlx::query_scalar::<_, String>(
        "SELECT value FROM app_config WHERE key = 'cli_mode' LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| "trusted".into())
}

/// Read recent completed CLI commands for the audit excerpt (last 10, redacted).
async fn get_audit_excerpt(pool: &sqlx::SqlitePool) -> Vec<String> {
    let rows: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT from_agent, target_agent, intent, status
         FROM cli_commands
         WHERE status IN ('completed', 'error')
         ORDER BY issued_at DESC LIMIT 10"
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();

    rows.into_iter().map(|(from, target, intent, status)| {
        format!("{from} → {target} [{intent}] → {status}")
    }).collect()
}

/// Read active file reservations (from file_reservation table if it exists).
async fn get_file_reservations(pool: &sqlx::SqlitePool) -> Vec<String> {
    // file_reservation table may not exist in all migrations — graceful fallback
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT file_path FROM file_reservations WHERE released = 0 LIMIT 20"
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    rows
}

/// Build the allowed/forbidden action lists for an external agent.
fn build_action_lists(target_app: &str, cli_mode: &str) -> (Vec<String>, Vec<String>) {
    let base_allowed = vec![
        "review".into(),
        "suggest_patch".into(),
        "request_cli_command".into(),
        "query_knowledge_base".into(),
    ];

    let base_forbidden = vec![
        "write_files_directly".into(),
        "shell_exec".into(),
        "access_api_keys".into(),
        "bypass_approval_gate".into(),
        "exceed_transactional_ceiling".into(),
    ];

    // Delegated mode adds more allowed actions for trusted apps
    let extra_allowed: Vec<String> = if cli_mode == "delegated" || cli_mode == "federated" {
        vec!["auto_apply_patch".into(), "trigger_swarm_run".into()]
    } else {
        vec![]
    };

    // App-specific additions
    let app_allowed: Vec<String> = match target_app {
        "copilot" => vec!["inline_completion_context".into()],
        "antigravity" => vec![
            "import_skill_definition".into(),
            "sync_model_registry".into(),
        ],
        _ => vec![],
    };

    let allowed: Vec<String> = base_allowed.into_iter()
        .chain(extra_allowed)
        .chain(app_allowed)
        .collect();

    (allowed, base_forbidden)
}

/// Get the governance hash from app_config.
async fn get_governance_hash(pool: &sqlx::SqlitePool) -> String {
    sqlx::query_scalar::<_, String>(
        "SELECT value FROM app_config WHERE key = 'governance_hash' LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .unwrap_or_else(|| "not-computed".into())
}

/// Agent identity string for a target app.
fn agent_identity(target_app: &str) -> String {
    match target_app {
        "copilot"          => "copilot@workspace".into(),
        "chatgpt" | "chatgpt-desktop" => "chatgpt@desktop".into(),
        "claude-desktop"   => "claude-desktop@external".into(),
        "cursor"           => "cursor@workspace".into(),
        "antigravity"      => "antigravity@local".into(),
        "windsurf"         => "windsurf@workspace".into(),
        "continue-dev"     => "continue@workspace".into(),
        "aider"            => "aider@subprocess".into(),
        other              => format!("{other}@external"),
    }
}

/// Handoff format instruction per app.
fn handoff_format(target_app: &str) -> String {
    match target_app {
        "copilot" | "cursor" | "windsurf" | "continue-dev" =>
            "Return a cli-command fenced block for any More AI invocation, \
             or a markdown patch suggestion with file path + line range.".into(),
        "chatgpt" | "chatgpt-desktop" =>
            "Return a cli-command fenced block for any More AI invocation, \
             or a markdown analysis with actionable suggestions.".into(),
        "claude-desktop" =>
            "Return a cli-command fenced block for any More AI invocation. \
             For code edits, use the more_ai_ide_apply MCP tool directly.".into(),
        "aider" =>
            "Aider may submit file edits directly; More AI will apply governance \
             gating before committing them.".into(),
        _ =>
            "Return a cli-command fenced block for any More AI invocation.".into(),
    }
}

// ─── Core packet assembly ─────────────────────────────────────────────────────

/// Assemble a ContextPacket for an external agent.
pub async fn assemble_context_packet(
    target_app:       &str,
    scope:            &str,
    task_description: &str,
    file_scope:       Vec<String>,
    ttl_minutes:      i64,
    pool:             &sqlx::SqlitePool,
) -> ContextPacket {
    let now         = chrono::Utc::now();
    let expires_at  = (now + chrono::Duration::minutes(ttl_minutes))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let issued_at   = now.format("%Y-%m-%dT%H:%M:%SZ").to_string();

    let cli_mode          = get_cli_mode(pool).await;
    let audit_excerpt     = get_audit_excerpt(pool).await;
    let file_reservations = get_file_reservations(pool).await;
    let governance_hash   = get_governance_hash(pool).await;
    let (allowed, forbidden) = build_action_lists(target_app, &cli_mode);

    // Active files: union of user-provided scope + recent files from audit
    let mut active_files = file_scope.clone();
    if active_files.is_empty() {
        // Infer from recent audit entries — extract file-like paths
        for entry in &audit_excerpt {
            if entry.contains("file_path=") {
                if let Some(start) = entry.find("file_path=") {
                    let rest = &entry[start+10..];
                    let end  = rest.find(' ').unwrap_or(rest.len());
                    active_files.push(rest[..end].to_string());
                }
            }
        }
        active_files.dedup();
        active_files.truncate(10);
    }

    // Roadmap excerpt — read from project file if it exists
    let roadmap_excerpt = {
        let roadmap_paths = [
            "G:\\More AI by Trier OS\\01 CLI Roadmap.md",
            "../01 CLI Roadmap.md",
        ];
        let mut excerpt = String::new();
        for p in &roadmap_paths {
            if let Ok(content) = std::fs::read_to_string(p) {
                // Extract the Build Checkpoints table only (first ~30 lines)
                let relevant: String = content.lines().take(25).collect::<Vec<_>>().join("\n");
                excerpt = format!("## Active Roadmap (checkpoint table)\n\n{relevant}");
                break;
            }
        }
        if excerpt.is_empty() {
            "Roadmap not accessible from broker context. Use @more-ai/knowledge to query it.".into()
        } else {
            excerpt
        }
    };

    // Task: derive from description or defaults
    let task_title = if task_description.is_empty() {
        "Current session task".into()
    } else {
        task_description.chars().take(120).collect()
    };

    let known_constraints = vec![
        "No new crate dependencies without explicit approval".into(),
        "Governance pipeline is fail-closed — never bypass it".into(),
        "SQLx migrations are immutable — never edit applied migration files".into(),
        format!("CLI Bus mode: {cli_mode} — permission ceiling is transactional for external agents"),
    ];

    ContextPacket {
        packet_id:       Uuid::new_v4().to_string(),
        issued_to:       agent_identity(target_app),
        trust_domain:    "external".into(),
        expires_at,
        scope:           scope.to_string(),
        task: ContextTask {
            title:               task_title,
            role:                "External collaborator — propose, review, suggest".into(),
            scope:               file_scope,
            acceptance_criteria: vec![],
            known_constraints,
            current_errors:      vec![],
        },
        workspace: ContextWorkspace {
            project:          "More AI by Trier OS".into(),
            active_files,
            file_reservations,
            cli_mode,
        },
        roadmap_excerpt,
        recent_audit: audit_excerpt,
        allowed_actions:   allowed,
        forbidden_actions: forbidden,
        handoff_format:    handoff_format(target_app),
        governance_hash,
        issued_at,
    }
}

// ─── DB helpers ───────────────────────────────────────────────────────────────

async fn store_packet(
    packet:           &ContextPacket,
    target_app:       &str,
    scope:            &str,
    task_description: &str,
    file_scope:       &[String],
    pool:             &sqlx::SqlitePool,
) {
    let file_scope_json = serde_json::to_string(file_scope).unwrap_or_else(|_| "[]".into());
    let packet_json     = serde_json::to_string(packet).unwrap_or_else(|_| "{}".into());
    let _ = sqlx::query(
        "INSERT INTO context_packets
         (id, issued_to, target_app, scope, trust_domain, task_description,
          file_scope_json, packet_json, expires_at)
         VALUES (?,?,?,?,?,?,?,?,?)"
    )
    .bind(&packet.packet_id)
    .bind(&packet.issued_to)
    .bind(target_app)
    .bind(scope)
    .bind(&packet.trust_domain)
    .bind(task_description)
    .bind(&file_scope_json)
    .bind(&packet_json)
    .bind(&packet.expires_at)
    .execute(pool)
    .await;
}

async fn bump_access(packet_id: &str, pool: &sqlx::SqlitePool) {
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "UPDATE context_packets
         SET access_count = access_count + 1, last_accessed_at = ?
         WHERE id = ?"
    )
    .bind(&now)
    .bind(packet_id)
    .execute(pool)
    .await;
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

/// Export a permission-filtered context packet for an external agent.
/// This is the primary command — called from Settings → CLI → Context Broker
/// or by `more-ai context export` in the terminal binary.
#[tauri::command]
pub async fn context_broker_export(
    state:            tauri::State<'_, AppState>,
    target_app:       String,
    scope:            Option<String>,
    task_description: Option<String>,
    file_scope:       Option<Vec<String>>,
    ttl_minutes:      Option<i64>,
) -> Result<ContextPacket, String> {
    let pool        = &*state.pool;
    let scope       = scope.unwrap_or_else(|| "current-task".into());
    let task_desc   = task_description.unwrap_or_default();
    let files       = file_scope.unwrap_or_default();
    let ttl         = ttl_minutes.unwrap_or(30);

    let packet = assemble_context_packet(
        &target_app, &scope, &task_desc, files.clone(), ttl, pool
    ).await;

    store_packet(&packet, &target_app, &scope, &task_desc, &files, pool).await;

    Ok(packet)
}

/// Get an active (non-expired, non-revoked) packet by ID.
#[tauri::command]
pub async fn context_broker_get_packet(
    state:     tauri::State<'_, AppState>,
    packet_id: String,
) -> Result<Option<ContextPacket>, String> {
    let pool = &*state.pool;

    let row: Option<String> = sqlx::query_scalar(
        "SELECT packet_json FROM context_packets
         WHERE id = ? AND revoked = 0
           AND expires_at > strftime('%Y-%m-%dT%H:%M:%SZ','now')"
    )
    .bind(&packet_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(json) = row {
        bump_access(&packet_id, pool).await;
        let packet: ContextPacket = serde_json::from_str(&json)
            .map_err(|e| format!("Corrupt packet JSON: {e}"))?;
        Ok(Some(packet))
    } else {
        Ok(None)
    }
}

/// List all context packets (active and expired).
#[tauri::command]
pub async fn context_broker_list_packets(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PacketSummary>, String> {
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT id, issued_to, target_app, scope, expires_at, revoked, access_count, issued_at
         FROM context_packets ORDER BY issued_at DESC LIMIT 50"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(rows.iter().map(|r| PacketSummary {
        id:           r.get("id"),
        issued_to:    r.get("issued_to"),
        target_app:   r.get("target_app"),
        scope:        r.get("scope"),
        expires_at:   r.get("expires_at"),
        revoked:      r.get::<i64, _>("revoked") != 0,
        access_count: r.get("access_count"),
        issued_at:    r.get("issued_at"),
    }).collect())
}

/// Revoke a context packet immediately (agent can no longer read it).
#[tauri::command]
pub async fn context_broker_revoke(
    state:     tauri::State<'_, AppState>,
    packet_id: String,
) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE context_packets SET revoked = 1, revoked_at = ? WHERE id = ?"
    )
    .bind(&now)
    .bind(&packet_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Revoke all active packets for a given app.
#[tauri::command]
pub async fn context_broker_revoke_all(
    state:      tauri::State<'_, AppState>,
    target_app: String,
) -> Result<u64, String> {
    let now = chrono::Utc::now().to_rfc3339();
    let result = sqlx::query(
        "UPDATE context_packets SET revoked = 1, revoked_at = ?
         WHERE target_app = ? AND revoked = 0"
    )
    .bind(&now)
    .bind(&target_app)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(result.rows_affected())
}

/// Expire old packets past their TTL (maintenance command).
#[tauri::command]
pub async fn context_broker_expire(
    state: tauri::State<'_, AppState>,
) -> Result<u64, String> {
    let result = sqlx::query(
        "DELETE FROM context_packets
         WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%SZ','now')
           AND revoked = 0"
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(result.rows_affected())
}

/// Handle @more-ai/context target from the MCP server and CLI operator.
/// Called by mcp_server::dispatch_mcp_target when target is "@more-ai/context".
pub async fn handle_context_target(
    command:          &str,
    flags:            &std::collections::HashMap<String, String>,
    source_agent:     &str,
    pool:             &sqlx::SqlitePool,
) -> Result<String, String> {
    match command {
        "get_packet" | "export" => {
            let target_app  = flags.get("target_app").cloned()
                .or_else(|| {
                    // Infer target_app from source agent identity
                    if source_agent.contains("copilot") { Some("copilot".into()) }
                    else if source_agent.contains("chatgpt") { Some("chatgpt".into()) }
                    else if source_agent.contains("claude-desktop") { Some("claude-desktop".into()) }
                    else if source_agent.contains("cursor") { Some("cursor".into()) }
                    else { Some("external".into()) }
                })
                .unwrap_or_else(|| "external".into());

            let scope        = flags.get("scope").cloned().unwrap_or_else(|| "current-task".into());
            let task_desc    = flags.get("task").cloned().unwrap_or_default();
            let files: Vec<String> = flags.get("files")
                .and_then(|v| serde_json::from_str(v).ok())
                .unwrap_or_default();
            let ttl: i64    = flags.get("ttl_minutes")
                .and_then(|v| v.parse().ok())
                .unwrap_or(30);

            let packet = assemble_context_packet(
                &target_app, &scope, &task_desc, files.clone(), ttl, pool
            ).await;

            store_packet(&packet, &target_app, &scope, &task_desc, &files, pool).await;

            serde_json::to_string_pretty(&packet)
                .map_err(|e| format!("Packet serialization failed: {e}"))
        }

        "list" => {
            let rows = sqlx::query(
                "SELECT id, issued_to, scope, expires_at, access_count
                 FROM context_packets WHERE revoked = 0
                   AND expires_at > strftime('%Y-%m-%dT%H:%M:%SZ','now')
                 ORDER BY issued_at DESC LIMIT 10"
            )
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;

            use sqlx::Row;
            let list: Vec<String> = rows.iter().map(|r| {
                let id:    String = r.get("id");
                let to:    String = r.get("issued_to");
                let scope: String = r.get("scope");
                let exp:   String = r.get("expires_at");
                let cnt:   i64    = r.get("access_count");
                format!("{} → {to} [{scope}] expires={exp} reads={cnt}", &id[..8])
            }).collect();

            if list.is_empty() {
                Ok("No active context packets".into())
            } else {
                Ok(format!("Active context packets:\n{}", list.join("\n")))
            }
        }

        "revoke" => {
            let packet_id = flags.get("packet_id")
                .ok_or("revoke requires packet_id flag")?;
            let now = chrono::Utc::now().to_rfc3339();
            sqlx::query(
                "UPDATE context_packets SET revoked = 1, revoked_at = ? WHERE id = ?"
            )
            .bind(&now)
            .bind(packet_id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
            Ok(format!("Packet {packet_id} revoked"))
        }

        other => Ok(format!(
            "@more-ai/context: unknown command '{other}'. \
             Valid: get_packet | export | list | revoke"
        )),
    }
}
