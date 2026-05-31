// swarm_observatory.rs — Phase 10: Swarm Observatory
//
// "Without visibility you end up in the wild west."
//
// Seven read-only commands that make the entire governance layer visible to
// operators in real time. No new migrations — reads from tables already built
// in Phases 9, 9B, and 9C. No side effects of any kind.
//
// Command inventory:
//   observatory_conductor_tree      — Full session hierarchy with depth/status/budget/lease counts
//   observatory_agent_lineage       — Spawn chain + event summary for a single session
//   observatory_budget_heatmap      — Cost distribution with heat levels (cool/warm/hot/critical)
//   observatory_execution_dag       — Task flow as directed graph extracted from conductor_events
//   observatory_audit_timeline      — Ordered event log for compliance replay
//   observatory_bottleneck_analysis — Active failure surface scan
//   observatory_live_summary        — Single aggregated dashboard feed
//
// Build dependencies (all met before this phase):
//   Phase 9  — conductor_sessions, conductor_events (migrations 0245–0246)
//   Phase 9B — conductor_worker_leases, conductor_p2p_federation, governance cols on sessions
//              (migrations 0251–0253)
//   Phase 9C — conductor_session_checkpoints, estimated_total_cost_usd col (migration 0254)
//   Phase 6  — file_reservations (migration 0127)
//
// Architectural invariants:
//   - &*state.pool (PoolSlot deref pattern — never &state.pool)
//   - TEXT PRIMARY KEY columns return Option<String> → .unwrap_or_default()
//   - now_utc() bound to a let before any sqlx! macro params
//   - Complex GROUP BY / window queries use query_as::<_, T>() with runtime strings
//     (sqlx compile-time macros cannot infer COUNT/MAX alias types in all cases)
//   - Zero writes — every function is SELECT only

use crate::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::State;

fn now_utc() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

// ═══════════════════════════════════════════════════════════════════════════
// Internal FromRow helpers (not exposed to the frontend)
// ═══════════════════════════════════════════════════════════════════════════

#[derive(sqlx::FromRow)]
struct SessionRow {
    id: Option<String>,
    parent_session_id: Option<String>,
    actual_depth: i64,
    orchestrator_model_id: String,
    status: String,
    max_token_budget_usd: f64,
    estimated_total_cost_usd: f64,
    resource_pressure_mode: String,
    created_at: String,
}

#[derive(sqlx::FromRow)]
struct LeaseCountRow {
    session_id: String,
    active_cnt: i64,
    zombie_cnt: i64,
}

#[derive(sqlx::FromRow)]
struct LastEventRow {
    session_id: String,
    last_at: Option<String>,
}

#[derive(sqlx::FromRow)]
struct EventTypeCountRow {
    event_type: String,
    cnt: i64,
}

#[derive(sqlx::FromRow)]
struct EventRow {
    id: Option<String>,
    session_id: String,
    worker_model_id: String,
    event_type: String,
    detail_json: String,
    occurred_at: String,
}

#[derive(sqlx::FromRow)]
struct CheckpointRow {
    id: Option<String>,
    checkpoint_reason: String,
    created_at: String,
}

#[derive(sqlx::FromRow)]
struct FederationIdRow {
    id: Option<String>,
}

#[derive(sqlx::FromRow)]
struct ZombieLeaseRow {
    id: Option<String>,
    session_id: String,
    worker_model_id: String,
    lease_expires_at: String,
    stall_count: i64,
}

