// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/topology_map.rs — I3: Execution Topology Map
//! ======================================================
//! A live, interactive graph of everything running in the intelligence fabric.
//! The first time you see your AI thinking on a graph, you cannot go back
//! to a chat box.
//!
//! Backend data layer:
//!   topology_nodes     — current state of every node (agent, skill, model, peer…)
//!   topology_edges     — active data-flow edges between nodes
//!   topology_snapshots — ring buffer of changes for time-scrub (max 1000 rows)
//!
//! The React TopologyMap.tsx reads from these tables via Tauri commands.
//! Three.js + d3-force handle the visual rendering.
//!
//! Governance rules (never break):
//!   - Read-only visualization by default.
//!   - Write actions (re-route, approve, pause) go through the SAME governance
//!     gate as any CLI command — they are not direct DB writes.
//!   - No new data leaves the system — map reads from CLI bus event stream only.
//!
//! Registered Tauri commands:
//!   upsert_topology_node(...)         → ()
//!   upsert_topology_edge(...)         → String (edge_id)
//!   set_topology_node_state(...)      → ()
//!   set_topology_edge_state(...)      → ()
//!   get_current_topology()            → TopologyGraph
//!   get_topology_history(limit)       → Vec<TopologySnapshot>
//!   prune_topology_ring_buffer()      → i64

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

const RING_BUFFER_MAX: i64 = 1000;

// ─── Return types ─────────────────────────────────────────────────────────────

/// A node in the topology graph.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TopologyNode {
    pub node_id: String,
    pub kind: String, // agent|skill|model|integration|p2p_peer|browser|other
    pub label: String,
    pub state: String, // active|waiting|blocked|idle
    pub trust_domain: String,
    pub metadata: serde_json::Value,
    pub last_seen: String,
    pub first_seen: String,
}

/// An edge (data flow) between two nodes.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TopologyEdge {
    pub edge_id: String,
    pub source_id: String,
    pub target_id: String,
    pub edge_type: String, // command|data_flow|p2p_channel|browser_action
    pub state: String,     // active|paused|completed|error
    pub command_id: String,
    pub last_active: String,
}

/// The full topology graph snapshot — nodes + active edges.
#[derive(Debug, Serialize, Deserialize)]
pub struct TopologyGraph {
    pub nodes: Vec<TopologyNode>,
    pub edges: Vec<TopologyEdge>,
    pub active_count: i64,
    pub blocked_count: i64,
    pub edge_count: i64,
    pub generated_at: String,
}

