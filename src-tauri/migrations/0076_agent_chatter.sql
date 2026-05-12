-- 0076_agent_chatter.sql — Phase 23B Agent Chatter Protocol

CREATE TABLE IF NOT EXISTS chatter_sessions (
    session_id        TEXT PRIMARY KEY NOT NULL,
    user_prompt       TEXT NOT NULL,
    policy            TEXT NOT NULL,    -- 'auto' | 'speed_depth_critic' | 'consensus' | 'custom:{...}'
    started_at        TEXT NOT NULL,
    completed_at      TEXT,
    status            TEXT NOT NULL CHECK (status IN ('running','completed','failed','cancelled')),
    final_output      TEXT,
    total_turns       INTEGER NOT NULL DEFAULT 0,
    total_cost_usd    REAL DEFAULT 0,
    user_rating       INTEGER  -- nullable, set after completion
);

CREATE TABLE IF NOT EXISTS chatter_messages (
    message_id        TEXT PRIMARY KEY NOT NULL,
    session_id        TEXT NOT NULL REFERENCES chatter_sessions(session_id) ON DELETE CASCADE,
    turn_index        INTEGER NOT NULL,
    from_role         TEXT,
    to_role           TEXT NOT NULL,
    from_model        TEXT,
    to_model          TEXT NOT NULL,
    provider          TEXT NOT NULL,
    user_prompt       TEXT NOT NULL,
    previous_output   TEXT,
    handoff_reason    TEXT NOT NULL,
    system_prompt     TEXT NOT NULL,
    output            TEXT, -- serialized StructuredReasoning (SRP) JSON
    started_at        TEXT NOT NULL,
    completed_at      TEXT,
    status            TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
    error_message     TEXT,
    prev_message_hash TEXT NOT NULL,
    message_hash      TEXT NOT NULL,
    cost_usd          REAL,
    latency_ms        INTEGER
);

CREATE INDEX IF NOT EXISTS idx_chatter_msg_session ON chatter_messages(session_id, turn_index);

CREATE TABLE IF NOT EXISTS chatter_policies (
    policy_id      TEXT PRIMARY KEY NOT NULL,
    name           TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    steps_json     TEXT NOT NULL,    -- ordered array: [{role, model_pref, on_failure}]
    user_authored  INTEGER NOT NULL DEFAULT 0,  -- 1 = user-saved custom
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
);

-- Seed: built-in policies
INSERT OR IGNORE INTO chatter_policies (policy_id, name, description, steps_json, created_at, updated_at) VALUES
  ('speed_depth_critic',
   'Speed → Depth → Critic',
   'Fast draft, deep refinement, constructive critic. The default for complex tasks.',
   '[{"role":"drafter","prefer":"flash"},{"role":"analyst","prefer":"frontier"},{"role":"critic_constructive","prefer":"local_or_frontier"}]',
   datetime('now'), datetime('now')),
  ('research_then_write',
   'Research → Analyst → Storyteller',
   'For long-form writing tasks. Researcher enumerates needs, analyst writes, storyteller polishes.',
   '[{"role":"researcher","prefer":"frontier"},{"role":"analyst","prefer":"frontier"},{"role":"storyteller","prefer":"local"}]',
   datetime('now'), datetime('now')),
  ('consensus_3',
   'Three-way consensus',
   'Fan out to three models, then synthesize the best answer.',
   '[{"role":"drafter","prefer":"flash","fanout":3,"synthesize_with":"analyst"}]',
   datetime('now'), datetime('now')),
  ('humanize_only',
   'Humanizer pass only',
   'Single local-model pass. Use for drafts that just need natural-voice rewriting.',
   '[{"role":"humanizer","prefer":"local"}]',
   datetime('now'), datetime('now'));
