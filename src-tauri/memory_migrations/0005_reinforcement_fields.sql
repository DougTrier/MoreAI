-- Task 2.3: Reinforcement & Decay Engine

-- Add archived and reinforcement fields to personal_workflow_memory
ALTER TABLE personal_workflow_memory ADD COLUMN archived BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE personal_workflow_memory ADD COLUMN success_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE personal_workflow_memory ADD COLUMN total_uses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE personal_workflow_memory ADD COLUMN governance_alignment REAL NOT NULL DEFAULT 1.0;

-- Add archived to other memory tables
ALTER TABLE project_memory ADD COLUMN archived BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE code_brain ADD COLUMN archived BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE asset_memory ADD COLUMN archived BOOLEAN NOT NULL DEFAULT 0;
