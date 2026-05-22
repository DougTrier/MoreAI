-- Migration 0255 — I0: CLI Bus Flight Events
-- Lightweight telemetry table for the intelligence layer.
-- Records structured dispatch / completion events from the CLI bus.
-- Separate from cli_commands (full audit log) — flight_events is the
-- narrow-column feed consumed by DNA (I1), topology map (I3), and
-- the Runtime Watchdog heartbeat counter.
-- Retained indefinitely; rolling cleanup handled by maintenance.rs.

CREATE TABLE flight_events (
    id             TEXT    PRIMARY KEY,
    command_id     TEXT    NOT NULL,   -- FK into cli_commands.id
    session_id     TEXT    NOT NULL DEFAULT '',
    source_agent   TEXT    NOT NULL DEFAULT '',
    target_agent   TEXT    NOT NULL DEFAULT '',
    intent         TEXT    NOT NULL DEFAULT '',
    command        TEXT    NOT NULL DEFAULT '',
    event_type     TEXT    NOT NULL DEFAULT 'dispatch'
                   CHECK(event_type IN ('dispatch', 'completion')),
    status         TEXT    NOT NULL DEFAULT 'dispatched',
    latency_ms     INTEGER,
    error_msg      TEXT,
    dispatched_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    completed_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_flight_events_command
    ON flight_events(command_id);
CREATE INDEX IF NOT EXISTS idx_flight_events_session
    ON flight_events(session_id, dispatched_at DESC);
CREATE INDEX IF NOT EXISTS idx_flight_events_target
    ON flight_events(target_agent, dispatched_at DESC);
CREATE INDEX IF NOT EXISTS idx_flight_events_type_status
    ON flight_events(event_type, status, dispatched_at DESC);
