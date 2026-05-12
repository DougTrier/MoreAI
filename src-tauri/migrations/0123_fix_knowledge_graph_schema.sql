-- Fix kg_nodes: add source_session_id, confidence, updated_at columns.
-- Fix kg_edges: rename from_node→from_node_id, to_node→to_node_id, edge_type→relation_type,
--              and add properties + source_session_id columns.

-- 1. Extend kg_nodes
ALTER TABLE kg_nodes ADD COLUMN source_session_id TEXT;
ALTER TABLE kg_nodes ADD COLUMN confidence        REAL NOT NULL DEFAULT 1.0;
ALTER TABLE kg_nodes ADD COLUMN updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- 2. Recreate kg_edges with renamed columns and new columns.
--    We preserve existing data by copying with column remapping.
CREATE TABLE kg_edges_new (
    id                TEXT PRIMARY KEY,
    from_node_id      TEXT NOT NULL REFERENCES kg_nodes(id) ON DELETE CASCADE,
    to_node_id        TEXT NOT NULL REFERENCES kg_nodes(id) ON DELETE CASCADE,
    relation_type     TEXT NOT NULL,
    weight            REAL NOT NULL DEFAULT 1.0,
    properties        TEXT NOT NULL DEFAULT '{}',
    source_session_id TEXT,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO kg_edges_new (id, from_node_id, to_node_id, relation_type, weight, created_at)
SELECT id, from_node, to_node, edge_type, weight, created_at FROM kg_edges;

DROP TABLE kg_edges;
ALTER TABLE kg_edges_new RENAME TO kg_edges;

CREATE INDEX IF NOT EXISTS idx_kg_edges_from     ON kg_edges(from_node_id);
CREATE INDEX IF NOT EXISTS idx_kg_edges_to       ON kg_edges(to_node_id);
CREATE INDEX IF NOT EXISTS idx_kg_edges_relation ON kg_edges(relation_type);
