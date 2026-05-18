-- Soft-delete support for catalog-seeded online_api models.
-- When a user deletes a model that was seeded from the curated catalog,
-- api_catalog::ensure_catalog_models_for_provider would re-insert it on
-- the next startup or catalog refresh. Setting user_deleted = 1 acts as a
-- tombstone: the row stays in the DB (invisible to the UI via the view filter)
-- so the EXISTS check in ensure_catalog_models_for_provider finds it and skips re-insertion.
ALTER TABLE models ADD COLUMN user_deleted INTEGER NOT NULL DEFAULT 0;
