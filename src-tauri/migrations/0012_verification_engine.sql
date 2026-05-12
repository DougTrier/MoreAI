-- Migration: 0012_verification_engine
-- Purpose: Schema for Phase 5 Verification Engine (append-only proof trails)

-- 1. task_completion_attempts
CREATE TABLE IF NOT EXISTS task_completion_attempts (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    session_id TEXT REFERENCES sessions(id),
    initiating_model_id TEXT REFERENCES models(id),
    governance_hash TEXT NOT NULL,
    boundary_decision_json TEXT NOT NULL,
    attempt_status TEXT NOT NULL CHECK(attempt_status IN ('pending_verification', 'verified', 'rejected')),
    attempted_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attempts_task ON task_completion_attempts(task_id);
CREATE INDEX IF NOT EXISTS idx_attempts_session ON task_completion_attempts(session_id);

-- 2. verification_runs
CREATE TABLE IF NOT EXISTS verification_runs (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES task_completion_attempts(id),
    run_status TEXT NOT NULL CHECK(run_status IN ('unverified', 'evidence_collected', 'verifier_required', 'verified', 'rejected')),
    trust_policy_snapshot TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_attempt ON verification_runs(attempt_id);
CREATE INDEX IF NOT EXISTS idx_runs_status ON verification_runs(run_status);

-- 3. verification_evidence
CREATE TABLE IF NOT EXISTS verification_evidence (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES verification_runs(id),
    evidence_type TEXT NOT NULL CHECK(evidence_type IN ('file_exists', 'file_changed', 'build_passed', 'test_passed', 'lint_passed')),
    payload TEXT NOT NULL,
    evidence_hash TEXT NOT NULL,
    collected_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_evidence_run ON verification_evidence(run_id);

-- 4. verification_decisions
CREATE TABLE IF NOT EXISTS verification_decisions (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES verification_runs(id),
    verifier_type TEXT NOT NULL CHECK(verifier_type IN ('model', 'human')),
    verifier_id TEXT NOT NULL,
    decision TEXT NOT NULL CHECK(decision IN ('approve', 'reject')),
    reason TEXT,
    decided_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_decisions_run ON verification_decisions(run_id);
CREATE INDEX IF NOT EXISTS idx_decisions_verifier ON verification_decisions(verifier_id);
