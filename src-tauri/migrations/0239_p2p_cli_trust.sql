-- Migration 0239 — P2P CLI Trust Levels
-- Per-peer CLI trust negotiation for Phase 4 P2P CLI Federation.
-- Extends p2p_peers with CLI-specific trust configuration.

ALTER TABLE p2p_peers ADD COLUMN cli_trust_level TEXT NOT NULL DEFAULT 'supervised'
    CHECK(cli_trust_level IN ('observer','supervised','shared','federated'));

ALTER TABLE p2p_peers ADD COLUMN cli_enabled INTEGER NOT NULL DEFAULT 0;

ALTER TABLE p2p_peers ADD COLUMN cli_permission_ceiling TEXT NOT NULL DEFAULT 'read_only'
    CHECK(cli_permission_ceiling IN (
        'read_only','suggest_only','execute_governed','execute_autonomous'
    ));

ALTER TABLE p2p_peers ADD COLUMN cli_governance_scope TEXT NOT NULL DEFAULT 'local';

ALTER TABLE p2p_peers ADD COLUMN cli_trust_set_at TEXT;
