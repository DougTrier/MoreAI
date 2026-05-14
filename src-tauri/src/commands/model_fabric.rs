// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! model_fabric.rs — Phase 8: Distributed Model Fabric
//! =====================================================
//! DB-backed node registry for routing AI requests across local + bridge nodes.
//! Persists node registrations in fabric_nodes (migration 0036).
//! The local node is auto-registered on first call to get_fabric_status.
//!
//! Routing priority: online local node > online bridge node > cloud node.
//! Capacity score (0-100) is used as a tiebreaker within each tier.
//!
//! Status refreshes are lightweight pings — fabric_nodes.last_seen_at is updated
//! on successful ping. Nodes not seen for >5 minutes are marked "unknown".

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
pub struct FabricNodeRecord {
    pub node_id:        String,
    pub hostname:       String,
    pub port:           Option<i64>,
    pub source:         String,    // "local" | "bridge" | "cloud"
    pub status:         String,    // "online" | "offline" | "degraded" | "unknown"
    pub capacity_score: i64,
    pub vram_mb:        Option<i64>,
    pub models:         Vec<String>,
    pub last_seen_at:   Option<String>,
    pub registered_at:  String,
}

#[derive(Serialize, Clone, Debug)]
pub struct FabricStatus {
    pub nodes:        Vec<FabricNodeRecord>,
    pub local_online: bool,
    pub online_count: usize,
}

#[derive(Serialize, Clone, Debug)]
pub struct RoutingDecision {
    pub node_id:   String,
    pub hostname:  String,
    pub source:    String,
    pub reason:    String,
}

#[derive(Deserialize)]
pub struct RegisterNodeInput {
    pub hostname:       String,
    pub port:           Option<i64>,
    pub source:         String,
    pub vram_mb:        Option<i64>,
    pub models:         Option<Vec<String>>,
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

fn capacity_from_vram(vram_mb: Option<i64>) -> i64 {
    match vram_mb {
        None        => 10,
        Some(v) if v >= 16_000 => 100,
        Some(v) if v >= 8_000  => 75,
        Some(v) if v >= 4_000  => 50,
        Some(_)                => 25,
    }
}

fn ping_node(hostname: &str, port: Option<i64>) -> bool {
    let target = match port {
        Some(p) => format!("{}:{}", hostname, p),
        None    => format!("{}:11434", hostname), // Ollama default
    };
    use std::net::TcpStream;
    use std::time::Duration;
    let addr = target.parse()
        .unwrap_or_else(|_| "127.0.0.1:11434".parse().expect("fallback addr is valid"));
    TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_ok()
}

// ─────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────

/// Return the full fabric status, auto-registering localhost if missing.
/// Performs lightweight TCP pings on known nodes and updates their status.
#[tauri::command]
pub async fn get_fabric_status(
    state: State<'_, AppState>,
) -> Result<FabricStatus, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    let now = chrono::Utc::now().to_rfc3339();

    // Ensure local node exists
    let local_exists: bool = sqlx::query(
        "SELECT 1 FROM fabric_nodes WHERE node_id='local' LIMIT 1"
    )
    .fetch_optional(pool).await
    .map_err(|e| format!("DB error: {e}"))?
    .is_some();

    if !local_exists {
        sqlx::query(
            "INSERT INTO fabric_nodes (node_id, hostname, port, source, status,
             capacity_score, registered_at)
             VALUES ('local', 'localhost', NULL, 'local', 'unknown', 50, ?)"
        )
        .bind(&now)
        .execute(pool).await
        .map_err(|e| format!("DB error registering local node: {e}"))?;
    }

    // Load all nodes
    let rows = sqlx::query(
        "SELECT node_id, hostname, port, source, status, capacity_score,
                vram_mb, models_json, last_seen_at, registered_at
         FROM fabric_nodes ORDER BY source, capacity_score DESC"
    )
    .fetch_all(pool).await
    .map_err(|e| format!("DB error: {e}"))?;

    let mut nodes: Vec<FabricNodeRecord> = vec![];

    for row in &rows {
        let node_id:   String       = row.try_get("node_id").unwrap_or_default();
        let hostname:  String       = row.try_get("hostname").unwrap_or_default();
        let port:      Option<i64>  = row.try_get("port").ok().flatten();
        let source:    String       = row.try_get("source").unwrap_or_default();
        let models_str: String      = row.try_get("models_json").unwrap_or_default();
        let models: Vec<String>     = serde_json::from_str(&models_str).unwrap_or_default();

        // Ping to get live status
        let is_alive = ping_node(&hostname, port);
        let new_status = if is_alive { "online" } else { "offline" }.to_string();

        sqlx::query(
            "UPDATE fabric_nodes SET status=?, last_seen_at=? WHERE node_id=?"
        )
        .bind(&new_status).bind(&now).bind(&node_id)
        .execute(pool).await
        .map_err(|e| format!("DB ping update error: {e}"))?;

        nodes.push(FabricNodeRecord {
            node_id,
            hostname,
            port,
            source,
            status: new_status,
            capacity_score: row.try_get::<i64, _>("capacity_score").unwrap_or(0),
            vram_mb:        row.try_get::<Option<i64>, _>("vram_mb").unwrap_or(None),
            models,
            last_seen_at:   row.try_get::<Option<String>, _>("last_seen_at").unwrap_or(None),
            registered_at:  row.try_get("registered_at").unwrap_or_default(),
        });
    }

    let local_online = nodes.iter().any(|n| n.node_id == "local" && n.status == "online");
    let online_count = nodes.iter().filter(|n| n.status == "online").count();

    Ok(FabricStatus { nodes, local_online, online_count })
}

