-- Add frozen flag to memory layers
ALTER TABLE personal_workflow_memory ADD COLUMN frozen BOOLEAN DEFAULT 0;
ALTER TABLE project_memory ADD COLUMN frozen BOOLEAN DEFAULT 0;
ALTER TABLE governance_memory ADD COLUMN frozen BOOLEAN DEFAULT 0;
ALTER TABLE code_brain ADD COLUMN frozen BOOLEAN DEFAULT 0;
ALTER TABLE asset_memory ADD COLUMN frozen BOOLEAN DEFAULT 0;
