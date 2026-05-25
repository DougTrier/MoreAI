-- AUDIT-CRIT-007: Drop all tables for permanently-removed 3D / Avatar / Game features.
-- Per CLAUDE.md: "3D / GAME / AVATAR — PERMANENTLY REMOVED. Never add these back."
-- Tables created by migrations: 0042 (game_assets), 0043 (avatar_studio),
--   0163 (3d_asset_registry), 0164 (threed_jobs), 0165 (threed_job_steps), 0168 (ALTER).
-- The studio_capabilities rows for these studios (from 0069) are also removed.
-- provider_model_health (from 0069) is retained — still used for active studios.

-- threed_job_steps must be dropped before threed_jobs (foreign key)
DROP TABLE IF EXISTS threed_job_steps;
DROP TABLE IF EXISTS threed_jobs;
DROP TABLE IF EXISTS threed_assets;

-- avatar tables
DROP TABLE IF EXISTS motion_captures;
DROP TABLE IF EXISTS avatar_jobs;

-- game tables (game_assets has FK to asset_packs, must drop first)
DROP TABLE IF EXISTS game_assets;
DROP TABLE IF EXISTS asset_packs;

-- Remove studio_capabilities rows for permanently-removed studios
DELETE FROM studio_capabilities WHERE studio_id IN ('threed', 'game', 'avatar');
