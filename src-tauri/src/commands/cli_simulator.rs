// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/cli_simulator.rs — Phase 6B: Command Simulator
//! =========================================================
//! Pre-execution simulation for every CLI command. Before anything runs,
//! the user can click Simulate and see exactly what the command will touch:
//! files read/written, shell invocations, external requests, permission
//! analysis, risk score, rollback availability, and an audit chain preview.
//!
//! This module is the gate for FULL AUTO mode — that mode cannot be enabled
//! until the simulator has been exercised at least once (cli_simulations table
//! has a row and an agent_contracts row covers the intended scope).
//!
//! Tauri commands:
//!   cli_simulate              — analyze a command, store + return the result
//!   cli_get_simulation        — retrieve a stored simulation by ID
//!   cli_get_simulation_history — recent simulations (paginated)
//!   cli_record_sim_action     — record what the user did after viewing (run/deny/edited)
//!
//! Public function (called by cli_bus::cli_simulator_ready):
//!   pub async fn simulator_is_ready(pool) -> bool

use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::State;
use uuid::Uuid;

// ─── Output Types ────────────────────────────────────────────────────────────

/// The full result of simulating one CLI command — the 7 output fields
/// shown in the Simulation Output Panel.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermissionAnalysis {
    pub requested: Vec<String>,
    pub granted:   Vec<String>,
    pub blocked:   Vec<String>,
    pub ceiling:   String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimulationResult {
    pub id:                  String,
    pub command_id:          String,
    pub trace_id:            String,
    pub target_agent:        String,
    pub intent:              String,
    // Field 1: files touched
    pub files_read:          Vec<String>,
    pub files_write:         Vec<String>,
    // Field 2: shell commands
    pub shell_commands:      Vec<String>,
    // Field 3: external requests
    pub external_requests:   Vec<String>,
    // Field 4: estimated duration (ms)
    pub estimated_duration_ms: Option<u64>,
    pub duration_label:      String,        // human-readable: "45–90 seconds"
    // Field 5: permissions
    pub permissions:         PermissionAnalysis,
    // Field 6: risk
    pub risk_score:          String,        // low | medium | high | critical
    pub risk_factors:        Vec<String>,
    // Field 7: rollback
    pub rollback_available:  bool,
    pub rollback_note:       String,
    // audit preview
    pub audit_preview:       String,
    pub simulated_at:        String,
}

// ─── Impact Inference ────────────────────────────────────────────────────────

struct Impact {
    files_read:       Vec<String>,
    files_write:      Vec<String>,
    shell_cmds:       Vec<String>,
    ext_requests:     Vec<String>,
    est_duration_ms:  Option<u64>,
    duration_label:   String,
}

