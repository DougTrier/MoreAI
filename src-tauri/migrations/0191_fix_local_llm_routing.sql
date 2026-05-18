-- Correct any BitNet or TriLM model entries that were accidentally registered
-- with Ollama as their provider. These models use Microsoft's llama-server
-- binary on port 11435 and cannot run through Ollama's llama.cpp fork.
UPDATE models
SET provider_type = 'llama_cpp',
    endpoint_url  = 'http://127.0.0.1:11435/v1',
    updated_at    = datetime('now')
WHERE (model_name LIKE '%bitnet%' OR model_name LIKE '%trilm%')
  AND provider_type = 'ollama';