/// A single ring-buffer event for time scrubbing.
#[derive(Debug, Serialize, Deserialize)]
pub struct TopologySnapshot {
    pub seq: i64,
    pub event_type: String,
    pub node_id: String,
    pub node_kind: String,
    pub from_state: String,
    pub to_state: String,
    pub edge_id: String,
    pub payload: serde_json::Value,
    pub snapshot_at: String,
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/// Append an event to the ring buffer and prune to RING_BUFFER_MAX rows.
async fn append_snapshot(
    pool: &sqlx::SqlitePool,
    event_type: &str,
    node_id: &str,
    node_kind: &str,
    from_state: &str,
    to_state: &str,
    edge_id: &str,
    payload_json: &str,
) -> Result<(), sqlx::Error> {
    let now = now_utc();

    sqlx::query(
        "INSERT INTO topology_snapshots
             (event_type, node_id, node_kind, from_state, to_state,
              edge_id, payload_json, snapshot_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(event_type)
    .bind(node_id)
    .bind(node_kind)
    .bind(from_state)
    .bind(to_state)
    .bind(edge_id)
    .bind(payload_json)
    .bind(&now)
    .execute(pool)
    .await?;

    // Trim to ring buffer max — delete oldest rows beyond the limit
    sqlx::query(
        "DELETE FROM topology_snapshots
         WHERE seq NOT IN (
             SELECT seq FROM topology_snapshots
             ORDER BY seq DESC
             LIMIT ?
         )",
    )
    .bind(RING_BUFFER_MAX)
    .execute(pool)
    .await?;

    Ok(())
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Create or update a topology node.
/// Called by the CLI bus whenever a new agent, skill, model, or integration
/// becomes active or changes state.
///
/// `kind`        — agent|skill|model|integration|p2p_peer|browser|other
/// `state`       — active|waiting|blocked|idle
/// `metadata_json` — arbitrary JSON for the frontend inspector panel
#[tauri::command]
pub async fn upsert_topology_node(
    state: State<'_, AppState>,
    node_id: String,
    kind: String,
    label: String,
    node_state: String,
    trust_domain: String,
    metadata_json: String,
) -> Result<(), String> {
    let valid_kinds = [
        "agent",
        "skill",
        "model",
        "integration",
        "p2p_peer",
        "browser",
        "other",
    ];
    let valid_states = ["active", "waiting", "blocked", "idle"];
    if !valid_kinds.contains(&kind.as_str()) {
        return Err(format!("kind must be one of: {}", valid_kinds.join(", ")));
    }
    if !valid_states.contains(&node_state.as_str()) {
        return Err(format!("state must be one of: {}", valid_states.join(", ")));
    }
    let _: serde_json::Value = serde_json::from_str(&metadata_json)
        .map_err(|_| "metadata_json must be valid JSON".to_string())?;

    let pool = &*state.pool;
    let now = now_utc();

    // Fetch prior state for snapshot
    let prior_state_row = sqlx::query("SELECT state FROM topology_nodes WHERE node_id = ?")
        .bind(&node_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let prior_state: String = prior_state_row
        .as_ref()
        .and_then(|r| r.try_get("state").ok())
        .unwrap_or_else(|| "idle".to_string());

    let is_new = prior_state_row.is_none();

    sqlx::query(
        "INSERT INTO topology_nodes
             (node_id, kind, label, state, trust_domain, metadata_json, last_seen, first_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(node_id) DO UPDATE SET
             label = excluded.label,
             state = excluded.state,
             trust_domain = excluded.trust_domain,
             metadata_json = excluded.metadata_json,
             last_seen = excluded.last_seen",
    )
    .bind(&node_id)
    .bind(&kind)
    .bind(&label)
    .bind(&node_state)
    .bind(&trust_domain)
    .bind(&metadata_json)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Record snapshot event
    let event_type = if is_new {
        "node_added"
    } else {
        "node_state_change"
    };
    append_snapshot(
        pool,
        event_type,
        &node_id,
        &kind,
        &prior_state,
        &node_state,
        "",
        &metadata_json,
    )
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Create or update a topology edge (data flow between two nodes).
/// Returns the edge_id (generated or existing).
#[tauri::command]
pub async fn upsert_topology_edge(
    state: State<'_, AppState>,
    source_id: String,
    target_id: String,
    edge_type: String,
    command_id: String,
    edge_state: String,
) -> Result<String, String> {
    let valid_types = ["command", "data_flow", "p2p_channel", "browser_action"];
    let valid_states = ["active", "paused", "completed", "error"];
    if !valid_types.contains(&edge_type.as_str()) {
        return Err(format!(
            "edge_type must be one of: {}",
            valid_types.join(", ")
        ));
    }
    if !valid_states.contains(&edge_state.as_str()) {
        return Err(format!("state must be one of: {}", valid_states.join(", ")));
    }

    let pool = &*state.pool;
    let now = now_utc();

    // Check if edge already exists for this (source, target, command)
    let existing = sqlx::query(
        "SELECT edge_id FROM topology_edges
         WHERE source_id = ? AND target_id = ? AND command_id = ?",
    )
    .bind(&source_id)
    .bind(&target_id)
    .bind(&command_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    let edge_id = if let Some(row) = existing {
        let id: String = row.try_get("edge_id").unwrap_or_default();
        sqlx::query("UPDATE topology_edges SET state = ?, last_active = ? WHERE edge_id = ?")
            .bind(&edge_state)
            .bind(&now)
            .bind(&id)
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
        id
    } else {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO topology_edges
                 (edge_id, source_id, target_id, edge_type, state, command_id, last_active, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(&id)
        .bind(&source_id)
        .bind(&target_id)
        .bind(&edge_type)
        .bind(&edge_state)
        .bind(&command_id)
        .bind(&now)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

        append_snapshot(
            pool,
            "edge_added",
            &source_id,
            "",
            "",
            &edge_state,
            &id,
            &format!(
                "{{\"target\":\"{}\",\"type\":\"{}\"}}",
                target_id, edge_type
            ),
        )
        .await
        .map_err(|e| e.to_string())?;

        id
    };

    Ok(edge_id)
}

/// Update only a node's state (active/waiting/blocked/idle).
/// Called frequently — separated from upsert for efficiency.
#[tauri::command]
pub async fn set_topology_node_state(
    state: State<'_, AppState>,
    node_id: String,
    node_state: String,
) -> Result<(), String> {
    if !["active", "waiting", "blocked", "idle"].contains(&node_state.as_str()) {
        return Err("state must be active, waiting, blocked, or idle".to_string());
    }

    let pool = &*state.pool;
    let now = now_utc();

    // Get prior state + kind for snapshot
    let prior_row = sqlx::query("SELECT state, kind FROM topology_nodes WHERE node_id = ?")
        .bind(&node_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let prior_state: String = prior_row
        .as_ref()
        .and_then(|r| r.try_get("state").ok())
        .unwrap_or_default();
    let kind: String = prior_row
        .as_ref()
        .and_then(|r| r.try_get("kind").ok())
        .unwrap_or_default();

    sqlx::query("UPDATE topology_nodes SET state = ?, last_seen = ? WHERE node_id = ?")
        .bind(&node_state)
        .bind(&now)
        .bind(&node_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    if prior_state != node_state {
        append_snapshot(
            pool,
            "node_state_change",
            &node_id,
            &kind,
            &prior_state,
            &node_state,
            "",
            "{}",
        )
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// Update an edge's state (active/paused/completed/error).
/// Called when a data flow is paused or a command completes.
#[tauri::command]
pub async fn set_topology_edge_state(
    state: State<'_, AppState>,
    edge_id: String,
    edge_state: String,
) -> Result<(), String> {
    if !["active", "paused", "completed", "error"].contains(&edge_state.as_str()) {
        return Err("state must be active, paused, completed, or error".to_string());
    }

    let pool = &*state.pool;
    let now = now_utc();

    sqlx::query("UPDATE topology_edges SET state = ?, last_active = ? WHERE edge_id = ?")
        .bind(&edge_state)
        .bind(&now)
        .bind(&edge_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    append_snapshot(
        pool,
        "edge_state_change",
        "",
        "",
        "",
        &edge_state,
        &edge_id,
        "{}",
    )
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Return the full current topology graph — all nodes + all non-completed edges.
/// This is the primary data source for TopologyMap.tsx on initial load.
#[tauri::command]
pub async fn get_current_topology(state: State<'_, AppState>) -> Result<TopologyGraph, String> {
    let pool = &*state.pool;
    let now = now_utc();

    use sqlx::Row;

    let node_rows = sqlx::query(
        "SELECT node_id, kind, label, state, trust_domain, metadata_json, last_seen, first_seen
         FROM topology_nodes
         ORDER BY last_seen DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let edge_rows = sqlx::query(
        "SELECT edge_id, source_id, target_id, edge_type, state, command_id, last_active
         FROM topology_edges
         WHERE state IN ('active', 'paused')
         ORDER BY last_active DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let nodes: Vec<TopologyNode> = node_rows
        .iter()
        .map(|row| {
            let meta_json: String = row
                .try_get("metadata_json")
                .unwrap_or_else(|_| "{}".to_string());
            TopologyNode {
                node_id: row.try_get("node_id").unwrap_or_default(),
                kind: row.try_get("kind").unwrap_or_default(),
                label: row.try_get("label").unwrap_or_default(),
                state: row.try_get("state").unwrap_or_default(),
                trust_domain: row.try_get("trust_domain").unwrap_or_default(),
                metadata: serde_json::from_str(&meta_json).unwrap_or_default(),
                last_seen: row.try_get("last_seen").unwrap_or_default(),
                first_seen: row.try_get("first_seen").unwrap_or_default(),
            }
        })
        .collect();

    let edges: Vec<TopologyEdge> = edge_rows
        .iter()
        .map(|row| TopologyEdge {
            edge_id: row.try_get("edge_id").unwrap_or_default(),
            source_id: row.try_get("source_id").unwrap_or_default(),
            target_id: row.try_get("target_id").unwrap_or_default(),
            edge_type: row.try_get("edge_type").unwrap_or_default(),
            state: row.try_get("state").unwrap_or_default(),
            command_id: row.try_get("command_id").unwrap_or_default(),
            last_active: row.try_get("last_active").unwrap_or_default(),
        })
        .collect();

    let active_count = nodes.iter().filter(|n| n.state == "active").count() as i64;
    let blocked_count = nodes.iter().filter(|n| n.state == "blocked").count() as i64;
    let edge_count = edges.len() as i64;

    Ok(TopologyGraph {
        nodes,
        edges,
        active_count,
        blocked_count,
        edge_count,
        generated_at: now,
    })
}

/// Return recent topology change events for the time-scrub feature.
/// Returns up to `limit` events, newest first.
#[tauri::command]
pub async fn get_topology_history(
    state: State<'_, AppState>,
    limit: i64,
) -> Result<Vec<TopologySnapshot>, String> {
    let limit = limit.clamp(1, RING_BUFFER_MAX);
    let pool = &*state.pool;

    let rows = sqlx::query(
        "SELECT seq, event_type, node_id, node_kind, from_state, to_state,
                edge_id, payload_json, snapshot_at
         FROM topology_snapshots
         ORDER BY seq DESC
         LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;

    Ok(rows
        .iter()
        .map(|row| {
            let payload_json: String = row
                .try_get("payload_json")
                .unwrap_or_else(|_| "{}".to_string());
            TopologySnapshot {
                seq: row.try_get("seq").unwrap_or(0),
                event_type: row.try_get("event_type").unwrap_or_default(),
                node_id: row.try_get("node_id").unwrap_or_default(),
                node_kind: row.try_get("node_kind").unwrap_or_default(),
                from_state: row.try_get("from_state").unwrap_or_default(),
                to_state: row.try_get("to_state").unwrap_or_default(),
                edge_id: row.try_get("edge_id").unwrap_or_default(),
                payload: serde_json::from_str(&payload_json).unwrap_or_default(),
                snapshot_at: row.try_get("snapshot_at").unwrap_or_default(),
            }
        })
        .collect())
}

/// Manually prune the ring buffer to RING_BUFFER_MAX rows.
/// Called automatically by append_snapshot; exposed here for admin use.
/// Returns the number of rows deleted.
#[tauri::command]
pub async fn prune_topology_ring_buffer(state: State<'_, AppState>) -> Result<i64, String> {
    let pool = &*state.pool;

    let result = sqlx::query(
        "DELETE FROM topology_snapshots
         WHERE seq NOT IN (
             SELECT seq FROM topology_snapshots
             ORDER BY seq DESC
             LIMIT ?
         )",
    )
    .bind(RING_BUFFER_MAX)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(result.rows_affected() as i64)
}
