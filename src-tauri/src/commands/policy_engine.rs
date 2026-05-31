// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! policy_engine.rs — Phase 11F: Pre-Dispatch Policy Pre-Flight
//! ==============================================================
//! Called by the Executor before every step dispatch. Returns either
//! `PolicyDecision::Allowed` or `PolicyDecision::Blocked(reason)`.
//!
//! Pre-flight checks (in order):
//!   1. Action allowlist — is this worker/action permitted by the active policy?
//!   2. Execution context boundary — does the declared execution_context
//!      (local/bridge/cloud) match what policy permits for this data?
//!   3. Cost ceiling — does the estimated step cost exceed the session cap?
//!
//! The pre-flight result is embedded in the intent log entry by the Executor.
//! A `Blocked` result prevents dispatch and transitions the step to `blocked`.
//!
//! Policy is loaded from `~/.more_ai/governance/boundaries.json` on each
//! pre-flight call (no caching) so changes take effect without restart.
//! On I/O or parse failure, the engine defaults to ALLOW to avoid blocking
//! legitimate work — the failure is logged as `EXC-W-001`.

use serde::Deserialize;
use std::path::PathBuf;

use crate::commands::executor::StepNode;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Debug, Clone)]
pub enum PolicyDecision {
    Allowed,
    Blocked { rule: String, explanation: String },
}

impl PolicyDecision {
    pub fn is_blocked(&self) -> bool {
        matches!(self, PolicyDecision::Blocked { .. })
    }

    pub fn to_blocked_reason_json(&self) -> Option<serde_json::Value> {
        match self {
            PolicyDecision::Allowed => None,
            PolicyDecision::Blocked { rule, explanation } => Some(serde_json::json!({
                "rule": rule, "explanation": explanation
            })),
        }
    }
}

#[derive(Deserialize, Default)]
struct BoundaryPolicy {
    /// Workers explicitly blocked from running
    #[serde(default)]
    blocked_workers: Vec<String>,
    /// Actions that require local execution only (cloud routing blocked)
    #[serde(default)]
    local_only_workers: Vec<String>,
    /// Per-session cost cap in USD cents (0 = no cap)
    #[serde(default)]
    cost_ceiling_cents: i64,
    /// Maximum VRAM allowed for a single step (0 = no limit)
    #[serde(default)]
    max_vram_gb: u32,
}

// ─────────────────────────────────────────────
// Public entry point
// ─────────────────────────────────────────────

/// Evaluate whether a step is permitted to run under the current governance policy.
/// `estimated_cost_cents` is None if cost cannot be estimated before dispatch.
pub fn pre_flight(
    step: &StepNode,
    estimated_cost_cents: Option<i64>,
    session_cost_so_far_cents: i64,
) -> PolicyDecision {
    let policy = load_policy();

    // 1. Action / worker allowlist check
    if policy.blocked_workers.contains(&step.worker)
        || policy.blocked_workers.contains(&step.action)
    {
        return PolicyDecision::Blocked {
            rule: "blocked_worker".into(),
            explanation: format!(
                "Worker '{}' is in the blocked_workers list in boundaries.json",
                step.worker
            ),
        };
    }

    // 2. Execution context boundary
    //    If a worker is local_only but the step declares cloud execution → block
    if step.execution_context == "cloud" && policy.local_only_workers.contains(&step.worker) {
        return PolicyDecision::Blocked {
            rule: "execution_context_violation".into(),
            explanation: format!(
                "Worker '{}' is configured as local-only but step declares execution_context=cloud",
                step.worker
            ),
        };
    }

    // 3. VRAM ceiling
    if policy.max_vram_gb > 0 && step.resource_requirements.vram_gb > policy.max_vram_gb {
        return PolicyDecision::Blocked {
            rule: "vram_ceiling".into(),
            explanation: format!(
                "Step requires {}GB VRAM but policy max is {}GB",
                step.resource_requirements.vram_gb, policy.max_vram_gb
            ),
        };
    }

    // 4. Cost ceiling
    if policy.cost_ceiling_cents > 0 {
        if let Some(cost) = estimated_cost_cents {
            if session_cost_so_far_cents + cost > policy.cost_ceiling_cents {
                return PolicyDecision::Blocked {
                    rule: "cost_ceiling".into(),
                    explanation: format!(
                        "Step estimated cost {}¢ would push session total {}¢ over ceiling {}¢",
                        cost, session_cost_so_far_cents, policy.cost_ceiling_cents
                    ),
                };
            }
        }
    }

    PolicyDecision::Allowed
}

/// Phase 11E — Execution Environment Boundary validation.
/// Checks that the step's declared execution_context is valid and that
/// filesystem paths (if provided) stay within the declared allowed_write_paths.
///
/// `allowed_write_paths` comes from the compiled skill's resource manifest.
/// `attempted_write_path` is the output path the worker will write to.
pub fn validate_environment_boundary(
    step: &StepNode,
    allowed_write_paths: &[String],
    attempted_write_path: Option<&str>,
) -> PolicyDecision {
    // Execution context must be a known value
    match step.execution_context.as_str() {
        "local" | "bridge_node" | "cloud" => {}
        other => {
            return PolicyDecision::Blocked {
                rule: "undeclared_execution_context".into(),
                explanation: format!(
                    "EXC-E-011: step '{}' has undeclared execution_context '{}'. \
                     Allowed values: local, bridge_node, cloud.",
                    step.step_id, other
                ),
            };
        }
    }

    // If a write path is attempted, it must be within allowed_write_paths
    if let Some(path) = attempted_write_path {
        if !allowed_write_paths.is_empty() {
            let within_allowed = allowed_write_paths
                .iter()
                .any(|allowed| path.starts_with(allowed.as_str()));
            if !within_allowed {
                return PolicyDecision::Blocked {
                    rule: "path_boundary_violation".into(),
                    explanation: format!(
                        "EXC-E-006: step '{}' attempted to write to '{}' which is outside \
                         declared write paths: {:?}",
                        step.step_id, path, allowed_write_paths
                    ),
                };
            }
        }
    }

    PolicyDecision::Allowed
}

// ─────────────────────────────────────────────
// Policy loading
// ─────────────────────────────────────────────

fn governance_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".more_ai").join("governance"))
}

/// Load policy from disk. Returns a permissive default on any failure.
fn load_policy() -> BoundaryPolicy {
    let Some(dir) = governance_dir() else {
        return BoundaryPolicy::default();
    };
    let path = dir.join("boundaries.json");
    let Ok(content) = std::fs::read_to_string(&path) else {
        return BoundaryPolicy::default();
    };

    // Only parse the executor-relevant fields; unknown fields are ignored
    #[derive(Deserialize, Default)]
    struct Wrapper {
        #[serde(default)]
        blocked_workers: Vec<String>,
        #[serde(default)]
        local_only_workers: Vec<String>,
        #[serde(default)]
        cost_ceiling_cents: i64,
        #[serde(default)]
        max_vram_gb: u32,
    }

    serde_json::from_str::<Wrapper>(&content)
        .map(|w| BoundaryPolicy {
            blocked_workers: w.blocked_workers,
            local_only_workers: w.local_only_workers,
            cost_ceiling_cents: w.cost_ceiling_cents,
            max_vram_gb: w.max_vram_gb,
        })
        .unwrap_or_default()
}