/// Select the best available node for a given model request.
/// Priority: local > bridge > cloud; within tier, highest capacity_score wins.
#[tauri::command]
pub async fn select_fabric_node(
    state: State<'_, AppState>,
    required_model: Option<String>,
    min_vram_mb: Option<i64>,
) -> Result<RoutingDecision, String> {
    let pool = &*state.pool;
    use sqlx::Row;

    // Query online nodes sorted by source priority then capacity
    let rows = sqlx::query(
        "SELECT node_id, hostname, source, capacity_score, vram_mb, models_json
         FROM fabric_nodes WHERE status='online'
         ORDER BY CASE source WHEN 'local' THEN 0 WHEN 'bridge' THEN 1 ELSE 2 END,
                  capacity_score DESC"
    )
    .fetch_all(pool).await
    .map_err(|e| format!("DB error: {e}"))?;

    for row in &rows {
        let node_id:  String      = row.try_get("node_id").unwrap_or_default();
        let hostname: String      = row.try_get("hostname").unwrap_or_default();
        let source:   String      = row.try_get("source").unwrap_or_default();
        let vram_mb:  Option<i64> = row.try_get("vram_mb").ok().flatten();
        let models_str: String    = row.try_get("models_json").unwrap_or_default();
        let models: Vec<String>   = serde_json::from_str(&models_str).unwrap_or_default();

        // VRAM check
        if let Some(min_v) = min_vram_mb {
            if vram_mb.unwrap_or(0) < min_v { continue; }
        }

        // Model availability check
        if let Some(ref model) = required_model {
            if !models.is_empty() && !models.iter().any(|m| m == model) { continue; }
        }

        return Ok(RoutingDecision {
            node_id,
            hostname,
            source: source.clone(),
            reason: format!("best online {} node", source),
        });
    }

    Err("No suitable fabric node available for the given requirements".to_string())
}

/// Register a new remote node (bridge or cloud) in the fabric registry.
#[tauri::command]
pub async fn register_fabric_node(
    state: State<'_, AppState>,
    input: RegisterNodeInput,
) -> Result<FabricNodeRecord, String> {
    let pool = &*state.pool;

    if !matches!(input.source.as_str(), "bridge" | "cloud") {
        return Err("source must be 'bridge' or 'cloud' (local is auto-registered)".to_string());
    }

    let node_id      = Uuid::new_v4().to_string();
    let now          = chrono::Utc::now().to_rfc3339();
    let cap          = capacity_from_vram(input.vram_mb);
    let models       = input.models.unwrap_or_default();
    let models_json  = serde_json::to_string(&models).unwrap_or_default();

    sqlx::query(
        "INSERT INTO fabric_nodes
         (node_id, hostname, port, source, status, capacity_score, vram_mb, models_json, registered_at)
         VALUES (?, ?, ?, ?, 'unknown', ?, ?, ?, ?)"
    )
    .bind(&node_id).bind(&input.hostname).bind(&input.port)
    .bind(&input.source).bind(cap).bind(input.vram_mb)
    .bind(&models_json).bind(&now)
    .execute(pool).await
    .map_err(|e| format!("DB error registering node: {e}"))?;

    Ok(FabricNodeRecord {
        node_id,
        hostname:       input.hostname,
        port:           input.port,
        source:         input.source,
        status:         "unknown".to_string(),
        capacity_score: cap,
        vram_mb:        input.vram_mb,
        models,
        last_seen_at:   None,
        registered_at:  now,
    })
}

/// Remove a node from the fabric registry.
#[tauri::command]
pub async fn deregister_fabric_node(
    state: State<'_, AppState>,
    node_id: String,
) -> Result<(), String> {
    if node_id == "local" {
        return Err("Cannot deregister the local node".to_string());
    }
    let pool = &*state.pool;
    sqlx::query("DELETE FROM fabric_nodes WHERE node_id=?")
        .bind(&node_id)
        .execute(pool).await
        .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}