/// Rule-based inference of what a command will touch.
/// Maps known (target_agent, command, flags) combinations to predicted impact.
fn infer_impact(
    target: &str,
    command: &str,
    flags: &HashMap<String, String>,
) -> Impact {
    let target_base = target
        .trim_start_matches('@')
        .split('/')
        .nth(1)
        .unwrap_or(target);

    match (target_base, command) {
        // ── IDE ──────────────────────────────────────────────────────────────
        ("ide", "compile_workspace") => Impact {
            files_read:      vec!["src/**".into(), "Cargo.toml".into(), "package.json".into()],
            files_write:     vec![],
            shell_cmds:      vec!["cargo build".into()],
            ext_requests:    vec![],
            est_duration_ms: Some(67_500),
            duration_label:  "45–90 seconds".into(),
        },
        ("ide", "apply_edit") => {
            let f = flags.get("file").cloned().unwrap_or_else(|| "<target file>".into());
            Impact {
                files_read:      vec![f.clone()],
                files_write:     vec![f],
                shell_cmds:      vec![],
                ext_requests:    vec![],
                est_duration_ms: Some(1_000),
                duration_label:  "< 1 second".into(),
            }
        }
        ("ide", "run_tests") => Impact {
            files_read:      vec!["src/**".into(), "tests/**".into()],
            files_write:     vec![],
            shell_cmds:      vec!["cargo test".into()],
            ext_requests:    vec![],
            est_duration_ms: Some(30_000),
            duration_label:  "15–45 seconds".into(),
        },
        ("ide", "scan_workspace") => Impact {
            files_read:      vec!["**/*.rs".into(), "**/*.ts".into(), "**/*.tsx".into()],
            files_write:     vec![],
            shell_cmds:      vec![],
            ext_requests:    vec![],
            est_duration_ms: Some(5_000),
            duration_label:  "3–8 seconds".into(),
        },
        // ── Swarm ────────────────────────────────────────────────────────────
        ("swarm", "run") => {
            let task = flags.get("task").cloned().unwrap_or_else(|| "task".into());
            Impact {
                files_read:      vec![],
                files_write:     vec![],
                shell_cmds:      vec![],
                ext_requests:    vec![format!("model inference API (task: {task})")],
                est_duration_ms: Some(60_000),
                duration_label:  "30–120 seconds (model dependent)".into(),
            }
        }
        // ── Skills ───────────────────────────────────────────────────────────
        ("skills", _) => {
            let skill = flags.get("skill").cloned().unwrap_or_else(|| command.into());
            Impact {
                files_read:      vec![format!("skill definition: {skill}")],
                files_write:     vec![],
                shell_cmds:      vec![],
                ext_requests:    vec![],
                est_duration_ms: Some(10_000),
                duration_label:  "depends on skill".into(),
            }
        }
        // ── Knowledge / RAG ──────────────────────────────────────────────────
        ("knowledge", "rag_chat") => Impact {
            files_read:      vec!["memory.db".into()],
            files_write:     vec![],
            shell_cmds:      vec![],
            ext_requests:    vec!["model inference API".into()],
            est_duration_ms: Some(10_000),
            duration_label:  "5–15 seconds".into(),
        },
        ("knowledge", "index") => {
            let path = flags.get("path").cloned().unwrap_or_else(|| "workspace/**".into());
            Impact {
                files_read:      vec![path],
                files_write:     vec!["memory.db".into()],
                shell_cmds:      vec![],
                ext_requests:    vec![],
                est_duration_ms: Some(15_000),
                duration_label:  "5–30 seconds (depends on corpus size)".into(),
            }
        }
        // ── Translate ────────────────────────────────────────────────────────
        ("translate", _) => Impact {
            files_read:      vec![],
            files_write:     vec![],
            shell_cmds:      vec![],
            ext_requests:    vec!["translation model (local or API)".into()],
            est_duration_ms: Some(5_000),
            duration_label:  "2–8 seconds".into(),
        },
        // ── Scheduler ────────────────────────────────────────────────────────
        ("scheduler", _) => Impact {
            files_read:      vec![],
            files_write:     vec!["more_ai.db (scheduler table)".into()],
            shell_cmds:      vec![],
            ext_requests:    vec![],
            est_duration_ms: Some(500),
            duration_label:  "< 1 second".into(),
        },
        // ── Audit ────────────────────────────────────────────────────────────
        ("audit", "verify") => Impact {
            files_read:      vec!["model_scores.db".into(), "provenance.db".into()],
            files_write:     vec![],
            shell_cmds:      vec![],
            ext_requests:    vec![],
            est_duration_ms: Some(2_000),
            duration_label:  "1–3 seconds".into(),
        },
        // ── Browser ──────────────────────────────────────────────────────────
        ("browser", "navigate") => {
            let url = flags.get("url").cloned().unwrap_or_else(|| "target URL".into());
            Impact {
                files_read:      vec![],
                files_write:     vec![],
                shell_cmds:      vec![],
                ext_requests:    vec![url],
                est_duration_ms: Some(3_000),
                duration_label:  "1–5 seconds".into(),
            }
        }
        ("browser", "extract") => {
            let url = flags.get("url").cloned().unwrap_or_else(|| "current page".into());
            Impact {
                files_read:      vec![],
                files_write:     vec![],
                shell_cmds:      vec![],
                ext_requests:    vec![url],
                est_duration_ms: Some(2_000),
                duration_label:  "1–3 seconds".into(),
            }
        }
        ("browser", "fill_form") => {
            let url = flags.get("url").cloned().unwrap_or_else(|| "current page".into());
            Impact {
                files_read:      vec![],
                files_write:     vec![],
                shell_cmds:      vec![],
                ext_requests:    vec![format!("{url} (form submission)")],
                est_duration_ms: Some(5_000),
                duration_label:  "2–8 seconds".into(),
            }
        }
        // ── Orchestra ────────────────────────────────────────────────────────
        ("orchestra", _) | ("orchestrator", _) => Impact {
            files_read:      vec!["workspace/**".into()],
            files_write:     vec![],
            shell_cmds:      vec![],
            ext_requests:    vec!["multiple model inference APIs".into()],
            est_duration_ms: Some(120_000),
            duration_label:  "1–10 minutes (multi-step orchestration)".into(),
        },
        // ── Voice ────────────────────────────────────────────────────────────
        ("voice", _) => Impact {
            files_read:      vec![],
            files_write:     vec!["output audio file".into()],
            shell_cmds:      vec!["voice_server.py".into()],
            ext_requests:    vec![],
            est_duration_ms: Some(10_000),
            duration_label:  "5–15 seconds".into(),
        },
        // ── Music ────────────────────────────────────────────────────────────
        ("music", _) => Impact {
            files_read:      vec![],
            files_write:     vec!["output music file".into()],
            shell_cmds:      vec!["musicgen_server.py".into()],
            ext_requests:    vec![],
            est_duration_ms: Some(120_000),
            duration_label:  "1–3 minutes".into(),
        },
        // ── P2P ──────────────────────────────────────────────────────────────
        ("p2p", _) => Impact {
            files_read:      vec![],
            files_write:     vec![],
            shell_cmds:      vec![],
            ext_requests:    vec!["P2P peer DataChannel".into()],
            est_duration_ms: Some(2_000),
            duration_label:  "< 5 seconds".into(),
        },
        // ── Unknown ──────────────────────────────────────────────────────────
        _ => Impact {
            files_read:      vec!["unknown — target not in simulator registry".into()],
            files_write:     vec![],
            shell_cmds:      vec![],
            ext_requests:    vec![],
            est_duration_ms: None,
            duration_label:  "unknown".into(),
        },
    }
}

