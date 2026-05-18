-- Migration 0202 — Rolling Summary
ALTER TABLE sessions ADD COLUMN rolling_summary              TEXT;
ALTER TABLE sessions ADD COLUMN rolling_summary_updated_at   TEXT;
ALTER TABLE sessions ADD COLUMN rolling_summary_token_est    INTEGER;
