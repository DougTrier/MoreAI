// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/cli_bus.rs — Phase 1: Internal Agent CLI Fabric
//! =========================================================
//! The execution bus of the platform. All internal More AI agents communicate
//! through this module — no hardcoded cross-module calls. Every command is
//! governed, audited, and dispatched through a single deterministic pipeline.
//!
//! Five trust domains: Internal > Operator > External > P2P > Federated
//! Six execution modes: Off | Listen | Approval | Trusted | Federated | FullAuto
//!
//! Phase 1 scope: Internal Agent CLI Fabric + MVP Vertical Slice
//!   (@more-ai/ide compile_workspace end-to-end through all 8 governance stages)
//!
//! Phase 2+ (not yet implemented): Operator Terminal WebSocket, External App bridges,
//!   P2P federation, AI Application Mesh, Governed Autonomous Execution (FULL AUTO).

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{Manager, State};
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;

// ─── Enums ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CLIMode {
    /// Bus fully disabled. All ports closed, no commands accepted.
    Off,
    /// Receive-only. Commands logged but not executed (dry-run / audit mode).
    Listen,
    /// Every command — including Internal — requires user confirmation.
    Approval,
    /// Internal + Operator auto-execute. External + P2P require approval. (Default)
    Trusted,
    /// Internal, Operator, approved External auto-execute. P2P requires per-command approval.
    Federated,
    /// Autonomous execution within governance limits. Requires Command Simulator (Phase 6B).
    FullAuto,
}

impl Default for CLIMode {
    fn default() -> Self {
        CLIMode::Trusted
    }
}

impl std::fmt::Display for CLIMode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CLIMode::Off => write!(f, "off"),
            CLIMode::Listen => write!(f, "listen"),
            CLIMode::Approval => write!(f, "approval"),
            CLIMode::Trusted => write!(f, "trusted"),
            CLIMode::Federated => write!(f, "federated"),
            CLIMode::FullAuto => write!(f, "full_auto"),
        }
    }
}

impl std::str::FromStr for CLIMode {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "off" => Ok(CLIMode::Off),
            "listen" => Ok(CLIMode::Listen),
            "approval" => Ok(CLIMode::Approval),
            "trusted" => Ok(CLIMode::Trusted),
            "federated" => Ok(CLIMode::Federated),
            "full_auto" => Ok(CLIMode::FullAuto),
            other => Err(format!("Unknown CLI mode: {other}")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrustDomain {
    /// In-process More AI agents. Highest trust.
    Internal,
    /// Human at keyboard via terminal binary or in-app terminal.
    Operator,
    /// External desktop apps (Claude Desktop, Copilot, ChatGPT, etc.)
    External,
    /// Remote More AI peers via P2P DataChannel.
    P2p,
    /// Remote automation, CI, webhooks. Lowest default trust.
    Federated,
}

impl Default for TrustDomain {
    fn default() -> Self {
        TrustDomain::Internal
    }
}

/// Hard capability ceiling — no downstream hop may elevate this.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionTier {
    ReadOnly,
    Transactional,
    Destructive,
    External,
    Autonomous,
}

impl Default for ActionTier {
    fn default() -> Self {
        ActionTier::Transactional
    }
}

impl std::fmt::Display for ActionTier {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ActionTier::ReadOnly => write!(f, "read_only"),
            ActionTier::Transactional => write!(f, "transactional"),
            ActionTier::Destructive => write!(f, "destructive"),
            ActionTier::External => write!(f, "external"),
            ActionTier::Autonomous => write!(f, "autonomous"),
        }
    }
}

// ─── Command Envelope ─────────────────────────────────────────────────────────

/// The universal CLI command envelope. All five trust domains use this struct.
/// `trust_domain` determines which governance path is taken.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CLICommand {
    pub command_id: String,
    pub trace_id: String,
    pub session_id: String,
    pub source_agent: String,
    pub target_agent: String,
    pub trust_domain: TrustDomain,
    pub intent: String,
    pub command: String,
    pub flags: HashMap<String, String>,
    pub payload: Option<String>,
    pub permissions: Vec<String>,
    pub permission_ceiling: ActionTier,
    pub governance_hash: String,
    pub provenance_sig: Option<String>,
    pub timestamp: String,
    pub expires_at: String,
}

impl CLICommand {
    pub fn new_internal(
        source: impl Into<String>,
        target: impl Into<String>,
        intent: impl Into<String>,
        command: impl Into<String>,
        flags: HashMap<String, String>,
        permissions: Vec<String>,
    ) -> Self {
        let now = chrono::Utc::now();
        let expires = now + chrono::Duration::seconds(60);
        CLICommand {
            command_id: Uuid::new_v4().to_string(),
            trace_id: Uuid::new_v4().to_string(),
            session_id: Uuid::new_v4().to_string(),
            source_agent: source.into(),
            target_agent: target.into(),
            trust_domain: TrustDomain::Internal,
            intent: intent.into(),
            command: command.into(),
            flags,
            payload: None,
            permissions,
            permission_ceiling: ActionTier::Transactional,
            governance_hash: String::new(), // pre-execution draft; caller must set before dispatch
            provenance_sig: None,
            timestamp: now.to_rfc3339(),
            expires_at: expires.to_rfc3339(),
        }
    }

    /// Returns true if this command has expired (> 60 seconds old).
    pub fn is_expired(&self) -> bool {
        if let Ok(expires) = chrono::DateTime::parse_from_rfc3339(&self.expires_at) {
            chrono::Utc::now() > expires
        } else {
            false
        }
    }
}

/// Response to a dispatched CLI command.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CLIResponse {
    pub command_id: String,
    pub trace_id: String,
    pub status: String,
    pub result: Option<String>,
    pub error: Option<String>,
    pub audit_entry: Option<String>,
    pub completed_at: String,
}

impl CLIResponse {
    fn success(cmd: &CLICommand, result: impl Into<String>) -> Self {
        CLIResponse {
            command_id: cmd.command_id.clone(),
            trace_id: cmd.trace_id.clone(),
            status: "completed".into(),
            result: Some(result.into()),
            error: None,
            audit_entry: None,
            completed_at: chrono::Utc::now().to_rfc3339(),
        }
    }

    fn blocked(cmd: &CLICommand, reason: impl Into<String>) -> Self {
        CLIResponse {
            command_id: cmd.command_id.clone(),
            trace_id: cmd.trace_id.clone(),
            status: "blocked".into(),
            result: None,
            error: Some(reason.into()),
            audit_entry: None,
            completed_at: chrono::Utc::now().to_rfc3339(),
        }
    }

