-- 0030_intent_log.sql
-- Pre-dispatch intent entries written synchronously before every step dispatch.
-- The intent log write MUST commit before the Worker is called (Executor Contract
-- Section 3). If this write fails, the step does not run (EXC-E-002).
-- status values: 'about_to_do' (dispatch will proceed) |
--                'blocked_from_doing' (dispatch rejected — see blocked_reason_json)
-- about_to_do_json:   {action, model, execution_context, estimated_cost}
-- allowed_to_do_json: {read_paths[], write_paths[], vram_required}
-- blocked_reason_json:{rule, explanation} — NULL when status = 'about_to_do'
-- One row per dispatch attempt — retries produce additional rows for the same step.

CREATE TABLE IF NOT EXISTS intent_log (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id               TEXT    NOT NULL,                 -- no FK — log must survive run deletion
    step_id              TEXT    NOT NULL,
    timestamp            TEXT    NOT NULL,                 -- ISO-8601, when entry was written
    status               TEXT    NOT NULL
                                 CHECK(status IN ('about_to_do', 'blocked_from_doing', 'user_override')),
    about_to_do_json     TEXT    NOT NULL,                 -- always present
    allowed_to_do_json   TEXT    NOT NULL,                 -- always present
    blocked_reason_json  TEXT,                             -- NULL unless blocked_from_doing
    override_json        TEXT                              -- filled in for user_override status
);

CREATE INDEX IF NOT EXISTS idx_intent_run_step ON intent_log(run_id, step_id);
CREATE INDEX IF NOT EXISTS idx_intent_run_id   ON intent_log(run_id);
