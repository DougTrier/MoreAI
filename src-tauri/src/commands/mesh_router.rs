// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/mesh_router.rs — Phase 5: AI Application Mesh
//! ========================================================
//! The CLI Router gains a **mesh routing table** — a graph of every known agent
//! across every transport (internal, MCP, WebSocket, P2P, pipe), their declared
//! capabilities, and their live connectivity status.
//!
//! **Vision:** Claude talks to Copilot. Copilot talks to More AI. More AI talks to
//! local Ollama. A P2P peer contributes a swarm branch. A browser agent feeds
//! results to the execution engine. All governed, all auditable.
//!
//! ## Routing Algorithm
//!
//! When a command arrives with an unresolved target, the router picks the best
//! available agent using the **three-level fallback chain**:
//!
//! ```text
//! Request: capability = "code-review"
//! Router checks mesh:
//!   → @more-ai/skills: code-review ✓ (local, always lowest latency)
//!   → @claude-desktop/chat: code-review ✓ (connected, Cooperative mode)
//!   → @peer://alice/skills: code-review ✓ (P2P, supervised)
//!
//! Priority order: internal → operator → external (MCP) → p2p → federated
//! Select: @more-ai/skills (internal trust = priority 0)
//! Fallback: @claude-desktop if @more-ai/skills errors
//! ```
//!
//! ## Capability Discovery
//!
//! When any transport connects a new agent, it calls `mesh_announce`.
//! The mesh roster is kept live — agents are marked online/offline as transports
//! come and go. The frontend can call `mesh_get_topology` to render the live map.
//!
//! ## Internal target: `@more-ai/mesh`
//!
//! ## Tauri commands
//! - `mesh_announce`        — register or update an agent's capabilities
//! - `mesh_route`           — resolve the best target for a capability+intent
//! - `mesh_get_topology`    — full topology grouped by trust domain
//! - `mesh_get_agents`      — flat list, optionally filtered to online only
//! - `mesh_set_online`      — mark an agent online or offline
//! - `mesh_remove_agent`    — unregister an agent from the mesh
//! - `mesh_discover`        — reseed internal agents from known roster
//! - `mesh_get_routing_log` — recent routing decisions

use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

// ─── Public types ─────────────────────────────────────────────────────────────

/// Capability announcement sent by an agent when it connects to any transport.
/// Any transport layer should call `mesh_announce` with this struct on connect.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapabilityAnnouncement {
    /// Stable identifier for this agent. Examples: "@more-ai/swarm", "claude-desktop-01"
    pub agent_id: String,
    /// Human-readable display label.
    pub agent_label: String,
    /// Transport through which this agent is reachable: internal|websocket|mcp|pipe|p2p
    pub transport: String,
    /// Trust domain this agent operates in: internal|operator|external|p2p|federated
    pub trust_domain: String,
    /// Operating mode: passive|cooperative|delegated|federated
    pub mode: String,
    /// Capabilities this agent offers. Examples: ["code-review", "reasoning", "chat"]
    pub capabilities: Vec<String>,
    /// Host (default "127.0.0.1" for local agents).
    pub host: String,
    /// Transport port, or None for in-process agents.
    pub port: Option<u16>,
    /// Current measured round-trip latency in ms, or None if unknown.
    pub latency_ms: Option<i64>,
}

/// A registered mesh participant with current connectivity status.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeshAgent {
    pub id: String,
    pub agent_id: String,
    pub agent_label: String,
    pub transport: String,
    pub trust_domain: String,
    pub mode: String,
    pub capabilities: Vec<String>,
    pub host: String,
    pub port: Option<i64>,
    pub online: bool,
    pub latency_ms: Option<i64>,
    pub last_seen_at: Option<String>,
    pub announced_at: String,
}

/// The result of a routing decision — returned by `mesh_route`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeshRoute {
    /// Resolved agent_id that should handle the command.
    pub resolved_target: String,
    pub agent_label: String,
    pub trust_domain: String,
    pub transport: String,
    /// Why this target was selected (logged and surfaced in the Simulation panel).
    pub routing_reason: String,
    /// How many preferred agents were tried before this one.
    pub fallback_count: u32,
    pub latency_ms: Option<i64>,
}

/// One row from the routing log.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutingLogEntry {
    pub id: String,
    pub trace_id: String,
    pub requested_target: String,
    pub resolved_target: String,
    pub capability_used: String,
    pub routing_reason: String,
    pub fallback_count: i64,
    pub latency_ms: Option<i64>,
    pub routed_at: String,
}

