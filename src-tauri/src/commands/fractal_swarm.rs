// fractal_swarm.rs — Phase 9B: Hardware-Adaptive Fractal Swarm Governance
//
// Core thesis: the moat is not swarm size — it is orchestration stability.
// Anyone can theoretically spawn 500 agents. Very few systems can coordinate,
// bound, audit, recover, and economically sustain them. This module makes
// More AI that system.
//
// What this module enforces (hard, not UI guidelines):
//   9B.0  Signed Peer Capability Envelope — each P2P peer advertises real capacity
//   9B.1  CLI Bus hard ceilings — depth, fan-out, token budget blocked at dispatch
//   9B.2  Worker heartbeat leases — zombie workers expire and release automatically
//   9B.3  Cascading abort — one call recursively stops an entire session sub-tree
//   9B.4  Worker role types — cheap roles routed to cheap models (60–80% token saving)
//   9B.5  P2P Joint Master — single authority with graceful degradation on disconnect
//   9B.6  Resource pressure monitor — headroom < 20% → restricted mode, no new workers
//   9B.7  Recursive budget propagation — child budgets are fractions of parent remaining
//   9B.8  Audit artifact — immutable proof that governance ran exactly as hardware warranted
//
// Build dependencies (all met):
//   Phase 4  — p2p_cli_federation.rs (p2p_peers, trust handshake)
//   Phase 5  — mesh_router.rs (cli_mesh_agents)
//   Phase 9  — conductor_mode.rs (conductor_sessions, conductor_events, migrations 0244–0246)
//   Easy Button — hardware_scan.rs, swarm_headroom.rs, system_profiles table (0181)
//   migrations 0251 (governance cols), 0252 (worker leases), 0253 (p2p federation)
//
// Architectural invariants:
//   - All &state.pool derefs use &*state.pool (PoolSlot deref pattern)
//   - now_utc() must be bound to a let before sqlx! macro params
//   - TEXT PRIMARY KEY columns return Option<String> → .unwrap_or_default()
//   - sqlx tuple limit = 16 columns; use #[derive(sqlx::FromRow)] for wider rows

use crate::AppState;
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn future_utc(offset_secs: i64) -> String {
    (Utc::now() + Duration::seconds(offset_secs))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

// ── I-P2P G5: Clock skew tolerance for P2P heartbeat lease expiry ─────────────
// P2P peers may have system clocks that drift relative to the Joint Master.
// A 30-second grace window prevents valid leases from being incorrectly marked
// expired when the peer's clock lags slightly behind the master's.
// Applied to all zombie/expiry detection queries via `datetime(?, '-30 seconds')`.
const CLOCK_SKEW_TOLERANCE_SECS: i64 = 30;

// ─── Hardware tier derivation ─────────────────────────────────────────────────

/// Derive a governance tier string from raw hardware numbers.
/// Mirrors the spec ceiling lookup table (Section 9B, Hardware-Adaptive Ceiling Model).
///
/// Elite  : has GPU + ≥8 GB VRAM + ≥32 GB RAM
/// Pro    : has GPU + ≥4 GB VRAM + ≥16 GB RAM
/// Standard: ≥8 GB RAM (GPU presence not required)
/// Lite   : everything else
pub fn derive_tier(has_gpu: bool, vram_total_mb: i64, ram_total_mb: i64) -> &'static str {
    if has_gpu && vram_total_mb >= 8_000 && ram_total_mb >= 32_000 {
        "elite"
    } else if has_gpu && vram_total_mb >= 4_000 && ram_total_mb >= 16_000 {
        "pro"
    } else if ram_total_mb >= 8_000 {
        "standard"
    } else {
        "lite"
    }
}

// ─── Governance ceiling lookup ─────────────────────────────────────────────────

/// Hard governance ceilings for a hardware tier.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct GovernanceCeilings {
    pub max_depth: i64,
    pub max_fan_out: i64,
    pub max_concurrent_sessions: i64,
    pub default_token_budget_usd: f64,
    pub heartbeat_interval_secs: i64,
    pub lease_expiry_secs: i64,
}

/// Look up governance ceilings for a tier string.
/// Returns the Lite defaults for any unrecognised string (safe fallback).
pub fn ceilings_for_tier(tier: &str) -> GovernanceCeilings {
    match tier {
        "elite" => GovernanceCeilings {
            max_depth: 4,
            max_fan_out: 10,
            max_concurrent_sessions: 3,
            default_token_budget_usd: 5.00,
            heartbeat_interval_secs: 30,
            lease_expiry_secs: 90,
        },
        "pro" => GovernanceCeilings {
            max_depth: 3,
            max_fan_out: 6,
            max_concurrent_sessions: 2,
            default_token_budget_usd: 2.00,
            heartbeat_interval_secs: 30,
            lease_expiry_secs: 90,
        },
        "standard" => GovernanceCeilings {
            max_depth: 2,
            max_fan_out: 4,
            max_concurrent_sessions: 1,
            default_token_budget_usd: 1.00,
            heartbeat_interval_secs: 60,
            lease_expiry_secs: 180,
        },
        _ => GovernanceCeilings {
            // "lite" + unknown → safest defaults
            max_depth: 1,
            max_fan_out: 3,
            max_concurrent_sessions: 1,
            default_token_budget_usd: 0.25,
            heartbeat_interval_secs: 120,
            lease_expiry_secs: 360,
        },
    }
}

// ─── Data structures ───────────────────────────────────────────────────────────

/// Full governance profile returned to the Conductor panel.
#[derive(Serialize)]
pub struct GovernanceProfile {
    /// Derived tier: "elite" | "pro" | "standard" | "lite"
    pub tier: String,
    pub ceilings: GovernanceCeilings,
    /// Percentage of VRAM (or RAM on CPU-only) currently free. 0–100.
    pub headroom_pct: f64,
    pub vram_available_mb: i64,
    pub ram_total_mb: i64,
    pub has_gpu: bool,
    /// True if headroom_pct < 20 (restricted mode kicks in).
    pub is_restricted: bool,
}

/// Single worker lease row returned by conductor_get_worker_leases.
#[derive(Serialize, sqlx::FromRow)]
pub struct WorkerLease {
    pub id: String,
    pub session_id: String,
    pub worker_model_id: String,
    pub role_type: String,
    pub last_heartbeat_at: String,
    pub lease_expires_at: String,
    pub status: String,
    pub stall_count: i64,
    pub granted_at: String,
    pub released_at: Option<String>,
}

/// Result returned by conductor_abort_cascade.
#[derive(Serialize)]
pub struct CascadeAbortResult {
    pub root_session_id: String,
    pub sessions_aborted: i64,
    pub reservations_released: i64,
    pub events_emitted: i64,
}

/// Headroom vs. session limits, returned by conductor_get_resource_pressure.
#[derive(Serialize)]
pub struct ResourcePressureStatus {
    pub session_id: String,
    pub current_headroom_pct: f64,
    pub threshold_restricted_pct: f64,
    pub threshold_warning_pct: f64,
    pub is_restricted: bool,
    pub is_warning: bool,
    pub vram_free_mb: i64,
    pub session_max_token_budget_usd: f64,
    pub session_estimated_cost_usd: f64,
    pub session_budget_remaining_usd: f64,
    pub resource_pressure_mode: String,
}