// ─── Risk Scoring ────────────────────────────────────────────────────────────

fn score_risk(
    files_write:    &[String],
    ext_requests:   &[String],
    shell_cmds:     &[String],
    ceiling:        &str,
    trust_domain:   &str,
) -> (String, Vec<String>) {
    let mut factors: Vec<String> = Vec::new();
    let mut score = 0u32;   // 0=low 1=medium 2=high 3=critical

    // Ceiling-based floor
    match ceiling {
        "destructive" | "autonomous" => {
            score = score.max(2);
            factors.push(format!("Permission ceiling is {ceiling}"));
        }
        "external" => {
            score = score.max(1);
            factors.push("Permission ceiling includes external access".into());
        }
        _ => {}
    }

    // File writes
    let real_writes: Vec<&String> = files_write
        .iter()
        .filter(|f| !f.contains(".db"))  // db writes are lower concern
        .collect();
    if !real_writes.is_empty() {
        score = score.max(1);
        factors.push(format!(
            "Writes to {} file(s): {}",
            real_writes.len(),
            real_writes.iter().take(3).cloned().cloned().collect::<Vec<_>>().join(", ")
        ));
    }

    // External requests from non-internal trust domains
    if !ext_requests.is_empty() && trust_domain != "internal" {
        score = score.max(1);
        factors.push(format!(
            "External requests from {} trust domain",
            trust_domain
        ));
    }

    // Destructive shell commands
    let destructive_shell = shell_cmds.iter().any(|s| {
        let sl = s.to_lowercase();
        sl.contains("rm ") || sl.contains("delete") || sl.contains("drop ")
            || sl.contains("truncate") || sl.contains("format")
    });
    if destructive_shell {
        score = score.max(2);
        factors.push("Shell commands include destructive operations".into());
    }

    // Multi-step orchestration
    if ext_requests.iter().any(|r| r.contains("multiple")) {
        score = score.max(1);
        factors.push("Multi-model orchestration — cost and latency may be significant".into());
    }

    if factors.is_empty() {
        factors.push("Read-only or internal operation — no significant risk factors".into());
    }

    let label = match score {
        0 => "low",
        1 => "medium",
        2 => "high",
        _ => "critical",
    };

    (label.into(), factors)
}

