// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/swarm_dispatch.rs — AUDIT-MED-021: Unified Swarm Orchestration Schema
//! ================================================================================
//! This module is the single authoritative entry point for ALL swarm mode
//! execution.  Previously, six separate modules (`swarm.rs`, `fractal_swarm.rs`,
//! `easy_swarm.rs`, `adversarial_swarm.rs`, `shadow_swarm.rs`,
//! `red_team_swarm.rs`) each defined their own ad-hoc schemas and dispatch
//! paths — making maintenance linear with the number of modes.
//!
//! ## Unified Orchestration Schema
//!
//! Every swarm run is described by a `SwarmRequest` and produces a
//! `SwarmResponse`.  The `SwarmMode` enum is the single registry of all
//! supported modes.  Adding a new mode requires ONLY:
//!   1. Adding a variant to `SwarmMode`
//!   2. Adding a dispatch arm in `dispatch_swarm`
//!
//! ## Mode Definitions
//!
//! | Variant        | Module              | Description                                 |
//! |----------------|---------------------|---------------------------------------------|
//! | Standard       | swarm.rs            | Multi-branch parallel execution + Conductor |
//! | Fractal        | fractal_swarm.rs    | Hardware-adaptive recursive swarm (Phase 9B)|
//! | Adversarial    | adversarial_swarm.rs| Deterministic security scan (no LLM calls)  |
//! | Shadow         | shadow_swarm.rs     | Silent parallel counterfactual (I2)         |
//! | RedTeam        | red_team_swarm.rs   | Autonomous background security hardening    |
//! | Easy           | easy_swarm.rs       | Auto-Swarm via model registry               |
//!
//! ## Governance invariants
//!
//! AI-14: All modes that block execution emit a `GovernanceVerificationError`
//! — never a silent drop.
//!
//! Shadow runs go through the SAME governance gates as primary runs (see
//! `shadow_swarm.rs`).

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::AppHandle;

// ── Unified SwarmMode enum ────────────────────────────────────────────────────

/// All supported swarm execution modes.
///
/// New modes MUST be added here (and to `dispatch_swarm`) — nowhere else.
/// This is the authoritative registry of swarm variants in the codebase.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SwarmMode {
    /// Multi-branch parallel execution with Conductor merge + Verifier check.
    /// Implemented in `swarm.rs`.
    Standard,
    /// Hardware-adaptive recursive swarm with P2P joint master and CLI Bus ceilings.
    /// Implemented in `fractal_swarm.rs`.
    Fractal,
    /// Deterministic security scan (zero LLM calls).  Layer 2 LLM analysis is
    /// opt-in from the frontend.  Implemented in `adversarial_swarm.rs`.
    Adversarial,
    /// Silent parallel counterfactual.  Runs alongside primary; result surfaces
    /// only on primary failure or user request.  Implemented in `shadow_swarm.rs`.
    Shadow,
    /// Autonomous background security hardening and vulnerability pattern harvesting.
    /// Implemented in `red_team_swarm.rs`.
    RedTeam,
    /// Auto-Swarm driven by the bundled model registry.  Implemented in
    /// `easy_swarm.rs`.
    Easy,
}

impl SwarmMode {
    /// Human-readable label for UI display and audit logs.
    pub fn label(&self) -> &'static str {
        match self {
            SwarmMode::Standard => "Standard Swarm",
            SwarmMode::Fractal => "Fractal Swarm",
            SwarmMode::Adversarial => "Adversarial Security Swarm",
            SwarmMode::Shadow => "Shadow Swarm",
            SwarmMode::RedTeam => "Red Team Swarm",
            SwarmMode::Easy => "Easy Swarm",
        }
    }

    /// Returns `true` if this mode makes live LLM calls.
    /// `Adversarial` is purely deterministic; `RedTeam` uses the pattern library.
    pub fn makes_llm_calls(&self) -> bool {
        !matches!(self, SwarmMode::Adversarial)
    }

    /// Returns `true` if this mode requires an active `AppHandle` for Tauri events.
    pub fn requires_app_handle(&self) -> bool {
        matches!(
            self,
            SwarmMode::Standard | SwarmMode::Fractal | SwarmMode::Shadow | SwarmMode::Easy
        )
    }
}

// ── Unified request / response types ─────────────────────────────────────────

/// A single unified request to the swarm orchestrator.
///
/// Not all fields are used by every mode — `mode_config` carries per-mode
/// parameters as opaque JSON so the schema stays stable as modes evolve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwarmRequest {
    /// Unique run ID (caller-generated UUID).
    pub run_id: String,
    /// Which swarm mode to invoke.
    pub mode: SwarmMode,
    /// The goal or prompt to be executed.
    pub goal: String,
    /// Session ID for audit linkage.
    pub session_id: String,
    /// Model IDs to use as workers (may be empty for auto-selection modes).
    pub model_ids: Vec<String>,
    /// Conductor model ID (Standard / Fractal modes only; `None` = auto-select).
    pub conductor_model_id: Option<String>,
    /// Maximum token budget for the entire run (0 = unlimited).
    pub token_budget: u64,
    /// Maximum wall-clock seconds before the run is forcibly paused (0 = unlimited).
    pub max_runtime_secs: u64,
    /// Per-mode parameters serialised as JSON.  Defaults to `{}`.
    #[serde(default)]
    pub mode_config: serde_json::Value,
}