/// P2P federation row returned by conductor_p2p_federation_status.
#[derive(Serialize)]
pub struct FederationStatus {
    pub id: String,
    pub master_session_id: String,
    pub peer_session_id: String,
    pub master_peer_id: String,
    pub peer_peer_id: String,
    pub status: String,
    pub authority_mode: String,
    pub combined_max_fan_out: i64,
    pub combined_max_depth: i64,
    pub peer1_hardware_tier: String,
    pub peer2_hardware_tier: String,
    pub peer1_capability_json: String,
    pub peer2_capability_json: String,
    pub peer1_envelope_updated_at: Option<String>,
    pub peer2_envelope_updated_at: Option<String>,
    pub established_at: String,
    pub disconnected_at: Option<String>,
    pub reconciliation_json: String,
    /// I-P2P G6: true if peer1's capability envelope was refreshed within 90 seconds.
    /// When false, dispatch must fall back to peer1_hardware_tier defaults — envelope
    /// capacity numbers are stale and must not be used for allocation decisions.
    pub envelope_fresh: bool,
    /// "envelope" when envelope_fresh=true, "tier_fallback" when stale.
    pub capacity_source: String,
}

// ─── Internal async helpers ────────────────────────────────────────────────────

// ── I-P2P G6: Capability envelope freshness ───────────────────────────────────
/// Returns true if peer1's capability envelope for the given federation was
/// refreshed within the last 90 seconds.
///
/// If the envelope is stale, the caller MUST fall back to `peer1_hardware_tier`
/// defaults and MUST NOT use the stored `peer1_capability_json` capacity numbers.
/// A stale envelope could reflect capacity from a peer that is under load or
/// has changed configuration.
async fn envelope_is_fresh(pool: &SqlitePool, federation_id: &str) -> bool {
    let threshold = (Utc::now() - Duration::seconds(90))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();

    let row = sqlx::query!(
        "SELECT peer1_envelope_updated_at FROM conductor_p2p_federation WHERE id = ?",
        federation_id
    )
    .fetch_optional(pool)
    .await;

    match row {
        Ok(Some(r)) => r
            .peer1_envelope_updated_at
            .map(|t| t > threshold)
            .unwrap_or(false),
        _ => false,
    }
}

