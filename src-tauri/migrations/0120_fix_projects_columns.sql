-- Add columns to projects table that were declared in 0097 but blocked by CREATE TABLE IF NOT EXISTS.
-- 0078 created the projects table without these fields; this migration adds them.

ALTER TABLE projects ADD COLUMN brand_voice TEXT;
ALTER TABLE projects ADD COLUMN style_preferences TEXT;
ALTER TABLE projects ADD COLUMN file_locations_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN preferred_models_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN budget_usd REAL NOT NULL DEFAULT 0.0;
ALTER TABLE projects ADD COLUMN publishing_channels_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN client_constraints_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN reusable_prompts_json TEXT NOT NULL DEFAULT '[]';