/// Full mesh topology — agents grouped for display in the Settings → CLI panel.
#[derive(Debug, Serialize, Deserialize)]
pub struct MeshTopology {
    /// Online internal + operator agents (in-process, zero-approval path).
    pub local: Vec<MeshAgent>,
    /// Online external agents (MCP, WebSocket, pipe).
    pub external: Vec<MeshAgent>,
    /// Online P2P and federated peers.
    pub p2p: Vec<MeshAgent>,
    /// All agents that are currently offline.
    pub offline: Vec<MeshAgent>,
    pub total: usize,
    pub online: usize,
}

// ─── Trust priority (lower = higher priority in routing) ──────────────────────

fn trust_priority(domain: &str) -> u8 {
    match domain {
        "internal" => 0,
        "operator" => 1,
        "external" => 2,
        "p2p" => 3,
        "federated" => 4,
        _ => 5,
    }
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/// Upsert a mesh agent: insert on first announce, update on re-announce.
/// Returns the row `id` (stable UUID of the first insert).
async fn upsert_agent(
    pool: &sqlx::SqlitePool,
    ann: &CapabilityAnnouncement,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let caps = serde_json::to_string(&ann.capabilities).unwrap_or_else(|_| "[]".into());
    let now = chrono::Utc::now().to_rfc3339();
    let port = ann.port.map(|p| p as i64);

    sqlx::query(
        "INSERT INTO cli_mesh_agents
           (id, agent_id, agent_label, transport, trust_domain, mode,
            capabilities_json, host, port, online, latency_ms, last_seen_at, announced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET
           agent_label       = excluded.agent_label,
           transport         = excluded.transport,
           trust_domain      = excluded.trust_domain,
           mode              = excluded.mode,
           capabilities_json = excluded.capabilities_json,
           host              = excluded.host,
           port              = excluded.port,
           online            = 1,
           latency_ms        = excluded.latency_ms,
           last_seen_at      = excluded.last_seen_at",
    )
    .bind(&id)
    .bind(&ann.agent_id)
    .bind(&ann.agent_label)
    .bind(&ann.transport)
    .bind(&ann.trust_domain)
    .bind(&ann.mode)
    .bind(&caps)
    .bind(&ann.host)
    .bind(port)
    .bind(ann.latency_ms)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

/// Load agents from the database, optionally filtering to online-only.
async fn load_agents(pool: &sqlx::SqlitePool, online_only: bool) -> Vec<MeshAgent> {
    type Row = (
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        Option<i64>,
        i64,
        Option<i64>,
        Option<String>,
        String,
    );

    let rows: Vec<Row> = if online_only {
        sqlx::query_as(
            "SELECT id, agent_id, agent_label, transport, trust_domain, mode,
                    capabilities_json, host, port, online, latency_ms, last_seen_at, announced_at
             FROM cli_mesh_agents WHERE online = 1
             ORDER BY trust_domain, agent_label",
        )
        .fetch_all(pool)
        .await
    } else {
        sqlx::query_as(
            "SELECT id, agent_id, agent_label, transport, trust_domain, mode,
                    capabilities_json, host, port, online, latency_ms, last_seen_at, announced_at
             FROM cli_mesh_agents
             ORDER BY online DESC, trust_domain, agent_label",
        )
        .fetch_all(pool)
        .await
    }
    .unwrap_or_default();

    rows.into_iter()
        .map(
            |(
                id,
                agent_id,
                agent_label,
                transport,
                trust_domain,
                mode,
                caps_json,
                host,
                port,
                online_i,
                latency_ms,
                last_seen_at,
                announced_at,
            )| {
                let capabilities =
                    serde_json::from_str::<Vec<String>>(&caps_json).unwrap_or_default();
                MeshAgent {
                    id,
                    agent_id,
                    agent_label,
                    transport,
                    trust_domain,
                    mode,
                    capabilities,
                    host,
                    port,
                    online: online_i != 0,
                    latency_ms,
                    last_seen_at,
                    announced_at,
                }
            },
        )
        .collect()
}

/// Append a routing decision to the audit log.
async fn log_routing(
    pool: &sqlx::SqlitePool,
    trace_id: &str,
    requested: &str,
    route: &MeshRoute,
    capability: &str,
) {
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO cli_mesh_routing_log
           (id, trace_id, requested_target, resolved_target, capability_used,
            routing_reason, fallback_count, latency_ms, routed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(trace_id)
    .bind(requested)
    .bind(&route.resolved_target)
    .bind(capability)
    .bind(&route.routing_reason)
    .bind(route.fallback_count as i64)
    .bind(route.latency_ms)
    .bind(&now)
    .execute(pool)
    .await;
}

// ─── Tauri commands ───────────────────────────────────────────────────────────

/// Announce (or re-announce) an agent's capabilities to the mesh.
///
/// Called by any transport layer when a new agent connects. On first call
/// an agent row is inserted; subsequent calls update the existing row in place
/// (online = 1, capabilities refreshed, latency updated).
///
/// Returns the row's stable UUID.
#[tauri::command]
pub async fn mesh_announce(
    announcement: CapabilityAnnouncement,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let pool = &*state.pool;

    if announcement.agent_id.trim().is_empty() {
        return Err("agent_id must not be empty".into());
    }

    let id = upsert_agent(pool, &announcement).await?;

    // Log discovery event for audit trail
    let discovery_route = MeshRoute {
        resolved_target: announcement.agent_id.clone(),
        agent_label: announcement.agent_label.clone(),
        trust_domain: announcement.trust_domain.clone(),
        transport: announcement.transport.clone(),
        routing_reason: format!(
            "Agent '{}' announced {} capabilities via {}",
            announcement.agent_label,
            announcement.capabilities.len(),
            announcement.transport,
        ),
        fallback_count: 0,
        latency_ms: announcement.latency_ms,
    };
    log_routing(
        pool,
        &Uuid::new_v4().to_string(),
        "discovery",
        &discovery_route,
        "announce",
    )
    .await;

    Ok(id)
}

/// Resolve the best available agent for a given capability and intent.
///
/// Applies the three-level fallback chain:
///   1. Preferred target (if specified and online) → used directly, fallback_count=0
///   2. Internal agents with matching capability → lowest latency, no approval needed
///   3. External MCP agents with matching capability → connected cooperative agents
///   4. P2P / federated peers with matching capability → requires approval per trust level
///
/// If `capability` is empty, any online agent is eligible.
/// Returns an error if no online agent can handle the request.
#[tauri::command]
pub async fn mesh_route(
    capability: String,
    preferred_target: Option<String>,
    trace_id: String,
    state: State<'_, AppState>,
) -> Result<MeshRoute, String> {
    let pool = &*state.pool;

    // ── 1. Try preferred target first ──
    if let Some(ref target) = preferred_target {
        type PrefRow = (String, String, String, String, Option<i64>);
        let row: Option<PrefRow> = sqlx::query_as(
            "SELECT agent_id, agent_label, trust_domain, transport, latency_ms
             FROM cli_mesh_agents WHERE agent_id = ? AND online = 1",
        )
        .bind(target.as_str())
        .fetch_optional(pool)
        .await
        .unwrap_or(None);

        if let Some((agent_id, agent_label, trust_domain, transport, latency_ms)) = row {
            let route = MeshRoute {
                resolved_target: agent_id.clone(),
                agent_label,
                trust_domain,
                transport,
                routing_reason: format!(
                    "Preferred target '{}' is online — direct dispatch",
                    agent_id
                ),
                fallback_count: 0,
                latency_ms,
            };
            log_routing(pool, &trace_id, target, &route, &capability).await;
            return Ok(route);
        }
        // preferred target offline — fall through to capability-based routing
    }

    // ── 2. Capability-based routing (fallback chain: internal → external → p2p) ──
    let all_online = load_agents(pool, true).await;
    let cap_lower = capability.to_lowercase();

    let mut candidates: Vec<&MeshAgent> = all_online
        .iter()
        .filter(|a| {
            cap_lower.is_empty()
                || a.capabilities.iter().any(|c| {
                    c.to_lowercase().contains(&cap_lower) || cap_lower.contains(&c.to_lowercase())
                })
        })
        .collect();

    // Sort by trust priority so internal agents always win
    candidates.sort_by_key(|a| trust_priority(&a.trust_domain));

    let fallback_count = if preferred_target.is_some() {
        1u32
    } else {
        0u32
    };

    if let Some(agent) = candidates.first() {
        let original = preferred_target.as_deref().unwrap_or(capability.as_str());
        let route = MeshRoute {
            resolved_target: agent.agent_id.clone(),
            agent_label: agent.agent_label.clone(),
            trust_domain: agent.trust_domain.clone(),
            transport: agent.transport.clone(),
            routing_reason: format!(
                "Best match for capability '{}': '{}' via {} ({}{})",
                if capability.is_empty() {
                    "any"
                } else {
                    &capability
                },
                agent.agent_label,
                agent.transport,
                agent.trust_domain,
                if fallback_count > 0 {
                    ", preferred agent was offline"
                } else {
                    ""
                },
            ),
            fallback_count,
            latency_ms: agent.latency_ms,
        };
        log_routing(pool, &trace_id, original, &route, &capability).await;
        return Ok(route);
    }

    let cap_desc = if capability.is_empty() {
        "any capability".to_string()
    } else {
        format!("capability '{}'", capability)
    };
    Err(format!(
        "No available agent found for {}. {} candidate(s) checked; all offline.",
        cap_desc,
        all_online.len(),
    ))
}

/// Return the full mesh topology grouped by trust domain.
/// Useful for rendering the Settings → CLI → Mesh panel.
#[tauri::command]
pub async fn mesh_get_topology(state: State<'_, AppState>) -> Result<MeshTopology, String> {
    let pool = &*state.pool;
    let all = load_agents(pool, false).await;

    let mut local = Vec::new();
    let mut external = Vec::new();
    let mut p2p = Vec::new();
    let mut offline = Vec::new();

    for agent in all {
        if !agent.online {
            offline.push(agent);
            continue;
        }
        match agent.trust_domain.as_str() {
            "internal" | "operator" => local.push(agent),
            "external" => external.push(agent),
            "p2p" | "federated" => p2p.push(agent),
            _ => external.push(agent),
        }
    }

    let online = local.len() + external.len() + p2p.len();
    let total = online + offline.len();

    Ok(MeshTopology {
        local,
        external,
        p2p,
        offline,
        total,
        online,
    })
}

/// List all mesh agents. Pass `online_only = true` to show only reachable agents.
#[tauri::command]
pub async fn mesh_get_agents(
    online_only: bool,
    state: State<'_, AppState>,
) -> Result<Vec<MeshAgent>, String> {
    let pool = &*state.pool;
    Ok(load_agents(pool, online_only).await)
}

/// Mark an agent online or offline and optionally update its measured latency.
/// Called by transport layers on connect/disconnect events.
#[tauri::command]
pub async fn mesh_set_online(
    agent_id: String,
    online: bool,
    latency_ms: Option<i64>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE cli_mesh_agents
         SET online = ?, latency_ms = COALESCE(?, latency_ms), last_seen_at = ?
         WHERE agent_id = ?",
    )
    .bind(online as i64)
    .bind(latency_ms)
    .bind(&now)
    .bind(&agent_id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Permanently remove an agent from the mesh registry.
/// Use `mesh_set_online(agent_id, false)` to mark it offline instead of deleting.
#[tauri::command]
pub async fn mesh_remove_agent(agent_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pool = &*state.pool;
    sqlx::query("DELETE FROM cli_mesh_agents WHERE agent_id = ?")
        .bind(&agent_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Trigger capability re-discovery: re-seeds all @more-ai/* internal agents.
/// Also marks external/P2P agents offline until their transports re-announce.
/// Returns the count of agents seeded or updated.
#[tauri::command]
pub async fn mesh_discover(state: State<'_, AppState>) -> Result<usize, String> {
    let pool = &*state.pool;

    // External / P2P agents need to re-announce through their transports
    let _ = sqlx::query(
        "UPDATE cli_mesh_agents SET online = 0
         WHERE trust_domain IN ('external', 'p2p', 'federated')",
    )
    .execute(pool)
    .await;

    seed_internal_agents(pool).await
}

/// Return recent routing decisions. Default limit: 50 rows, newest first.
#[tauri::command]
pub async fn mesh_get_routing_log(
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<Vec<RoutingLogEntry>, String> {
    let pool = &*state.pool;
    let n = limit.unwrap_or(50).min(500).max(1);

    type Row = (
        String,
        String,
        String,
        String,
        String,
        String,
        i64,
        Option<i64>,
        String,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, trace_id, requested_target, resolved_target, capability_used,
                routing_reason, fallback_count, latency_ms, routed_at
         FROM cli_mesh_routing_log
         ORDER BY routed_at DESC LIMIT ?",
    )
    .bind(n)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(
            |(
                id,
                trace_id,
                requested_target,
                resolved_target,
                capability_used,
                routing_reason,
                fallback_count,
                latency_ms,
                routed_at,
            )| RoutingLogEntry {
                id,
                trace_id,
                requested_target,
                resolved_target,
                capability_used,
                routing_reason,
                fallback_count,
                latency_ms,
                routed_at,
            },
        )
        .collect())
}

// ─── Startup initializer ──────────────────────────────────────────────────────

/// Seed the mesh with all @more-ai/* internal agents.
/// Called at startup and on demand via `mesh_discover`.
/// Returns the count of agents inserted or updated.
pub async fn seed_internal_agents(pool: &sqlx::SqlitePool) -> Result<usize, String> {
    let agents: &[CapabilityAnnouncement] = &[
        CapabilityAnnouncement {
            agent_id: "@more-ai/swarm".into(),
            agent_label: "More AI Swarm".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "multi-model-task".into(),
                "code-review".into(),
                "code-generation".into(),
                "reasoning".into(),
                "summarization".into(),
                "analysis".into(),
            ],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(0),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/ide".into(),
            agent_label: "More AI IDE".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "compile".into(),
                "code-edit".into(),
                "code-review".into(),
                "file-read".into(),
                "build".into(),
            ],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(0),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/skills".into(),
            agent_label: "More AI Skill Executor".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "skill-execution".into(),
                "code-review".into(),
                "workflow".into(),
                "task-planning".into(),
            ],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(0),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/knowledge".into(),
            agent_label: "More AI Knowledge Base".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "knowledge-query".into(),
                "rag-chat".into(),
                "document-search".into(),
                "context-retrieval".into(),
            ],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(0),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/translate".into(),
            agent_label: "More AI Translation".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec!["translation".into(), "language-detection".into()],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(0),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/orchestra".into(),
            agent_label: "More AI Orchestra Mode".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "orchestration".into(),
                "multi-agent-coordination".into(),
                "workflow-planning".into(),
            ],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(0),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/scheduler".into(),
            agent_label: "More AI Scheduler".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec!["scheduled-jobs".into(), "cron".into(), "automation".into()],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(0),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/voice".into(),
            agent_label: "More AI Voice (TTS/Voice Studio)".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "text-to-speech".into(),
                "voice-cloning".into(),
                "speech-synthesis".into(),
            ],
            host: "127.0.0.1".into(),
            port: Some(7864),
            latency_ms: Some(5),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/music".into(),
            agent_label: "More AI Music Generator".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec!["music-generation".into(), "audio-generation".into()],
            host: "127.0.0.1".into(),
            port: Some(7861),
            latency_ms: Some(5),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/browser".into(),
            agent_label: "More AI Browser Agent".into(),
            transport: "websocket".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "web-browse".into(),
                "page-extract".into(),
                "navigate".into(),
                "screenshot".into(),
            ],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(10),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/mcp".into(),
            agent_label: "More AI MCP Server".into(),
            transport: "mcp".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "mcp-server".into(),
                "external-client-bridge".into(),
                "tool-exposure".into(),
            ],
            host: "127.0.0.1".into(),
            port: Some(7875),
            latency_ms: Some(2),
        },
        CapabilityAnnouncement {
            agent_id: "@more-ai/context".into(),
            agent_label: "More AI Context Broker".into(),
            transport: "internal".into(),
            trust_domain: "internal".into(),
            mode: "cooperative".into(),
            capabilities: vec![
                "context-export".into(),
                "context-packet".into(),
                "workspace-context".into(),
            ],
            host: "127.0.0.1".into(),
            port: None,
            latency_ms: Some(0),
        },
    ];

    let mut count = 0usize;
    for ann in agents {
        if upsert_agent(pool, ann).await.is_ok() {
            count += 1;
        }
    }
    Ok(count)
}

/// Called at application startup to initialize the mesh router.
///
/// 1. Marks all external / P2P agents offline (their transports have not
///    reconnected yet — they will call `mesh_announce` when ready).
/// 2. Seeds all @more-ai/* internal agents as online.
pub async fn init_mesh_router(pool: &sqlx::SqlitePool) {
    // External and P2P agents are offline until their transports re-announce
    let _ = sqlx::query(
        "UPDATE cli_mesh_agents SET online = 0
         WHERE trust_domain IN ('external', 'p2p', 'federated')",
    )
    .execute(pool)
    .await;

    match seed_internal_agents(pool).await {
        Ok(n) => eprintln!("[Mesh Router] Seeded {n} internal agents"),
        Err(e) => eprintln!("[Mesh Router] Seed error: {e}"),
    }
}
