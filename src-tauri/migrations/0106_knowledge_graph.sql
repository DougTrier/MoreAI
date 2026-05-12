-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Operational knowledge graph: nodes and edges connecting all More AI entities.

CREATE TABLE IF NOT EXISTS kg_nodes (
    id          TEXT PRIMARY KEY,
    node_type   TEXT NOT NULL,
    label       TEXT NOT NULL,
    properties  TEXT NOT NULL DEFAULT '{}',
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS kg_edges (
    id          TEXT PRIMARY KEY,
    from_node   TEXT NOT NULL REFERENCES kg_nodes(id) ON DELETE CASCADE,
    to_node     TEXT NOT NULL REFERENCES kg_nodes(id) ON DELETE CASCADE,
    edge_type   TEXT NOT NULL,
    weight      REAL NOT NULL DEFAULT 1.0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_kg_nodes_type  ON kg_nodes(node_type);
CREATE INDEX IF NOT EXISTS idx_kg_nodes_label ON kg_nodes(label);
CREATE INDEX IF NOT EXISTS idx_kg_edges_from  ON kg_edges(from_node);
CREATE INDEX IF NOT EXISTS idx_kg_edges_to    ON kg_edges(to_node);
CREATE INDEX IF NOT EXISTS idx_kg_edges_type  ON kg_edges(edge_type);