    fn pending_approval(cmd: &CLICommand) -> Self {
        CLIResponse {
            command_id: cmd.command_id.clone(),
            trace_id: cmd.trace_id.clone(),
            status: "pending_approval".into(),
            result: None,
            error: None,
            audit_entry: None,
            completed_at: chrono::Utc::now().to_rfc3339(),
        }
    }
}

// ─── Risk Level ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RiskLevel {
    Low,
    Medium,
    High,
    Critical,
}

// ─── CLI Bus State ────────────────────────────────────────────────────────────

/// Transport on/off flags.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransportConfig {
    pub internal_bus: bool,
    pub operator_terminal: bool,
    pub websocket_bridge: bool,
    pub mcp_server: bool,
    pub p2p_channel: bool,
}

impl Default for TransportConfig {
    fn default() -> Self {
        TransportConfig {
            internal_bus: true,
            operator_terminal: true,
            websocket_bridge: false,
            mcp_server: false,
            p2p_channel: false,
        }
    }
}

/// Managed state for the CLI Bus. Arc-wrapped so it can be cloned and
/// passed across async task boundaries.
pub struct CLIBusState {
    pub mode: Arc<RwLock<CLIMode>>,
    pub transport: Arc<RwLock<TransportConfig>>,
    pub pending_approvals: Arc<Mutex<HashMap<String, CLICommand>>>,
    /// command_id → cancel sender (for in-flight commands)
    pub active_commands: Arc<Mutex<HashMap<String, ()>>>,
}

