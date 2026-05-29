-- 0298_bee_manual_fts — FTS5 full-text index of the built-in Manual
-- Searched by DugBee and agent tools to answer "how do I..." questions.
-- Populated at runtime by seed_manual_fts Tauri command (called from ManualWorkspace).

CREATE VIRTUAL TABLE IF NOT EXISTS bee_manual_fts USING fts5(
    section_id UNINDEXED,
    title,
    body,
    tokenize = 'porter unicode61'
);