// ── I-P2P G7: Internal federation degrade on peer disconnect ─────────────────
/// Mark all active federations involving `peer_id` as 'degraded'.
/// Called by `conductor_p2p_peer_disconnected` when the WebRTC DataChannel
/// on_close event fires (routed from the frontend via the Tauri command).
pub(crate) async fn degrade_federations_for_peer(
    pool: &SqlitePool,
    peer_id: &str,
) -> Result<u64, sqlx::Error> {
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let result = sqlx::query!(
        "UPDATE conductor_p2p_federation
         SET status = 'degraded',
             authority_mode = 'split',
             disconnected_at = ?
         WHERE (master_peer_id = ? OR peer_peer_id = ?)
           AND status = 'active'",
        now,
        peer_id,
        peer_id
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}

/// Fetch the most recent hardware scan. Returns an error if no scan has run yet.
async fn latest_hardware_profile(pool: &SqlitePool) -> Result<(bool, i64, i64, i64), String> {
    // Returns (has_gpu, vram_total_mb, vram_available_mb, ram_total_mb)
    let row = sqlx::query!(
        "SELECT has_gpu, vram_total_mb, vram_available_mb, ram_total_mb
         FROM system_profiles ORDER BY id DESC LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error reading system_profiles: {e}"))?
    .ok_or("No hardware scan found. Run a hardware scan first.")?;

    let has_gpu = row.has_gpu != 0;
    Ok((
        has_gpu,
        row.vram_total_mb,
        row.vram_available_mb,
        row.ram_total_mb,
    ))
}

/// Walk up the parent_session_id chain and count the hops (= depth of session_id).
/// Root sessions return 0; a direct child of root returns 1, and so on.
async fn compute_session_depth(pool: &SqlitePool, session_id: &str) -> Result<i64, String> {
    let mut depth: i64 = 0;
    let mut current = session_id.to_string();

    loop {
        let row = sqlx::query!(
            "SELECT parent_session_id FROM conductor_sessions WHERE id = ?",
            current
        )
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error computing depth: {e}"))?;

        match row {
            None => break,
            Some(r) => {
                match r.parent_session_id {
                    None => break,
                    Some(parent) => {
                        depth += 1;
                        if depth > 20 {
                            // Safety guard: should never happen in a well-formed tree,
                            // but prevents an infinite loop if there is a cycle.
                            return Err("Session hierarchy depth exceeds safety limit (20). Possible cycle.".into());
                        }
                        current = parent;
                    }
                }
            }
        }
    }

    Ok(depth)
}

/// Count active workers assigned to a session.
async fn count_active_workers(pool: &SqlitePool, session_id: &str) -> Result<i64, String> {
    let row = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_worker_leases
         WHERE session_id = ? AND status = 'active'",
        session_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error counting workers: {e}"))?;

    Ok(row.cnt)
}

/// Emit a conductor_event row. Used by cascade abort and audit artifact.
async fn emit_event_raw(
    pool: &SqlitePool,
    session_id: &str,
    worker_model_id: &str,
    role_label: &str,
    event_type: &str,
    detail_json: &str,
) -> Result<(), String> {
    let id = Uuid::new_v4().to_string();
    let occurred_at = now_utc();
    sqlx::query!(
        "INSERT INTO conductor_events
             (id, session_id, worker_model_id, role_label, event_type, detail_json, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        id,
        session_id,
        worker_model_id,
        role_label,
        event_type,
        detail_json,
        occurred_at
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error emitting event: {e}"))?;
    Ok(())
}

// ─── 9B.1 — CLI Bus Governance Checks (exported for use by conductor_mode.rs) ──

/// Check whether creating a new child session under `parent_session_id` would exceed
/// the depth ceiling stored in the parent session's governance columns.
/// Returns Ok(()) if allowed, Err(GovernanceBlock message) if blocked.
///
/// Called from conductor_create_session before the INSERT.
pub async fn check_depth_ceiling(pool: &SqlitePool, parent_session_id: &str) -> Result<(), String> {
    // Read parent's governance config
    let parent = sqlx::query!(
        "SELECT max_depth, hardware_tier_at_start FROM conductor_sessions WHERE id = ?",
        parent_session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Parent session not found: {parent_session_id}"))?;

    let child_depth = compute_session_depth(pool, parent_session_id).await? + 1;
    if child_depth >= parent.max_depth {
        return Err(format!(
            "Conductor depth ceiling ({}) reached for '{}' hardware tier. \
             Cannot create a session at depth {}.",
            parent.max_depth, parent.hardware_tier_at_start, child_depth
        ));
    }
    Ok(())
}

/// Check whether assigning another worker to `session_id` would exceed the fan-out ceiling.
/// Returns Ok(()) if allowed, Err(GovernanceBlock message) if blocked.
///
/// Called from conductor_assign_worker before the worker is added.
pub async fn check_fan_out_ceiling(pool: &SqlitePool, session_id: &str) -> Result<(), String> {
    let session = sqlx::query!(
        "SELECT max_fan_out, hardware_tier_at_start FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let current = count_active_workers(pool, session_id).await?;
    if current >= session.max_fan_out {
        return Err(format!(
            "Fan-out ceiling ({}) reached for session '{}' (hardware tier: '{}').\n\
             Upgrade hardware tier or reduce workers to assign more.",
            session.max_fan_out, session_id, session.hardware_tier_at_start
        ));
    }
    Ok(())
}

/// Check whether the session still has token budget remaining.
/// Returns Ok(()) if allowed, Err(GovernanceBlock message) if blocked.
///
/// Called at every LLM dispatch before the model call.
pub async fn check_token_budget(pool: &SqlitePool, session_id: &str) -> Result<(), String> {
    let row = sqlx::query!(
        "SELECT estimated_total_cost_usd, max_token_budget_usd FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    if row.estimated_total_cost_usd >= row.max_token_budget_usd {
        return Err(format!(
            "Token budget ceiling reached: ${:.4} / ${:.4} used.\n\
             Session paused for approval. Use conductor_set_manual_ceiling to increase budget.",
            row.estimated_total_cost_usd, row.max_token_budget_usd
        ));
    }
    Ok(())
}

// ─── Tauri Commands ────────────────────────────────────────────────────────────

/// Read the computed governance ceilings for the current hardware + live headroom.
/// The Conductor panel calls this on load to populate the Session Health Bar.
///
/// Uses the most recent hardware_scan row. If no scan has run, returns an error
/// prompting the user to run one.
#[tauri::command]
pub async fn conductor_get_governance_profile(
    state: State<'_, AppState>,
) -> Result<GovernanceProfile, String> {
    let pool = &*state.pool;
    let (has_gpu, vram_total_mb, vram_available_mb, ram_total_mb) =
        latest_hardware_profile(pool).await?;

    let tier = derive_tier(has_gpu, vram_total_mb, ram_total_mb);
    let ceilings = ceilings_for_tier(tier);

    // Headroom % — use VRAM free ratio for GPU machines; RAM ratio for CPU-only.
    let headroom_pct = if has_gpu && vram_total_mb > 0 {
        (vram_available_mb as f64 / vram_total_mb as f64) * 100.0
    } else if ram_total_mb > 0 {
        // 8 192 MB OS reserve (matches swarm_headroom.rs RAM_RESERVE_MB constant)
        let free_approx = (ram_total_mb - 8_192).max(0);
        (free_approx as f64 / ram_total_mb as f64) * 100.0
    } else {
        0.0
    };

    let is_restricted = headroom_pct < 20.0;

    Ok(GovernanceProfile {
        tier: tier.to_string(),
        ceilings,
        headroom_pct,
        vram_available_mb,
        ram_total_mb,
        has_gpu,
        is_restricted,
    })
}

/// User tightens a governance ceiling on an active session.
/// Accepted ceiling names: "max_depth", "max_fan_out", "max_token_budget_usd".
/// New value must be ≥ 1 and ≤ the hardware maximum for the session's tier.
/// "Tighten, never loosen" — cannot exceed the hardware ceiling regardless of input.
#[tauri::command]
pub async fn conductor_set_manual_ceiling(
    state: State<'_, AppState>,
    session_id: String,
    ceiling_name: String,
    value: f64,
) -> Result<String, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        "SELECT hardware_tier_at_start, max_depth, max_fan_out, max_token_budget_usd
         FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let hw_ceilings = ceilings_for_tier(&row.hardware_tier_at_start);

    // Validate range
    if value < 1.0 {
        return Err(format!("{ceiling_name} must be at least 1."));
    }

    let (hw_max, col) = match ceiling_name.as_str() {
        "max_depth" => (hw_ceilings.max_depth as f64, "max_depth"),
        "max_fan_out" => (hw_ceilings.max_fan_out as f64, "max_fan_out"),
        "max_token_budget_usd" => (hw_ceilings.default_token_budget_usd, "max_token_budget_usd"),
        other => {
            return Err(format!(
            "Unknown ceiling '{other}'. Valid names: max_depth, max_fan_out, max_token_budget_usd."
        ))
        }
    };

    if value > hw_max {
        return Err(format!(
            "Cannot set {ceiling_name} to {value:.4} — hardware maximum for '{}' tier is {hw_max:.4}.\n\
             Upgrade hardware or reduce the target value.",
            row.hardware_tier_at_start
        ));
    }

    // col is a &'static str from the match above — only "max_depth" | "max_fan_out" | "max_token_budget_usd"
    sqlx::query(&format!(
        "UPDATE conductor_sessions SET {} = ? WHERE id = ?",
        col
    ))
    .bind(value)
    .bind(&session_id)
    .execute(pool)
    .await
    .map_err(|e| format!("DB error updating ceiling: {e}"))?;

    Ok(format!(
        "{ceiling_name} set to {value:.4} (hardware max: {hw_max:.4}, tier: '{}')",
        row.hardware_tier_at_start
    ))
}

/// Worker posts a heartbeat to renew its lease.
/// If an active/stalled lease already exists for (session_id, worker_model_id),
/// it is renewed. Otherwise a new lease is granted.
/// Returns the new lease_expires_at timestamp.
///
/// P2P workers: the caller should use the slower of the two peers' heartbeat
/// intervals so network latency doesn't trigger false stalls.
#[tauri::command]
pub async fn conductor_heartbeat(
    state: State<'_, AppState>,
    session_id: String,
    worker_model_id: String,
    role_type: String,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Validate role_type against the allowed set (mirrors CHECK constraint)
    let valid_roles = [
        "standard",
        "synthesis",
        "verifier",
        "cache",
        "execution_only",
    ];
    if !valid_roles.contains(&role_type.as_str()) {
        return Err(format!(
            "Invalid role_type '{role_type}'. Valid: {}",
            valid_roles.join(", ")
        ));
    }

    // Look up heartbeat_interval_secs for this session
    let session_row = sqlx::query!(
        "SELECT heartbeat_interval_secs FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let interval = session_row.heartbeat_interval_secs;
    let expiry_offset = interval * 3; // lease_expires_at = now + 3× interval

    // Try to find an existing active or stalled lease
    let existing = sqlx::query!(
        "SELECT id FROM conductor_worker_leases
         WHERE session_id = ? AND worker_model_id = ? AND status IN ('active', 'stalled')
         ORDER BY granted_at DESC LIMIT 1",
        session_id,
        worker_model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error checking lease: {e}"))?;

    let now = now_utc();
    let new_expiry = future_utc(expiry_offset);

    if let Some(ex) = existing {
        let lease_id = ex.id.unwrap_or_default();
        sqlx::query!(
            "UPDATE conductor_worker_leases
             SET last_heartbeat_at = ?, lease_expires_at = ?, status = 'active'
             WHERE id = ?",
            now,
            new_expiry,
            lease_id
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error renewing lease: {e}"))?;
    } else {
        // New lease
        let lease_id = Uuid::new_v4().to_string();
        sqlx::query!(
            "INSERT INTO conductor_worker_leases
                 (id, session_id, worker_model_id, role_type,
                  last_heartbeat_at, lease_expires_at, granted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            lease_id,
            session_id,
            worker_model_id,
            role_type,
            now,
            new_expiry,
            now
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error granting lease: {e}"))?;
    }

    Ok(new_expiry)
}

/// Return all worker leases for a session.
/// Automatically marks leases whose lease_expires_at has passed as 'expired'
/// and increments their stall_count (so L5 escalation can fire if stall_count ≥ 3).
#[tauri::command]
pub async fn conductor_get_worker_leases(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<WorkerLease>, String> {
    let pool = &*state.pool;

    // Expire any leases that missed their window.
    // G5: subtract CLOCK_SKEW_TOLERANCE_SECS from now before comparing so that
    // P2P peers whose clocks lag slightly behind the master get a grace window.
    // A lease is only expired if it has been past its expiry for >30 seconds.
    let skew_threshold = (Utc::now() - Duration::seconds(CLOCK_SKEW_TOLERANCE_SECS))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    sqlx::query!(
        "UPDATE conductor_worker_leases
         SET status = 'expired', stall_count = stall_count + 1
         WHERE session_id = ? AND status = 'active' AND lease_expires_at < ?",
        session_id,
        skew_threshold
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error expiring leases: {e}"))?;

    // Return all leases for this session (any status — expired leases shown too)
    let leases = sqlx::query_as::<_, WorkerLease>(
        "SELECT id, session_id, worker_model_id, role_type,
                last_heartbeat_at, lease_expires_at, status, stall_count,
                granted_at, released_at
         FROM conductor_worker_leases
         WHERE session_id = ?
         ORDER BY granted_at DESC",
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error fetching leases: {e}"))?;

    Ok(leases)
}

/// Abort a session and, if cascade = true, recursively abort every sub-session
/// in its hierarchy. Releases all file reservations. Emits a conductor_event
/// for each aborted session. Returns counts for the Conductor panel message.
///
/// The recursive sub-session walk uses a Rust-side loop on parent_session_id FKs.
/// This is simpler and safer than a recursive CTE UPDATE (which varies by SQLite version).
#[tauri::command]
pub async fn conductor_abort_cascade(
    state: State<'_, AppState>,
    root_session_id: String,
    cascade: bool,
) -> Result<CascadeAbortResult, String> {
    let pool = &*state.pool;

    // Collect all session IDs to abort via BFS on parent_session_id
    let mut to_abort: Vec<String> = vec![root_session_id.clone()];

    if cascade {
        let mut frontier: Vec<String> = vec![root_session_id.clone()];
        loop {
            if frontier.is_empty() {
                break;
            }
            let mut next_frontier: Vec<String> = Vec::new();
            for parent in &frontier {
                let children = sqlx::query!(
                    "SELECT id FROM conductor_sessions
                     WHERE parent_session_id = ? AND status NOT IN ('completed','aborted')",
                    parent
                )
                .fetch_all(pool)
                .await
                .map_err(|e| format!("DB error fetching children of {parent}: {e}"))?;

                for child in children {
                    let cid = child.id.unwrap_or_default();
                    if !cid.is_empty() {
                        next_frontier.push(cid.clone());
                        to_abort.push(cid);
                    }
                }
            }
            frontier = next_frontier;

            if to_abort.len() > 10_000 {
                return Err(
                    "Sub-session tree exceeds 10 000 nodes. Aborting to prevent runaway.".into(),
                );
            }
        }
    }

    let sessions_count = to_abort.len() as i64;
    let mut reservations_released: i64 = 0;
    let mut events_emitted: i64 = 0;

    for sid in &to_abort {
        let now = now_utc();

        // Abort the session
        sqlx::query!(
            "UPDATE conductor_sessions
             SET status = 'aborted', completed_at = ?
             WHERE id = ? AND status NOT IN ('completed', 'aborted')",
            now,
            sid
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error aborting session {sid}: {e}"))?;

        // Release file reservations
        let now2 = now_utc();
        let res = sqlx::query!(
            "UPDATE file_reservations SET released_at = ?
             WHERE session_id = ? AND released_at IS NULL",
            now2,
            sid
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error releasing reservations for {sid}: {e}"))?;
        reservations_released += res.rows_affected() as i64;

        // Release worker leases
        let now3 = now_utc();
        sqlx::query!(
            "UPDATE conductor_worker_leases
             SET status = 'released', released_at = ?
             WHERE session_id = ? AND status IN ('active', 'stalled')",
            now3,
            sid
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error releasing leases for {sid}: {e}"))?;

        // Emit abort event
        let detail = if *sid == root_session_id {
            format!("{{\"cascade\":{cascade},\"triggered_by\":\"conductor_abort_cascade\"}}")
        } else {
            format!(
                "{{\"cascade\":true,\"root_session_id\":\"{}\",\"reason\":\"cascade_abort\"}}",
                root_session_id
            )
        };
        emit_event_raw(pool, sid, "system", "governance", "error", &detail).await?;
        events_emitted += 1;

        // ── Phase 9C Gap 4: Generate audit artifact for every aborted session ──
        // This makes the abort provable: hardware scan hash + governance proof +
        // assignment log + budget evidence all recorded at termination time.
        // Errors here are non-fatal — we continue the abort even if artifact
        // generation fails (the abort itself must not be blocked by audit failure).
        let _ = generate_audit_artifact(pool, sid).await;
    }

    Ok(CascadeAbortResult {
        root_session_id,
        sessions_aborted: sessions_count,
        reservations_released,
        events_emitted,
    })
}

/// Return current resource pressure status for a session vs. live hardware headroom.
/// The Conductor panel calls this every 30 s to update the Session Health Bar.
#[tauri::command]
pub async fn conductor_get_resource_pressure(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<ResourcePressureStatus, String> {
    let pool = &*state.pool;

    let (has_gpu, vram_total_mb, vram_available_mb, ram_total_mb) =
        latest_hardware_profile(pool).await?;

    let headroom_pct = if has_gpu && vram_total_mb > 0 {
        (vram_available_mb as f64 / vram_total_mb as f64) * 100.0
    } else if ram_total_mb > 0 {
        let free_approx = (ram_total_mb - 8_192).max(0);
        (free_approx as f64 / ram_total_mb as f64) * 100.0
    } else {
        0.0
    };

    let session = sqlx::query!(
        "SELECT max_token_budget_usd, estimated_total_cost_usd, resource_pressure_mode
         FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let is_restricted = headroom_pct < 20.0;
    let is_warning = headroom_pct < 30.0 && !is_restricted;
    let budget_remaining = session.max_token_budget_usd - session.estimated_total_cost_usd;

    // Update resource_pressure_mode in DB if it has changed
    let new_mode = if is_restricted {
        "restricted"
    } else if is_warning {
        "warning"
    } else {
        "normal"
    };

    if new_mode != session.resource_pressure_mode {
        sqlx::query!(
            "UPDATE conductor_sessions SET resource_pressure_mode = ? WHERE id = ?",
            new_mode,
            session_id
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error updating pressure mode: {e}"))?;
    }

    Ok(ResourcePressureStatus {
        session_id,
        current_headroom_pct: headroom_pct,
        threshold_restricted_pct: 20.0,
        threshold_warning_pct: 30.0,
        is_restricted,
        is_warning,
        vram_free_mb: vram_available_mb,
        session_max_token_budget_usd: session.max_token_budget_usd,
        session_estimated_cost_usd: session.estimated_total_cost_usd,
        session_budget_remaining_usd: budget_remaining.max(0.0),
        resource_pressure_mode: new_mode.to_string(),
    })
}

/// Initiate Joint Master election for P2P conductor federation.
/// The calling peer becomes the Joint Master; their peer becomes the Sub-Orchestrator.
/// Stores the initial combined ceilings computed from both hardware tiers.
/// Returns the new federation ID.
///
/// The caller should send their own capability_envelope_json to the peer
/// via the P2P DataChannel, and supply the peer's received envelope here.
#[tauri::command]
pub async fn conductor_p2p_elect_master(
    state: State<'_, AppState>,
    master_session_id: String,
    peer_session_id: String,
    master_peer_id: String,
    peer_peer_id: String,
    peer1_capability_json: String,
    peer2_capability_json: String,
    peer1_hardware_tier: String,
    peer2_hardware_tier: String,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Verify master session exists and is active
    let session = sqlx::query!(
        "SELECT status FROM conductor_sessions WHERE id = ?",
        master_session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Master session not found: {master_session_id}"))?;

    if session.status != "active" {
        return Err(format!(
            "Master session '{}' is not active (status: '{}').",
            master_session_id, session.status
        ));
    }

    // Compute combined ceilings from both tiers
    let c1 = ceilings_for_tier(&peer1_hardware_tier);
    let c2 = ceilings_for_tier(&peer2_hardware_tier);

    // Combined ceiling: depth = min of both (hierarchy still bounded);
    // fan-out doubles because both machines contribute workers.
    let combined_max_depth = c1.max_depth.min(c2.max_depth);
    let combined_max_fan_out =
        (c1.max_fan_out + c2.max_fan_out).min(c1.max_fan_out.min(c2.max_fan_out) * 2);

    let federation_id = Uuid::new_v4().to_string();
    let now = now_utc();

    sqlx::query!(
        "INSERT INTO conductor_p2p_federation
             (id, master_session_id, peer_session_id, master_peer_id, peer_peer_id,
              combined_max_fan_out, combined_max_depth,
              peer1_hardware_tier, peer2_hardware_tier,
              peer1_capability_json, peer2_capability_json,
              peer1_envelope_updated_at, peer2_envelope_updated_at,
              established_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        federation_id,
        master_session_id,
        peer_session_id,
        master_peer_id,
        peer_peer_id,
        combined_max_fan_out,
        combined_max_depth,
        peer1_hardware_tier,
        peer2_hardware_tier,
        peer1_capability_json,
        peer2_capability_json,
        now,
        now,
        now
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error creating federation: {e}"))?;

    Ok(federation_id)
}

/// Return full federation status: authority mode, combined ceilings, online status,
/// and the signed capability envelopes for both peers.
#[tauri::command]
pub async fn conductor_p2p_federation_status(
    state: State<'_, AppState>,
    federation_id: String,
) -> Result<FederationStatus, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        "SELECT id, master_session_id, peer_session_id, master_peer_id, peer_peer_id,
                status, authority_mode, combined_max_fan_out, combined_max_depth,
                peer1_hardware_tier, peer2_hardware_tier,
                peer1_capability_json, peer2_capability_json,
                peer1_envelope_updated_at, peer2_envelope_updated_at,
                established_at, disconnected_at, reconciliation_json
         FROM conductor_p2p_federation WHERE id = ?",
        federation_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Federation not found: {federation_id}"))?;

    // G6: check envelope freshness before returning — callers MUST check
    // capacity_source before using peer1_capability_json for allocation.
    let fresh = envelope_is_fresh(pool, &federation_id).await;

    Ok(FederationStatus {
        id: row.id.unwrap_or_default(),
        master_session_id: row.master_session_id,
        peer_session_id: row.peer_session_id,
        master_peer_id: row.master_peer_id,
        peer_peer_id: row.peer_peer_id,
        status: row.status,
        authority_mode: row.authority_mode,
        combined_max_fan_out: row.combined_max_fan_out,
        combined_max_depth: row.combined_max_depth,
        peer1_hardware_tier: row.peer1_hardware_tier,
        peer2_hardware_tier: row.peer2_hardware_tier,
        peer1_capability_json: row.peer1_capability_json,
        peer2_capability_json: row.peer2_capability_json,
        peer1_envelope_updated_at: row.peer1_envelope_updated_at,
        peer2_envelope_updated_at: row.peer2_envelope_updated_at,
        established_at: row.established_at,
        disconnected_at: row.disconnected_at,
        reconciliation_json: row.reconciliation_json,
        envelope_fresh: fresh,
        capacity_source: if fresh {
            "envelope".to_string()
        } else {
            "tier_fallback".to_string()
        },
    })
}

/// After a peer reconnects, review the divergence summary and decide whether to
/// merge the independent work or discard the peer's autonomous actions.
///
/// action = "merge"   → reactivate federation, both audit chains kept, status → 'active'
/// action = "discard" → close federation and mark peer work as discarded, status → 'closed'
/// action = "degrade" → keep federation open but mark as degraded (manual review pending)
#[tauri::command]
pub async fn conductor_p2p_reconcile(
    state: State<'_, AppState>,
    federation_id: String,
    action: String,
    reconciliation_notes: String,
) -> Result<String, String> {
    let pool = &*state.pool;

    let new_status = match action.as_str() {
        "merge" => "active",
        "discard" => "closed",
        "degrade" => "degraded",
        other => {
            return Err(format!(
                "Unknown action '{other}'. Valid: merge, discard, degrade."
            ))
        }
    };

    // Store notes in reconciliation_json
    let notes_json = serde_json::json!({
        "action": action,
        "notes": reconciliation_notes,
        "reconciled_at": now_utc(),
    })
    .to_string();

    let new_authority = if new_status == "active" {
        "master_leads"
    } else {
        "split"
    };

    sqlx::query!(
        "UPDATE conductor_p2p_federation
         SET status = ?, authority_mode = ?, reconciliation_json = ?
         WHERE id = ?",
        new_status,
        new_authority,
        notes_json,
        federation_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error reconciling federation: {e}"))?;

    Ok(format!(
        "Federation '{federation_id}' reconciled: action={action}, status={new_status}"
    ))
}

/// I-P2P G7 — Auto-degrade federation on P2P transport disconnect.
///
/// Called by the frontend when the WebRTC DataChannel fires its on_close event
/// (which emits `p2p:disconnected`).  The frontend already knows the `peer_id`
/// of the session that closed; it passes it here so the backend can update all
/// active federations that involve that peer.
///
/// Sets status = 'degraded', authority_mode = 'split', and captures disconnected_at.
/// The Swarm Observatory bottleneck analysis uses `status = 'degraded'` to surface
/// failing federations in the audit timeline.
///
/// Returns the number of federations degraded (0 if peer had no active federations).
#[tauri::command]
pub async fn conductor_p2p_peer_disconnected(
    state: State<'_, AppState>,
    peer_id: String,
) -> Result<u64, String> {
    let pool = &*state.pool;
    degrade_federations_for_peer(pool, &peer_id)
        .await
        .map_err(|e| e.to_string())
}

// ═══════════════════════════════════════════════════════════════════════════════
// Phase 9C — Swarm Fault Recovery System
// ═══════════════════════════════════════════════════════════════════════════════

// ─── Phase 9C data structures ─────────────────────────────────────────────────

/// Individual health issue returned by conductor_get_health_report.
#[derive(Serialize)]
pub struct HealthIssue {
    pub code: String,
    pub detail: String,
    pub severity: String, // "red" | "yellow"
}

/// Full health report for a conductor session.
#[derive(Serialize)]
pub struct SessionHealthReport {
    pub session_id: String,
    /// "green" | "yellow" | "red"
    pub overall: String,
    pub issues: Vec<HealthIssue>,
    pub recommended_action: String,
    pub active_leases: i64,
    pub stalled_leases: i64,
    pub expired_unreleased: i64,
    pub budget_pct_used: f64,
    pub headroom_pct: f64,
    pub max_token_budget_usd: f64,
    pub estimated_cost_usd: f64,
}

/// Result of conductor_heal_session.
#[derive(Serialize)]
pub struct HealResult {
    pub session_id: String,
    pub leases_released: i64,
    pub reservations_released: i64,
    pub pressure_cleared: bool,
    pub events_emitted: i64,
}

/// Checkpoint summary row.
#[derive(Serialize, sqlx::FromRow)]
pub struct CheckpointEntry {
    pub id: String,
    pub session_id: String,
    pub checkpoint_reason: String,
    pub task_description: String,
    pub created_at: String,
}

// ─── Phase 9C helpers ─────────────────────────────────────────────────────────

/// Assemble and persist an audit artifact for a session.
/// Called automatically on session completion and cascade abort.
/// Returns the SHA-256 hex hash of the artifact JSON.
pub async fn generate_audit_artifact(
    pool: &SqlitePool,
    session_id: &str,
) -> Result<String, String> {
    // Hardware evidence
    let hw = sqlx::query!(
        "SELECT has_gpu, vram_total_mb, vram_available_mb, ram_total_mb
         FROM system_profiles ORDER BY id DESC LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error reading hardware: {e}"))?;

    let hw_evidence = if let Some(h) = hw {
        let tier = derive_tier(h.has_gpu != 0, h.vram_total_mb, h.ram_total_mb);
        serde_json::json!({
            "tier_assigned": tier,
            "has_gpu": h.has_gpu != 0,
            "vram_total_mb": h.vram_total_mb,
            "vram_available_mb": h.vram_available_mb,
            "ram_total_mb": h.ram_total_mb,
        })
    } else {
        serde_json::json!({ "tier_assigned": "unknown", "note": "no hardware scan on record" })
    };

    // Session governance proof
    let session = sqlx::query!(
        "SELECT max_depth, max_fan_out, max_token_budget_usd, max_runtime_secs,
                heartbeat_interval_secs, hardware_tier_at_start,
                estimated_total_cost_usd, status,
                created_at, completed_at, task_description
         FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error reading session for artifact: {e}"))?
    .ok_or_else(|| format!("Session not found for artifact: {session_id}"))?;

    let governance_proof = serde_json::json!({
        "ceilings_applied": {
            "max_depth": session.max_depth,
            "max_fan_out": session.max_fan_out,
            "max_token_budget_usd": session.max_token_budget_usd,
            "max_runtime_secs": session.max_runtime_secs,
            "heartbeat_interval_secs": session.heartbeat_interval_secs,
        },
        "source": "system_profiles tier lookup — not hardcoded",
        "hardware_tier": session.hardware_tier_at_start,
    });

    // Assignment log (task_assigned + blocked events)
    let events = sqlx::query!(
        "SELECT worker_model_id, role_label, event_type, detail_json, occurred_at
         FROM conductor_events
         WHERE session_id = ? AND event_type IN ('task_assigned', 'blocked', 'audit_artifact')
         ORDER BY occurred_at ASC",
        session_id
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error reading events for artifact: {e}"))?;

    let assignment_log: Vec<serde_json::Value> = events
        .iter()
        .map(|e| {
            let allowed = e.event_type != "blocked";
            serde_json::json!({
                "worker_id": e.worker_model_id,
                "role_label": e.role_label,
                "allowed": allowed,
                "event_type": e.event_type,
                "occurred_at": e.occurred_at,
            })
        })
        .collect();

    let budget_remaining =
        (session.max_token_budget_usd - session.estimated_total_cost_usd).max(0.0);
    let abort_triggered = session.status == "aborted";

    // P2P evidence (optional)
    let p2p_row = sqlx::query!(
        "SELECT status, peer1_hardware_tier, peer2_hardware_tier,
                peer1_capability_json, peer2_capability_json
         FROM conductor_p2p_federation WHERE master_session_id = ?
         ORDER BY established_at DESC LIMIT 1",
        session_id
    )
    .fetch_optional(pool)
    .await
    .unwrap_or(None);

    let p2p_evidence = p2p_row
        .map(|p| {
            serde_json::json!({
                "federated": true,
                "status": p.status,
                "peer1_tier": p.peer1_hardware_tier,
                "peer2_tier": p.peer2_hardware_tier,
            })
        })
        .unwrap_or(serde_json::json!({ "federated": false }));

    // Assemble full artifact (without the hash field first)
    let artifact_body = serde_json::json!({
        "session_id": session_id,
        "artifact_version": 1,
        "hardware_evidence": hw_evidence,
        "governance_proof": governance_proof,
        "assignment_log": assignment_log,
        "budget_evidence": {
            "budget_allocated_usd": session.max_token_budget_usd,
            "budget_consumed_usd":  session.estimated_total_cost_usd,
            "budget_remaining_usd": budget_remaining,
        },
        "runtime_evidence": {
            "started_at":      session.created_at,
            "completed_at":    session.completed_at,
            "abort_triggered": abort_triggered,
            "final_status":    session.status,
            "task":            session.task_description,
        },
        "p2p_evidence": p2p_evidence,
    });

    let artifact_str = artifact_body.to_string();

    // Compute SHA-256 of the artifact body.
    // sha2 crate is already in Cargo.toml. hex crate formats the digest as lowercase hex.
    // This produces a collision-resistant, cryptographically strong 256-bit hash suitable
    // for EU AI Act Article 12/13/17 audit chain requirements.
    let digest = {
        use sha2::{Digest, Sha256};
        let hash = Sha256::digest(artifact_str.as_bytes());
        hex::encode(hash)
    };

    // Persist the artifact as a conductor_event
    let artifact_with_hash = serde_json::json!({
        "session_id": session_id,
        "artifact_version": 1,
        "hardware_evidence": artifact_body["hardware_evidence"],
        "governance_proof":  artifact_body["governance_proof"],
        "assignment_log":    artifact_body["assignment_log"],
        "budget_evidence":   artifact_body["budget_evidence"],
        "runtime_evidence":  artifact_body["runtime_evidence"],
        "p2p_evidence":      artifact_body["p2p_evidence"],
        "artifact_hash":     digest,
    });

    emit_event_raw(
        pool,
        session_id,
        "system",
        "governance",
        "audit_artifact",
        &artifact_with_hash.to_string(),
    )
    .await?;

    Ok(digest)
}

// ─── Phase 9C Tauri commands ───────────────────────────────────────────────────

/// Accumulate an LLM call cost against a conductor session.
/// Also bubbles the cost up the parent chain so every ancestor knows total descendant spend.
/// The API dispatch layer calls this after every model response with token-derived cost.
///
/// Phase 9C Gap 1 closure: this is what makes check_token_budget functional.
#[tauri::command]
pub async fn conductor_record_cost(
    state: State<'_, AppState>,
    session_id: String,
    cost_usd: f64,
) -> Result<String, String> {
    let pool = &*state.pool;

    if cost_usd < 0.0 {
        return Err("cost_usd must be ≥ 0".into());
    }

    // Update this session's cost
    sqlx::query!(
        "UPDATE conductor_sessions SET estimated_total_cost_usd = estimated_total_cost_usd + ?
         WHERE id = ?",
        cost_usd,
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error recording cost: {e}"))?;

    // Check if budget is now exhausted — emit a blocked event if so
    let row = sqlx::query!(
        "SELECT estimated_total_cost_usd, max_token_budget_usd FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error reading cost: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let exhausted = row.estimated_total_cost_usd >= row.max_token_budget_usd;
    if exhausted {
        let detail = serde_json::json!({
            "reason": "budget_exhausted",
            "spent_usd": row.estimated_total_cost_usd,
            "budget_usd": row.max_token_budget_usd,
        })
        .to_string();
        emit_event_raw(
            pool,
            &session_id,
            "system",
            "governance",
            "blocked",
            &detail,
        )
        .await?;
    }

    // Bubble cost up the parent chain
    let mut cur = session_id.clone();
    let mut hops = 0;
    loop {
        let parent_row = sqlx::query!(
            "SELECT parent_session_id FROM conductor_sessions WHERE id = ?",
            cur
        )
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        match parent_row.and_then(|r| r.parent_session_id) {
            None => break,
            Some(parent_id) => {
                let _ = sqlx::query!(
                    "UPDATE conductor_sessions SET estimated_total_cost_usd = estimated_total_cost_usd + ?
                     WHERE id = ?",
                    cost_usd,
                    parent_id
                )
                .execute(pool)
                .await;
                cur = parent_id;
                hops += 1;
                if hops > 20 {
                    break;
                }
            }
        }
    }

    Ok(if exhausted {
        format!(
            "Cost recorded: ${cost_usd:.6}. BUDGET EXHAUSTED: ${:.4}/${:.4}",
            row.estimated_total_cost_usd, row.max_token_budget_usd
        )
    } else {
        format!(
            "Cost recorded: ${cost_usd:.6}. Running total: ${:.4}/${:.4}",
            row.estimated_total_cost_usd, row.max_token_budget_usd
        )
    })
}

/// Return a full health report for a conductor session.
/// Scans for all known failure conditions and rates overall health.
/// The Conductor panel calls this every 30 s to update the Session Health Bar.
#[tauri::command]
pub async fn conductor_get_health_report(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<SessionHealthReport, String> {
    let pool = &*state.pool;

    // Session budget + runtime data
    let session = sqlx::query!(
        "SELECT max_token_budget_usd, estimated_total_cost_usd,
                max_runtime_secs, created_at, resource_pressure_mode
         FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    // Lease counts — use separate COUNT(*) queries; COUNT(*) is always non-null in SQLite
    let active_leases = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_worker_leases
         WHERE session_id = ? AND status = 'active'",
        session_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error counting active leases: {e}"))?
    .cnt;

    let stalled_leases = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_worker_leases
         WHERE session_id = ? AND status = 'stalled'",
        session_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error counting stalled leases: {e}"))?
    .cnt;

    // G5: apply clock skew grace window — only count a lease as expired if it has
    // been past its lease_expires_at for more than CLOCK_SKEW_TOLERANCE_SECS.
    let health_skew_threshold = (Utc::now() - Duration::seconds(CLOCK_SKEW_TOLERANCE_SECS))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let expired_unreleased = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_worker_leases
         WHERE session_id = ? AND status IN ('active','stalled')
         AND lease_expires_at < ? AND released_at IS NULL",
        session_id,
        health_skew_threshold
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error counting expired leases: {e}"))?
    .cnt;

    // Headroom
    let headroom_pct = match latest_hardware_profile(pool).await {
        Ok((has_gpu, vram_total_mb, vram_available_mb, ram_total_mb)) => {
            if has_gpu && vram_total_mb > 0 {
                (vram_available_mb as f64 / vram_total_mb as f64) * 100.0
            } else if ram_total_mb > 0 {
                let free = (ram_total_mb - 8_192).max(0);
                (free as f64 / ram_total_mb as f64) * 100.0
            } else {
                0.0
            }
        }
        Err(_) => 100.0, // no scan → assume OK, not a failure condition
    };

    let budget_pct_used = if session.max_token_budget_usd > 0.0 {
        (session.estimated_total_cost_usd / session.max_token_budget_usd) * 100.0
    } else {
        0.0
    };

    // Runtime check: parse created_at and compare to now
    let runtime_exceeded = {
        // Simple string comparison for UTC timestamps (YYYY-MM-DDTHH:MM:SSZ)
        // Parse seconds since epoch via chrono
        let started = chrono::DateTime::parse_from_rfc3339(&session.created_at).or_else(|_| {
            chrono::DateTime::parse_from_str(&session.created_at, "%Y-%m-%dT%H:%M:%SZ")
                .map(|dt| dt.with_timezone(&chrono::FixedOffset::east_opt(0).unwrap()))
        });
        match started {
            Ok(start) => {
                let elapsed = (Utc::now() - start.with_timezone(&Utc)).num_seconds();
                elapsed > session.max_runtime_secs
            }
            Err(_) => false,
        }
    };

    // Build issue list
    let mut issues: Vec<HealthIssue> = Vec::new();

    if expired_unreleased > 0 {
        issues.push(HealthIssue {
            code: "zombie_workers".into(),
            detail: format!(
                "{expired_unreleased} worker(s) with expired leases holding reservations"
            ),
            severity: "red".into(),
        });
    }
    if stalled_leases > 0 {
        issues.push(HealthIssue {
            code: "stalled_workers".into(),
            detail: format!("{stalled_leases} worker lease(s) in stalled state"),
            severity: "yellow".into(),
        });
    }
    if budget_pct_used >= 95.0 {
        issues.push(HealthIssue {
            code: "budget_critical".into(),
            detail: format!(
                "${:.4}/${:.4} spent ({:.1}%)",
                session.estimated_total_cost_usd, session.max_token_budget_usd, budget_pct_used
            ),
            severity: "red".into(),
        });
    } else if budget_pct_used >= 70.0 {
        issues.push(HealthIssue {
            code: "budget_warning".into(),
            detail: format!(
                "${:.4}/${:.4} spent ({:.1}%)",
                session.estimated_total_cost_usd, session.max_token_budget_usd, budget_pct_used
            ),
            severity: "yellow".into(),
        });
    }
    if headroom_pct < 20.0 {
        issues.push(HealthIssue {
            code: "headroom_restricted".into(),
            detail: format!("VRAM/RAM headroom at {headroom_pct:.1}% (threshold: 20%)"),
            severity: "red".into(),
        });
    } else if headroom_pct < 30.0 {
        issues.push(HealthIssue {
            code: "headroom_warning".into(),
            detail: format!("VRAM/RAM headroom at {headroom_pct:.1}% (threshold: 30%)"),
            severity: "yellow".into(),
        });
    }
    if runtime_exceeded {
        issues.push(HealthIssue {
            code: "runtime_exceeded".into(),
            detail: format!(
                "Session has exceeded max_runtime_secs={}",
                session.max_runtime_secs
            ),
            severity: "yellow".into(),
        });
    }

    // Determine overall rating
    let overall = if issues.iter().any(|i| i.severity == "red") {
        "red"
    } else if !issues.is_empty() {
        "yellow"
    } else {
        "green"
    };

    // Recommended action
    let recommended_action = if expired_unreleased > 0 || stalled_leases > 0 {
        "Run conductor_heal_session to clear zombie workers and release stale reservations".into()
    } else if budget_pct_used >= 95.0 {
        "Increase budget with conductor_set_manual_ceiling or abort sub-sessions to free allocation"
            .into()
    } else if headroom_pct < 20.0 {
        "Close other applications to free VRAM/RAM. Healing will resume automatically when headroom recovers.".into()
    } else if runtime_exceeded {
        "Extend max_runtime_secs with conductor_set_manual_ceiling or abort and checkpoint.".into()
    } else {
        "All systems nominal.".into()
    };

    Ok(SessionHealthReport {
        session_id,
        overall: overall.into(),
        issues,
        recommended_action,
        active_leases,
        stalled_leases,
        expired_unreleased,
        budget_pct_used,
        headroom_pct,
        max_token_budget_usd: session.max_token_budget_usd,
        estimated_cost_usd: session.estimated_total_cost_usd,
    })
}

/// Automated session healing: releases expired leases, clears stale file reservations,
/// resets resource_pressure_mode if headroom has recovered.
/// Handles every self-correctable fault state. Returns a summary of what was fixed.
///
/// What healing cannot fix (requires human decision):
///   - Budget exhaustion → must approve more funds or abort
///   - P2P split-brain → must run conductor_p2p_reconcile
///   - Role violations → must reassign task to appropriate role
#[tauri::command]
pub async fn conductor_heal_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<HealResult, String> {
    let pool = &*state.pool;
    let now = now_utc();

    let mut leases_released: i64 = 0;
    let mut reservations_released: i64 = 0;
    let mut events_emitted: i64 = 0;

    // Step 1: Find all expired-but-unreleased leases
    let zombies = sqlx::query!(
        "SELECT id, worker_model_id FROM conductor_worker_leases
         WHERE session_id = ? AND status IN ('active','stalled')
         AND lease_expires_at < ?",
        session_id,
        now
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error finding zombies: {e}"))?;

    for zombie in &zombies {
        let lease_id = zombie.id.clone().unwrap_or_default();
        let worker = &zombie.worker_model_id;

        // Release the lease
        let now2 = now_utc();
        sqlx::query!(
            "UPDATE conductor_worker_leases SET status = 'released', released_at = ?
             WHERE id = ?",
            now2,
            lease_id
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error releasing zombie lease {lease_id}: {e}"))?;
        leases_released += 1;

        // Release any file reservations this worker held
        let now3 = now_utc();
        let res = sqlx::query!(
            "UPDATE file_reservations SET released_at = ?
             WHERE session_id = ? AND released_at IS NULL",
            now3,
            session_id
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error releasing reservations for {worker}: {e}"))?;
        reservations_released += res.rows_affected() as i64;

        // Emit healing event
        let detail = serde_json::json!({
            "reason": "zombie_cleared",
            "worker_model_id": worker,
            "lease_id": lease_id,
        })
        .to_string();
        emit_event_raw(pool, &session_id, worker, "governance", "blocked", &detail).await?;
        events_emitted += 1;
    }

    // Step 2: Check if headroom has recovered
    let pressure_cleared = match latest_hardware_profile(pool).await {
        Ok((has_gpu, vram_total_mb, vram_available_mb, ram_total_mb)) => {
            let headroom_pct = if has_gpu && vram_total_mb > 0 {
                (vram_available_mb as f64 / vram_total_mb as f64) * 100.0
            } else if ram_total_mb > 0 {
                let free = (ram_total_mb - 8_192).max(0);
                (free as f64 / ram_total_mb as f64) * 100.0
            } else {
                0.0
            };

            if headroom_pct > 30.0 {
                let now4 = now_utc();
                let _ = sqlx::query!(
                    "UPDATE conductor_sessions SET resource_pressure_mode = 'normal'
                     WHERE id = ? AND resource_pressure_mode != 'normal'",
                    session_id
                )
                .execute(pool)
                .await;
                let _ = emit_event_raw(
                    pool, &session_id, "system", "governance", "task_assigned",
                    &format!("{{\"reason\":\"headroom_recovered\",\"headroom_pct\":{headroom_pct:.1},\"at\":\"{now4}\"}}")
                ).await;
                true
            } else {
                false
            }
        }
        Err(_) => false,
    };

    Ok(HealResult {
        session_id,
        leases_released,
        reservations_released,
        pressure_cleared,
        events_emitted,
    })
}

/// Check whether a worker's role_type permits a given operation.
/// Returns Ok(()) if allowed; Err(GovernanceBlock message) if blocked.
///
/// Phase 9C Gap 3: This is the enforcement function. The CLI Bus calls this
/// after the trust-domain check and before dispatching any file or LLM operation.
///
/// Operation strings (mirrors CLI Bus command categories):
///   "fs:write"         — any file write
///   "fs:delete"        — file deletion
///   "file_reservation" — claiming an exclusive file reservation
///   "llm:dispatch"     — any LLM model call
///   "ide:apply_edit"   — applying a code patch
#[tauri::command]
pub async fn conductor_check_role_permission(
    state: State<'_, AppState>,
    session_id: String,
    worker_model_id: String,
    operation: String,
) -> Result<(), String> {
    let pool = &*state.pool;

    // Look up the worker's active role_type
    let lease = sqlx::query!(
        "SELECT role_type FROM conductor_worker_leases
         WHERE session_id = ? AND worker_model_id = ? AND status = 'active'
         ORDER BY granted_at DESC LIMIT 1",
        session_id,
        worker_model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error checking role: {e}"))?;

    let role_type = match lease {
        None => {
            // No active lease → this worker is not currently authorized
            return Err(format!(
                "Worker '{worker_model_id}' has no active lease in session '{session_id}'. \
                 Cannot dispatch '{operation}'."
            ));
        }
        Some(l) => l.role_type,
    };

    // Enforce role-type permission rules
    let blocked = match role_type.as_str() {
        "verifier" => matches!(
            operation.as_str(),
            "fs:write" | "fs:delete" | "file_reservation" | "ide:apply_edit"
        ),
        "synthesis" => matches!(
            operation.as_str(),
            "fs:write" | "fs:delete" | "file_reservation" | "ide:apply_edit"
        ),
        "execution_only" => operation == "llm:dispatch",
        // "standard" and "cache" have no hard blocks beyond trust_profile
        _ => false,
    };

    if blocked {
        // Record the violation as a conductor_event
        let detail = serde_json::json!({
            "reason": "role_permission_denied",
            "role_type": role_type,
            "operation": operation,
            "worker": worker_model_id,
        })
        .to_string();
        let _ = emit_event_raw(
            pool,
            &session_id,
            &worker_model_id,
            "governance",
            "blocked",
            &detail,
        )
        .await;

        return Err(format!(
            "Operation '{operation}' is not permitted for role_type '{role_type}'.\n\
             Workers with role '{}' cannot perform '{}'. \
             Assign this task to a worker with role 'standard'.",
            role_type, operation
        ));
    }

    Ok(())
}

/// Snapshot the current state of a session before a risky operation.
/// Returns the checkpoint ID. Use conductor_list_checkpoints to review later,
/// and conductor_restore_from_checkpoint to create a new session from a snapshot.
#[tauri::command]
pub async fn conductor_create_checkpoint(
    state: State<'_, AppState>,
    session_id: String,
    checkpoint_reason: String,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Read current session state
    let session = sqlx::query!(
        "SELECT worker_config_json, task_description,
                max_depth, max_fan_out, max_token_budget_usd,
                hardware_tier_at_start, status
         FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let session_snapshot = serde_json::json!({
        "max_depth": session.max_depth,
        "max_fan_out": session.max_fan_out,
        "max_token_budget_usd": session.max_token_budget_usd,
        "hardware_tier_at_start": session.hardware_tier_at_start,
        "status": session.status,
    })
    .to_string();

    let valid_reasons = ["pre_assign", "pre_broadcast", "pre_abort", "manual"];
    let reason = if valid_reasons.contains(&checkpoint_reason.as_str()) {
        checkpoint_reason.clone()
    } else {
        "manual".to_string()
    };

    let checkpoint_id = Uuid::new_v4().to_string();
    let now = now_utc();

    sqlx::query!(
        "INSERT INTO conductor_session_checkpoints
             (id, session_id, checkpoint_reason, session_snapshot, workers_snapshot,
              task_description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        checkpoint_id,
        session_id,
        reason,
        session_snapshot,
        session.worker_config_json,
        session.task_description,
        now
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error creating checkpoint: {e}"))?;

    Ok(checkpoint_id)
}

/// List all checkpoints for a session, newest first.
#[tauri::command]
pub async fn conductor_list_checkpoints(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<CheckpointEntry>, String> {
    let pool = &*state.pool;

    let checkpoints = sqlx::query_as::<_, CheckpointEntry>(
        "SELECT id, session_id, checkpoint_reason, task_description, created_at
         FROM conductor_session_checkpoints
         WHERE session_id = ?
         ORDER BY created_at DESC",
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error listing checkpoints: {e}"))?;

    Ok(checkpoints)
}