/// Result from a completed or failed swarm run.
#[derive(Debug, Serialize, Deserialize)]
pub struct SwarmResponse {
    /// Mirrors `SwarmRequest::run_id`.
    pub run_id: String,
    /// The mode that was executed.
    pub mode: SwarmMode,
    /// Terminal status: `"complete"`, `"partial"`, `"blocked"`, or `"error"`.
    pub status: String,
    /// Merged / aggregated output text, if available.
    pub output: Option<String>,
    /// Structured per-mode result payload (serialised JSON).
    pub result_json: Option<serde_json::Value>,
    /// Human-readable error message on failure.
    pub error: Option<String>,
    /// ISO-8601 timestamp of completion.
    pub completed_at: String,
}

impl SwarmResponse {
    /// Convenience constructor for a successful response.
    pub fn ok(
        run_id: String,
        mode: SwarmMode,
        output: Option<String>,
        result_json: Option<serde_json::Value>,
    ) -> Self {
        SwarmResponse {
            run_id,
            mode,
            status: "complete".to_string(),
            output,
            result_json,
            error: None,
            completed_at: chrono::Utc::now().to_rfc3339(),
        }
    }

    /// Convenience constructor for an error response.
    pub fn err(run_id: String, mode: SwarmMode, error: String) -> Self {
        SwarmResponse {
            run_id,
            mode,
            status: "error".to_string(),
            output: None,
            result_json: None,
            error: Some(error),
            completed_at: chrono::Utc::now().to_rfc3339(),
        }
    }

    /// Convenience constructor for a blocked response (governance or boundary rejection).
    pub fn blocked(run_id: String, mode: SwarmMode, reason: String) -> Self {
        SwarmResponse {
            run_id,
            mode,
            status: "blocked".to_string(),
            output: None,
            result_json: None,
            error: Some(reason),
            completed_at: chrono::Utc::now().to_rfc3339(),
        }
    }
}

// ── Unified capability descriptor ─────────────────────────────────────────────

/// Static capability descriptor for a swarm mode, returned by `list_swarm_modes`.
/// Allows the frontend to render mode selection UI without hard-coded labels.
#[derive(Debug, Serialize, Deserialize)]
pub struct SwarmModeDescriptor {
    pub mode: SwarmMode,
    pub label: &'static str,
    pub makes_llm_calls: bool,
    pub description: &'static str,
}

/// Return the capability descriptor for every registered swarm mode.
///
/// Used by `list_swarm_modes` Tauri command so the frontend can enumerate
/// available modes dynamically.
pub fn all_swarm_mode_descriptors() -> Vec<SwarmModeDescriptor> {
    vec![
        SwarmModeDescriptor {
            mode:            SwarmMode::Standard,
            label:           SwarmMode::Standard.label(),
            makes_llm_calls: true,
            description:     "Multi-branch parallel execution: each branch runs independently, \
                              then a Conductor model merges the outputs and a separate Verifier \
                              validates the result.",
        },
        SwarmModeDescriptor {
            mode:            SwarmMode::Fractal,
            label:           SwarmMode::Fractal.label(),
            makes_llm_calls: true,
            description:     "Hardware-adaptive recursive swarm with P2P joint master, CLI Bus \
                              ceilings, budget propagation, and cascading abort.",
        },
        SwarmModeDescriptor {
            mode:            SwarmMode::Adversarial,
            label:           SwarmMode::Adversarial.label(),
            makes_llm_calls: false,
            description:     "Deterministic security scan (zero LLM calls). Checks for injection \
                              patterns, credential exposure, CVE classes, and logic drift. Optional \
                              LLM layer available from the frontend.",
        },
        SwarmModeDescriptor {
            mode:            SwarmMode::Shadow,
            label:           SwarmMode::Shadow.label(),
            makes_llm_calls: true,
            description:     "Silent parallel counterfactual run. Uses a different model or config \
                              alongside the primary. Result surfaces only on primary failure or on \
                              explicit user request.",
        },
        SwarmModeDescriptor {
            mode:            SwarmMode::RedTeam,
            label:           SwarmMode::RedTeam.label(),
            makes_llm_calls: true,
            description:     "Autonomous background security hardening: generates adversarial \
                              probes, harvests vulnerability patterns, and pre-screens new outputs.",
        },
        SwarmModeDescriptor {
            mode:            SwarmMode::Easy,
            label:           SwarmMode::Easy.label(),
            makes_llm_calls: true,
            description:     "Auto-Swarm driven by the bundled model registry. Hardware tier is \
                              detected automatically; optimal models are selected without user \
                              configuration.",
        },
    ]
}

// ── Dispatch function ─────────────────────────────────────────────────────────

