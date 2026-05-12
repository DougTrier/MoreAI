-- Phase 30B: App Scanner — training + window management columns
ALTER TABLE external_apps ADD COLUMN installed_version TEXT;
ALTER TABLE external_apps ADD COLUMN publisher TEXT;
ALTER TABLE external_apps ADD COLUMN training_status TEXT NOT NULL DEFAULT 'untrained';
ALTER TABLE external_apps ADD COLUMN trained_at TEXT;
ALTER TABLE external_apps ADD COLUMN knowledge_chunk_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE external_apps ADD COLUMN automation_tier TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE external_apps ADD COLUMN window_width INTEGER NOT NULL DEFAULT 1280;
ALTER TABLE external_apps ADD COLUMN window_height INTEGER NOT NULL DEFAULT 720;
ALTER TABLE external_apps ADD COLUMN use_virtual_desktop INTEGER NOT NULL DEFAULT 0;
