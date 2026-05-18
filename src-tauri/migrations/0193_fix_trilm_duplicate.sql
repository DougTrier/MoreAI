-- Remove trilm-3b:latest — the Ollama-registered :latest suffix variant that
-- duplicates the canonical trilm-3b entry. The :latest row was created when
-- Ollama imported the GGUF via `ollama create`; it serves no purpose once the
-- model is routed to llama_cpp (port 11435) instead of Ollama.
DELETE FROM models WHERE model_name = 'trilm-3b:latest';