#[derive(sqlx::FromRow)]
struct StaleReservationRow {
    id: i64,
    session_id: String,
    file_path: String,
    claimed_at: String,
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. observatory_conductor_tree
// ═══════════════════════════════════════════════════════════════════════════

/// One node per Conductor session. Returns the full tree (or a subtree rooted
/// at `root_session_id`). Enriched with active/zombie lease counts and the
/// last event timestamp so the UI can show "when was this session last alive."
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ConductorTreeNode {
    pub session_id: String,
    pub parent_session_id: Option<String>,
    pub depth: i64,
    /// orchestrator_model_id — the model driving this session
    pub role: String,
    pub status: String,
    pub budget_usd: f64,
    pub spent_usd: f64,
    pub budget_pct: f64,
    pub active_leases: i64,
    pub zombie_leases: i64,
    pub pressure_mode: String,
    pub created_at: String,
    pub last_event_at: Option<String>,
}

#[tauri::command]
pub async fn observatory_conductor_tree(
    state: State<'_, AppState>,
    root_session_id: Option<String>,
) -> Result<Vec<ConductorTreeNode>, String> {
    let pool = &*state.pool;

    // ── Fetch sessions ────────────────────────────────────────────────────
    let sessions: Vec<SessionRow> = if let Some(ref root) = root_session_id {
        sqlx::query_as::<_, SessionRow>(
            "SELECT id, parent_session_id, actual_depth, orchestrator_model_id, status,
                    max_token_budget_usd, estimated_total_cost_usd, resource_pressure_mode,
                    created_at
             FROM conductor_sessions
             WHERE id = ?1 OR parent_session_id = ?1
             ORDER BY actual_depth ASC, created_at ASC",
        )
        .bind(root)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("conductor_tree sessions: {e}"))?
    } else {
        sqlx::query_as::<_, SessionRow>(
            "SELECT id, parent_session_id, actual_depth, orchestrator_model_id, status,
                    max_token_budget_usd, estimated_total_cost_usd, resource_pressure_mode,
                    created_at
             FROM conductor_sessions
             ORDER BY actual_depth ASC, created_at ASC",
        )
        .fetch_all(pool)
        .await
        .map_err(|e| format!("conductor_tree sessions: {e}"))?
    };

