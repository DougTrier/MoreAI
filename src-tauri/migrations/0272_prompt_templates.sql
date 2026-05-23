-- O14 — Prompt Template Learning
-- Stores learned prompt phrase patterns that correlate with higher acceptance rates.
-- Populated by analyze_prompt_templates — runs locally against sessions + execution_traces.
-- No prompt content leaves the device. All scoring is frequency analysis only.

CREATE TABLE IF NOT EXISTS prompt_templates (
    id                TEXT    PRIMARY KEY,
    model_bucket      TEXT    NOT NULL,  -- anthropic | openai | google | qwen | llama | mistral | local | any
    task_type         TEXT    NOT NULL,
    template_phrase   TEXT    NOT NULL,  -- instruction snippet that correlates with acceptance
    acceptance_delta  REAL    NOT NULL,  -- accepted_rate_with_phrase - accepted_rate_without
    run_count_with    INTEGER NOT NULL DEFAULT 0,  -- sessions where phrase appeared
    run_count_without INTEGER NOT NULL DEFAULT 0,  -- sessions where phrase was absent
    enabled           INTEGER NOT NULL DEFAULT 1,
    dismissed         INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ptem_phrase  ON prompt_templates(model_bucket, task_type, template_phrase);
CREATE INDEX IF NOT EXISTS idx_ptem_task    ON prompt_templates(task_type, enabled, dismissed);
CREATE INDEX IF NOT EXISTS idx_ptem_delta   ON prompt_templates(acceptance_delta DESC);
CREATE INDEX IF NOT EXISTS idx_ptem_active  ON prompt_templates(dismissed, enabled, acceptance_delta DESC);
