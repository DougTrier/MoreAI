-- Migration 0252 — Phase 9B: Worker Heartbeat Lease Table
-- Each active worker slot holds a time-bounded lease. If the worker fails
-- to renew it (crash, hang, P2P transport loss), the lease expires and file
-- reservations are released automatically. Prevents zombie workers deadlocking
-- the swarm.

CREATE TABLE conductor_worker_leases (
    id                  TEXT    PRIMARY KEY,
    session_id          TEXT    NOT NULL REFERENCES conductor_sessions(id) ON DELETE CASCADE,
    worker_model_id     TEXT    NOT NULL,
    role_type           TEXT    NOT NULL DEFAULT 'standard',
    last_heartbeat_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    lease_expires_at    TEXT    NOT NULL,
    status              TEXT    NOT NULL DEFAULT 'active',
    stall_count         INTEGER NOT NULL DEFAULT 0,
    granted_at          TEXT    NOT NULL DEFAULT (datetime('now')),
    released_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_cwl_session  ON conductor_worker_leases(session_id, status);
CREATE INDEX IF NOT EXISTS idx_cwl_expiry   ON conductor_worker_leases(lease_expires_at, status);
CREATE INDEX IF NOT EXISTS idx_cwl_worker   ON conductor_worker_leases(worker_model_id, status);