    // ── Lease counts per session ──────────────────────────────────────────
    // COUNT(CASE WHEN ...) always returns INTEGER (0 when no rows match), never NULL.
    let lease_counts: Vec<LeaseCountRow> = sqlx::query_as::<_, LeaseCountRow>(
        "SELECT session_id,
                COUNT(CASE WHEN status = 'active'                     THEN 1 END) AS active_cnt,
                COUNT(CASE WHEN status IN ('stalled','expired')        THEN 1 END) AS zombie_cnt
         FROM conductor_worker_leases
         GROUP BY session_id",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("conductor_tree leases: {e}"))?;

    // ── Last event per session ────────────────────────────────────────────
    let last_events: Vec<LastEventRow> = sqlx::query_as::<_, LastEventRow>(
        "SELECT session_id, MAX(occurred_at) AS last_at
         FROM conductor_events
         GROUP BY session_id",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("conductor_tree last_events: {e}"))?;

    // ── Build lookup maps ─────────────────────────────────────────────────
    let mut lease_map: std::collections::HashMap<String, (i64, i64)> =
        std::collections::HashMap::new();
    for row in &lease_counts {
        lease_map.insert(row.session_id.clone(), (row.active_cnt, row.zombie_cnt));
    }

    let mut event_map: std::collections::HashMap<String, Option<String>> =
        std::collections::HashMap::new();
    for row in &last_events {
        event_map.insert(row.session_id.clone(), row.last_at.clone());
    }

    // ── Assemble output ───────────────────────────────────────────────────
    let nodes = sessions
        .into_iter()
        .map(|s| {
            let sid = s.id.unwrap_or_default();
            let (active_leases, zombie_leases) = lease_map.get(&sid).copied().unwrap_or((0, 0));
            let last_event_at = event_map.get(&sid).and_then(|v| v.clone());
            let budget_pct = if s.max_token_budget_usd > 0.0 {
                (s.estimated_total_cost_usd / s.max_token_budget_usd) * 100.0
            } else {
                0.0
            };
            ConductorTreeNode {
                session_id: sid,
                parent_session_id: s.parent_session_id,
                depth: s.actual_depth,
                role: s.orchestrator_model_id,
                status: s.status,
                budget_usd: s.max_token_budget_usd,
                spent_usd: s.estimated_total_cost_usd,
                budget_pct,
                active_leases,
                zombie_leases,
                pressure_mode: s.resource_pressure_mode,
                created_at: s.created_at,
                last_event_at,
            }
        })
        .collect();

    Ok(nodes)
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. observatory_agent_lineage
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct EventTypeSummary {
    pub event_type: String,
    pub count: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CheckpointBrief {
    pub checkpoint_id: String,
    pub reason: String,
    pub created_at: String,
}

/// Full lineage of a single session: who created it, what events it generated,
/// what checkpoints it has, and how it resolved.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AgentLineage {
    pub session_id: String,
    pub parent_session_id: Option<String>,
    pub depth: i64,
    /// orchestrator_model_id
    pub role: String,
    pub status: String,
    pub task_description: String,
    pub total_events: i64,
    pub event_summary: Vec<EventTypeSummary>,
    pub checkpoints: Vec<CheckpointBrief>,
    /// The last event_type before the session reached terminal status
    pub final_outcome: Option<String>,
    pub created_at: String,
    pub completed_at: Option<String>,
}

#[derive(sqlx::FromRow)]
struct SessionDetailRow {
    id: Option<String>,
    parent_session_id: Option<String>,
    actual_depth: i64,
    orchestrator_model_id: String,
    status: String,
    task_description: String,
    created_at: String,
    completed_at: Option<String>,
}

#[tauri::command]
pub async fn observatory_agent_lineage(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<AgentLineage, String> {
    let pool = &*state.pool;

    // ── Session base row ──────────────────────────────────────────────────
    let session = sqlx::query_as::<_, SessionDetailRow>(
        "SELECT id, parent_session_id, actual_depth, orchestrator_model_id, status,
                task_description, created_at, completed_at
         FROM conductor_sessions WHERE id = ?",
    )
    .bind(&session_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("lineage session: {e}"))?
    .ok_or_else(|| format!("session not found: {session_id}"))?;

    // ── Total event count ─────────────────────────────────────────────────
    let total_events = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_events WHERE session_id = ?",
        session_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("lineage event count: {e}"))?
    .cnt;

    // ── Event type summary ────────────────────────────────────────────────
    let event_rows: Vec<EventTypeCountRow> = sqlx::query_as::<_, EventTypeCountRow>(
        "SELECT event_type, COUNT(*) AS cnt
         FROM conductor_events
         WHERE session_id = ?
         GROUP BY event_type
         ORDER BY cnt DESC",
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("lineage event types: {e}"))?;

    let event_summary = event_rows
        .into_iter()
        .map(|r| EventTypeSummary {
            event_type: r.event_type,
            count: r.cnt,
        })
        .collect();

    // ── Checkpoints ───────────────────────────────────────────────────────
    let checkpoint_rows: Vec<CheckpointRow> = sqlx::query_as::<_, CheckpointRow>(
        "SELECT id, checkpoint_reason, created_at
         FROM conductor_session_checkpoints
         WHERE session_id = ?
         ORDER BY created_at ASC",
    )
    .bind(&session_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("lineage checkpoints: {e}"))?;

    let checkpoints = checkpoint_rows
        .into_iter()
        .map(|r| CheckpointBrief {
            checkpoint_id: r.id.unwrap_or_default(),
            reason: r.checkpoint_reason,
            created_at: r.created_at,
        })
        .collect();

    // ── Final outcome: last event_type before terminal status ────────────
    // Use a dedicated struct — cannot reuse EventTypeCountRow (cnt is i64,
    // not TEXT), and cannot alias occurred_at to cnt (type mismatch at runtime).
    #[derive(sqlx::FromRow)]
    struct LastEventTypeRow {
        event_type: String,
    }

    let final_outcome = if session.status == "completed" || session.status == "aborted" {
        sqlx::query_as::<_, LastEventTypeRow>(
            "SELECT event_type
             FROM conductor_events
             WHERE session_id = ?
             ORDER BY occurred_at DESC
             LIMIT 1",
        )
        .bind(&session_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("lineage final_outcome: {e}"))?
        .map(|r| r.event_type)
    } else {
        None
    };

    Ok(AgentLineage {
        session_id: session.id.unwrap_or_default(),
        parent_session_id: session.parent_session_id,
        depth: session.actual_depth,
        role: session.orchestrator_model_id,
        status: session.status,
        task_description: session.task_description,
        total_events,
        event_summary,
        checkpoints,
        final_outcome,
        created_at: session.created_at,
        completed_at: session.completed_at,
    })
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. observatory_budget_heatmap
// ═══════════════════════════════════════════════════════════════════════════

/// One node per session showing budget consumption and heat level.
/// Heat: cool (<50%) / warm (50–74%) / hot (75–94%) / critical (≥95%).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BudgetHeatNode {
    pub session_id: String,
    pub depth: i64,
    pub role: String,
    pub status: String,
    pub budget_usd: f64,
    pub spent_usd: f64,
    pub budget_pct: f64,
    pub heat: String,
}

fn heat_level(pct: f64) -> &'static str {
    if pct >= 95.0 {
        "critical"
    } else if pct >= 75.0 {
        "hot"
    } else if pct >= 50.0 {
        "warm"
    } else {
        "cool"
    }
}

#[tauri::command]
pub async fn observatory_budget_heatmap(
    state: State<'_, AppState>,
    root_session_id: Option<String>,
) -> Result<Vec<BudgetHeatNode>, String> {
    let pool = &*state.pool;

    let sessions: Vec<SessionRow> = if let Some(ref root) = root_session_id {
        sqlx::query_as::<_, SessionRow>(
            "SELECT id, parent_session_id, actual_depth, orchestrator_model_id, status,
                    max_token_budget_usd, estimated_total_cost_usd, resource_pressure_mode,
                    created_at
             FROM conductor_sessions
             WHERE id = ?1 OR parent_session_id = ?1
             ORDER BY estimated_total_cost_usd DESC",
        )
        .bind(root)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("heatmap sessions: {e}"))?
    } else {
        sqlx::query_as::<_, SessionRow>(
            "SELECT id, parent_session_id, actual_depth, orchestrator_model_id, status,
                    max_token_budget_usd, estimated_total_cost_usd, resource_pressure_mode,
                    created_at
             FROM conductor_sessions
             ORDER BY estimated_total_cost_usd DESC",
        )
        .fetch_all(pool)
        .await
        .map_err(|e| format!("heatmap sessions: {e}"))?
    };

    let nodes = sessions
        .into_iter()
        .map(|s| {
            let budget_pct = if s.max_token_budget_usd > 0.0 {
                (s.estimated_total_cost_usd / s.max_token_budget_usd) * 100.0
            } else {
                0.0
            };
            BudgetHeatNode {
                session_id: s.id.unwrap_or_default(),
                depth: s.actual_depth,
                role: s.orchestrator_model_id,
                status: s.status,
                budget_usd: s.max_token_budget_usd,
                spent_usd: s.estimated_total_cost_usd,
                budget_pct,
                heat: heat_level(budget_pct).to_string(),
            }
        })
        .collect();

    Ok(nodes)
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. observatory_execution_dag
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DagNode {
    pub id: String,
    pub event_type: String,
    pub actor_id: String,
    /// First 200 chars of detail_json — enough for a tooltip
    pub label: String,
    pub timestamp: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DagEdge {
    pub from_id: String,
    pub to_id: String,
}

/// Task flow for a session rendered as a directed graph. Events are ordered
/// by `occurred_at`; each node's edge points to the next event in sequence,
/// producing a linear chain (the simplest valid DAG for a single session).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ExecutionDag {
    pub session_id: String,
    pub nodes: Vec<DagNode>,
    pub edges: Vec<DagEdge>,
    pub truncated: bool,
}

#[tauri::command]
pub async fn observatory_execution_dag(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<i64>,
) -> Result<ExecutionDag, String> {
    let pool = &*state.pool;
    let cap: i64 = limit.unwrap_or(200).min(1000);

    let events: Vec<EventRow> = sqlx::query_as::<_, EventRow>(
        "SELECT id, session_id, worker_model_id, event_type, detail_json, occurred_at
         FROM conductor_events
         WHERE session_id = ?
         ORDER BY occurred_at ASC
         LIMIT ?",
    )
    .bind(&session_id)
    .bind(cap)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("dag events: {e}"))?;

    // Count total to detect truncation
    let total = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_events WHERE session_id = ?",
        session_id
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("dag count: {e}"))?
    .cnt;

