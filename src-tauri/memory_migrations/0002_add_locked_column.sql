-- Task 1.3: Add locked column to memory tables

ALTER TABLE personal_workflow_memory ADD COLUMN locked BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE project_memory ADD COLUMN locked BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE code_brain ADD COLUMN locked BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE asset_memory ADD COLUMN locked BOOLEAN NOT NULL DEFAULT 0;
