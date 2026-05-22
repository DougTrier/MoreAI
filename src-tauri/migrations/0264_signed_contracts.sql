-- Migration 0264 — I8: Signed Execution Contracts
-- Extends the existing agent_contracts table with signing and sharing metadata.
-- Contracts are now exportable as .more-ai-contract JSON files, signed with the
-- local P-256 identity key (same key used for P2P Collaborate).
-- Verification is always local — no PKI server, no certificate authority.

ALTER TABLE agent_contracts ADD COLUMN contract_signature   TEXT    NOT NULL DEFAULT '';
ALTER TABLE agent_contracts ADD COLUMN contract_public_key  TEXT    NOT NULL DEFAULT '';
ALTER TABLE agent_contracts ADD COLUMN governance_hash      TEXT    NOT NULL DEFAULT '';
ALTER TABLE agent_contracts ADD COLUMN contract_version     TEXT    NOT NULL DEFAULT '1.0.0';
ALTER TABLE agent_contracts ADD COLUMN contract_author      TEXT    NOT NULL DEFAULT '';
ALTER TABLE agent_contracts ADD COLUMN scope_json           TEXT    NOT NULL DEFAULT '[]';
ALTER TABLE agent_contracts ADD COLUMN allowed_skills_json  TEXT    NOT NULL DEFAULT '[]';
ALTER TABLE agent_contracts ADD COLUMN forbidden_skills_json TEXT   NOT NULL DEFAULT '[]';
ALTER TABLE agent_contracts ADD COLUMN permission_ceiling   TEXT    NOT NULL DEFAULT 'interactive';
ALTER TABLE agent_contracts ADD COLUMN max_duration_s       INTEGER NOT NULL DEFAULT 1800;
ALTER TABLE agent_contracts ADD COLUMN is_imported          INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_contracts ADD COLUMN revoked              INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_contracts ADD COLUMN issued_at            TEXT    NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_ac_signed
    ON agent_contracts(contract_signature, revoked);

CREATE INDEX IF NOT EXISTS idx_ac_imported
    ON agent_contracts(is_imported, revoked);