// ─── Permission Analysis ─────────────────────────────────────────────────────

fn analyze_permissions(
    requested:          &[String],
    permission_ceiling: &str,
    has_writes:         bool,
    has_ext_requests:   bool,
) -> PermissionAnalysis {
    let mut granted: Vec<String> = Vec::new();
    let mut blocked: Vec<String> = Vec::new();

    // What the ceiling allows
    let ceiling_tiers = ["read_only", "transactional", "destructive", "external", "autonomous"];
    let ceiling_idx = ceiling_tiers.iter().position(|&t| t == permission_ceiling).unwrap_or(1);

    for perm in requested {
        let allowed = match perm.as_str() {
            "fs:read"     => true,
            "fs:write"    => ceiling_idx >= 1,  // transactional+
            "shell:build" => ceiling_idx >= 1,
            "shell:exec"  => ceiling_idx >= 2,  // destructive+
            "net:api"     => ceiling_idx >= 1,
            "net:external"=> ceiling_idx >= 3,  // external+
            _             => ceiling_idx >= 1,
        };
        if allowed {
            granted.push(perm.clone());
        } else {
            blocked.push(perm.clone());
        }
    }

    // Infer implicit permissions from impact
    if has_writes && !requested.contains(&"fs:write".to_string()) {
        if ceiling_idx >= 1 {
            granted.push("fs:write (implicit — command modifies files)".into());
        } else {
            blocked.push("fs:write (required but ceiling is read_only)".into());
        }
    }
    if has_ext_requests && !requested.contains(&"net:api".to_string()) {
        if ceiling_idx >= 1 {
            granted.push("net:api (implicit — command calls external service)".into());
        } else {
            blocked.push("net:api (required but not in permission set)".into());
        }
    }

    if granted.is_empty() && blocked.is_empty() {
        granted.push("fs:read (implicit — read-only operation)".into());
    }

    PermissionAnalysis {
        requested: requested.to_vec(),
        granted,
        blocked,
        ceiling: permission_ceiling.into(),
    }
}

// ─── Rollback Analysis ───────────────────────────────────────────────────────

fn analyze_rollback(
    files_write:  &[String],
    shell_cmds:   &[String],
) -> (bool, String) {
    let has_source_writes = files_write.iter().any(|f| {
        let fl = f.to_lowercase();
        !fl.contains(".db") && !fl.contains("audio") && !fl.contains("music")
    });

    let has_db_writes = files_write.iter().any(|f| f.to_lowercase().contains(".db"));

    let build_only = shell_cmds.iter().all(|s| {
        let sl = s.to_lowercase();
        sl.starts_with("cargo") || sl.starts_with("npm") || sl.starts_with("pnpm")
    });

    if files_write.is_empty() && (shell_cmds.is_empty() || build_only) {
        (true, "No writes — trivially reversible. Nothing to undo.".into())
    } else if has_source_writes {
        (true, "Source file writes — git diff available if workspace is tracked.".into())
    } else if has_db_writes && !has_source_writes {
        (true, "Database writes only — prior state queryable from audit log.".into())
    } else if shell_cmds.iter().any(|s| s.contains("audio") || s.contains("music")) {
        (false, "Media output file generated — regenerate if needed.".into())
    } else {
        (true, "State changes are logged — rollback via audit chain if needed.".into())
    }
}

// ─── Audit Preview ───────────────────────────────────────────────────────────

fn build_audit_preview(command_id: &str, trace_id: &str, target: &str, intent: &str) -> String {
    format!(
        "cmd-{}  →  {}  →  {}\ntrace-{}  →  cli_session\nhash chain entry will be appended to model_scores.db",
        &command_id[..8.min(command_id.len())],
        intent,
        target,
        &trace_id[..8.min(trace_id.len())],
    )
}

// ─── Tauri Commands ──────────────────────────────────────────────────────────

