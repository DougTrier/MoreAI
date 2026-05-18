-- Remove all entries for the broken I2_S BitNet model — the GGUF was deleted
-- because Microsoft's custom tensor type (type-36) is incompatible with standard
-- llama.cpp. No valid file exists to serve these entries.
DELETE FROM models
WHERE model_name IN ('bitnet-b1.58-2b', 'bitnet-b1.58-2b:latest');

-- For trilm: remove duplicates, keeping the most recently updated row per name.
-- Use rowid (always present in SQLite) to reliably select the winner.
DELETE FROM models
WHERE model_name IN ('trilm-3b', 'trilm-3b:latest')
  AND rowid NOT IN (
    SELECT MAX(rowid) FROM models
    WHERE model_name IN ('trilm-3b', 'trilm-3b:latest')
    GROUP BY model_name
  );

-- Ensure all surviving trilm entries route through the llama.cpp engine.
UPDATE models
SET provider_type = 'llama_cpp',
    endpoint_url  = 'http://127.0.0.1:11435/v1',
    display_name  = 'TriLM 3.9B (llama.cpp)',
    updated_at    = datetime('now')
WHERE model_name IN ('trilm-3b', 'trilm-3b:latest');
