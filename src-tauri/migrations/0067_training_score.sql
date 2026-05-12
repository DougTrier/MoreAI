-- Phase 30C: Training score + source diversity tracking
ALTER TABLE external_apps ADD COLUMN training_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE external_apps ADD COLUMN training_source_count INTEGER NOT NULL DEFAULT 0;
