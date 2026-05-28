-- 0295: 5-A — Add max_output_tokens column to api_catalog table
-- Enables evidence-based token budget per model instead of name-pattern matching.
-- Falls back to name-matching if NULL (maintained by model_max_output_tokens() in agent_tools.rs).

ALTER TABLE api_catalog ADD COLUMN max_output_tokens INTEGER;

-- Seed known values for existing catalog entries
UPDATE api_catalog SET max_output_tokens = 64000 WHERE model_name LIKE '%claude-opus-4%' OR model_name LIKE '%claude-sonnet-4%' OR model_name LIKE '%claude-3-7%';
UPDATE api_catalog SET max_output_tokens = 8192  WHERE model_name LIKE '%claude-3-5%' OR model_name LIKE '%claude-3%';
UPDATE api_catalog SET max_output_tokens = 16384 WHERE model_name LIKE '%gpt-4o%' OR model_name LIKE '%gpt-4.1%';
UPDATE api_catalog SET max_output_tokens = 32768 WHERE model_name LIKE 'o1%' OR model_name LIKE 'o3%' OR model_name LIKE 'o4%';
UPDATE api_catalog SET max_output_tokens = 8192  WHERE model_name LIKE '%gpt-4-turbo%' OR model_name LIKE '%gpt-4-0%';
UPDATE api_catalog SET max_output_tokens = 16384 WHERE model_name LIKE '%gemini-1.5%' OR model_name LIKE '%gemini-2%';
UPDATE api_catalog SET max_output_tokens = 8192  WHERE model_name LIKE '%deepseek%';