    let truncated = total > cap;

    let nodes: Vec<DagNode> = events
        .iter()
        .map(|e| {
            let label: String = e.detail_json.chars().take(200).collect();
            DagNode {
                id: e.id.clone().unwrap_or_default(),
                event_type: e.event_type.clone(),
                actor_id: e.worker_model_id.clone(),
                label,
                timestamp: e.occurred_at.clone(),
            }
        })
        .collect();

    let edges: Vec<DagEdge> = nodes
        .windows(2)
        .map(|pair| DagEdge {
            from_id: pair[0].id.clone(),
            to_id: pair[1].id.clone(),
        })
        .collect();

    Ok(ExecutionDag {
        session_id,
        nodes,
        edges,
        truncated,
    })
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. observatory_audit_timeline
// ═══════════════════════════════════════════════════════════════════════════

/// One entry per conductor_events row. Designed for compliance replay: an
/// auditor selects a session and scrolls the complete ordered event log.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditTimelineEntry {
    pub event_id: String,
    pub session_id: String,
    pub event_type: String,
    pub actor_id: String,
    pub payload_summary: String,
    pub occurred_at: String,
}

#[tauri::command]
pub async fn observatory_audit_timeline(
    state: State<'_, AppState>,
    session_id: Option<String>,
    event_type_filter: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<AuditTimelineEntry>, String> {
    let pool = &*state.pool;
    let cap: i64 = limit.unwrap_or(500).min(2000);

    // Build a dynamic query based on the optional filters.
    // Using runtime strings so filter combinations don't need separate
    // compile-time query! branches that can't unify.
    let mut sql = String::from(
        "SELECT id, session_id, worker_model_id, event_type, detail_json, occurred_at
         FROM conductor_events
         WHERE 1=1",
    );
    let mut binds: Vec<String> = Vec::new();

    if let Some(ref sid) = session_id {
        sql.push_str(" AND session_id = ?");
        binds.push(sid.clone());
    }
    if let Some(ref et) = event_type_filter {
        sql.push_str(" AND event_type = ?");
        binds.push(et.clone());
    }
    sql.push_str(&format!(" ORDER BY occurred_at ASC LIMIT {cap}"));

    let mut query = sqlx::query_as::<_, EventRow>(&sql);
    for b in &binds {
        query = query.bind(b);
    }

    let events = query
        .fetch_all(pool)
        .await
        .map_err(|e| format!("audit_timeline: {e}"))?;

    let entries = events
        .into_iter()
        .map(|e| {
            let payload_summary: String = e.detail_json.chars().take(200).collect();
            AuditTimelineEntry {
                event_id: e.id.unwrap_or_default(),
                session_id: e.session_id,
                event_type: e.event_type,
                actor_id: e.worker_model_id,
                payload_summary,
                occurred_at: e.occurred_at,
            }
        })
        .collect();

    Ok(entries)
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. observatory_bottleneck_analysis
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ZombieWorker {
    pub lease_id: String,
    pub session_id: String,
    pub model_id: String,
    pub lease_expires_at: String,
    pub stall_count: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StaleReservation {
    pub reservation_id: i64,
    pub session_id: String,
    pub resource_path: String,
    pub claimed_at: String,
}

/// Active failure surface scan. Finds every concrete problem in the system
/// right now: zombie workers, stale file locks, budget-critical sessions,
/// degraded P2P federations, and sessions under resource pressure.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct BottleneckReport {
    pub zombie_workers: Vec<ZombieWorker>,
    pub stale_reservations: Vec<StaleReservation>,
    pub budget_critical_sessions: Vec<String>,
    pub degraded_federations: Vec<String>,
    pub pressure_mode_sessions: Vec<String>,
    pub total_issues: i64,
    /// "none" | "warning" | "critical"
    pub overall_severity: String,
    pub generated_at: String,
}

#[tauri::command]
pub async fn observatory_bottleneck_analysis(
    state: State<'_, AppState>,
) -> Result<BottleneckReport, String> {
    let pool = &*state.pool;
    let now = now_utc();

    // ── Zombie workers (stalled or expired, not yet released) ─────────────
    let zombie_rows: Vec<ZombieLeaseRow> = sqlx::query_as::<_, ZombieLeaseRow>(
        "SELECT id, session_id, worker_model_id, lease_expires_at, stall_count
         FROM conductor_worker_leases
         WHERE status IN ('stalled','expired') AND released_at IS NULL
         ORDER BY stall_count DESC, lease_expires_at ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("bottleneck zombies: {e}"))?;

    let zombie_workers: Vec<ZombieWorker> = zombie_rows
        .into_iter()
        .map(|r| ZombieWorker {
            lease_id: r.id.unwrap_or_default(),
            session_id: r.session_id,
            model_id: r.worker_model_id,
            lease_expires_at: r.lease_expires_at,
            stall_count: r.stall_count,
        })
        .collect();

    // ── Stale file reservations (unreleased, older than 30 minutes) ───────
    // IMPORTANT: claimed_at is stored as ISO-8601 with T separator and Z suffix
    // (e.g. "2026-05-21T12:34:56Z"). SQLite's datetime('now') uses space separator
    // (e.g. "2026-05-21 12:34:56"). Direct string comparison fails because
    // space (0x20) < T (0x54), so ALL T-format timestamps compare as greater than
    // the space-format threshold. Fix: wrap claimed_at in datetime() to normalize both.
    let stale_rows: Vec<StaleReservationRow> = sqlx::query_as::<_, StaleReservationRow>(
        "SELECT id, session_id, file_path, claimed_at
         FROM file_reservations
         WHERE released_at IS NULL
           AND datetime(claimed_at) < datetime('now', '-30 minutes')
         ORDER BY claimed_at ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("bottleneck stale_reservations: {e}"))?;

    let stale_reservations: Vec<StaleReservation> = stale_rows
        .into_iter()
        .map(|r| StaleReservation {
            reservation_id: r.id,
            session_id: r.session_id,
            resource_path: r.file_path,
            claimed_at: r.claimed_at,
        })
        .collect();

    // ── Budget-critical sessions (≥ 95% of ceiling spent, still active) ──
    let budget_critical: Vec<SessionRow> = sqlx::query_as::<_, SessionRow>(
        "SELECT id, parent_session_id, actual_depth, orchestrator_model_id, status,
                max_token_budget_usd, estimated_total_cost_usd, resource_pressure_mode,
                created_at
         FROM conductor_sessions
         WHERE status = 'active'
           AND max_token_budget_usd > 0
           AND (estimated_total_cost_usd / max_token_budget_usd) >= 0.95",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("bottleneck budget_critical: {e}"))?;

    let budget_critical_sessions: Vec<String> = budget_critical
        .into_iter()
        .map(|r| r.id.unwrap_or_default())
        .collect();

    // ── Degraded P2P federations ──────────────────────────────────────────
    let fed_rows: Vec<FederationIdRow> = sqlx::query_as::<_, FederationIdRow>(
        "SELECT id FROM conductor_p2p_federation WHERE status = 'degraded'",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("bottleneck federations: {e}"))?;

    let degraded_federations: Vec<String> = fed_rows
        .into_iter()
        .map(|r| r.id.unwrap_or_default())
        .collect();

    // ── Sessions under resource pressure ──────────────────────────────────
    let pressure_sessions: Vec<SessionRow> = sqlx::query_as::<_, SessionRow>(
        "SELECT id, parent_session_id, actual_depth, orchestrator_model_id, status,
                max_token_budget_usd, estimated_total_cost_usd, resource_pressure_mode,
                created_at
         FROM conductor_sessions
         WHERE status = 'active' AND resource_pressure_mode != 'normal'",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("bottleneck pressure: {e}"))?;

    let pressure_mode_sessions: Vec<String> = pressure_sessions
        .into_iter()
        .map(|r| r.id.unwrap_or_default())
        .collect();

    // ── Severity calculation ──────────────────────────────────────────────
    let total_issues = (zombie_workers.len()
        + stale_reservations.len()
        + budget_critical_sessions.len()
        + degraded_federations.len()
        + pressure_mode_sessions.len()) as i64;

    let overall_severity =
        if !budget_critical_sessions.is_empty() || !degraded_federations.is_empty() {
            "critical"
        } else if total_issues > 0 {
            "warning"
        } else {
            "none"
        }
        .to_string();

    Ok(BottleneckReport {
        zombie_workers,
        stale_reservations,
        budget_critical_sessions,
        degraded_federations,
        pressure_mode_sessions,
        total_issues,
        overall_severity,
        generated_at: now,
    })
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. observatory_live_summary
// ═══════════════════════════════════════════════════════════════════════════

/// Single aggregated dashboard feed. The Conductor panel polls this to decide
/// whether to show green checkmark, yellow caution, or red alert.
///
/// Overall logic:
///   green  — zero zombies, zero critical budgets, zero degraded federations
///   yellow — any zombie workers or pressure-mode sessions, no critical items
///   red    — any budget-critical sessions or degraded federations
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LiveSummary {
    pub active_sessions: i64,
    pub total_workers: i64,
    pub zombie_workers: i64,
    pub active_federations: i64,
    pub degraded_federations: i64,
    pub budget_critical_sessions: i64,
    pub total_spent_usd: f64,
    pub sessions_with_checkpoints: i64,
    /// "green" | "yellow" | "red"
    pub overall: String,
    pub snapshot_at: String,
}

#[tauri::command]
pub async fn observatory_live_summary(state: State<'_, AppState>) -> Result<LiveSummary, String> {
    let pool = &*state.pool;
    let now = now_utc();

    // Use separate COUNT(*) queries — avoids SUM()/NULL aggregate mapping issues.

    let active_sessions =
        sqlx::query!("SELECT COUNT(*) as cnt FROM conductor_sessions WHERE status = 'active'")
            .fetch_one(pool)
            .await
            .map_err(|e| format!("live_summary active_sessions: {e}"))?
            .cnt;

    let total_workers =
        sqlx::query!("SELECT COUNT(*) as cnt FROM conductor_worker_leases WHERE status = 'active'")
            .fetch_one(pool)
            .await
            .map_err(|e| format!("live_summary total_workers: {e}"))?
            .cnt;

    let zombie_workers = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_worker_leases
         WHERE status IN ('stalled','expired') AND released_at IS NULL"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("live_summary zombie_workers: {e}"))?
    .cnt;

    let active_federations = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_p2p_federation WHERE status = 'active'"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("live_summary active_federations: {e}"))?
    .cnt;

    let degraded_federations = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_p2p_federation WHERE status = 'degraded'"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("live_summary degraded_federations: {e}"))?
    .cnt;

    let budget_critical_sessions = sqlx::query!(
        "SELECT COUNT(*) as cnt FROM conductor_sessions
         WHERE status = 'active'
           AND max_token_budget_usd > 0
           AND (estimated_total_cost_usd / max_token_budget_usd) >= 0.95"
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("live_summary budget_critical: {e}"))?
    .cnt;

    let sessions_with_checkpoints =
        sqlx::query!("SELECT COUNT(DISTINCT session_id) as cnt FROM conductor_session_checkpoints")
            .fetch_one(pool)
            .await
            .map_err(|e| format!("live_summary checkpoints: {e}"))?
            .cnt;

    // Fetch total spend via a scalar query (COALESCE to handle the no-rows case)
    #[derive(sqlx::FromRow)]
    struct SpendRow {
        total: f64,
    }
    let spend_row = sqlx::query_as::<_, SpendRow>(
        "SELECT COALESCE(SUM(estimated_total_cost_usd), 0.0) AS total
         FROM conductor_sessions",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| format!("live_summary spend: {e}"))?;

    // ── Overall health signal ─────────────────────────────────────────────
    let overall = if budget_critical_sessions > 0 || degraded_federations > 0 {
        "red"
    } else if zombie_workers > 0 {
        "yellow"
    } else {
        "green"
    }
    .to_string();

    Ok(LiveSummary {
        active_sessions,
        total_workers,
        zombie_workers,
        active_federations,
        degraded_federations,
        budget_critical_sessions,
        total_spent_usd: spend_row.total,
        sessions_with_checkpoints,
        overall,
        snapshot_at: now,
    })
}
