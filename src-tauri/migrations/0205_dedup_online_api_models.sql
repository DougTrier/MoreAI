-- Remove duplicate models that share the same provider_type AND model_name.
-- Keeps the row with the lowest rowid (earliest inserted) and deletes the rest.
-- Only applies to online_api models where duplicates can accumulate via
-- repeated catalog seeds or manual scans adding the same model_name twice.
DELETE FROM models
WHERE source_class = 'online_api'
  AND rowid NOT IN (
    SELECT MIN(rowid)
    FROM models
    WHERE source_class = 'online_api'
    GROUP BY provider_type, model_name
  );