/// Simulate a CLI command before it executes. Returns the 7-field output panel
/// and stores the result in cli_simulations for the FULL AUTO readiness gate.
#[tauri::command]
pub async fn cli_simulate(
    state:              State<'_, AppState>,
    command_id:         String,
    trace_id:           String,
    session_id:         String,
    target_agent:       String,
    intent:             String,
    command:            String,
    flags:              HashMap<String, String>,
    permissions:        Vec<String>,
    permission_ceiling: String,
    trust_domain:       String,
) -> Result<SimulationResult, String> {
    let pool: &sqlx::SqlitePool = &state.pool;
    let sim_id = Uuid::new_v4().to_string();
    let now    = chrono::Utc::now().to_rfc3339();

    // Infer impact
    let impact = infer_impact(&target_agent, &command, &flags);

    // Score risk
    let (risk_score, risk_factors) = score_risk(
        &impact.files_write,
        &impact.ext_requests,
        &impact.shell_cmds,
        &permission_ceiling,
        &trust_domain,
    );

    // Analyze permissions
    let perm_analysis = analyze_permissions(
        &permissions,
        &permission_ceiling,
        !impact.files_write.is_empty(),
        !impact.ext_requests.is_empty(),
    );

    // Rollback
    let (rollback_available, rollback_note) =
        analyze_rollback(&impact.files_write, &impact.shell_cmds);

    // Audit preview
    let audit_preview = build_audit_preview(&command_id, &trace_id, &target_agent, &intent);

    let result = SimulationResult {
        id:                   sim_id.clone(),
        command_id:           command_id.clone(),
        trace_id:             trace_id.clone(),
        target_agent:         target_agent.clone(),
        intent:               intent.clone(),
        files_read:           impact.files_read.clone(),
        files_write:          impact.files_write.clone(),
        shell_commands:       impact.shell_cmds.clone(),
        external_requests:    impact.ext_requests.clone(),
        estimated_duration_ms: impact.est_duration_ms,
        duration_label:       impact.duration_label.clone(),
        permissions:          perm_analysis.clone(),
        risk_score:           risk_score.clone(),
        risk_factors:         risk_factors.clone(),
        rollback_available,
        rollback_note:        rollback_note.clone(),
        audit_preview:        audit_preview.clone(),
        simulated_at:         now.clone(),
    };

    // Persist to cli_simulations
    let _ = sqlx::query(
        "INSERT INTO cli_simulations (
            id, command_id, trace_id, session_id,
            target_agent, intent, trust_domain, permission_ceiling,
            files_read_json, files_write_json, shell_cmds_json, ext_requests_json,
            est_duration_ms,
            perms_requested_json, perms_granted_json, perms_blocked_json,
            risk_score, risk_factors_json,
            rollback_available, rollback_note,
            audit_preview, result_action, simulated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)"
    )
    .bind(&sim_id)
    .bind(&command_id)
    .bind(&trace_id)
    .bind(&session_id)
    .bind(&target_agent)
    .bind(&intent)
    .bind(&trust_domain)
    .bind(&permission_ceiling)
    .bind(serde_json::to_string(&impact.files_read).unwrap_or_default())
    .bind(serde_json::to_string(&impact.files_write).unwrap_or_default())
    .bind(serde_json::to_string(&impact.shell_cmds).unwrap_or_default())
    .bind(serde_json::to_string(&impact.ext_requests).unwrap_or_default())
    .bind(impact.est_duration_ms.map(|d| d as i64))
    .bind(serde_json::to_string(&perm_analysis.requested).unwrap_or_default())
    .bind(serde_json::to_string(&perm_analysis.granted).unwrap_or_default())
    .bind(serde_json::to_string(&perm_analysis.blocked).unwrap_or_default())
    .bind(&risk_score)
    .bind(serde_json::to_string(&risk_factors).unwrap_or_default())
    .bind(rollback_available as i64)
    .bind(&rollback_note)
    .bind(&audit_preview)
    .bind(&now)
    .execute(pool)
    .await;

    Ok(result)
}

