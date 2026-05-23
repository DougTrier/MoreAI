-- O4 — Dynamic Skill Specialization
-- Stores per-(agent_type, project_id) specialization profiles derived from
-- accumulated accepted outputs, alignment signals, and failure pattern corrections.
-- These profiles are prepended to agent system prompts to reduce first-attempt failures.
--
-- profile_type: task_type value from execution_traces (code_review, analysis, translation, …)
-- project_id:   NULL = app-global (all sessions); set to projects.id when explicitly linked
-- rules_json:   JSON array of {source, text, weight, created_at}
--               source: "accepted_pattern" | "alignment_signal" | "failure_correction" | "manual"
-- run_count:    accepted runs that contributed to this profile
-- enabled:      0 = profile exists but is not injected into prompts

CREATE TABLE IF NOT EXISTS skill_specialization_profiles (
    id              TEXT    PRIMARY KEY,
    profile_type    TEXT    NOT NULL,            -- agent/task type, e.g. "code_review"
    project_id      TEXT            DEFAULT NULL,-- NULL = global
    rules_json      TEXT    NOT NULL DEFAULT '[]',
    run_count       INTEGER NOT NULL DEFAULT 0,
    last_updated    TEXT    NOT NULL DEFAULT (datetime('now')),
    enabled         INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Only one profile per (agent type, project) combination
CREATE UNIQUE INDEX IF NOT EXISTS idx_ssp_type_project
    ON skill_specialization_profiles(profile_type, COALESCE(project_id, ''));

CREATE INDEX IF NOT EXISTS idx_ssp_type    ON skill_specialization_profiles(profile_type);
CREATE INDEX IF NOT EXISTS idx_ssp_enabled ON skill_specialization_profiles(enabled, last_updated DESC);
