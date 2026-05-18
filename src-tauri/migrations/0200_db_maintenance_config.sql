-- 0200_db_maintenance_config.sql
-- Rolling database cleanup configuration table.
-- Stores retention windows and tracks the last maintenance run.
-- Written by maintenance.rs; never written by models.

CREATE TABLE IF NOT EXISTS db_maintenance_config (
    id                        TEXT PRIMARY KEY DEFAULT 'singleton',
    retention_months_runs     INTEGER NOT NULL DEFAULT 12,
    retention_months_audits   INTEGER NOT NULL DEFAULT 24,
    last_maintenance_at       TEXT
);

-- Seed the singleton row so maintenance.rs can always UPDATE without INSERT.
INSERT OR IGNORE INTO db_maintenance_config (id) VALUES ('singleton');