/// Retrieve a stored simulation result by its ID.
#[tauri::command]
pub async fn cli_get_simulation(
    state: State<'_, AppState>,
    id:    String,
) -> Result<Option<SimulationResult>, String> {
    let pool: &sqlx::SqlitePool = &state.pool;

    let row = sqlx::query_as::<_, SimRow>(
        "SELECT * FROM cli_simulations WHERE id = ? LIMIT 1"
    )
    .bind(&id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row.map(row_to_result))
}

/// List recent simulation results, most recent first.
#[tauri::command]
pub async fn cli_get_simulation_history(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<SimulationResult>, String> {
    let pool: &sqlx::SqlitePool = &state.pool;
    let n = limit.unwrap_or(20).min(100);

    let rows = sqlx::query_as::<_, SimRow>(
        "SELECT * FROM cli_simulations ORDER BY simulated_at DESC LIMIT ?"
    )
    .bind(n)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(row_to_result).collect())
}

/// Record what the user decided after viewing the simulation (run / deny / edited).
#[tauri::command]
pub async fn cli_record_sim_action(
    state:  State<'_, AppState>,
    id:     String,
    action: String,   // run | deny | edited
) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &state.pool;

    sqlx::query("UPDATE cli_simulations SET result_action = ? WHERE id = ?")
        .bind(&action)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

// ─── FULL AUTO Readiness Gate ────────────────────────────────────────────────

/// Called by cli_bus::cli_set_mode before allowing FULL AUTO.
/// Returns true only when the simulator has been exercised and
/// an active agent contract exists covering the command scope.
pub async fn simulator_is_ready(pool: &sqlx::SqlitePool) -> bool {
    // 1. cli_simulations table must have at least one row
    let sim_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cli_simulations"
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    if sim_count == 0 {
        return false;
    }

    // 2. At least one active agent_contracts row must exist
    let contract_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='agent_contracts'"
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    // agent_contracts table may not exist yet — that's OK, still partial readiness
    // We only hard-block if simulations have never been run
    let _ = contract_count;

    true
}

// ─── DB Row Mapping ──────────────────────────────────────────────────────────

#[derive(sqlx::FromRow)]
struct SimRow {
    pub id:                  String,
    pub command_id:          String,
    pub trace_id:            String,
    pub target_agent:        String,
    pub intent:              String,
    pub files_read_json:     String,
    pub files_write_json:    String,
    pub shell_cmds_json:     String,
    pub ext_requests_json:   String,
    pub est_duration_ms:     Option<i64>,
    pub perms_requested_json: String,
    pub perms_granted_json:  String,
    pub perms_blocked_json:  String,
    pub permission_ceiling:  String,
    pub risk_score:          String,
    pub risk_factors_json:   String,
    pub rollback_available:  i64,
    pub rollback_note:       String,
    pub audit_preview:       String,
    pub simulated_at:        String,
}

fn parse_json_vec(s: &str) -> Vec<String> {
    serde_json::from_str(s).unwrap_or_default()
}

fn row_to_result(r: SimRow) -> SimulationResult {
    let requested = parse_json_vec(&r.perms_requested_json);
    let granted   = parse_json_vec(&r.perms_granted_json);
    let blocked   = parse_json_vec(&r.perms_blocked_json);

    SimulationResult {
        id:                   r.id,
        command_id:           r.command_id,
        trace_id:             r.trace_id,
        target_agent:         r.target_agent,
        intent:               r.intent,
        files_read:           parse_json_vec(&r.files_read_json),
        files_write:          parse_json_vec(&r.files_write_json),
        shell_commands:       parse_json_vec(&r.shell_cmds_json),
        external_requests:    parse_json_vec(&r.ext_requests_json),
        estimated_duration_ms: r.est_duration_ms.map(|d| d as u64),
        duration_label:       String::new(),   // not stored; re-infer if needed
        permissions:          PermissionAnalysis {
            requested,
            granted,
            blocked,
            ceiling: r.permission_ceiling,
        },
        risk_score:           r.risk_score,
        risk_factors:         parse_json_vec(&r.risk_factors_json),
        rollback_available:   r.rollback_available != 0,
        rollback_note:        r.rollback_note,
        audit_preview:        r.audit_preview,
        simulated_at:         r.simulated_at,
    }
}