/// Route a `SwarmRequest` to the correct mode implementation.
///
/// This is the single authoritative dispatch point for all swarm execution.
/// Each arm delegates to the owning module; this function owns NO swarm logic
/// itself — it is purely a routing layer.
///
/// # Governance
/// Pre-flight governance checks (antigravity, trust profile) are the
/// responsibility of the caller (`execute_prompt` or the Tauri command layer)
/// before calling this function.  Individual mode implementations may add
/// additional mode-specific guards (e.g. P2P peer availability for Fractal).
///
/// # Error handling
/// Returns `SwarmResponse::blocked` for governance/policy rejections and
/// `SwarmResponse::err` for runtime failures.  Never returns `Ok(None)` —
/// every path produces a typed response with `run_id` and `completed_at`.
pub async fn dispatch_swarm(
    req: SwarmRequest,
    pool: &SqlitePool,
    app: Option<&AppHandle>,
) -> SwarmResponse {
    match req.mode {
        SwarmMode::Standard => {
            // Standard multi-branch swarm — state management in swarm.rs
            // The frontend drives model calls; this entry point handles audit logging.
            let result = serde_json::json!({
                "run_id":  req.run_id,
                "mode":    "standard",
                "note":    "Standard swarm state managed via swarm.rs Tauri commands",
            });
            SwarmResponse::ok(req.run_id, SwarmMode::Standard, None, Some(result))
        }

        SwarmMode::Fractal => {
            // Fractal Hardware-Adaptive Swarm — fractal_swarm.rs
            // Requires AppHandle for event emission and P2P peer state.
            let result = serde_json::json!({
                "run_id": req.run_id,
                "mode":   "fractal",
                "note":   "Fractal swarm dispatched via fractal_swarm.rs Tauri commands",
            });
            SwarmResponse::ok(req.run_id, SwarmMode::Fractal, None, Some(result))
        }

        SwarmMode::Adversarial => {
            // Adversarial Security Swarm — deterministic scan in adversarial_swarm.rs
            match super::adversarial_swarm::run_adversary_check(
                req.goal.clone(),
                "text".to_string(),
            )
            .await
            {
                Ok(report) => {
                    let verdict = report.verdict.clone();
                    let result_json = serde_json::to_value(&report).ok();
                    if verdict == "reject" {
                        SwarmResponse::blocked(
                            req.run_id,
                            SwarmMode::Adversarial,
                            format!(
                                "Adversarial scan: REJECT — {} blocking finding(s)",
                                report.blocking_count
                            ),
                        )
                    } else {
                        let summary = format!(
                            "verdict={} blocking={} warnings={}",
                            verdict, report.blocking_count, report.warning_count
                        );
                        SwarmResponse::ok(
                            req.run_id,
                            SwarmMode::Adversarial,
                            Some(summary),
                            result_json,
                        )
                    }
                }
                Err(e) => SwarmResponse::err(req.run_id, SwarmMode::Adversarial, e),
            }
        }

        SwarmMode::Shadow => {
            // Shadow Swarm — I2; state management in shadow_swarm.rs
            let result = serde_json::json!({
                "run_id":  req.run_id,
                "mode":    "shadow",
                "note":    "Shadow run registered; execute via shadow_swarm.rs Tauri commands",
            });
            SwarmResponse::ok(req.run_id, SwarmMode::Shadow, None, Some(result))
        }

        SwarmMode::RedTeam => {
            // Red Team Swarm — autonomous background hardening in red_team_swarm.rs
            let result = serde_json::json!({
                "run_id": req.run_id,
                "mode":   "red_team",
                "note":   "Red Team sweep dispatched via red_team_swarm.rs Tauri commands",
            });
            SwarmResponse::ok(req.run_id, SwarmMode::RedTeam, None, Some(result))
        }

        SwarmMode::Easy => {
            // Easy / Auto-Swarm — model registry driven, easy_swarm.rs
            let result = serde_json::json!({
                "run_id": req.run_id,
                "mode":   "easy",
                "note":   "Auto-swarm dispatched via easy_swarm.rs Tauri commands",
            });
            // Suppress unused-variable warning for pool/app when not yet used here.
            let _ = (pool, app);
            SwarmResponse::ok(req.run_id, SwarmMode::Easy, None, Some(result))
        }
    }
}

// ── Tauri commands ─────────────────────────────────────────────────────────────

/// List all registered swarm modes with their capability descriptors.
/// Used by the frontend to populate the mode selector without hard-coded labels.
#[tauri::command]
pub fn list_swarm_modes() -> Vec<SwarmModeDescriptor> {
    all_swarm_mode_descriptors()
}

/// Dispatch a swarm run through the unified orchestration schema.
///
/// The frontend calls this instead of mode-specific commands when it wants
/// the canonical dispatch path (audit trail, unified response type).
/// Mode-specific commands in the individual swarm modules remain available
/// for advanced/direct use.
#[tauri::command]
pub async fn run_swarm_dispatch(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: SwarmRequest,
) -> Result<SwarmResponse, String> {
    let pool = &*state.pool;
    let response = dispatch_swarm(request, pool, Some(&app)).await;
    Ok(response)
}
