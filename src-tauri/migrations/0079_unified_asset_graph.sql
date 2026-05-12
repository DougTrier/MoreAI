-- Migration: T48 Unified Asset Graph

CREATE TABLE entities (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    entity_type TEXT NOT NULL, -- e.g., 'character', 'prop', 'environment'
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Note: 'assets' table doesn't formally exist in all instances of the sqlite schema since we usually use table names like 'game_assets', 'voice_profiles', etc.
-- Let's add entity_id to the specific asset tables we know exist.
ALTER TABLE game_assets ADD COLUMN entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL;
ALTER TABLE saved_agents ADD COLUMN entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL;
ALTER TABLE avatar_jobs ADD COLUMN entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL;
