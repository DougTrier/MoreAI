-- Migration 0253 — Phase 9B: P2P Conductor Federation + Signed Capability Envelopes
-- Tracks Joint Master / Peer Sub-Orchestrator relationships between two federated
-- More AI peers. Each peer publishes a Signed Capability Envelope (9B.0) describing
-- its hardware capacity, which the Joint Master stores here to allocate roles by
-- actual capability rather than assuming symmetry.

CREATE TABLE conductor_p2p_federation (
    id                       TEXT    PRIMARY KEY,
    master_session_id        TEXT    NOT NULL REFERENCES conductor_sessions(id),
    peer_session_id          TEXT    NOT NULL,   -- remote peer's conductor_sessions.id
    master_peer_id           TEXT    NOT NULL,   -- p2p_peers.id of the Joint Master
    peer_peer_id             TEXT    NOT NULL,   -- p2p_peers.id of the Peer Sub-Orchestrator
    status                   TEXT    NOT NULL DEFAULT 'active',
    authority_mode           TEXT    NOT NULL DEFAULT 'master_leads',
    combined_max_fan_out     INTEGER NOT NULL DEFAULT 0,
    combined_max_depth       INTEGER NOT NULL DEFAULT 0,
    peer1_hardware_tier      TEXT    NOT NULL DEFAULT 'standard',
    peer2_hardware_tier      TEXT    NOT NULL DEFAULT 'standard',
    -- 9B.0: Signed Peer Capability Envelopes.
    -- Refreshed every 60 s by the live P2P connection; last-known-good used on degraded.
    peer1_capability_json    TEXT    NOT NULL DEFAULT '{}',
    peer2_capability_json    TEXT    NOT NULL DEFAULT '{}',
    peer1_envelope_updated_at TEXT,
    peer2_envelope_updated_at TEXT,
    established_at           TEXT    NOT NULL DEFAULT (datetime('now')),
    disconnected_at          TEXT,
    reconciliation_json      TEXT    NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_cpf_master ON conductor_p2p_federation(master_session_id);
CREATE INDEX IF NOT EXISTS idx_cpf_status ON conductor_p2p_federation(status);
