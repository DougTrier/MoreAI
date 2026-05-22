-- Migration 0265 — I3: Execution Topology Map
-- Three tables:
--   topology_nodes     — current state of every node in the intelligence fabric
--   topology_edges     — active data-flow edges between nodes
--   topology_snapshots — ring buffer of topology change events (max 1000 rows)
--
-- The React TopologyMap.tsx component reads from these tables via Tauri commands.
-- Write actions (re-route, pause) go through the same governance gate as any CLI command.
-- No new data leaves the system — the map reads from the existing CLI bus event stream.

CREATE TABLE IF NOT EXISTS topology_nodes (
    node_id      TEXT    PRIMARY KEY,
    kind         TEXT    NOT NULL
                 CHECK(kind IN ('agent','skill','model','integration','p2p_peer','browser','other')),
    label        TEXT    NOT NULL DEFAULT '',
    state        TEXT    NOT NULL DEFAULT 'idle'
                 CHECK(state IN ('active','waiting','blocked','idle')),
    trust_domain TEXT    NOT NULL DEFAULT 'internal',
    metadata_json TEXT   NOT NULL DEFAULT '{}',
    last_seen    TEXT    NOT NULL DEFAULT (datetime('now')),
    first_seen   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_topo_nodes_state
    ON topology_nodes(state, last_seen DESC);

CREATE INDEX IF NOT EXISTS idx_topo_nodes_kind
    ON topology_nodes(kind, state);

-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS topology_edges (
    edge_id     TEXT    PRIMARY KEY,
    source_id   TEXT    NOT NULL,
    target_id   TEXT    NOT NULL,
    edge_type   TEXT    NOT NULL DEFAULT 'command'
                CHECK(edge_type IN ('command','data_flow','p2p_channel','browser_action')),
    state       TEXT    NOT NULL DEFAULT 'active'
                CHECK(state IN ('active','paused','completed','error')),
    command_id  TEXT    NOT NULL DEFAULT '',
    last_active TEXT    NOT NULL DEFAULT (datetime('now')),
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(source_id, target_id, command_id)
);

CREATE INDEX IF NOT EXISTS idx_topo_edges_source
    ON topology_edges(source_id, state);

CREATE INDEX IF NOT EXISTS idx_topo_edges_target
    ON topology_edges(target_id, state);

-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS topology_snapshots (
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,   -- ring buffer sequence
    event_type   TEXT    NOT NULL,   -- node_state_change|edge_added|edge_removed|node_added|node_removed
    node_id      TEXT    NOT NULL DEFAULT '',
    node_kind    TEXT    NOT NULL DEFAULT '',
    from_state   TEXT    NOT NULL DEFAULT '',
    to_state     TEXT    NOT NULL DEFAULT '',
    edge_id      TEXT    NOT NULL DEFAULT '',
    payload_json TEXT    NOT NULL DEFAULT '{}',
    snapshot_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_topo_snap_recent
    ON topology_snapshots(snapshot_at DESC);
