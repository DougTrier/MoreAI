-- 0190_chat_model_quant_variants.sql
-- Add quantization-specific variants for popular Chat Models so users can
-- choose Q4/Q5/Q6/Q8 quants from the download dropdown.
-- Pinned = 1 so these are never removed by catalogue refresh.

-- Llama 3.1 8B quantization variants
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('llama31-8b-q4km',  'Chat Models', 'Llama 3.1 8B · Q4_K_M',  'Balanced quality/size — recommended for most GPUs',        '~5 GB',  'ollama', 'llama3.1:8b-instruct-q4_K_M',  0, 1),
    ('llama31-8b-q5km',  'Chat Models', 'Llama 3.1 8B · Q5_K_M',  'Better quality than Q4, slightly larger',                  '~6 GB',  'ollama', 'llama3.1:8b-instruct-q5_K_M',  0, 1),
    ('llama31-8b-q6k',   'Chat Models', 'Llama 3.1 8B · Q6_K',    'Near-full quality with modest size savings',               '~7 GB',  'ollama', 'llama3.1:8b-instruct-q6_K',    0, 1),
    ('llama31-8b-q8',    'Chat Models', 'Llama 3.1 8B · Q8_0',    'Highest local quality — close to fp16 output',             '~9 GB',  'ollama', 'llama3.1:8b-instruct-q8_0',    0, 1);

-- Llama 3.1 70B quantization variants
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('llama31-70b-q4km', 'Chat Models', 'Llama 3.1 70B · Q4_K_M', 'Best quality that fits in 48 GB VRAM',                    '~40 GB', 'ollama', 'llama3.1:70b-instruct-q4_K_M', 0, 1);

-- Mistral 7B quantization variants
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('mistral-7b-q4km',  'Chat Models', 'Mistral 7B · Q4_K_M',    'Fast and capable — good for everyday tasks',              '~4 GB',  'ollama', 'mistral:7b-instruct-q4_K_M',   0, 1),
    ('mistral-7b-q5km',  'Chat Models', 'Mistral 7B · Q5_K_M',    'Slightly better than Q4 with modest overhead',            '~5 GB',  'ollama', 'mistral:7b-instruct-q5_K_M',   0, 1),
    ('mistral-7b-q6k',   'Chat Models', 'Mistral 7B · Q6_K',      'Near-full quality Mistral — excellent value',             '~6 GB',  'ollama', 'mistral:7b-instruct-q6_K',     0, 1);

-- Qwen 2.5 7B quantization variants
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('qwen25-7b-q4km',   'Chat Models', 'Qwen 2.5 7B · Q4_K_M',   'Compact multilingual model — strong math and code',       '~5 GB',  'ollama', 'qwen2.5:7b-instruct-q4_K_M',  0, 1),
    ('qwen25-7b-q6k',    'Chat Models', 'Qwen 2.5 7B · Q6_K',     'Higher quality Qwen — great reasoning per GB',            '~6 GB',  'ollama', 'qwen2.5:7b-instruct-q6_K',    0, 1);

-- Qwen 2.5 14B quantization variants
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('qwen25-14b-q4km',  'Chat Models', 'Qwen 2.5 14B · Q4_K_M',  'Strong multilingual 14B — fits in 10 GB VRAM',            '~9 GB',  'ollama', 'qwen2.5:14b-instruct-q4_K_M', 0, 1),
    ('qwen25-14b-q5km',  'Chat Models', 'Qwen 2.5 14B · Q5_K_M',  'Better quality Qwen 14B — needs 11 GB VRAM',              '~10 GB', 'ollama', 'qwen2.5:14b-instruct-q5_K_M', 0, 1),
    ('qwen25-14b-q6k',   'Chat Models', 'Qwen 2.5 14B · Q6_K',    'Near-full quality — best Qwen for 12 GB+ VRAM cards',    '~12 GB', 'ollama', 'qwen2.5:14b-instruct-q6_K',   0, 1);

-- DeepSeek R1 7B quantization variants
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('dsr1-7b-q4km',     'Chat Models', 'DeepSeek R1 7B · Q4_K_M','Reasoning-focused 7B — shows its thinking step-by-step',  '~5 GB',  'ollama', 'deepseek-r1:7b-q4_K_M',       0, 1);

-- DeepSeek R1 14B quantization variants
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('dsr1-14b-q4km',    'Chat Models', 'DeepSeek R1 14B · Q4_K_M','Strong reasoning at 14B — needs 10 GB VRAM',             '~9 GB',  'ollama', 'deepseek-r1:14b-q4_K_M',      0, 1);

-- Gemma 3 quantization variants
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('gemma3-4b-q4km',   'Chat Models', 'Gemma 3 4B · Q4_K_M',    'Google Gemma 3 — multimodal, fast on any GPU',            '~3 GB',  'ollama', 'gemma3:4b-instruct-q4_K_M',   0, 1),
    ('gemma3-12b-q4km',  'Chat Models', 'Gemma 3 12B · Q4_K_M',   'Best Gemma 3 for 8 GB VRAM cards',                       '~8 GB',  'ollama', 'gemma3:12b-instruct-q4_K_M',  0, 1);

-- Llama 3.2 compact quantization variants (CPU-friendly)
INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('llama32-3b-q4km',  'Chat Models', 'Llama 3.2 3B · Q4_K_M',  'Tiny Llama — runs on CPU, great for background tasks',    '~2 GB',  'ollama', 'llama3.2:3b-instruct-q4_K_M', 0, 1),
    ('llama32-1b-q4km',  'Chat Models', 'Llama 3.2 1B · Q4_K_M',  'Smallest Llama — runs on any machine with 2 GB RAM',      '~1 GB',  'ollama', 'llama3.2:1b-instruct-q4_K_M', 0, 1);