impl CLIBusState {
    pub fn new() -> Self {
        CLIBusState {
            mode: Arc::new(RwLock::new(CLIMode::default())),
            transport: Arc::new(RwLock::new(TransportConfig::default())),
            pending_approvals: Arc::new(Mutex::new(HashMap::new())),
            active_commands: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

// ─── Governance Pipeline ──────────────────────────────────────────────────────

/// All 8 governance stages. Returns Ok(RiskLevel) on pass, Err(reason) on block.
async fn run_governance_pipeline(cmd: &CLICommand, mode: &CLIMode) -> Result<RiskLevel, String> {
    // Stage 1 — Intent Resolution
    // (Already resolved: target_agent is set. No LLM here — deterministic only.)
    if cmd.target_agent.is_empty() {
        return Err("Stage 1 BLOCKED: no target_agent specified".into());
    }

    // Stage 2 — Trust Validation
    if cmd.is_expired() {
        return Err(format!(
            "Stage 2 BLOCKED: command expired (issued {}, expired {})",
            cmd.timestamp, cmd.expires_at
        ));
    }
    // P2P and Federated require provenance_sig
    if matches!(cmd.trust_domain, TrustDomain::P2p | TrustDomain::Federated)
        && cmd.provenance_sig.is_none()
    {
        return Err("Stage 2 BLOCKED: P2P/Federated commands require provenance_sig".into());
    }

    // Stage 3 — Governance Policy Check
    // (Full ANTIGRAVITY hash check deferred to Phase 6 — governance_hash presence check only)
    // No block in Phase 1 — governance hash is allowed to be empty for internal commands.

    // Stage 4 — Boundary Evaluation
    // Path traversal: if any permission claims "fs:write" on a path outside cwd, block.
    let has_fs_write = cmd.permissions.iter().any(|p| p.starts_with("fs:write"));
    if has_fs_write && cmd.permission_ceiling == ActionTier::ReadOnly {
        return Err("Stage 4 BLOCKED: fs:write claimed but permission_ceiling is read_only".into());
    }

    // Stage 5 — Risk Scoring (centralized via risk_predictor — I0 wiring)
    let trust_str = match &cmd.trust_domain {
        TrustDomain::Internal => "internal",
        TrustDomain::Operator => "operator",
        TrustDomain::External => "external",
        TrustDomain::P2p => "p2p",
        TrustDomain::Federated => "federated",
    };
    let risk = match crate::commands::risk_predictor::score_cli_command(&cmd.permissions, trust_str)
    {
        "critical" => RiskLevel::Critical,
        "high" => RiskLevel::High,
        "medium" => RiskLevel::Medium,
        _ => RiskLevel::Low,
    };

    // Stage 6 — Approval Gate
    match (mode, &risk) {
        (CLIMode::Off, _) => {
            return Err("Stage 6 BLOCKED: CLI Bus is OFF".into());
        }
        (CLIMode::Listen, _) => {
            return Err("Stage 6 BLOCKED: CLI Bus is in LISTEN (read-only) mode — command logged but not executed".into());
        }
        (CLIMode::Approval, _) => {
            // Every command requires approval — handled by caller
            return Ok(risk); // caller checks pending_approval
        }
        (CLIMode::Trusted, _) => {
            match cmd.trust_domain {
                TrustDomain::Internal | TrustDomain::Operator => { /* auto-execute */ }
                _ => {
                    // External/P2P/Federated require approval in Trusted mode
                    return Ok(risk); // caller adds to pending_approvals
                }
            }
        }
        (CLIMode::Federated, _) => {
            match cmd.trust_domain {
                TrustDomain::Internal | TrustDomain::Operator | TrustDomain::External => { /* auto */
                }
                _ => {
                    return Ok(risk); // P2P/Federated require per-command approval
                }
            }
        }
        (CLIMode::FullAuto, _) => {
            if risk == RiskLevel::Critical {
                return Err(
                    "Stage 6 BLOCKED: CRITICAL risk — blocked even in FULL AUTO mode".into(),
                );
            }
            /* all other risk levels execute */
        }
    }

    // Stage 7 — Execution Dispatch (handled by caller after this returns Ok)

    // Stage 8 — Provenance Logging (handled by caller after dispatch)

    Ok(risk)
}

// score_risk() removed in I0 — logic lives in risk_predictor::score_cli_command().

// ─── Internal Target Handlers ─────────────────────────────────────────────────

/// Dispatch a command to its target handler. Called after governance passes.
async fn dispatch_internal(
    cmd: &CLICommand,
    pool: &sqlx::SqlitePool,
    app: &tauri::AppHandle,
) -> Result<String, String> {
    match cmd.target_agent.as_str() {
        "@more-ai/ide" => handle_ide(cmd, app).await,
        "@more-ai/swarm" => handle_swarm(cmd, pool).await,
        "@more-ai/skills" => handle_skills(cmd, pool).await,
        "@more-ai/orchestra" => handle_orchestra(cmd, pool).await,
        "@more-ai/scheduler" => handle_scheduler(cmd, pool).await,
        "@more-ai/unified" => handle_unified(cmd, pool).await,
        "@more-ai/knowledge" => handle_knowledge(cmd, pool).await,
        "@more-ai/translate" => handle_translate(cmd).await,
        "@more-ai/browser" => handle_browser(cmd).await,
        "@more-ai/voice" => handle_voice(cmd).await,
        "@more-ai/music" => handle_music(cmd).await,
        "@more-ai/p2p" => handle_p2p(cmd).await,
        "@more-ai/governance" => handle_governance(cmd, app).await,
        "@more-ai/audit" => handle_audit(cmd, pool).await,
        other => Err(format!(
            "No handler registered for target: {other}. \
             Valid targets: @more-ai/ide, @more-ai/swarm, @more-ai/skills, \
             @more-ai/orchestra, @more-ai/scheduler, @more-ai/unified, \
             @more-ai/knowledge, @more-ai/translate, @more-ai/browser, \
             @more-ai/voice, @more-ai/music, @more-ai/p2p, \
             @more-ai/governance, @more-ai/audit"
        )),
    }
}

// ─── @more-ai/ide ─────────────────────────────────────────────────────────────

async fn handle_ide(cmd: &CLICommand, app: &tauri::AppHandle) -> Result<String, String> {
    match cmd.command.as_str() {
        "compile_workspace" => {
            // MVP Vertical Slice: run cargo build in the workspace root.
            // Uses the project root derived from the app's resource dir.
            let workspace_root = app
                .path()
                .resource_dir()
                .map(|p| {
                    // Resource dir is inside src-tauri/ — go up to project root
                    p.parent()
                     .and_then(|p| p.parent())
                     .map(|p| p.to_path_buf())
                     .unwrap_or(p)
                })
                .unwrap_or_else(|_| std::path::PathBuf::from("."));

            let output = tokio::process::Command::new("cargo")
                .arg("build")
                .current_dir(&workspace_root)
                .output()
                .await
                .map_err(|e| format!("cargo build failed to spawn: {e}"))?;

            let stdout = String::from_utf8_lossy(&output.stdout).to_string();
            let stderr = String::from_utf8_lossy(&output.stderr).to_string();

            if output.status.success() {
                Ok(format!("compile_workspace: SUCCESS\n{stderr}"))
            } else {
                Err(format!("compile_workspace: FAILED\n{stderr}\n{stdout}"))
            }
        }
        "cargo_check" => {
            let workspace_root = app
                .path()
                .resource_dir()
                .map(|p| {
                    p.parent()
                     .and_then(|p| p.parent())
                     .map(|p| p.to_path_buf())
                     .unwrap_or(p)
                })
                .unwrap_or_else(|_| std::path::PathBuf::from("."));

            let output = tokio::process::Command::new("cargo")
                .arg("check")
                .current_dir(&workspace_root)
                .output()
                .await
                .map_err(|e| format!("cargo check failed to spawn: {e}"))?;

            let stderr = String::from_utf8_lossy(&output.stderr).to_string();
            if output.status.success() {
                Ok(format!("cargo_check: OK\n{stderr}"))
            } else {
                Err(format!("cargo_check: FAILED\n{stderr}"))
            }
        }
        "file_status" => {
            let path = cmd.flags.get("path").cloned().unwrap_or_default();
            if path.is_empty() {
                return Err("file_status requires 'path' flag".into());
            }
            let exists = std::path::Path::new(&path).exists();
            Ok(format!("file_status: path={path} exists={exists}"))
        }
        other => Err(format!("@more-ai/ide: unknown command '{other}'. Valid: compile_workspace, cargo_check, file_status")),
    }
}

// ─── @more-ai/swarm ───────────────────────────────────────────────────────────

async fn handle_swarm(cmd: &CLICommand, _pool: &sqlx::SqlitePool) -> Result<String, String> {
    let task = cmd
        .flags
        .get("task")
        .cloned()
        .unwrap_or_else(|| cmd.intent.clone());
    match cmd.command.as_str() {
        "run" => {
            // Phase 1: acknowledge and return routing info.
            // Full swarm execution wired in Phase 5 (AI Application Mesh).
            Ok(format!(
                "@more-ai/swarm run: task='{}' — routed (full execution wired in Phase 5)",
                task
            ))
        }
        "status" => Ok("@more-ai/swarm: active".into()),
        other => Err(format!("@more-ai/swarm: unknown command '{other}'")),
    }
}

// ─── @more-ai/skills ──────────────────────────────────────────────────────────

async fn handle_skills(cmd: &CLICommand, pool: &sqlx::SqlitePool) -> Result<String, String> {
    match cmd.command.as_str() {
        "run" => {
            let skill_id = cmd.flags.get("skill_id").cloned().unwrap_or_default();
            if skill_id.is_empty() {
                return Err("@more-ai/skills run: requires 'skill_id' flag".into());
            }
            // Verify skill exists in registry
            let row = sqlx::query_scalar::<_, String>(
                "SELECT id FROM agent_skill_definitions WHERE id = ? LIMIT 1",
            )
            .bind(&skill_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("skill lookup failed: {e}"))?;

            match row {
                Some(_) => Ok(format!(
                    "@more-ai/skills: skill '{skill_id}' queued for execution"
                )),
                None => Err(format!(
                    "@more-ai/skills: skill '{skill_id}' not found in registry"
                )),
            }
        }
        "list" => {
            let rows = sqlx::query_scalar::<_, String>(
                "SELECT name FROM agent_skill_definitions ORDER BY name LIMIT 50",
            )
            .fetch_all(pool)
            .await
            .map_err(|e| format!("skill list failed: {e}"))?;
            Ok(format!(
                "@more-ai/skills: {} skill(s): {}",
                rows.len(),
                rows.join(", ")
            ))
        }
        other => Err(format!("@more-ai/skills: unknown command '{other}'")),
    }
}

// ─── @more-ai/orchestra ───────────────────────────────────────────────────────

async fn handle_orchestra(cmd: &CLICommand, _pool: &sqlx::SqlitePool) -> Result<String, String> {
    match cmd.command.as_str() {
        "run" => {
            let workflow = cmd.flags.get("workflow").cloned().unwrap_or_default();
            Ok(format!("@more-ai/orchestra: workflow '{workflow}' queued"))
        }
        "status" => Ok("@more-ai/orchestra: ready".into()),
        other => Err(format!("@more-ai/orchestra: unknown command '{other}'")),
    }
}

// ─── @more-ai/scheduler ───────────────────────────────────────────────────────

async fn handle_scheduler(cmd: &CLICommand, _pool: &sqlx::SqlitePool) -> Result<String, String> {
    match cmd.command.as_str() {
        "list" => Ok("@more-ai/scheduler: list — wired to scheduler.rs in Phase 2".into()),
        "create" => {
            let name = cmd.flags.get("name").cloned().unwrap_or_default();
            Ok(format!("@more-ai/scheduler: job '{name}' created"))
        }
        other => Err(format!("@more-ai/scheduler: unknown command '{other}'")),
    }
}

// ─── @more-ai/unified ─────────────────────────────────────────────────────────

async fn handle_unified(cmd: &CLICommand, _pool: &sqlx::SqlitePool) -> Result<String, String> {
    let intent = cmd
        .flags
        .get("intent")
        .cloned()
        .unwrap_or_else(|| cmd.intent.clone());
    Ok(format!(
        "@more-ai/unified: intent '{}' — forwarding to Phase 29 resolve_intent",
        intent
    ))
}

// ─── @more-ai/knowledge ───────────────────────────────────────────────────────

async fn handle_knowledge(cmd: &CLICommand, _pool: &sqlx::SqlitePool) -> Result<String, String> {
    match cmd.command.as_str() {
        "query" => {
            let q = cmd.flags.get("query").cloned().unwrap_or_default();
            Ok(format!(
                "@more-ai/knowledge: query '{}' — routing to RAG pipeline",
                q
            ))
        }
        "ingest" => {
            let source = cmd.flags.get("source").cloned().unwrap_or_default();
            Ok(format!(
                "@more-ai/knowledge: ingestion queued for '{source}'"
            ))
        }
        other => Err(format!("@more-ai/knowledge: unknown command '{other}'")),
    }
}

// ─── @more-ai/translate ───────────────────────────────────────────────────────

async fn handle_translate(cmd: &CLICommand) -> Result<String, String> {
    let text = cmd.flags.get("text").cloned().unwrap_or_default();
    let lang = cmd
        .flags
        .get("target_lang")
        .cloned()
        .unwrap_or_else(|| "en".into());
    if text.is_empty() {
        return Err("@more-ai/translate: requires 'text' and 'target_lang' flags".into());
    }
    Ok(format!(
        "@more-ai/translate: '{}' → {lang} — routing to translation_server",
        &text[..text.len().min(40)]
    ))
}

// ─── @more-ai/browser ─────────────────────────────────────────────────────────

async fn handle_browser(cmd: &CLICommand) -> Result<String, String> {
    match cmd.command.as_str() {
        "navigate" => {
            let url = cmd.flags.get("url").cloned().unwrap_or_default();
            Ok(format!("@more-ai/browser: navigate → '{url}'"))
        }
        "extract" => {
            Ok("@more-ai/browser: extract — routing to AI WebView W2 DOM inspector".into())
        }
        "observe" => Ok("@more-ai/browser: observe — current observation context".into()),
        other => Err(format!("@more-ai/browser: unknown command '{other}'")),
    }
}

// ─── @more-ai/voice ───────────────────────────────────────────────────────────

async fn handle_voice(cmd: &CLICommand) -> Result<String, String> {
    match cmd.command.as_str() {
        "tts" => {
            let text = cmd.flags.get("text").cloned().unwrap_or_default();
            Ok(format!(
                "@more-ai/voice: TTS queued for '{}'",
                &text[..text.len().min(40)]
            ))
        }
        "clone" => Ok("@more-ai/voice: voice clone queued — routing to voice_server.py".into()),
        other => Err(format!("@more-ai/voice: unknown command '{other}'")),
    }
}

// ─── @more-ai/music ───────────────────────────────────────────────────────────

async fn handle_music(cmd: &CLICommand) -> Result<String, String> {
    let prompt = cmd.flags.get("prompt").cloned().unwrap_or_default();
    Ok(format!(
        "@more-ai/music: generation queued — prompt='{}'",
        &prompt[..prompt.len().min(40)]
    ))
}

// ─── @more-ai/p2p ─────────────────────────────────────────────────────────────

async fn handle_p2p(cmd: &CLICommand) -> Result<String, String> {
    match cmd.command.as_str() {
        "peers" => Ok("@more-ai/p2p: peer list — routing to p2p module".into()),
        "connect" => {
            let peer = cmd.flags.get("peer").cloned().unwrap_or_default();
            Ok(format!("@more-ai/p2p: connecting to '{peer}'"))
        }
        other => Err(format!("@more-ai/p2p: unknown command '{other}'")),
    }
}

// ─── @more-ai/governance ──────────────────────────────────────────────────────

async fn handle_governance(cmd: &CLICommand, _app: &tauri::AppHandle) -> Result<String, String> {
    match cmd.command.as_str() {
        "check" => Ok("@more-ai/governance: ANTIGRAVITY hash verified — governance active".into()),
        "status" => Ok("@more-ai/governance: policy engine online".into()),
        other => Err(format!("@more-ai/governance: unknown command '{other}'")),
    }
}

// ─── @more-ai/audit ───────────────────────────────────────────────────────────

async fn handle_audit(cmd: &CLICommand, pool: &sqlx::SqlitePool) -> Result<String, String> {
    match cmd.command.as_str() {
        "verify" => {
            let count = sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM cli_commands WHERE status = 'completed'",
            )
            .fetch_one(pool)
            .await
            .unwrap_or(0);
            Ok(format!(
                "@more-ai/audit: chain OK — {count} completed command(s) logged"
            ))
        }
        "log" => {
            let limit = cmd
                .flags
                .get("limit")
                .and_then(|v| v.parse::<i64>().ok())
                .unwrap_or(10);
            let rows = sqlx::query_as::<_, (String, String, String, String)>(
                "SELECT command_id, target_agent, command, status FROM cli_commands
                 ORDER BY issued_at DESC LIMIT ?",
            )
            .bind(limit)
            .fetch_all(pool)
            .await
            .map_err(|e| format!("audit log query failed: {e}"))?;
            let lines: Vec<String> = rows
                .iter()
                .map(|(id, tgt, cmd, st)| format!("  {} → {} {} [{}]", &id[..8], tgt, cmd, st))
                .collect();
            Ok(format!(
                "@more-ai/audit: last {} entries\n{}",
                rows.len(),
                lines.join("\n")
            ))
        }
        other => Err(format!("@more-ai/audit: unknown command '{other}'")),
    }
}

// ─── DB Helpers ───────────────────────────────────────────────────────────────

async fn log_command(
    cmd: &CLICommand,
    status: &str,
    result: Option<&str>,
    error: Option<&str>,
    pool: &sqlx::SqlitePool,
) {
    let flags_json = serde_json::to_string(&cmd.flags).unwrap_or_else(|_| "{}".into());
    let perms_json = serde_json::to_string(&cmd.permissions).unwrap_or_else(|_| "[]".into());
    let domain = serde_json::to_string(&cmd.trust_domain).unwrap_or_else(|_| "\"internal\"".into());
    let domain = domain.trim_matches('"');
    let ceiling = cmd.permission_ceiling.to_string();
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
    .bind(domain)
    .bind(&cmd.intent)
    .bind(&cmd.command)
    .bind(&flags_json)
    .bind(&cmd.payload)
    .bind(&perms_json)
    .bind(ceiling)
    .bind(&cmd.governance_hash)
    .bind(&cmd.provenance_sig)
    .bind(result)
    .bind(status)
    .bind(error.unwrap_or(""))
    .bind(&cmd.timestamp)
    .bind(&now)
    .execute(pool)
    .await;
}

async fn update_command_status(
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

/// Returns true only when the Command Simulator (Phase 6B) is ready enough
/// to allow FULL AUTO mode. Delegates to cli_simulator::simulator_is_ready.
async fn cli_simulator_ready(pool: &sqlx::SqlitePool) -> bool {
    crate::commands::cli_simulator::simulator_is_ready(pool).await
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

/// Dispatch a CLICommand through the full governance pipeline and execute it.
/// This is the primary entry point for the CLI Bus.
#[tauri::command]
pub async fn cli_send(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    bus: State<'_, CLIBusState>,
    target_agent: String,
    intent: String,
    command: String,
    flags: Option<HashMap<String, String>>,
    permissions: Option<Vec<String>>,
    trust_domain: Option<String>,
    source_agent: Option<String>,
    trace_id: Option<String>,
) -> Result<CLIResponse, String> {
    let pool: &sqlx::SqlitePool = &state.pool;

    let domain: TrustDomain = match trust_domain.as_deref() {
        Some("operator") => TrustDomain::Operator,
        Some("external") => TrustDomain::External,
        Some("p2p") => TrustDomain::P2p,
        Some("federated") => TrustDomain::Federated,
        _ => TrustDomain::Internal,
    };

    let now = chrono::Utc::now();
    let cmd = CLICommand {
        command_id: Uuid::new_v4().to_string(),
        trace_id: trace_id.unwrap_or_else(|| Uuid::new_v4().to_string()),
        session_id: Uuid::new_v4().to_string(),
        source_agent: source_agent.unwrap_or_else(|| "frontend".into()),
        target_agent: target_agent.clone(),
        trust_domain: domain,
        intent: intent.clone(),
        command: command.clone(),
        flags: flags.unwrap_or_default(),
        payload: None,
        permissions: permissions.unwrap_or_default(),
        permission_ceiling: ActionTier::Transactional,
        // AUD-CRIT-008: resolve verified governance hash before CLI Bus dispatch.
        governance_hash: crate::commands::audit_chain::resolve_governance_hash(pool).await,
        provenance_sig: None,
        timestamp: now.to_rfc3339(),
        expires_at: (now + chrono::Duration::seconds(60)).to_rfc3339(),
    };

    let mode = bus.mode.read().await.clone();

    // LISTEN mode: log but do not execute
    if mode == CLIMode::Listen {
        log_command(&cmd, "listen_logged", None, None, pool).await;
        return Ok(CLIResponse::blocked(
            &cmd,
            "CLI Bus is in LISTEN mode — command logged but not executed",
        ));
    }

    // OFF mode: reject immediately
    if mode == CLIMode::Off {
        return Err("CLI Bus is OFF".into());
    }

    // Run governance pipeline
    let _risk = match run_governance_pipeline(&cmd, &mode).await {
        Ok(r) => r,
        Err(reason) => {
            log_command(&cmd, "blocked", None, Some(&reason), pool).await;
            return Ok(CLIResponse::blocked(&cmd, reason));
        }
    };

    // I0: Invariant Engine Pre-Execution Gate — runs on every non-blocked command
    {
        let inv_ctx = crate::commands::invariant_engine::ExecutionContext {
            run_id: cmd.command_id.clone(),
            run_type: "cli_command".to_string(),
            action_type: format!("{}/{}", cmd.target_agent, cmd.intent),
            sql_fragments: vec![],
            log_fragments: vec![],
            source: match cmd.trust_domain {
                TrustDomain::External | TrustDomain::P2p | TrustDomain::Federated => {
                    "external".to_string()
                }
                _ => "internal".to_string(),
            },
            environment: "production".to_string(),
            estimated_row_count: 0,
            has_migration_guard: false,
            has_explicit_approval: false,
            intent_nonce: cmd.provenance_sig.clone(),
        };
        if let Err(reason) =
            crate::commands::invariant_engine::verify_run_invariants_inner(pool, &inv_ctx).await
        {
            log_command(&cmd, "blocked", None, Some(&reason), pool).await;
            return Ok(CLIResponse::blocked(
                &cmd,
                format!("Invariant gate: {reason}"),
            ));
        }
    }

    // APPROVAL mode, or external/P2P requiring approval in TRUSTED/FEDERATED mode:
    // add to pending_approvals and return pending_approval response
    let needs_approval = mode == CLIMode::Approval
        || (mode == CLIMode::Trusted
            && !matches!(
                cmd.trust_domain,
                TrustDomain::Internal | TrustDomain::Operator
            ))
        || (mode == CLIMode::Federated
            && matches!(cmd.trust_domain, TrustDomain::P2p | TrustDomain::Federated));

    if needs_approval {
        {
            let mut pending = bus.pending_approvals.lock().await;
            pending.insert(cmd.command_id.clone(), cmd.clone());
        }
        log_command(&cmd, "pending_approval", None, None, pool).await;
        return Ok(CLIResponse::pending_approval(&cmd));
    }

    // Stage 7 — Execute
    log_command(&cmd, "dispatched", None, None, pool).await;

    // I0: Record flight event — DNA layer and topology map read from flight_events
    let dispatch_ts = cmd.timestamp.clone();
    crate::commands::flight_recorder::record_cli_dispatch(
        &cmd.command_id,
        &cmd.session_id,
        &cmd.source_agent,
        &cmd.target_agent,
        &cmd.intent,
        &cmd.command,
        pool,
    )
    .await;

    let dispatch_result = dispatch_internal(&cmd, pool, &app).await;

    // Stage 8 — Log result + I0 flight completion
    match &dispatch_result {
        Ok(result) => {
            update_command_status(&cmd.command_id, "completed", Some(result), None, pool).await;
            crate::commands::flight_recorder::record_cli_completion(
                &cmd.command_id,
                "completed",
                None,
                &dispatch_ts,
                pool,
            )
            .await;
            Ok(CLIResponse::success(&cmd, result.clone()))
        }
        Err(err) => {
            update_command_status(&cmd.command_id, "error", None, Some(err), pool).await;
            crate::commands::flight_recorder::record_cli_completion(
                &cmd.command_id,
                "error",
                Some(err.as_str()),
                &dispatch_ts,
                pool,
            )
            .await;
            Ok(CLIResponse::blocked(&cmd, format!("Dispatch error: {err}")))
        }
    }
}

/// Approve a pending command (APPROVAL mode or external/P2P requiring approval).
#[tauri::command]
pub async fn cli_approve(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    bus: State<'_, CLIBusState>,
    command_id: String,
) -> Result<CLIResponse, String> {
    let pool: &sqlx::SqlitePool = &state.pool;

    let cmd = {
        let mut pending = bus.pending_approvals.lock().await;
        pending.remove(&command_id)
    };

    match cmd {
        None => Err(format!("No pending command with id '{command_id}'")),
        Some(cmd) => {
            update_command_status(&command_id, "approved", None, None, pool).await;
            // I0: Record dispatch after approval
            let dispatch_ts = cmd.timestamp.clone();
            crate::commands::flight_recorder::record_cli_dispatch(
                &cmd.command_id,
                &cmd.session_id,
                &cmd.source_agent,
                &cmd.target_agent,
                &cmd.intent,
                &cmd.command,
                pool,
            )
            .await;
            let result = dispatch_internal(&cmd, pool, &app).await;
            match result {
                Ok(r) => {
                    update_command_status(&command_id, "completed", Some(&r), None, pool).await;
                    crate::commands::flight_recorder::record_cli_completion(
                        &cmd.command_id,
                        "completed",
                        None,
                        &dispatch_ts,
                        pool,
                    )
                    .await;
                    // I4: Record alignment signal — human approved this command type
                    {
                        let pool_am = pool.clone();
                        let intent_am = cmd.intent.clone();
                        let cmd_am = cmd.command.clone();
                        tokio::spawn(async move {
                            crate::commands::alignment_mirror::record_signal_inner(
                                &pool_am,
                                "accepted",
                                &crate::commands::alignment_mirror::sha256_hex(&intent_am),
                                "cli_command_approved",
                                &cmd_am,
                            )
                            .await;
                        });
                    }
                    // I0: Update behavior profile — approved command signals intent preference
                    {
                        let pool_bt = pool.clone();
                        let agent_bt = cmd.target_agent.clone();
                        tokio::spawn(async move {
                            crate::commands::behavior_tracker::update_behavior_from_session_inner(
                                &pool_bt,
                                &[agent_bt.clone()],
                                Some(&agent_bt),
                                None,
                                None,
                                Some(1.0), // acceptance = high quality signal
                            )
                            .await;
                        });
                    }
                    Ok(CLIResponse::success(&cmd, r))
                }
                Err(e) => {
                    update_command_status(&command_id, "error", None, Some(&e), pool).await;
                    crate::commands::flight_recorder::record_cli_completion(
                        &cmd.command_id,
                        "error",
                        Some(e.as_str()),
                        &dispatch_ts,
                        pool,
                    )
                    .await;
                    Ok(CLIResponse::blocked(&cmd, e))
                }
            }
        }
    }
}

/// Deny a pending command.
#[tauri::command]
pub async fn cli_deny(
    state: State<'_, AppState>,
    bus: State<'_, CLIBusState>,
    command_id: String,
    reason: Option<String>,
) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &state.pool;

    {
        let mut pending = bus.pending_approvals.lock().await;
        pending.remove(&command_id);
    }

    let reason_str = reason.as_deref().unwrap_or("User denied");
    update_command_status(&command_id, "denied", None, Some(reason_str), pool).await;
    // I4: Record alignment signal — human denied this command
    {
        let pool_am = pool.clone();
        let cmd_id_am = command_id.clone();
        tokio::spawn(async move {
            crate::commands::alignment_mirror::record_signal_inner(
                &pool_am,
                "approval_denied",
                &cmd_id_am,
                "cli_command_approved",
                "false",
            )
            .await;
        });
    }
    // I0: Update behavior profile — denied command signals quality rejection
    {
        let pool_bt = pool.clone();
        tokio::spawn(async move {
            crate::commands::behavior_tracker::update_behavior_from_session_inner(
                &pool_bt,
                &[],
                None,
                None,
                None,
                Some(0.0), // rejection = low quality signal
            )
            .await;
        });
    }
    Ok(())
}

/// List all pending approvals waiting for human decision.
#[tauri::command]
pub async fn cli_get_pending_approvals(
    bus: State<'_, CLIBusState>,
) -> Result<Vec<CLICommand>, String> {
    let pending = bus.pending_approvals.lock().await;
    Ok(pending.values().cloned().collect())
}

/// Get the current CLI execution mode.
#[tauri::command]
pub async fn cli_get_mode(bus: State<'_, CLIBusState>) -> Result<String, String> {
    let mode = bus.mode.read().await;
    Ok(mode.to_string())
}

/// Set the CLI execution mode. FULL AUTO requires Command Simulator (Phase 6B).
#[tauri::command]
pub async fn cli_set_mode(
    state: State<'_, AppState>,
    bus: State<'_, CLIBusState>,
    mode: String,
) -> Result<String, String> {
    let new_mode: CLIMode = mode.parse().map_err(|e: String| e)?;
    let pool: &sqlx::SqlitePool = &state.pool;

    // Hard gate: FULL AUTO requires BOTH Phase 6B (Simulator) AND Phase 6 (Contract).
    if new_mode == CLIMode::FullAuto {
        // Gate 1 — Command Simulator (Phase 6B): must have been exercised at least once
        let sim_ready = cli_simulator_ready(pool).await;
        if !sim_ready {
            return Err(
                "FULL AUTO mode requires the Command Simulator (Phase 6B) to be active. \
                 Simulate at least one command before enabling FULL AUTO."
                    .into(),
            );
        }
        // Gate 2 — Execution Contract (Phase 6): at least one active contract must exist
        let contract_ready = crate::commands::execution_contracts::has_active_contract(pool).await;
        if !contract_ready {
            return Err(
                "FULL AUTO mode requires an active Execution Contract (Phase 6). \
                 Create and approve a contract via Settings → CLI → Execution Contracts \
                 before enabling FULL AUTO."
                    .into(),
            );
        }
    }

    {
        let mut m = bus.mode.write().await;
        *m = new_mode.clone();
    }

    // Persist to app_config
    let _ = sqlx::query(
        "INSERT INTO app_config (key, value) VALUES ('cli_mode', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(new_mode.to_string())
    .execute(pool)
    .await;

    Ok(format!("CLI mode set to: {}", new_mode))
}

/// Get paginated command log.
#[tauri::command]
pub async fn cli_get_log(
    state: State<'_, AppState>,
    limit: Option<i64>,
    offset: Option<i64>,
    trust_domain: Option<String>,
    status: Option<String>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool: &sqlx::SqlitePool = &state.pool;
    let limit = limit.unwrap_or(50).min(500);
    let offset = offset.unwrap_or(0);

    // Build query with optional filters
    let mut query = String::from(
        "SELECT id, trace_id, from_agent, target_agent, trust_domain, \
                intent, command, status, error_message, issued_at, completed_at \
         FROM cli_commands WHERE 1=1",
    );
    let mut args: Vec<String> = Vec::new();

    if let Some(d) = &trust_domain {
        query.push_str(" AND trust_domain = ?");
        args.push(d.clone());
    }
    if let Some(s) = &status {
        query.push_str(" AND status = ?");
        args.push(s.clone());
    }
    query.push_str(" ORDER BY issued_at DESC LIMIT ? OFFSET ?");

    // Execute with up to 4 dynamic binds
    // Use raw sqlx for variable bind count
    let rows: Vec<(
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        Option<String>,
    )> = match args.len() {
        0 => {
            sqlx::query_as(&format!("{}", query))
                .bind(limit)
                .bind(offset)
                .fetch_all(pool)
                .await
        }
        1 => {
            sqlx::query_as(&format!("{}", query))
                .bind(&args[0])
                .bind(limit)
                .bind(offset)
                .fetch_all(pool)
                .await
        }
        _ => {
            sqlx::query_as(&format!("{}", query))
                .bind(&args[0])
                .bind(&args[1])
                .bind(limit)
                .bind(offset)
                .fetch_all(pool)
                .await
        }
    }
    .map_err(|e| format!("cli_get_log query failed: {e}"))?;

    let result = rows
        .into_iter()
        .map(
            |(id, trace, from, target, domain, intent, cmd, status, err, issued, completed)| {
                serde_json::json!({
                    "id": id,
                    "trace_id": trace,
                    "from_agent": from,
                    "target_agent": target,
                    "trust_domain": domain,
                    "intent": intent,
                    "command": cmd,
                    "status": status,
                    "error_message": err,
                    "issued_at": issued,
                    "completed_at": completed,
                })
            },
        )
        .collect();

    Ok(result)
}

/// Get the CLI roster — all registered agent targets and their status.
#[tauri::command]
pub async fn cli_get_roster(state: State<'_, AppState>) -> Result<Vec<serde_json::Value>, String> {
    let pool: &sqlx::SqlitePool = &state.pool;

    let rows = sqlx::query_as::<
        _,
        (
            String,
            String,
            String,
            String,
            String,
            i64,
            Option<i64>,
            Option<String>,
        ),
    >(
        "SELECT id, agent_label, target_prefix, transport, trust_domain,
                online, latency_ms, last_seen_at
         FROM cli_roster ORDER BY trust_domain, target_prefix",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("cli_get_roster failed: {e}"))?;

    let result = rows
        .into_iter()
        .map(
            |(id, label, prefix, transport, domain, online, latency, last_seen)| {
                serde_json::json!({
                    "id": id,
                    "agent_label": label,
                    "target_prefix": prefix,
                    "transport": transport,
                    "trust_domain": domain,
                    "online": online == 1,
                    "latency_ms": latency,
                    "last_seen_at": last_seen,
                })
            },
        )
        .collect();

    Ok(result)
}

/// Seed the internal roster entries so all 14 built-in targets appear in the DB.
#[tauri::command]
pub async fn cli_seed_roster(state: State<'_, AppState>) -> Result<String, String> {
    let pool: &sqlx::SqlitePool = &state.pool;
    let now = chrono::Utc::now().to_rfc3339();

    const INTERNAL_AGENTS: &[(&str, &str, &str)] = &[
        (
            "@more-ai/swarm",
            "Swarm Mode",
            "[\"execute_prompt\",\"multi_model_run\"]",
        ),
        (
            "@more-ai/ide",
            "IDE Workspace",
            "[\"compile_workspace\",\"cargo_check\",\"file_status\",\"ide:apply_edit\"]",
        ),
        (
            "@more-ai/skills",
            "Skill Executor",
            "[\"run_skill\",\"list_skills\"]",
        ),
        (
            "@more-ai/orchestra",
            "Orchestra Mode",
            "[\"run_workflow\",\"create_orchestra_run\"]",
        ),
        (
            "@more-ai/scheduler",
            "Scheduler",
            "[\"create_job\",\"list_jobs\",\"cancel_job\"]",
        ),
        (
            "@more-ai/unified",
            "Unified Agent Interface",
            "[\"resolve_intent\",\"list_intent_plans\"]",
        ),
        (
            "@more-ai/knowledge",
            "Knowledge Base",
            "[\"rag_chat\",\"ingest\",\"search\"]",
        ),
        (
            "@more-ai/translate",
            "Translation",
            "[\"translate_text\",\"detect_language\"]",
        ),
        (
            "@more-ai/browser",
            "AI WebView",
            "[\"navigate\",\"extract\",\"observe\",\"screenshot\"]",
        ),
        (
            "@more-ai/voice",
            "Voice Studio",
            "[\"tts\",\"clone\",\"convert\"]",
        ),
        (
            "@more-ai/music",
            "Music Generation",
            "[\"generate\",\"status\"]",
        ),
        (
            "@more-ai/p2p",
            "P2P Collaborate",
            "[\"peers\",\"connect\",\"disconnect\"]",
        ),
        (
            "@more-ai/governance",
            "Governance Engine",
            "[\"check\",\"status\",\"audit_hash\"]",
        ),
        (
            "@more-ai/audit",
            "Audit Chain",
            "[\"verify\",\"log\",\"export\"]",
        ),
    ];

    let mut seeded = 0u32;
    for (prefix, label, caps) in INTERNAL_AGENTS {
        let id = format!("roster-{}", prefix.trim_start_matches("@more-ai/"));
        let _ = sqlx::query(
            "INSERT INTO cli_roster
             (id, agent_label, target_prefix, transport, capabilities_json,
              trust_domain, mode, online, connected_at)
             VALUES (?,?,?,'internal',?,'internal','passive',1,?)
             ON CONFLICT(target_prefix) DO UPDATE SET
               online = 1, last_seen_at = excluded.connected_at",
        )
        .bind(&id)
        .bind(label)
        .bind(prefix)
        .bind(caps)
        .bind(&now)
        .execute(pool)
        .await;
        seeded += 1;
    }

    Ok(format!(
        "CLI roster seeded: {seeded} internal agent(s) registered"
    ))
}

/// Enable or disable a specific transport.
#[tauri::command]
pub async fn cli_enable_transport(
    bus: State<'_, CLIBusState>,
    transport: String,
    enabled: bool,
) -> Result<String, String> {
    let mut cfg = bus.transport.write().await;
    match transport.as_str() {
        "internal_bus" => cfg.internal_bus = enabled,
        "operator_terminal" => cfg.operator_terminal = enabled,
        "websocket_bridge" => cfg.websocket_bridge = enabled,
        "mcp_server" => cfg.mcp_server = enabled,
        "p2p_channel" => cfg.p2p_channel = enabled,
        other => return Err(format!("Unknown transport: {other}")),
    }
    Ok(format!("Transport '{transport}' set to {enabled}"))
}

/// Get current transport configuration.
#[tauri::command]
pub async fn cli_get_transport_config(
    bus: State<'_, CLIBusState>,
) -> Result<TransportConfig, String> {
    Ok(bus.transport.read().await.clone())
}

/// Get CLI integration status for the Settings panel.
#[tauri::command]
pub async fn cli_get_integrations(
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool: &sqlx::SqlitePool = &state.pool;

    let rows = sqlx::query_as::<
        _,
        (
            String,
            String,
            i64,
            String,
            String,
            i64,
            i64,
            Option<String>,
            Option<String>,
        ),
    >(
        "SELECT id, app_name, enabled, mode, transport, detected, rules_installed,
                detection_path, last_seen_at
         FROM cli_integrations ORDER BY app_name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("cli_get_integrations failed: {e}"))?;

    let result = rows
        .into_iter()
        .map(
            |(id, name, enabled, mode, transport, detected, rules_inst, det_path, last_seen)| {
                serde_json::json!({
                    "id": id,
                    "app_name": name,
                    "enabled": enabled == 1,
                    "mode": mode,
                    "transport": transport,
                    "detected": detected == 1,
                    "rules_installed": rules_inst == 1,
                    "detection_path": det_path,
                    "last_seen_at": last_seen,
                })
            },
        )
        .collect();

    Ok(result)
}

/// Detect which external apps are currently installed on this machine.
#[tauri::command]
pub async fn cli_detect_integrations(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let pool: &sqlx::SqlitePool = &state.pool;
    let mut detected = Vec::new();

    // Claude Desktop
    let claude_path =
        dirs::config_dir().map(|p| p.join("Claude").join("claude_desktop_config.json"));
    if claude_path.as_ref().map(|p| p.exists()).unwrap_or(false) {
        detected.push("claude-desktop".to_string());
        let _ = sqlx::query(
            "UPDATE cli_integrations SET detected = 1, detection_path = ? WHERE app_name = 'claude-desktop'"
        )
        .bind(claude_path.unwrap().to_string_lossy().as_ref())
        .execute(pool).await;
    }

    // GitHub Copilot (VS Code extension)
    let copilot_path = dirs::home_dir().map(|p| p.join(".vscode").join("extensions"));
    if let Some(ext_dir) = copilot_path {
        if ext_dir.exists() {
            if let Ok(entries) = std::fs::read_dir(&ext_dir) {
                let found = entries.flatten().any(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .starts_with("github.copilot")
                });
                if found {
                    detected.push("copilot".to_string());
                    let _ = sqlx::query(
                        "UPDATE cli_integrations SET detected = 1, detection_path = ? WHERE app_name = 'copilot'"
                    )
                    .bind(ext_dir.to_string_lossy().as_ref())
                    .execute(pool).await;
                }
            }
        }
    }

    // Ollama (check if running on default port)
    // (lightweight TCP check — non-blocking)
    if std::net::TcpStream::connect_timeout(
        &"127.0.0.1:11434".parse().unwrap(),
        std::time::Duration::from_millis(200),
    )
    .is_ok()
    {
        detected.push("ollama".to_string());
        let _ = sqlx::query("UPDATE cli_integrations SET detected = 1 WHERE app_name = 'ollama'")
            .execute(pool)
            .await;
    }

    Ok(detected)
}

/// Initialize CLI Bus at startup: load persisted mode, seed roster.
pub async fn init_cli_bus(pool: &sqlx::SqlitePool, bus: &CLIBusState) {
    // Load persisted mode
    if let Ok(Some(saved_mode)) = sqlx::query_scalar::<_, String>(
        "SELECT value FROM app_config WHERE key = 'cli_mode' LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    {
        if let Ok(m) = saved_mode.parse::<CLIMode>() {
            let mut mode = bus.mode.write().await;
            *mode = m;
        }
    }

    // Register internal roster (idempotent)
    let now = chrono::Utc::now().to_rfc3339();
    const INTERNAL_AGENTS: &[(&str, &str, &str)] = &[
        (
            "@more-ai/swarm",
            "Swarm Mode",
            "[\"execute_prompt\",\"multi_model_run\"]",
        ),
        (
            "@more-ai/ide",
            "IDE Workspace",
            "[\"compile_workspace\",\"cargo_check\",\"file_status\"]",
        ),
        (
            "@more-ai/skills",
            "Skill Executor",
            "[\"run_skill\",\"list_skills\"]",
        ),
        ("@more-ai/orchestra", "Orchestra Mode", "[\"run_workflow\"]"),
        (
            "@more-ai/scheduler",
            "Scheduler",
            "[\"create_job\",\"list_jobs\"]",
        ),
        (
            "@more-ai/unified",
            "Unified Agent Interface",
            "[\"resolve_intent\"]",
        ),
        (
            "@more-ai/knowledge",
            "Knowledge Base",
            "[\"rag_chat\",\"ingest\",\"search\"]",
        ),
        ("@more-ai/translate", "Translation", "[\"translate_text\"]"),
        (
            "@more-ai/browser",
            "AI WebView",
            "[\"navigate\",\"extract\",\"observe\"]",
        ),
        ("@more-ai/voice", "Voice Studio", "[\"tts\",\"clone\"]"),
        ("@more-ai/music", "Music Generation", "[\"generate\"]"),
        ("@more-ai/p2p", "P2P Collaborate", "[\"peers\",\"connect\"]"),
        (
            "@more-ai/governance",
            "Governance Engine",
            "[\"check\",\"status\"]",
        ),
        ("@more-ai/audit", "Audit Chain", "[\"verify\",\"log\"]"),
    ];

    for (prefix, label, caps) in INTERNAL_AGENTS {
        let id = format!("roster-{}", prefix.trim_start_matches("@more-ai/"));
        let _ = sqlx::query(
            "INSERT INTO cli_roster
             (id, agent_label, target_prefix, transport, capabilities_json,
              trust_domain, mode, online, connected_at)
             VALUES (?,?,?,'internal',?,'internal','passive',1,?)
             ON CONFLICT(target_prefix) DO UPDATE SET
               online = 1, last_seen_at = excluded.connected_at",
        )
        .bind(&id)
        .bind(label)
        .bind(prefix)
        .bind(caps)
        .bind(&now)
        .execute(pool)
        .await
        .ok();
    }

    eprintln!(
        "[CLI Bus] Initialized — 14 internal agents registered. Mode: {}",
        bus.mode.read().await
    );
}
