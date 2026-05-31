// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// agent_kernel.rs — Shared governed execution kernel
// ===================================================
// Single source of truth for execution policy across IDE, CLI,
// Orchestrate, and Conductor flows. Every execution surface checks
// this kernel before dispatching model calls or tool use.
//
// Implements:
//   - Budget enforcement (token cap, turn cap, cost cap)
//   - Cancellation token management (shared across all surfaces)
//   - Loop-stop policy (consecutive same-call detection)
//   - Governance posture check (tampered files → block)

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use sqlx::SqlitePool;
use tokio::sync::Mutex;
use std::collections::HashMap;

// ── Cancellation registry ──────────────────────────────────────────────────

/// Global registry of per-session cancellation flags shared across all
/// execution surfaces (IDE, Orchestrate, Conductor, CLI).
pub struct KernelCancelRegistry {
    pub flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl KernelCancelRegistry {
    pub fn new() -> Self {
        KernelCancelRegistry {
            flags: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Register a new session and return its cancellation flag.
    pub async fn register(&self, session_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        let mut map = self.flags.lock().await;
        map.insert(session_id.to_string(), Arc::clone(&flag));
        flag
    }

    /// Signal cancellation for a session.
    pub async fn cancel(&self, session_id: &str) {
        let map = self.flags.lock().await;
        if let Some(flag) = map.get(session_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Check if a session has been cancelled.
    pub async fn is_cancelled(&self, session_id: &str) -> bool {
        let map = self.flags.lock().await;
        map.get(session_id)
            .map(|f| f.load(Ordering::Relaxed))
            .unwrap_or(false)
    }

    /// Remove a session from the registry (cleanup on completion).
    pub async fn deregister(&self, session_id: &str) {
        let mut map = self.flags.lock().await;
        map.remove(session_id);
    }
}

// ── Budget enforcement ─────────────────────────────────────────────────────

/// Execution budget checked before every turn and tool call.
#[derive(Debug, Clone)]
pub struct ExecutionBudget {
    pub max_turns: u32,
    pub max_tool_calls: u32,
    pub max_cost_usd: Option<f64>,
    pub max_tokens_per_turn: u32,
}

impl Default for ExecutionBudget {
    fn default() -> Self {
        ExecutionBudget {
            max_turns:          50,
            max_tool_calls:     500,
            max_cost_usd:       None, // no cost cap by default
            max_tokens_per_turn: 4096,
        }
    }
}

impl ExecutionBudget {
    /// Strict budget for untrusted or unknown sessions.
    pub fn conservative() -> Self {
        ExecutionBudget {
            max_turns:          10,
            max_tool_calls:     50,
            max_cost_usd:       Some(0.10),
            max_tokens_per_turn: 2048,
        }
    }

    pub fn check_turns(&self, turns_made: u32) -> Result<(), String> {
        if turns_made >= self.max_turns {
            return Err(format!(
                "Turn budget exhausted ({}/{} turns). Stopping to prevent runaway execution.",
                turns_made, self.max_turns
            ));
        }
        Ok(())
    }

    pub fn check_tool_calls(&self, calls_made: u32) -> Result<(), String> {
        if calls_made >= self.max_tool_calls {
            return Err(format!(
                "Tool call budget exhausted ({}/{} calls). Stopping.",
                calls_made, self.max_tool_calls
            ));
        }
        Ok(())
    }

    pub fn check_cost(&self, cost_usd: f64) -> Result<(), String> {
        if let Some(max) = self.max_cost_usd {
            if cost_usd >= max {
                return Err(format!(
                    "Cost budget exhausted (${cost_usd:.4} of ${max:.4} limit). Stopping."
                ));
            }
        }
        Ok(())
    }
}

// ── Governance posture check ───────────────────────────────────────────────

/// Run the governance posture check used by all execution surfaces.
/// Returns Ok(()) when all governance files are intact, Err with details if tampered.
pub async fn check_governance_posture(pool: &SqlitePool) -> Result<(), String> {
    let tampered: Vec<String> = sqlx::query(
        "SELECT file_path FROM governance_state WHERE status='tampered' AND user_opted_out=0",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .filter_map(|r| {
        use sqlx::Row;
        r.try_get::<String, _>("file_path").ok()
    })
    .collect();

    if tampered.is_empty() {
        return Ok(());
    }

    Err(format!(
        "Execution blocked: {} governance file(s) tampered:\n{}\n\
         Go to Settings → Governance → Recalculate Hashes to restore posture.",
        tampered.len(),
        tampered.iter().map(|f| format!("  • {f}")).collect::<Vec<_>>().join("\n")
    ))
}

// ── Loop-stop policy ───────────────────────────────────────────────────────

/// Detect repeated identical tool calls that indicate a stuck loop.
/// Returns Some(warning) when a loop is detected, None when clean.
pub fn detect_loop(
    fingerprint: &str,
    last_fingerprint: &mut Option<String>,
    consecutive_count: &mut u32,
    threshold: u32,
) -> Option<String> {
    if Some(fingerprint) == last_fingerprint.as_deref() {
        *consecutive_count += 1;
        if *consecutive_count >= threshold {
            return Some(format!(
                "Loop detected: same tool call repeated {} times in a row ('{}'). \
                 Try a different approach.",
                consecutive_count, fingerprint
            ));
        }
    } else {
        *last_fingerprint = Some(fingerprint.to_string());
        *consecutive_count = 1;
    }
    None
}

// ── Tauri command: cancel a kernel session ─────────────────────────────────

#[tauri::command]
pub async fn kernel_cancel_session(
    registry: tauri::State<'_, KernelCancelRegistry>,
    session_id: String,
) -> Result<(), String> {
    registry.cancel(&session_id).await;
    Ok(())
}

#[tauri::command]
pub async fn kernel_session_is_cancelled(
    registry: tauri::State<'_, KernelCancelRegistry>,
    session_id: String,
) -> Result<bool, String> {
    Ok(registry.is_cancelled(&session_id).await)
}
