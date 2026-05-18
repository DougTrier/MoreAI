ALTER TABLE sessions ADD COLUMN correction_count  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN first_pass        INTEGER;  -- 1=yes, 0=no, NULL=still open
ALTER TABLE sessions ADD COLUMN gate_passed       INTEGER;  -- 1=verified, 0=failed, NULL=no code gate
ALTER TABLE sessions ADD COLUMN session_cost_usd  REAL    NOT NULL DEFAULT 0.0;
ALTER TABLE sessions ADD COLUMN execution_mode    TEXT    NOT NULL DEFAULT 'governed';

ALTER TABLE session_responses ADD COLUMN actual_cost_usd  REAL    NOT NULL DEFAULT 0.0;
ALTER TABLE session_responses ADD COLUMN input_tokens     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE session_responses ADD COLUMN output_tokens    INTEGER NOT NULL DEFAULT 0;
