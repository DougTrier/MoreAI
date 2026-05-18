-- Migration 0195 — Fix DeepSeek R1 Ollama model tags
-- ====================================================
-- Migration 0190 used shortened quant suffixes (e.g. deepseek-r1:14b-q4_K_M)
-- which are not valid on Ollama's registry. DeepSeek R1 quant variants require
-- the full distill name: deepseek-r1:14b-qwen-distill-q4_K_M.
-- Use the simple base tags (deepseek-r1:7b / deepseek-r1:14b) which resolve
-- to the Q4_K_M default and are guaranteed to exist on Ollama.

UPDATE model_catalogue
SET ollama_name = 'deepseek-r1:7b'
WHERE id = 'dsr1-7b-q4km' AND ollama_name = 'deepseek-r1:7b-q4_K_M';

UPDATE model_catalogue
SET ollama_name = 'deepseek-r1:14b'
WHERE id = 'dsr1-14b-q4km' AND ollama_name = 'deepseek-r1:14b-q4_K_M';
