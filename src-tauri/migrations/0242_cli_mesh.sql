-- Migration 0242 — AI Application Mesh (Phase 5)
-- ================================================
-- The CLI Router gains a mesh routing table: a graph of all known agents
-- across all transports (internal, MCP, WebSocket, P2P, pipe), their declared
-- capabilities, and their current online status.
--
-- cli_mesh_agents     — registered mesh participants; upserted on announce
-- cli_mesh_routing_log — one row per routing decision; used for audit + learning

-- Mesh agent registry
CREATE TABLE IF NOT EXISTS cli_mesh_agents (
    id                TEXT PRIMARY KEY,
    agent_id          TEXT NOT NULL UNIQUE,          -- e.g. "@more-ai/swarm", "claude-desktop-01"
    agent_label       TEXT NOT NULL,                 -- human-readable display name
    transport         TEXT NOT NULL,                 -- internal|websocket|mcp|pipe|p2p
    trust_domain      TEXT NOT NULL,                 -- internal|operator|external|p2p|federated
    mode              TEXT NOT NULL DEFAULT 'passive', -- passive|cooperative|delegated|federated
    capabilities_json TEXT NOT NULL DEFAULT '[]',    -- JSON array of capability strings
    host              TEXT NOT NULL DEFAULT '127.0.0.1',
    port              INTEGER,                        -- transport port, NULL for in-process agents
    online            INTEGER NOT NULL DEFAULT 0,    -- 1 = reachable, 0 = offline
    latency_ms        INTEGER,                        -- last measured round-trip, NULL = unknown
    last_seen_at      TEXT,                           -- ISO-8601 timestamp of last heartbeat
    announced_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_mesh_agents_online   ON cli_mesh_agents(online, trust_domain);
CREATE INDEX IF NOT EXISTS idx_mesh_agents_agent_id ON cli_mesh_agents(agent_id);
CREATE INDEX IF NOT EXISTS idx_mesh_agents_transport ON cli_mesh_agents(transport, online);

-- Routing decision log — one row per resolved route
CREATE TABLE IF NOT EXISTS cli_mesh_routing_log (
    id                TEXT PRIMARY KEY,
    trace_id          TEXT NOT NULL,                 -- links to the originating CLICommand trace
    requested_target  TEXT NOT NULL,                 -- what was originally requested
    resolved_target   TEXT NOT NULL,                 -- what actually handled the request
    capability_used   TEXT NOT NULL DEFAULT '',      -- capability that drove the match
    routing_reason    TEXT NOT NULL,                 -- human-readable explanation of the decision
    fallback_count    INTEGER NOT NULL DEFAULT 0,    -- number of preferred agents tried before this one
    latency_ms        INTEGER,                        -- resolved agent's latency at routing time
    routed_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_mesh_routing_trace ON cli_mesh_routing_log(trace_id);
CREATE INDEX IF NOT EXISTS idx_mesh_routing_time  ON cli_mesh_routing_log(routed_at DESC);
