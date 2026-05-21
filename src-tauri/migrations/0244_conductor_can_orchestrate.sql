-- Migration 0244 — can_orchestrate flag on models
-- Marks which models are capable of acting as Conductor orchestrators
-- (i.e. support structured tool/function calling for directing workers).
-- Populated by api_catalog::seed() at startup; also set in the model-add flow.

ALTER TABLE models ADD COLUMN can_orchestrate INTEGER NOT NULL DEFAULT 0;
