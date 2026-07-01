// conductor_mode.rs — Phase 9: Conductor Mode (Orchestrator-Worker IDE)
//
// Core thesis: one Orchestrator directs N Workers with distinct lanes.
// Everything is governed, file-reserved, auditable, and resumable across UI crashes.
//
// Build dependencies (all met):
//   Phase 1  — cli_bus.rs  (internal Tokio-mpsc fabric)
//   Phase 2  — cli_operator.rs  (sidecar binary, `more-ai conductor start`)
//   Phase 6  — execution_contracts.rs  (FULL AUTO gate)
//   Phase 6B — cli_simulator.rs  (FULL AUTO gate)
//   Existing: file_reservation.rs, patch_gate.rs, intent_log, audit_chain.rs
//
// Orchestrator hard constraints (enforced here, not just in UI):
//   - Cannot claim file reservations
//   - Cannot write files directly (fs:write / ide:apply_edit)
//   - Cannot execute shell commands
//   - Can: send directives to workers, read worker intent_log, read conductor_events

use crate::agent_kernel::KernelCancelRegistry;
use crate::commands::agent_tools::{
    execute_agent_loop, AgentInjectState, AgentLoopInput, SessionToolState, WorkspaceContextStore,
};
use crate::commands::fractal_swarm::{
    ceilings_for_tier, check_depth_ceiling, check_fan_out_ceiling, derive_tier,
    generate_audit_artifact,
};
use crate::AppState;
use chrono;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

// ─── Data types ──────────────────────────────────────────────────────────────

fn default_role_type() -> String {
    "standard".to_string()
}

/// Per-slot worker configuration stored in conductor_sessions.worker_config_json.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct WorkerConfig {
    pub model_id: String,
    pub role_label: String,
    /// "full" | "sandboxed" | "read_only"
    pub trust_profile: String,
    pub is_sub_orchestrator: bool,
    /// "standard" | "synthesis" | "verifier" | "cache" | "execution_only"
    /// Defaults to "standard" so old JSON blobs without this field deserialize cleanly.
    #[serde(default = "default_role_type")]
    pub role_type: String,
}

/// Full session state returned by conductor_get_session.
#[derive(Serialize)]
pub struct ConductorSession {
    pub id: String,
    pub name: String,
    pub orchestrator_model_id: String,
    pub workers: Vec<WorkerConfig>,
    pub hierarchy_mode: i64,
    pub parent_session_id: Option<String>,
    pub status: String,
    pub task_description: String,
    pub created_at: String,
    pub completed_at: Option<String>,
}

/// Single event entry returned by conductor_get_events.
#[derive(Serialize)]
pub struct ConductorEvent {
    pub id: String,
    pub session_id: String,
    pub worker_model_id: String,
    pub role_label: String,
    pub event_type: String,
    pub detail_json: String,
    pub audit_verdict: Option<String>,
    pub revision_target_worker_id: Option<String>,
    pub revision_instructions: String,
    pub occurred_at: String,
}

/// Model entry returned by conductor_get_swarm_models.
#[derive(Serialize)]
pub struct SwarmModelEntry {
    pub model_id: String,
    pub model_name: String,
    pub provider_type: String,
    pub cost_tier: String,
    pub can_orchestrate: bool,
    pub performance_rank: i64,
}

/// Proposed auto-assignment from conductor_auto_assign.
#[derive(Serialize)]
pub struct AutoAssignProposal {
    pub orchestrator: Option<SwarmModelEntry>,
    pub workers: Vec<SwarmModelEntry>,
    pub warning: String,
}

/// Slim profile list entry.
#[derive(Serialize)]
pub struct ConductorProfileEntry {
    pub name: String,
    pub orchestrator_model_id: String,
    pub worker_count: usize,
    pub saved_at: String,
}

