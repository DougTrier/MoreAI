CREATE TABLE IF NOT EXISTS skill_compilations (
    id                 TEXT PRIMARY KEY NOT NULL,
    skill_name         TEXT NOT NULL,
    task_description   TEXT NOT NULL,           -- user's free-text "what should this skill do?"
    capability         TEXT NOT NULL,           -- one of T1's 11 capabilities
    base_model         TEXT NOT NULL,           -- 'llama-3.1-8b' | 'qwen-2.5-7b' etc.
    teacher_models     TEXT NOT NULL,           -- JSON array: ['deepseek-coder', 'gemini-pro']
    samples_target     INTEGER NOT NULL,        -- how many training pairs to generate
    samples_generated  INTEGER NOT NULL DEFAULT 0,
    samples_kept       INTEGER NOT NULL DEFAULT 0,    -- post-filter
    status             TEXT NOT NULL CHECK (status IN (
                          'pending', 'generating_data', 'filtering',
                          'training', 'evaluating', 'ready', 'failed'
                       )),
    output_path        TEXT,                    -- where the LoRA weights are saved
    eval_score         REAL,                    -- 0-1 quality vs teachers
    cost_usd           REAL,                    -- total spend on data gen
    started_at         TEXT,
    completed_at       TEXT,
    error_message      TEXT,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_training_pairs (
    id              TEXT PRIMARY KEY NOT NULL,
    compilation_id  TEXT NOT NULL REFERENCES skill_compilations(id) ON DELETE CASCADE,
    input_text      TEXT NOT NULL,
    output_text     TEXT NOT NULL,
    teacher         TEXT NOT NULL,              -- which teacher generated it
    agreement_score REAL,                       -- cross-model agreement (0-1)
    kept            INTEGER NOT NULL DEFAULT 1, -- 1 if passed filter
    created_at      TEXT NOT NULL
);

CREATE INDEX idx_stp_compilation ON skill_training_pairs(compilation_id);
