-- Migration: Phase 30 Project Workspace Layer

-- 1. Create the projects table
CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Insert a default project to hold existing orphans
INSERT INTO projects (id, name, description, created_at, updated_at)
VALUES ('default-project-uuid-0000-000000000000', 'Default Project', 'The default workspace', datetime('now'), datetime('now'));

-- 2. Add project_id to sessions
ALTER TABLE sessions ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE CASCADE;
UPDATE sessions SET project_id = 'default-project-uuid-0000-000000000000' WHERE project_id IS NULL;

-- Conversations and Assets tables do not actually exist as base tables (they are views or split up)
-- We will just apply project_id to sessions.