/// Full profile payload stored in / retrieved from app_config.
#[derive(Serialize, Deserialize, Debug)]
struct SavedProfile {
    pub orchestrator_model_id: String,
    pub workers: Vec<WorkerConfig>,
    pub saved_at: String,
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

async fn load_session_raw(pool: &SqlitePool, session_id: &str) -> Result<ConductorSession, String> {
    let row = sqlx::query!(
        "SELECT id, name, orchestrator_model_id, worker_config_json,
                hierarchy_mode, parent_session_id, status, task_description,
                created_at, completed_at
         FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    let workers: Vec<WorkerConfig> =
        serde_json::from_str(&row.worker_config_json).unwrap_or_default();

    Ok(ConductorSession {
        id: row.id.unwrap_or_default(), // TEXT PRIMARY KEY → Option<String>
        name: row.name,
        orchestrator_model_id: row.orchestrator_model_id,
        workers,
        hierarchy_mode: row.hierarchy_mode,
        parent_session_id: row.parent_session_id,
        status: row.status,
        task_description: row.task_description,
        created_at: row.created_at,
        completed_at: row.completed_at,
    })
}

async fn save_worker_config(
    pool: &SqlitePool,
    session_id: &str,
    workers: &[WorkerConfig],
) -> Result<(), String> {
    let json = serde_json::to_string(workers).unwrap_or_else(|_| "[]".into());
    sqlx::query!(
        "UPDATE conductor_sessions SET worker_config_json = ? WHERE id = ?",
        json,
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error saving workers: {e}"))?;
    Ok(())
}

async fn emit_event(
    pool: &SqlitePool,
    session_id: &str,
    worker_model_id: &str,
    role_label: &str,
    event_type: &str,
    detail_json: &str,
) -> Result<String, String> {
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
    Ok(id)
}

async fn ensure_conductor_not_cancelled(
    cancel_registry: &KernelCancelRegistry,
    session_id: &str,
) -> Result<(), String> {
    if cancel_registry.is_cancelled(session_id).await {
        Err("Conductor session cancelled by Hard Stop.".to_string())
    } else {
        Ok(())
    }
}

// ─── Tauri commands ───────────────────────────────────────────────────────────

/// Create a new Conductor session with an Orchestrator model and an initial task.
/// Workers are added separately via `conductor_assign_worker`.
#[tauri::command]
pub async fn conductor_create_session(
    state: State<'_, AppState>,
    name: String,
    orchestrator_model_id: String,
    task_description: String,
    hierarchy_mode: Option<i64>,
    parent_session_id: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Validate orchestrator model exists and can orchestrate.
    let model = sqlx::query!(
        "SELECT id, can_orchestrate FROM models WHERE id = ?",
        orchestrator_model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Model not found: {orchestrator_model_id}"))?;

    if model.can_orchestrate == 0 {
        return Err(format!(
            "Model '{orchestrator_model_id}' does not have can_orchestrate=1. \
             Only orchestrator-capable models can be assigned the Orchestrator role."
        ));
    }

    // ── Phase 9B: Depth ceiling check ────────────────────────────────────────
    // If this is a child session, verify the parent's max_depth constraint
    // before creating it. check_depth_ceiling returns GovernanceBlock on violation.
    if let Some(ref parent_id) = parent_session_id {
        check_depth_ceiling(pool, parent_id).await?;
    }

    // ── Phase 9B: Read hardware tier + compute governance ceilings ────────────
    // Query system_profiles for the latest scan. Falls back to "standard" if no
    // scan has been run yet — safe and non-blocking for first-time users.
    let (hw_tier, ceilings) = {
        let hw = sqlx::query!(
            "SELECT has_gpu, vram_total_mb, ram_total_mb FROM system_profiles ORDER BY id DESC LIMIT 1"
        )
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        if let Some(hw_row) = hw {
            let tier = derive_tier(
                hw_row.has_gpu != 0,
                hw_row.vram_total_mb,
                hw_row.ram_total_mb,
            );
            (tier.to_string(), ceilings_for_tier(tier))
        } else {
            ("standard".to_string(), ceilings_for_tier("standard"))
        }
    };

    // ── Phase 9C: Recursive budget propagation ────────────────────────────────
    // If this is a child session, compute its token budget as a fraction of the
    // parent's remaining budget (Gap 2 fix). If there is no parent, use the
    // hardware-tier default. This ensures no child can spend more than the parent
    // has left — the key invariant that prevents fractal token explosion.
    let token_budget_usd: f64 = if let Some(ref parent_id) = parent_session_id {
        let parent_budget_row = sqlx::query!(
            "SELECT max_token_budget_usd, estimated_total_cost_usd FROM conductor_sessions WHERE id = ?",
            parent_id
        )
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        if let Some(pb) = parent_budget_row {
            let parent_remaining = (pb.max_token_budget_usd - pb.estimated_total_cost_usd).max(0.0);

            // Count existing active/paused children to compute fair share
            let sibling_count = sqlx::query!(
                "SELECT COUNT(*) as cnt FROM conductor_sessions
                 WHERE parent_session_id = ? AND status IN ('active','paused')",
                parent_id
            )
            .fetch_one(pool)
            .await
            .map(|r| r.cnt)
            .unwrap_or(0);

            // child_budget = parent_remaining / (siblings + 2)
            //   +1 for this new child, +1 for parent's own continued-work buffer
            let divisor = (sibling_count + 2) as f64;
            let child_budget = parent_remaining / divisor;

            // Floor: $0.10 minimum; Ceiling: tier-default maximum
            child_budget
                .max(0.10)
                .min(ceilings.default_token_budget_usd)
        } else {
            ceilings.default_token_budget_usd
        }
    } else {
        ceilings.default_token_budget_usd
    };

    // actual_depth of the new session = parent_depth + 1, or 0 for root sessions.
    let actual_depth: i64 = if parent_session_id.is_some() {
        // compute_session_depth is called indirectly via check_depth_ceiling above;
        // re-compute here for the INSERT value.
        let parent_id = parent_session_id.as_deref().unwrap_or("");
        let mut depth: i64 = 0;
        let mut cur = parent_id.to_string();
        loop {
            let row = sqlx::query!(
                "SELECT parent_session_id FROM conductor_sessions WHERE id = ?",
                cur
            )
            .fetch_optional(pool)
            .await
            .unwrap_or(None);
            match row.and_then(|r| r.parent_session_id) {
                None => break,
                Some(p) => {
                    depth += 1;
                    cur = p;
                    if depth > 20 {
                        break;
                    }
                }
            }
        }
        depth + 1
    } else {
        0
    };

    let id = Uuid::new_v4().to_string();
    let hmode = hierarchy_mode.unwrap_or(0);
    let created_at = now_utc();

    sqlx::query!(
        "INSERT INTO conductor_sessions
             (id, name, orchestrator_model_id, worker_config_json, hierarchy_mode,
              parent_session_id, status, task_description, created_at)
         VALUES (?, ?, ?, '[]', ?, ?, 'active', ?, ?)",
        id,
        name,
        orchestrator_model_id,
        hmode,
        parent_session_id,
        task_description,
        created_at
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error creating session: {e}"))?;

    // ── Phase 9B + 9C: Write governance columns into the new session row ────────
    // max_token_budget_usd uses the recursively-propagated child budget (9C Gap 2)
    // rather than the raw tier default when a parent_session_id is present.
    sqlx::query!(
        "UPDATE conductor_sessions SET
             max_depth = ?, max_fan_out = ?, max_token_budget_usd = ?,
             heartbeat_interval_secs = ?, actual_depth = ?, hardware_tier_at_start = ?
         WHERE id = ?",
        ceilings.max_depth,
        ceilings.max_fan_out,
        token_budget_usd,
        ceilings.heartbeat_interval_secs,
        actual_depth,
        hw_tier,
        id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error setting governance columns: {e}"))?;

    // Emit session-start event attributed to the orchestrator.
    // AUD-MED-008: emit the computed token_budget_usd (not the tier default).
    // Previously emitted ceilings.default_token_budget_usd which could differ from
    // the actual computed budget stored in the session row.
    let detail = serde_json::json!({
        "task": task_description,
        "hierarchy_mode": hmode,
        "hardware_tier": hw_tier,
        "max_depth": ceilings.max_depth,
        "max_fan_out": ceilings.max_fan_out,
        "token_budget_usd": token_budget_usd
    })
    .to_string();
    emit_event(
        pool,
        &id,
        &orchestrator_model_id,
        "orchestrator",
        "task_assigned",
        &detail,
    )
    .await?;

    Ok(id)
}

/// Add or reassign a worker slot in an active session.
/// Silently replaces an existing entry for `model_id` if one exists.
///
/// Phase 9B: enforces fan-out ceiling before assignment; creates a worker lease
/// (heartbeat lease) for the new worker so zombie detection is active immediately.
#[tauri::command]
pub async fn conductor_assign_worker(
    state: State<'_, AppState>,
    session_id: String,
    model_id: String,
    role_label: String,
    role_type: Option<String>,
    trust_profile: Option<String>,
    is_sub_orchestrator: Option<bool>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let session = load_session_raw(pool, &session_id).await?;

    if session.status != "active" && session.status != "paused" {
        return Err(format!(
            "Cannot assign worker to session with status '{}'",
            session.status
        ));
    }

    // Verify model exists.
    sqlx::query!("SELECT id FROM models WHERE id = ?", model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| format!("Model not found: {model_id}"))?;

    let is_sub = is_sub_orchestrator.unwrap_or(false);
    if is_sub {
        // Sub-orchestrators must also have can_orchestrate=1.
        let can_orch = sqlx::query!("SELECT can_orchestrate FROM models WHERE id = ?", model_id)
            .fetch_one(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?
            .can_orchestrate;

        if can_orch == 0 {
            return Err(format!(
                "Model '{model_id}' cannot be a sub-orchestrator (can_orchestrate=0)."
            ));
        }
    }

    // ── Phase 9B: Fan-out ceiling check ──────────────────────────────────────
    // Only check for new assignments (not re-assignments of existing workers).
    let is_new_worker = !session.workers.iter().any(|w| w.model_id == model_id);
    if is_new_worker {
        check_fan_out_ceiling(pool, &session_id).await?;
    }

    // Validate + normalise role_type
    let valid_roles = [
        "standard",
        "synthesis",
        "verifier",
        "cache",
        "execution_only",
    ];
    let resolved_role_type = role_type.as_deref().unwrap_or("standard");
    if !valid_roles.contains(&resolved_role_type) {
        return Err(format!(
            "Invalid role_type '{resolved_role_type}'. Valid: {}",
            valid_roles.join(", ")
        ));
    }

    let profile = trust_profile.unwrap_or_else(|| "full".into());
    let new_worker = WorkerConfig {
        model_id: model_id.clone(),
        role_label: role_label.clone(),
        trust_profile: profile,
        is_sub_orchestrator: is_sub,
        role_type: resolved_role_type.to_string(),
    };

    // Replace if already present, else append.
    let mut workers = session.workers;
    if let Some(existing) = workers.iter_mut().find(|w| w.model_id == model_id) {
        *existing = new_worker;
    } else {
        workers.push(new_worker);
    }

    save_worker_config(pool, &session_id, &workers).await?;

    // ── Phase 9B: Grant initial worker lease ──────────────────────────────────
    // Read heartbeat_interval_secs from the session's governance columns.
    // The lease_expires_at = now + interval * 3. Worker must heartbeat before expiry.
    let interval_row = sqlx::query!(
        "SELECT heartbeat_interval_secs FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error reading heartbeat interval: {e}"))?;

    if let Some(iv) = interval_row {
        let expiry_secs = iv.heartbeat_interval_secs * 3;
        let now = now_utc();
        let lease_expires_at = (chrono::Utc::now() + chrono::Duration::seconds(expiry_secs))
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string();
        let lease_id = Uuid::new_v4().to_string();

        // Release any prior lease for this worker before granting a new one
        sqlx::query!(
            "UPDATE conductor_worker_leases SET status = 'released', released_at = ?
             WHERE session_id = ? AND worker_model_id = ? AND status IN ('active','stalled')",
            now,
            session_id,
            model_id
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error releasing prior lease: {e}"))?;

        sqlx::query!(
            "INSERT INTO conductor_worker_leases
                 (id, session_id, worker_model_id, role_type,
                  last_heartbeat_at, lease_expires_at, granted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            lease_id,
            session_id,
            model_id,
            resolved_role_type,
            now,
            lease_expires_at,
            now
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB error granting worker lease: {e}"))?;
    }

    let detail = serde_json::json!({
        "role_label": role_label,
        "role_type": resolved_role_type,
        "is_sub_orchestrator": is_sub
    })
    .to_string();
    emit_event(
        pool,
        &session_id,
        &model_id,
        &role_label,
        "task_assigned",
        &detail,
    )
    .await?;

    Ok(())
}

/// Remove a worker from the session by model_id.
/// Also releases the worker's active lease so the fan-out slot is freed immediately.
/// Without this, check_fan_out_ceiling would still count the expired lease as occupied
/// for up to 3× heartbeat_interval_secs (90–360 seconds depending on hardware tier).
#[tauri::command]
pub async fn conductor_remove_worker(
    state: State<'_, AppState>,
    session_id: String,
    model_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let session = load_session_raw(pool, &session_id).await?;

    let mut workers = session.workers;
    let before = workers.len();
    workers.retain(|w| w.model_id != model_id);

    if workers.len() == before {
        return Err(format!("Worker '{model_id}' not in session '{session_id}'"));
    }

    save_worker_config(pool, &session_id, &workers).await?;

    // Release the worker's active/stalled lease so the fan-out slot is freed now,
    // not when the lease timer naturally expires.
    let now = now_utc();
    sqlx::query!(
        "UPDATE conductor_worker_leases
         SET status = 'released', released_at = ?
         WHERE session_id = ? AND worker_model_id = ? AND status IN ('active','stalled')",
        now,
        session_id,
        model_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error releasing lease on worker removal: {e}"))?;

    Ok(())
}

/// Mark a conductor session as successfully completed.
///
/// This is the clean-completion path that was missing from Phase 9C. Without it,
/// sessions could only end via conductor_abort_cascade (which marks them 'aborted').
/// Successful completion:
///   1. Validates session is still active or paused (not already terminal)
///   2. Sets status = 'completed', completed_at = now
///   3. Releases all remaining worker leases (frees fan-out slots)
///   4. Releases any unclaimed file reservations
///   5. Emits a task_done event attributed to the orchestrator
///   6. Generates the audit artifact (same as abort path — EU AI Act compliance
///      requires artifacts for ALL terminations, not just failures)
///
/// Returns the audit artifact hash on success.
#[tauri::command]
pub async fn conductor_complete_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<String, String> {
    let pool = &*state.pool;

    // ── Validate session ──────────────────────────────────────────────────
    let row = sqlx::query!(
        "SELECT status, orchestrator_model_id FROM conductor_sessions WHERE id = ?",
        session_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| format!("Session not found: {session_id}"))?;

    match row.status.as_str() {
        "active" | "paused" => {}
        other => {
            return Err(format!(
                "Cannot complete session '{session_id}': already in terminal state '{other}'."
            ))
        }
    }

    let orchestrator_id = row.orchestrator_model_id;
    let now = now_utc();

    // ── Mark completed ────────────────────────────────────────────────────
    sqlx::query!(
        "UPDATE conductor_sessions SET status = 'completed', completed_at = ? WHERE id = ?",
        now,
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error marking session completed: {e}"))?;

    // ── Release all remaining worker leases ───────────────────────────────
    let now2 = now_utc();
    sqlx::query!(
        "UPDATE conductor_worker_leases
         SET status = 'released', released_at = ?
         WHERE session_id = ? AND status IN ('active','stalled')",
        now2,
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error releasing leases on completion: {e}"))?;

    // ── Release any lingering file reservations ───────────────────────────
    let now3 = now_utc();
    sqlx::query!(
        "UPDATE file_reservations SET released_at = ?
         WHERE session_id = ? AND released_at IS NULL",
        now3,
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error releasing reservations on completion: {e}"))?;

    // ── Emit task_done event ──────────────────────────────────────────────
    emit_event(
        pool,
        &session_id,
        &orchestrator_id,
        "orchestrator",
        "task_done",
        &serde_json::json!({
            "reason": "session_completed",
            "completed_at": now,
        })
        .to_string(),
    )
    .await?;

    // ── Generate audit artifact ───────────────────────────────────────────
    // Non-fatal: completion must not be blocked by artifact generation failure.
    // The session is already marked 'completed' at this point.
    let artifact_hash = generate_audit_artifact(pool, &session_id)
        .await
        .unwrap_or_else(|e| format!("artifact_failed:{e}"));

    Ok(artifact_hash)
}

/// Return full session state including parsed worker config.
#[tauri::command]
pub async fn conductor_get_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<ConductorSession, String> {
    let pool = &*state.pool;
    load_session_raw(pool, &session_id).await
}

/// Paginated Panel B event feed.
#[tauri::command]
pub async fn conductor_get_events(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<ConductorEvent>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(50).min(200);
    let off = offset.unwrap_or(0);

    // sqlx requires concrete types; use a FromRow struct.
    // TEXT PRIMARY KEY returns Option<String> in sqlx — id is Option<String>.
    #[derive(sqlx::FromRow)]
    struct EventRow {
        id: Option<String>,
        session_id: String,
        worker_model_id: String,
        role_label: String,
        event_type: String,
        detail_json: String,
        audit_verdict: Option<String>,
        revision_target_worker_id: Option<String>,
        revision_instructions: String,
        occurred_at: String,
    }

    let rows = sqlx::query_as!(
        EventRow,
        "SELECT id, session_id, worker_model_id, role_label, event_type, detail_json,
                audit_verdict, revision_target_worker_id, revision_instructions, occurred_at
         FROM conductor_events
         WHERE session_id = ?
         ORDER BY occurred_at DESC
         LIMIT ? OFFSET ?",
        session_id,
        lim,
        off
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(rows
        .into_iter()
        .map(|r| ConductorEvent {
            id: r.id.unwrap_or_default(),
            session_id: r.session_id,
            worker_model_id: r.worker_model_id,
            role_label: r.role_label,
            event_type: r.event_type,
            detail_json: r.detail_json,
            audit_verdict: r.audit_verdict,
            revision_target_worker_id: r.revision_target_worker_id,
            revision_instructions: r.revision_instructions,
            occurred_at: r.occurred_at,
        })
        .collect())
}

/// Orchestrator issues a directed CLI command/directive to a specific worker.
/// Records a `task_assigned` event from the orchestrator to the named worker.
#[tauri::command]
pub async fn conductor_send_to_worker(
    state: State<'_, AppState>,
    session_id: String,
    worker_model_id: String,
    directive: String,
    detail_json: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let session = load_session_raw(pool, &session_id).await?;

    if session.status != "active" {
        return Err(format!(
            "Session '{}' is not active (status={})",
            session_id, session.status
        ));
    }

    let role_label = session
        .workers
        .iter()
        .find(|w| w.model_id == worker_model_id)
        .map(|w| w.role_label.as_str())
        .unwrap_or("worker")
        .to_string();

    let detail =
        detail_json.unwrap_or_else(|| serde_json::json!({ "directive": directive }).to_string());

    let event_id = emit_event(
        pool,
        &session_id,
        &worker_model_id,
        &role_label,
        "task_assigned",
        &detail,
    )
    .await?;

    Ok(event_id)
}

/// Orchestrator issues a directive to ALL workers simultaneously.
/// Records a `task_assigned` event for each active worker.
#[tauri::command]
pub async fn conductor_broadcast(
    state: State<'_, AppState>,
    session_id: String,
    directive: String,
    detail_json: Option<String>,
) -> Result<Vec<String>, String> {
    let pool = &*state.pool;
    let session = load_session_raw(pool, &session_id).await?;

    if session.status != "active" {
        return Err(format!(
            "Session '{}' is not active (status={})",
            session_id, session.status
        ));
    }

    let detail =
        detail_json.unwrap_or_else(|| serde_json::json!({ "directive": directive }).to_string());

    let mut event_ids = Vec::new();
    for worker in &session.workers {
        let eid = emit_event(
            pool,
            &session_id,
            &worker.model_id,
            &worker.role_label,
            "task_assigned",
            &detail,
        )
        .await?;
        event_ids.push(eid);
    }

    Ok(event_ids)
}

/// Pause a session — no new work starts; active file reservations are held.
#[tauri::command]
pub async fn conductor_pause_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let session = load_session_raw(pool, &session_id).await?;

    if session.status != "active" {
        return Err(format!(
            "Can only pause an active session (current status={})",
            session.status
        ));
    }

    sqlx::query!(
        "UPDATE conductor_sessions SET status = 'paused' WHERE id = ?",
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Resume a paused session.
#[tauri::command]
pub async fn conductor_resume_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let session = load_session_raw(pool, &session_id).await?;

    if session.status != "paused" {
        return Err(format!(
            "Can only resume a paused session (current status={})",
            session.status
        ));
    }

    sqlx::query!(
        "UPDATE conductor_sessions SET status = 'active' WHERE id = ?",
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(())
}

/// Abort a session — marks status aborted and emits an error event.
/// AUD-MED-009: this command does NOT cancel active worker loops, release leases,
/// or release reservations. Those are handled by the worker's own cancellation token
/// and reservation cleanup in Phase 8. Until Phase 8 wires cancellation, callers
/// should not rely on this command to stop in-flight work.
#[tauri::command]
pub async fn conductor_abort_session(
    state: State<'_, AppState>,
    session_id: String,
    reason: Option<String>,
) -> Result<(), String> {
    let pool = &*state.pool;

    // Verify session exists.
    load_session_raw(pool, &session_id).await?;

    let completed_at = now_utc();
    let detail = serde_json::json!({
        "reason": reason.unwrap_or_else(|| "user_abort".into())
    })
    .to_string();

    sqlx::query!(
        "UPDATE conductor_sessions
         SET status = 'aborted', completed_at = ?
         WHERE id = ?",
        completed_at,
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error aborting session: {e}"))?;

    // Emit error event to mark the abort in the event stream.
    emit_event(pool, &session_id, "system", "system", "error", &detail).await?;

    Ok(())
}

/// Save the current session's model configuration as a named reusable profile.
#[tauri::command]
pub async fn conductor_save_profile(
    state: State<'_, AppState>,
    session_id: String,
    profile_name: String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let session = load_session_raw(pool, &session_id).await?;

    let profile = SavedProfile {
        orchestrator_model_id: session.orchestrator_model_id,
        workers: session.workers,
        saved_at: now_utc(),
    };

    let json = serde_json::to_string(&profile).map_err(|e| format!("Serialization error: {e}"))?;

    let key = format!("conductor_profile:{profile_name}");

    sqlx::query!(
        "INSERT INTO app_config (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key,
        json
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error saving profile: {e}"))?;

    Ok(())
}

/// Load a saved profile into a new session. Returns the new session_id.
#[tauri::command]
pub async fn conductor_load_profile(
    state: State<'_, AppState>,
    profile_name: String,
    task_description: Option<String>,
) -> Result<String, String> {
    let pool = &*state.pool;
    let key = format!("conductor_profile:{profile_name}");

    let row = sqlx::query!("SELECT value FROM app_config WHERE key = ?", key)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?
        .ok_or_else(|| format!("Profile not found: '{profile_name}'"))?;

    let profile: SavedProfile =
        serde_json::from_str(&row.value).map_err(|e| format!("Profile parse error: {e}"))?;

    // Create a new session from the profile.
    let id = Uuid::new_v4().to_string();
    let name = format!("{profile_name} (loaded)");
    let task = task_description.unwrap_or_default();
    let created_at = now_utc();
    let workers_json = serde_json::to_string(&profile.workers).unwrap_or_else(|_| "[]".into());

    sqlx::query!(
        "INSERT INTO conductor_sessions
             (id, name, orchestrator_model_id, worker_config_json, hierarchy_mode,
              status, task_description, created_at)
         VALUES (?, ?, ?, ?, 0, 'active', ?, ?)",
        id,
        name,
        profile.orchestrator_model_id,
        workers_json,
        task,
        created_at
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error loading profile: {e}"))?;

    let detail = serde_json::json!({ "loaded_from": profile_name }).to_string();
    emit_event(
        pool,
        &id,
        &profile.orchestrator_model_id,
        "orchestrator",
        "task_assigned",
        &detail,
    )
    .await?;

    Ok(id)
}

/// List all saved conductor profiles.
#[tauri::command]
pub async fn conductor_list_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<ConductorProfileEntry>, String> {
    let pool = &*state.pool;

    let rows =
        sqlx::query!("SELECT key, value FROM app_config WHERE key LIKE 'conductor_profile:%'")
            .fetch_all(pool)
            .await
            .map_err(|e| format!("DB error: {e}"))?;

    let mut profiles = Vec::new();
    for row in rows {
        let key_str = row.key.unwrap_or_default();
        let name = key_str.trim_start_matches("conductor_profile:").to_string();
        if let Ok(profile) = serde_json::from_str::<SavedProfile>(&row.value) {
            profiles.push(ConductorProfileEntry {
                name,
                orchestrator_model_id: profile.orchestrator_model_id,
                worker_count: profile.workers.len(),
                saved_at: profile.saved_at,
            });
        }
    }

    profiles.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
    Ok(profiles)
}

// ─── Internal swarm-model helper ─────────────────────────────────────────────
// Shared by conductor_get_swarm_models and conductor_auto_assign so neither
// needs to move the State handle into the other.

async fn fetch_swarm_models(
    pool: &SqlitePool,
    cost_tier_filter: Option<String>,
) -> Result<Vec<SwarmModelEntry>, String> {
    // Read the most-recently-used swarm config to get the model list.
    // swarm_configurations stores model IDs in three lane columns:
    //   gpu_lanes  (Vec<String> — local GPU models)
    //   ram_lanes  (Vec<String> — local CPU/RAM models)
    //   api_lanes  (Vec<String> — remote API models)
    let swarm_row = sqlx::query!(
        "SELECT gpu_lanes, ram_lanes, api_lanes
         FROM swarm_configurations
         ORDER BY last_used_at DESC
         LIMIT 1"
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error reading swarm config: {e}"))?;

    let model_ids: Vec<String> = if let Some(row) = swarm_row {
        let mut ids: Vec<String> = Vec::new();
        let gpu: Vec<String> = serde_json::from_str(&row.gpu_lanes).unwrap_or_default();
        let ram: Vec<String> = serde_json::from_str(&row.ram_lanes).unwrap_or_default();
        let api: Vec<String> = serde_json::from_str(&row.api_lanes).unwrap_or_default();
        ids.extend(gpu);
        ids.extend(ram);
        ids.extend(api);
        ids.sort();
        ids.dedup();
        ids
    } else {
        // No swarm configured — return all models as a fallback.
        vec![]
    };

    // Resolve model details. performance_rank lives on api_catalog (not models) — joined below.
    #[derive(sqlx::FromRow)]
    struct ModelRow {
        id: Option<String>, // TEXT PRIMARY KEY → Option<String>
        model_name: String,
        provider_type: String,
    }

    let all_models = sqlx::query_as!(
        ModelRow,
        "SELECT id, model_name, provider_type
         FROM models
         WHERE source_class IN ('online_api', 'local_ollama', 'local_llamacpp')"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error reading models: {e}"))?;

    // Filter to swarm members when the swarm is configured.
    let filtered: Vec<&ModelRow> = if model_ids.is_empty() {
        all_models.iter().collect()
    } else {
        all_models
            .iter()
            .filter(|m| {
                let mid = m.id.as_deref().unwrap_or("");
                model_ids.iter().any(|id| id.as_str() == mid)
            })
            .collect()
    };

    // Join cost_tier and performance_rank from api_catalog.
    let catalog = sqlx::query!(
        "SELECT model_name, provider_type, cost_tier, performance_rank FROM api_catalog"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error reading api_catalog: {e}"))?;

    // Map (model_name, provider_type) → (cost_tier, performance_rank)
    let catalog_lookup: std::collections::HashMap<(String, String), (String, i64)> = catalog
        .into_iter()
        .map(|r| {
            (
                (r.model_name, r.provider_type),
                (r.cost_tier, r.performance_rank),
            )
        })
        .collect();

    let tier_filter = cost_tier_filter.as_deref().unwrap_or("all");

    let mut entries: Vec<SwarmModelEntry> = Vec::new();
    for m in filtered {
        let key = (m.model_name.clone(), m.provider_type.clone());
        let (cost_tier, performance_rank) = catalog_lookup
            .get(&key)
            .cloned()
            .unwrap_or_else(|| ("mid".into(), 50));

        let passes_filter = match tier_filter {
            "cheap" => cost_tier == "cheap" || cost_tier == "free",
            "mid" => matches!(cost_tier.as_str(), "cheap" | "free" | "mid"),
            _ => true,
        };

        if !passes_filter {
            continue;
        }

        let model_id = m.id.clone().unwrap_or_default();
        let can_orchestrate = if model_id.is_empty() {
            false
        } else {
            crate::commands::benchmark_metrics::model_has_conductor_capability(pool, &model_id)
                .await
                .unwrap_or(false)
        };

        entries.push(SwarmModelEntry {
            model_id,
            model_name: m.model_name.clone(),
            provider_type: m.provider_type.clone(),
            cost_tier,
            can_orchestrate,
            performance_rank,
        });
    }

    entries.sort_by(|a, b| b.performance_rank.cmp(&a.performance_rank));
    Ok(entries)
}

// ─────────────────────────────────────────────────────────────────────────────

/// Return the model pool available for this Conductor session.
/// Reads the most-recently-used Swarm configuration + filters by cost_tier.
/// Only models that belong to the active Swarm appear here.
#[tauri::command]
pub async fn conductor_get_swarm_models(
    state: State<'_, AppState>,
    cost_tier_filter: Option<String>,
) -> Result<Vec<SwarmModelEntry>, String> {
    fetch_swarm_models(&*state.pool, cost_tier_filter).await
}

/// Propose the optimal Orchestrator + Worker layout for the active swarm.
/// Highest performance_rank + can_orchestrate=1 → Orchestrator.
/// Remaining models sorted by performance_rank → Workers.
/// User can override any slot after seeing the proposal.
#[tauri::command]
pub async fn conductor_auto_assign(
    state: State<'_, AppState>,
    cost_tier_filter: Option<String>,
) -> Result<AutoAssignProposal, String> {
    let all = fetch_swarm_models(&*state.pool, cost_tier_filter).await?;

    if all.is_empty() {
        return Ok(AutoAssignProposal {
            orchestrator: None,
            workers: vec![],
            warning: "No models found in the active Swarm configuration. \
                      Add models to your Swarm first."
                .into(),
        });
    }

    let (mut orch_candidates, worker_only): (Vec<_>, Vec<_>) =
        all.into_iter().partition(|m| m.can_orchestrate);

    let orchestrator = if orch_candidates.is_empty() {
        None
    } else {
        Some(orch_candidates.remove(0)) // already sorted by performance_rank desc
    };

    // Workers = remaining orch-capable models + worker-only, sorted by rank.
    let mut workers = orch_candidates;
    workers.extend(worker_only);
    workers.sort_by(|a, b| b.performance_rank.cmp(&a.performance_rank));

    let warning = if orchestrator.is_none() {
        "No orchestrator-capable model is in your active Swarm. \
         Add a model with can_orchestrate=1 or manually select the Orchestrator slot."
            .into()
    } else {
        String::new()
    };

    Ok(AutoAssignProposal {
        orchestrator,
        workers,
        warning,
    })
}

// ── Phase 8: Staged Conductor Execution ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConductorWorkerResult {
    pub session_id: String,
    pub model_id: String,
    pub model_name: String,
    pub directive: String,
    pub output: String,
    pub status: String, // "completed" | "failed"
    pub cost_usd: f64,
    pub latency_ms: u64,
    pub tool_calls_made: u32,
    pub turns_made: u32,
    pub files_modified: Vec<String>,
    pub key_findings: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ConductorSessionResult {
    pub session_id: String,
    pub plan: String,
    pub worker_results: Vec<ConductorWorkerResult>,
    pub audit_verdict: String,
    pub audit_accepted: bool,
    pub repair_results: Vec<ConductorWorkerResult>,
    pub synthesis: String,
    pub total_cost_usd: f64,
    pub status: String,
}

#[derive(Debug, Clone)]
struct ConductorRepairAssignment {
    model_id: String,
    directive: String,
    reason: String,
}

#[derive(Debug, Clone)]
struct ConductorAuditOutcome {
    accepted: bool,
    verdict: String,
    repairs: Vec<ConductorRepairAssignment>,
    cost_usd: f64,
}

/// Phase 8 — Execute a real full-tooling Conductor/Orchestra session.
///
/// Lifecycle:
///   1. Create a Phase 9 session for audit trail.
///   2. Run the conductor model to produce a structured delegation plan (JSON).
///   3. Parse and validate the plan against the assigned workers.
///   4. Send each worker their specific directive through the governed IDE agent loop.
///   5. Record cost per worker through conductor_record_cost.
///   6. Run a tool-free orchestrator audit over the worker evidence.
///   7. If the audit finds issues, dispatch one bounded governed repair pass.
///   8. Run a final tool-free orchestrator audit and synthesis.
///   9. Mark the session complete with an audit artifact.
///
/// Remaining release-blocking gap:
/// Workers can run as governed full-tool IDE agents, but worker-to-subagent
/// recursion is still tracked as follow-up work until it is implemented as a
/// real agent-loop tool rather than a prompt-only convention.
#[tauri::command]
pub async fn execute_conductor_session(
    app: AppHandle,
    state: State<'_, AppState>,
    inject_state: State<'_, AgentInjectState>,
    cancel_registry: State<'_, KernelCancelRegistry>,
    ctx_store: State<'_, WorkspaceContextStore>,
    tool_state: State<'_, SessionToolState>,
    conductor_model_id: String,
    worker_model_ids: Vec<String>,
    task: String,
    workspace_path: Option<String>,
    allow_write: Option<bool>,
    allow_terminal: Option<bool>,
    auto_approve_commands: Option<bool>,
    per_file_confirm: Option<bool>,
    max_tool_calls: Option<u32>,
    max_depth: Option<u32>,
) -> Result<ConductorSessionResult, String> {
    let pool = &*state.pool;
    ensure_execute_conductor_model_capable(pool, &conductor_model_id).await?;
    let ws = workspace_path.unwrap_or_default();
    let worker_allow_write = allow_write.unwrap_or(false);
    let worker_allow_terminal = allow_terminal.unwrap_or(false);
    let worker_auto_approve_commands =
        worker_allow_terminal && auto_approve_commands.unwrap_or(false);
    let worker_per_file_confirm = per_file_confirm.unwrap_or(false);
    let worker_tool_budget = max_tool_calls.unwrap_or(60).min(300);
    let recursion_depth_limit = max_depth.unwrap_or(5).clamp(1, 5);

    // ── 1. Create Phase 9 session directly (bypasses Tauri command wrapper) ──
    let session_id = Uuid::new_v4().to_string();
    let conductor_cancel_session_id = format!("conductor:{session_id}:root");
    let conductor_cancel_flag = cancel_registry
        .get_or_register(&conductor_cancel_session_id)
        .await;
    let _conductor_cancel_cleanup =
        cancel_registry.cleanup_guard(&conductor_cancel_session_id, conductor_cancel_flag);
    let now_ts = now_utc();
    sqlx::query(
        "INSERT INTO conductor_sessions
         (id, orchestrator_model_id, task_description, hierarchy_mode, status, created_at)
         VALUES (?, ?, ?, 0, 'active', ?)",
    )
    .bind(&session_id)
    .bind(&conductor_model_id)
    .bind(&task)
    .bind(&now_ts)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to create conductor session: {e}"))?;

    emit_event(
        pool,
        &session_id,
        &conductor_model_id,
        "orchestrator",
        "planning_start",
        &serde_json::json!({"task": task}).to_string(),
    )
    .await?;

    // ── 2. Planning turn: conductor produces delegation plan ──────────────
    ensure_conductor_not_cancelled(&cancel_registry, &conductor_cancel_session_id).await?;
    let worker_names = future_worker_names(pool, &worker_model_ids).await;
    let plan_system = format!(
        "You are a Conductor coordinating a team of AI workers.\n\
         Workers available: {workers}\n\
         Produce a delegation plan as JSON with this exact shape:\n\
         {{\"assignments\": [\n\
           {{\"model_id\": \"<worker model_id>\", \"directive\": \"<specific task for this worker>\"}},\n\
           ...\n\
         ], \"synthesis_goal\": \"<what to produce from worker outputs>\"}}\n\
         Use the exact model_ids provided. Do not invent IDs. \
         Output ONLY the JSON — no markdown, no explanation.",
        workers = worker_names.iter()
            .map(|(id, name)| format!("{name} (id: {id})"))
            .collect::<Vec<_>>().join(", ")
    );

    let plan_result = crate::commands::model_completion::complete(
        pool,
        crate::commands::model_completion::CompletionRequest {
            model_id: conductor_model_id.clone(),
            system: plan_system,
            user: format!("Task: {task}\nWorkspace: {ws}"),
            max_tokens: Some(1024),
        },
    )
    .await
    .map_err(|e| format!("Conductor planning failed: {e}"))?;

    ensure_conductor_not_cancelled(&cancel_registry, &conductor_cancel_session_id).await?;

    // Record conductor planning cost.
    record_cost_internal(
        pool,
        &session_id,
        &conductor_model_id,
        "orchestrator",
        plan_result.cost_usd,
        plan_result.input_tokens,
        plan_result.output_tokens,
    )
    .await;

    emit_event(
        pool,
        &session_id,
        &conductor_model_id,
        "orchestrator",
        "plan_produced",
        &serde_json::json!({"plan_snippet": &plan_result.text[..plan_result.text.len().min(200)]})
            .to_string(),
    )
    .await?;

    // ── 3. Parse plan ─────────────────────────────────────────────────────
    let assignments = parse_conductor_plan(&plan_result.text, &worker_model_ids, &task);

    // ── 4. Execute each worker with their specific directive ──────────────
    let mut worker_results: Vec<ConductorWorkerResult> = Vec::new();
    let mut total_cost = plan_result.cost_usd;

    for (model_id, directive) in &assignments {
        ensure_conductor_not_cancelled(&cancel_registry, &conductor_cancel_session_id).await?;
        emit_event(
            pool,
            &session_id,
            model_id,
            "worker",
            "task_assigned",
            &serde_json::json!({"directive": directive}).to_string(),
        )
        .await?;

        let worker_session_id = format!(
            "conductor:{session_id}:worker:{model_id}:{}",
            Uuid::new_v4()
        );
        let _ = app.emit(
            "conductor:worker_started",
            serde_json::json!({
                "session_id": session_id,
                "worker_session_id": worker_session_id,
                "model_id": model_id,
                "directive": directive,
            }),
        );

        // Gather real source context for this worker from the workspace.
        // Each worker gets up to 12K chars of actual code matched to its directive.
        let file_ctx = if ws.is_empty() {
            String::new()
        } else {
            crate::commands::agent_orchestrator::gather_worker_context_with_lines(
                &ws, directive, 12_000,
            )
            .await
        };

        let worker_system = format!(
            "You are a specialist worker in a Conductor-directed multi-agent session.\n\
             Overall task: {task}\n\
             Workspace: {ws}\n\
             Your specific assignment: {directive}\n\
             Be focused, concrete, and accurate. Do not guess — if you cannot determine \
             something from the source code shown, say so explicitly.\n\
             Reference real file names, line numbers, and function names from the code.\n\n\
             {file_ctx}"
        );

        let worker_system = format!(
            "{worker_system}\n\n## Orchestra Full-Tooling Contract\n\
             The orchestrator is tool-free; you are responsible for real workspace inspection and execution.\n\
             Tool permissions for this run: write_files={worker_allow_write}, run_commands={worker_allow_terminal}, auto_approve_commands={worker_auto_approve_commands}, per_file_confirm={worker_per_file_confirm}.\n\
             Recursion limit for subagent delegation is {recursion_depth_limit}. If you need deeper help, record an agent_note with the exact subagent request rather than guessing.\n\
             Verify claims with read/search/diagnostic tools before relying on memory.\n\
             If writes are enabled and your assignment requires code changes, write the smallest correct files/patches and then validate them with a safe command when terminal access is enabled.\n\
             End with a concise worker report that lists files read, files changed, commands run, validation result, blockers, and whether the orchestrator should request repair."
        );

        let worker_input = AgentLoopInput {
            workspace_path: ws.clone(),
            prompt: directive.clone(),
            model_id: model_id.clone(),
            session_id: worker_session_id.clone(),
            system_prompt: Some(worker_system),
            history: None,
            allow_write: Some(worker_allow_write),
            allow_terminal: Some(worker_allow_terminal),
            auto_approve_commands: Some(worker_auto_approve_commands),
            max_tool_calls: Some(worker_tool_budget),
            continuation_messages: None,
            coe_active: Some(false),
            plan_first: Some(false),
            user_context_hint: None,
            domain_trust_hint: None,
            per_file_confirm: Some(worker_allow_write && worker_per_file_confirm),
            delegation_depth: Some(1),
            max_depth: Some(recursion_depth_limit),
            subagent_model_ids: Some(worker_model_ids.clone()),
        };

        let worker_started = std::time::Instant::now();
        let (
            wr_status,
            wr_output,
            wr_cost,
            wr_latency,
            wr_name,
            wr_tool_calls,
            wr_turns,
            wr_files,
            wr_notes,
            wr_error,
        ) = match execute_agent_loop(
            app.clone(),
            state.clone(),
            inject_state.clone(),
            cancel_registry.clone(),
            ctx_store.clone(),
            tool_state.clone(),
            worker_input,
        )
        .await
        {
            Ok(r) => {
                record_cost_internal(
                    pool,
                    &session_id,
                    model_id,
                    "worker",
                    0.0,
                    r.total_input_tokens.min(u32::MAX as u64) as u32,
                    r.total_output_tokens.min(u32::MAX as u64) as u32,
                )
                .await;
                let name = worker_names
                    .iter()
                    .find(|(id, _)| id == model_id)
                    .map(|(_, name)| name.clone())
                    .unwrap_or_else(|| model_id.clone());
                let status = if r.success { "completed" } else { "failed" }.to_string();
                (
                    status,
                    r.text,
                    0.0,
                    worker_started.elapsed().as_millis() as u64,
                    name,
                    r.tool_calls_made,
                    r.turns_made,
                    r.files_modified,
                    r.key_findings,
                    r.error,
                )
            }
            Err(e) => {
                emit_event(
                    pool,
                    &session_id,
                    model_id,
                    "worker",
                    "task_failed",
                    &serde_json::json!({"error": &e}).to_string(),
                )
                .await?;
                (
                    "failed".to_string(),
                    format!("Worker failed: {e}"),
                    0.0,
                    worker_started.elapsed().as_millis() as u64,
                    model_id.clone(),
                    0,
                    0,
                    Vec::new(),
                    Vec::new(),
                    Some(e),
                )
            }
        };

        total_cost += wr_cost;
        emit_event(
            pool,
            &session_id,
            model_id,
            "worker",
            "task_completed",
            &serde_json::json!({"status": &wr_status, "cost_usd": wr_cost}).to_string(),
        )
        .await?;

        worker_results.push(ConductorWorkerResult {
            session_id: worker_session_id.clone(),
            model_id: model_id.clone(),
            model_name: wr_name,
            directive: directive.clone(),
            output: wr_output,
            status: wr_status,
            cost_usd: wr_cost,
            latency_ms: wr_latency,
            tool_calls_made: wr_tool_calls,
            turns_made: wr_turns,
            files_modified: wr_files,
            key_findings: wr_notes,
            error: wr_error,
        });
    }

    // ── 5. Synthesis turn ─────────────────────────────────────────────────
    // Audit-out pass. The orchestrator remains tool-free here: it evaluates
    // worker evidence and can order one bounded repair pass.
    ensure_conductor_not_cancelled(&cancel_registry, &conductor_cancel_session_id).await?;
    let mut initial_audit = match run_orchestrator_audit(
        pool,
        &session_id,
        &conductor_model_id,
        &task,
        &plan_result.text,
        "initial_audit",
        &worker_results,
        &[],
        &worker_model_ids,
    )
    .await
    {
        Ok(audit) => {
            total_cost += audit.cost_usd;
            audit
        }
        Err(e) => ConductorAuditOutcome {
            accepted: false,
            verdict: format!("Orchestrator audit failed before repair dispatch: {e}"),
            repairs: fallback_repair_assignments(&worker_results, &worker_model_ids, &e),
            cost_usd: 0.0,
        },
    };
    let has_failed_worker = worker_results.iter().any(|w| w.status != "completed");
    let lacks_tool_evidence =
        !worker_results.is_empty() && worker_results.iter().all(|w| w.tool_calls_made == 0);
    if initial_audit.accepted && (has_failed_worker || lacks_tool_evidence) {
        initial_audit.accepted = false;
        let guard_reason = if has_failed_worker {
            "one or more workers failed"
        } else {
            "workers produced no IDE tool-call evidence"
        };
        initial_audit.verdict = format!(
            "{} Backend audit guard rejected acceptance because {guard_reason}.",
            initial_audit.verdict
        );
        initial_audit.repairs =
            fallback_repair_assignments(&worker_results, &worker_model_ids, &initial_audit.verdict);
    }

    emit_event(
        pool,
        &session_id,
        &conductor_model_id,
        "orchestrator",
        "audit_completed",
        &serde_json::json!({
            "phase": "initial_audit",
            "accepted": initial_audit.accepted,
            "verdict": initial_audit.verdict,
            "repair_count": initial_audit.repairs.len()
        })
        .to_string(),
    )
    .await?;
    let _ = app.emit(
        "conductor:audit_completed",
        serde_json::json!({
            "session_id": session_id,
            "phase": "initial_audit",
            "accepted": initial_audit.accepted,
            "verdict": initial_audit.verdict,
            "repair_count": initial_audit.repairs.len(),
        }),
    );

    let mut repair_results: Vec<ConductorWorkerResult> = Vec::new();
    if !initial_audit.accepted {
        if initial_audit.repairs.is_empty() {
            initial_audit.repairs = fallback_repair_assignments(
                &worker_results,
                &worker_model_ids,
                &initial_audit.verdict,
            );
        }

        let repair_limit = worker_model_ids.len().max(1).min(3);
        for repair in initial_audit.repairs.iter().take(repair_limit) {
            ensure_conductor_not_cancelled(&cancel_registry, &conductor_cancel_session_id).await?;
            emit_event(
                pool,
                &session_id,
                &repair.model_id,
                "repair",
                "repair_assigned",
                &serde_json::json!({
                    "reason": repair.reason,
                    "directive": repair.directive
                })
                .to_string(),
            )
            .await?;

            let repair_session_id = format!(
                "conductor:{session_id}:repair:{}:{}",
                repair.model_id,
                Uuid::new_v4()
            );
            let _ = app.emit(
                "conductor:repair_started",
                serde_json::json!({
                    "session_id": session_id,
                    "repair_session_id": repair_session_id,
                    "model_id": repair.model_id,
                    "reason": repair.reason,
                    "directive": repair.directive,
                }),
            );

            let repair_ctx = if ws.is_empty() {
                String::new()
            } else {
                crate::commands::agent_orchestrator::gather_worker_context_with_lines(
                    &ws,
                    &repair.directive,
                    12_000,
                )
                .await
            };

            let repair_system = format!(
                "You are a repair worker in a Conductor-directed Orchestra audit-out pass.\n\
                 Overall task: {task}\n\
                 Workspace: {ws}\n\
                 Audit verdict requiring repair: {verdict}\n\
                 Repair reason: {reason}\n\
                 Your specific repair assignment: {directive}\n\n\
                 Use the real IDE tools available to you. Verify before changing files, make the \
                 smallest correct fix, and validate with a safe command when terminal access is enabled. \
                 End with a concise repair report listing files read, files changed, commands run, \
                 validation result, and any remaining blockers.\n\n\
                 Tool permissions for this run: write_files={worker_allow_write}, \
                 run_commands={worker_allow_terminal}, auto_approve_commands={worker_auto_approve_commands}, per_file_confirm={worker_per_file_confirm}.\n\
                 Recursion limit for future subagent delegation is {recursion_depth_limit}; direct \
                 recursive subagents are not exposed in this build yet, so do not pretend delegation occurred.\n\n\
                 {repair_ctx}",
                verdict = initial_audit.verdict,
                reason = repair.reason,
                directive = repair.directive
            );

            let repair_input = AgentLoopInput {
                workspace_path: ws.clone(),
                prompt: repair.directive.clone(),
                model_id: repair.model_id.clone(),
                session_id: repair_session_id.clone(),
                system_prompt: Some(repair_system),
                history: None,
                allow_write: Some(worker_allow_write),
                allow_terminal: Some(worker_allow_terminal),
                auto_approve_commands: Some(worker_auto_approve_commands),
                max_tool_calls: Some(worker_tool_budget),
                continuation_messages: None,
                coe_active: Some(false),
                plan_first: Some(false),
                user_context_hint: None,
                domain_trust_hint: None,
                per_file_confirm: Some(worker_allow_write && worker_per_file_confirm),
                delegation_depth: Some(1),
                max_depth: Some(recursion_depth_limit),
                subagent_model_ids: Some(worker_model_ids.clone()),
            };

            let repair_started = std::time::Instant::now();
            let (
                rr_status,
                rr_output,
                rr_cost,
                rr_latency,
                rr_name,
                rr_tool_calls,
                rr_turns,
                rr_files,
                rr_notes,
                rr_error,
            ) = match execute_agent_loop(
                app.clone(),
                state.clone(),
                inject_state.clone(),
                cancel_registry.clone(),
                ctx_store.clone(),
                tool_state.clone(),
                repair_input,
            )
            .await
            {
                Ok(r) => {
                    record_cost_internal(
                        pool,
                        &session_id,
                        &repair.model_id,
                        "repair",
                        0.0,
                        r.total_input_tokens.min(u32::MAX as u64) as u32,
                        r.total_output_tokens.min(u32::MAX as u64) as u32,
                    )
                    .await;
                    let name = worker_names
                        .iter()
                        .find(|(id, _)| id == &repair.model_id)
                        .map(|(_, name)| name.clone())
                        .unwrap_or_else(|| repair.model_id.clone());
                    let status = if r.success { "completed" } else { "failed" }.to_string();
                    (
                        status,
                        r.text,
                        0.0,
                        repair_started.elapsed().as_millis() as u64,
                        name,
                        r.tool_calls_made,
                        r.turns_made,
                        r.files_modified,
                        r.key_findings,
                        r.error,
                    )
                }
                Err(e) => {
                    emit_event(
                        pool,
                        &session_id,
                        &repair.model_id,
                        "repair",
                        "repair_failed",
                        &serde_json::json!({"error": &e}).to_string(),
                    )
                    .await?;
                    (
                        "failed".to_string(),
                        format!("Repair worker failed: {e}"),
                        0.0,
                        repair_started.elapsed().as_millis() as u64,
                        repair.model_id.clone(),
                        0,
                        0,
                        Vec::new(),
                        Vec::new(),
                        Some(e),
                    )
                }
            };

            total_cost += rr_cost;
            emit_event(
                pool,
                &session_id,
                &repair.model_id,
                "repair",
                "repair_completed",
                &serde_json::json!({"status": &rr_status, "cost_usd": rr_cost}).to_string(),
            )
            .await?;

            repair_results.push(ConductorWorkerResult {
                session_id: repair_session_id.clone(),
                model_id: repair.model_id.clone(),
                model_name: rr_name,
                directive: repair.directive.clone(),
                output: rr_output,
                status: rr_status,
                cost_usd: rr_cost,
                latency_ms: rr_latency,
                tool_calls_made: rr_tool_calls,
                turns_made: rr_turns,
                files_modified: rr_files,
                key_findings: rr_notes,
                error: rr_error,
            });
        }
    }

    ensure_conductor_not_cancelled(&cancel_registry, &conductor_cancel_session_id).await?;
    let final_audit = if repair_results.is_empty() {
        initial_audit.clone()
    } else {
        match run_orchestrator_audit(
            pool,
            &session_id,
            &conductor_model_id,
            &task,
            &plan_result.text,
            "final_audit",
            &worker_results,
            &repair_results,
            &worker_model_ids,
        )
        .await
        {
            Ok(audit) => {
                total_cost += audit.cost_usd;
                audit
            }
            Err(e) => ConductorAuditOutcome {
                accepted: false,
                verdict: format!("Final orchestrator audit failed after repair pass: {e}"),
                repairs: Vec::new(),
                cost_usd: 0.0,
            },
        }
    };

    emit_event(
        pool,
        &session_id,
        &conductor_model_id,
        "orchestrator",
        "final_audit_completed",
        &serde_json::json!({
            "accepted": final_audit.accepted,
            "verdict": final_audit.verdict,
            "repair_count": repair_results.len()
        })
        .to_string(),
    )
    .await?;
    let _ = app.emit(
        "conductor:audit_completed",
        serde_json::json!({
            "session_id": session_id,
            "phase": "final_audit",
            "accepted": final_audit.accepted,
            "verdict": final_audit.verdict,
            "repair_count": repair_results.len(),
        }),
    );

    ensure_conductor_not_cancelled(&cancel_registry, &conductor_cancel_session_id).await?;
    let synthesis_goal = extract_synthesis_goal(&plan_result.text);
    let worker_block = build_conductor_result_block(&worker_results, &repair_results);

    let synthesis_result = crate::commands::model_completion::complete(pool,
        crate::commands::model_completion::CompletionRequest {
            model_id: conductor_model_id.clone(),
            system: "You are a tool-free Conductor synthesizing full-tooling worker evidence into a final coherent answer. \
                     Include whether the audit accepted the work, whether repair was needed, and any remaining blocker. \
                     Be comprehensive, eliminate redundancy, and structure clearly.".to_string(),
            user: format!(
                "Synthesis goal: {synthesis_goal}\n\n\
                 Final audit accepted: {accepted}\n\
                 Final audit verdict: {verdict}\n\
                 Worker and repair outputs:{worker_block}",
                accepted = final_audit.accepted,
                verdict = final_audit.verdict
            ),
            max_tokens: Some(4096),
        }
    ).await;

    ensure_conductor_not_cancelled(&cancel_registry, &conductor_cancel_session_id).await?;
    let (synthesis_text, synthesis_cost) = match synthesis_result {
        Ok(r) => {
            record_cost_internal(
                pool,
                &session_id,
                &conductor_model_id,
                "orchestrator",
                r.cost_usd,
                r.input_tokens,
                r.output_tokens,
            )
            .await;
            total_cost += r.cost_usd;
            (r.text, r.cost_usd)
        }
        Err(e) => (format!("Synthesis failed: {e}"), 0.0),
    };
    let _ = synthesis_cost;

    // ── 6. Complete session ───────────────────────────────────────────────
    emit_event(
        pool,
        &session_id,
        &conductor_model_id,
        "orchestrator",
        "session_complete",
        &serde_json::json!({
            "total_cost_usd": total_cost,
            "audit_accepted": final_audit.accepted,
            "repair_count": repair_results.len()
        })
        .to_string(),
    )
    .await?;

    let all_ok = worker_results
        .iter()
        .chain(repair_results.iter())
        .all(|w| w.status == "completed");
    let final_status = if all_ok && final_audit.accepted {
        "completed"
    } else {
        "degraded"
    };
    let completed_ts = now_utc();
    sqlx::query!(
        "UPDATE conductor_sessions SET status = ?, completed_at = ? WHERE id = ?",
        final_status,
        completed_ts,
        session_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error completing session: {e}"))?;

    Ok(ConductorSessionResult {
        session_id,
        plan: plan_result.text,
        worker_results,
        audit_verdict: final_audit.verdict,
        audit_accepted: final_audit.accepted,
        repair_results,
        synthesis: synthesis_text,
        total_cost_usd: total_cost,
        status: final_status.to_string(),
    })
}

// ── Helpers for execute_conductor_session ─────────────────────────────────────

async fn ensure_execute_conductor_model_capable(
    pool: &SqlitePool,
    model_id: &str,
) -> Result<(), String> {
    let display_name: String =
        sqlx::query_scalar("SELECT display_name FROM models WHERE id = ? LIMIT 1")
            .bind(model_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("DB error reading conductor model: {e}"))?
            .ok_or_else(|| format!("Conductor model not found: {model_id}"))?;

    let badges = crate::score_store::get_all_active_badges().await;
    if badges
        .get(model_id)
        .map(|items| items.iter().any(|badge| badge == "conductor"))
        .unwrap_or(false)
    {
        return Ok(());
    }

    if crate::commands::benchmark_metrics::model_has_conductor_capability(pool, model_id).await? {
        return Ok(());
    }

    Err(format!(
        "Model '{display_name}' is not Conductor-qualified. Choose a model with a Colosseum conductor badge, backend can_orchestrate evidence, refreshed benchmark evidence, or a known conductor-grade family with enough context."
    ))
}

async fn future_worker_names(pool: &SqlitePool, model_ids: &[String]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for id in model_ids {
        let name: String =
            sqlx::query_scalar("SELECT display_name FROM models WHERE id = ? LIMIT 1")
                .bind(id)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten()
                .unwrap_or_else(|| id.clone());
        out.push((id.clone(), name));
    }
    out
}

fn parse_conductor_plan(raw: &str, worker_ids: &[String], task: &str) -> Vec<(String, String)> {
    // Try to extract JSON from the conductor's plan output.
    let json_candidate = if let Some(start) = raw.find('{') {
        let mut depth = 0i32;
        let mut end = start;
        for (i, ch) in raw[start..].char_indices() {
            if ch == '{' {
                depth += 1;
            }
            if ch == '}' {
                depth -= 1;
                if depth == 0 {
                    end = start + i + 1;
                    break;
                }
            }
        }
        &raw[start..end]
    } else {
        raw
    };

    let assignments: Vec<(String, String)> =
        serde_json::from_str::<serde_json::Value>(json_candidate)
            .ok()
            .and_then(|v| v["assignments"].as_array().cloned())
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| {
                        let id = a["model_id"].as_str()?.to_string();
                        let dir = a["directive"].as_str()?.to_string();
                        // Only accept assignments to known workers.
                        if worker_ids.contains(&id) {
                            Some((id, dir))
                        } else {
                            None
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();

    // Fallback: if no valid assignments, still give each worker a concrete,
    // tool-oriented directive. The old generic "analyze and report" fallback
    // made Orchestra look busy while producing no files or actionable work.
    if assignments.is_empty() {
        let task_preview = crate::text_utils::truncate_chars(task, 1200);
        worker_ids
            .iter()
            .map(|id| {
                (
                    id.clone(),
                    format!(
                        "Conductor planning did not produce valid worker JSON. Use your tools to inspect the workspace and make concrete progress on this user task:\n\
                         {task_preview}\n\n\
                         Start by reading ROADMAP.md and TASK_LIST.md if they exist. Identify the next implementable item, make the smallest correct file changes when writes are enabled, validate with a safe command when terminal access is enabled, and report files changed, commands run, validation result, and blockers."
                    ),
                )
            })
            .collect()
    } else {
        assignments
    }
}

fn extract_synthesis_goal(plan_text: &str) -> String {
    serde_json::from_str::<serde_json::Value>(plan_text)
        .ok()
        .and_then(|v| v["synthesis_goal"].as_str().map(str::to_string))
        .unwrap_or_else(|| "Synthesize all worker outputs into a unified final answer.".to_string())
}

async fn run_orchestrator_audit(
    pool: &SqlitePool,
    session_id: &str,
    conductor_model_id: &str,
    task: &str,
    plan_text: &str,
    phase: &str,
    worker_results: &[ConductorWorkerResult],
    repair_results: &[ConductorWorkerResult],
    worker_ids: &[String],
) -> Result<ConductorAuditOutcome, String> {
    let evidence_block = build_conductor_result_block(worker_results, repair_results);
    let worker_list = worker_ids.join(", ");
    let audit_result = crate::commands::model_completion::complete(
        pool,
        crate::commands::model_completion::CompletionRequest {
            model_id: conductor_model_id.to_string(),
            system: format!(
                "You are the tool-free final auditor for an IDE Orchestra session.\n\
                 You may plan, evaluate evidence, and order repairs, but you must not claim direct tool use.\n\
                 Available repair worker model_ids: {worker_list}\n\n\
                 Output ONLY JSON with this exact shape:\n\
                 {{\"accepted\": true|false, \"verdict\": \"concise evidence-based verdict\", \
                 \"repairs\": [{{\"model_id\": \"<worker model_id>\", \"reason\": \"why repair is needed\", \
                 \"directive\": \"specific repair instruction\"}}]}}\n\n\
                 Set accepted=true only when the worker evidence proves the task is complete and validated. \
                 If any worker failed, validation is missing, or files/commands are needed, set accepted=false \
                 and include repair directives that use only the available worker model_ids."
            ),
            user: format!(
                "Phase: {phase}\n\
                 Original task:\n{task}\n\n\
                 Conductor plan:\n{plan}\n\n\
                 Worker and repair evidence:\n{evidence}",
                plan = crate::text_utils::truncate_chars(plan_text, 4000),
                evidence = evidence_block
            ),
            max_tokens: Some(2048),
        },
    )
    .await
    .map_err(|e| format!("Conductor {phase} failed: {e}"))?;

    record_cost_internal(
        pool,
        session_id,
        conductor_model_id,
        "orchestrator",
        audit_result.cost_usd,
        audit_result.input_tokens,
        audit_result.output_tokens,
    )
    .await;

    Ok(parse_conductor_audit(
        &audit_result.text,
        worker_ids,
        audit_result.cost_usd,
    ))
}

fn parse_conductor_audit(raw: &str, worker_ids: &[String], cost_usd: f64) -> ConductorAuditOutcome {
    let Some(json_candidate) = extract_json_object(raw) else {
        return ConductorAuditOutcome {
            accepted: false,
            verdict: format!(
                "Audit output was not valid JSON: {}",
                crate::text_utils::truncate_chars(raw.trim(), 1000)
            ),
            repairs: Vec::new(),
            cost_usd,
        };
    };

    let Ok(value) = serde_json::from_str::<serde_json::Value>(json_candidate) else {
        return ConductorAuditOutcome {
            accepted: false,
            verdict: format!(
                "Audit JSON could not be parsed: {}",
                crate::text_utils::truncate_chars(raw.trim(), 1000)
            ),
            repairs: Vec::new(),
            cost_usd,
        };
    };

    let accepted = value["accepted"].as_bool().unwrap_or(false);
    let verdict = value["verdict"]
        .as_str()
        .or_else(|| value["summary"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if accepted {
                "Orchestrator accepted the worker evidence.".to_string()
            } else {
                "Orchestrator rejected the worker evidence without a detailed verdict.".to_string()
            }
        });

    let repairs = value["repairs"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let model_id = item["model_id"].as_str()?.trim().to_string();
                    if !worker_ids.contains(&model_id) {
                        return None;
                    }
                    let directive = item["directive"]
                        .as_str()
                        .or_else(|| item["repair_directive"].as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if directive.is_empty() {
                        return None;
                    }
                    let reason = item["reason"]
                        .as_str()
                        .unwrap_or("Orchestrator requested a repair.")
                        .trim()
                        .to_string();
                    Some(ConductorRepairAssignment {
                        model_id,
                        directive,
                        reason,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    ConductorAuditOutcome {
        accepted,
        verdict,
        repairs,
        cost_usd,
    }
}

fn extract_json_object(raw: &str) -> Option<&str> {
    let start = raw.find('{')?;
    let mut depth = 0i32;
    for (i, ch) in raw[start..].char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    let end = start + i + 1;
                    return Some(&raw[start..end]);
                }
            }
            _ => {}
        }
    }
    None
}

fn fallback_repair_assignments(
    worker_results: &[ConductorWorkerResult],
    worker_ids: &[String],
    reason: &str,
) -> Vec<ConductorRepairAssignment> {
    if worker_ids.is_empty() {
        return Vec::new();
    }

    let mut selected: Vec<String> = worker_results
        .iter()
        .filter(|wr| wr.status != "completed")
        .map(|wr| wr.model_id.clone())
        .filter(|id| worker_ids.contains(id))
        .collect();
    if selected.is_empty() {
        selected.push(worker_ids[0].clone());
    }
    selected.sort();
    selected.dedup();

    let clipped_reason = crate::text_utils::truncate_chars(reason.trim(), 500).to_string();
    selected
        .into_iter()
        .take(1)
        .map(|model_id| ConductorRepairAssignment {
            model_id,
            reason: clipped_reason.clone(),
            directive: format!(
                "Repair the Orchestra audit issue: {clipped_reason}. Re-read the relevant files, \
                 make the smallest correct change if file writes are enabled, run validation if \
                 terminal access is enabled, and report any remaining blocker."
            ),
        })
        .collect()
}

fn build_conductor_result_block(
    worker_results: &[ConductorWorkerResult],
    repair_results: &[ConductorWorkerResult],
) -> String {
    fn format_result(kind: &str, wr: &ConductorWorkerResult) -> String {
        let out = crate::text_utils::truncate_chars(&wr.output, 2000);
        let files = if wr.files_modified.is_empty() {
            "none".to_string()
        } else {
            wr.files_modified.join(", ")
        };
        let notes = if wr.key_findings.is_empty() {
            "none".to_string()
        } else {
            crate::text_utils::truncate_chars(&wr.key_findings.join(" | "), 1000).to_string()
        };
        let error = wr.error.as_deref().unwrap_or("none");
        format!(
            "\n\n## {kind}: {} ({})\n\
             Status: {}\n\
             Tools: {} call(s), {} turn(s)\n\
             Files modified: {files}\n\
             Findings: {notes}\n\
             Error: {error}\n\
             Directive: {}\n\
             Output:\n{}",
            wr.model_name,
            wr.model_id,
            wr.status,
            wr.tool_calls_made,
            wr.turns_made,
            wr.directive,
            out
        )
    }

    let mut block = String::new();
    for wr in worker_results {
        block.push_str(&format_result("Worker", wr));
    }
    for wr in repair_results {
        block.push_str(&format_result("Repair", wr));
    }
    if block.is_empty() {
        "(no worker evidence)".to_string()
    } else {
        block
    }
}

async fn record_cost_internal(
    pool: &SqlitePool,
    session_id: &str,
    model_id: &str,
    role: &str,
    cost_usd: f64,
    input_tokens: u32,
    output_tokens: u32,
) {
    let detail = serde_json::json!({
        "cost_usd": cost_usd,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "role": role,
    })
    .to_string();
    let _ = emit_event(pool, session_id, model_id, role, "cost_recorded", &detail).await;
}
