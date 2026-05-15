-- Seed pinned Chat Models entries for the Ollama catalogue.
-- These are the most popular general-purpose chat models from the Ollama library.
-- Pinned = 1 means they are never removed by catalogue refresh.
-- ollama_name matches the `ollama pull <name>` format exactly.

INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('llama32-3b',        'Chat Models', 'Llama 3.2 3B',        'Meta''s fast, compact Llama 3.2 model',                 '~2 GB',  'ollama', 'llama3.2:3b',          0, 1),
    ('llama32-1b',        'Chat Models', 'Llama 3.2 1B',        'Meta''s smallest Llama 3.2 — runs on any machine',       '~800 MB','ollama', 'llama3.2:1b',          0, 1),
    ('llama31-8b',        'Chat Models', 'Llama 3.1 8B',        'Meta''s Llama 3.1 8B — great all-rounder',               '~5 GB',  'ollama', 'llama3.1:8b',          0, 1),
    ('llama31-70b',       'Chat Models', 'Llama 3.1 70B',       'Meta''s large Llama 3.1 — needs 48 GB+ VRAM',            '~40 GB', 'ollama', 'llama3.1:70b',         0, 1),
    ('mistral-7b',        'Chat Models', 'Mistral 7B',          'Mistral AI''s flagship 7B — fast and capable',           '~4 GB',  'ollama', 'mistral:7b',           0, 1),
    ('mistral-nemo',      'Chat Models', 'Mistral Nemo 12B',    'Mistral Nemo — 128k context, strong reasoning',          '~7 GB',  'ollama', 'mistral-nemo',         0, 1),
    ('deepseek-r1-7b',    'Chat Models', 'DeepSeek R1 7B',      'DeepSeek R1 reasoning model — 7B distill',               '~5 GB',  'ollama', 'deepseek-r1:7b',       0, 1),
    ('deepseek-r1-14b',   'Chat Models', 'DeepSeek R1 14B',     'DeepSeek R1 reasoning model — 14B distill',              '~9 GB',  'ollama', 'deepseek-r1:14b',      0, 1),
    ('deepseek-r1-32b',   'Chat Models', 'DeepSeek R1 32B',     'DeepSeek R1 reasoning model — 32B distill',              '~19 GB', 'ollama', 'deepseek-r1:32b',      0, 1),
    ('qwen25-7b',         'Chat Models', 'Qwen 2.5 7B',         'Alibaba Qwen 2.5 — multilingual, strong at math',        '~5 GB',  'ollama', 'qwen2.5:7b',          0, 1),
    ('qwen25-14b',        'Chat Models', 'Qwen 2.5 14B',        'Alibaba Qwen 2.5 14B — excellent multilingual model',   '~9 GB',  'ollama', 'qwen2.5:14b',         0, 1),
    ('qwen25-32b',        'Chat Models', 'Qwen 2.5 32B',        'Alibaba Qwen 2.5 32B — near GPT-4 quality locally',     '~19 GB', 'ollama', 'qwen2.5:32b',         0, 1),
    ('phi4-14b',          'Chat Models', 'Phi-4 14B',           'Microsoft Phi-4 — strong reasoning in 14B',              '~9 GB',  'ollama', 'phi4',                0, 1),
    ('phi4-mini',         'Chat Models', 'Phi-4 Mini 3.8B',     'Microsoft Phi-4 Mini — tiny but smart',                  '~2 GB',  'ollama', 'phi4-mini',           0, 1),
    ('gemma3-4b',         'Chat Models', 'Gemma 3 4B',          'Google Gemma 3 4B — multimodal capable',                 '~3 GB',  'ollama', 'gemma3:4b',           0, 1),
    ('gemma3-12b',        'Chat Models', 'Gemma 3 12B',         'Google Gemma 3 12B — strong instruction following',      '~8 GB',  'ollama', 'gemma3:12b',          0, 1),
    ('gemma3-27b',        'Chat Models', 'Gemma 3 27B',         'Google Gemma 3 27B — best local Gemma model',            '~17 GB', 'ollama', 'gemma3:27b',          0, 1),
    ('command-r-7b',      'Chat Models', 'Command R 7B',        'Cohere Command R 7B — excellent RAG model',              '~5 GB',  'ollama', 'command-r7b',         0, 1),
    ('smollm2-360m',      'Chat Models', 'SmolLM2 360M',        'HuggingFace SmolLM2 — runs on any hardware, ultra fast','~200 MB','ollama', 'smollm2:360m',        0, 1),
    ('smollm2-1b',        'Chat Models', 'SmolLM2 1.7B',        'HuggingFace SmolLM2 1.7B — fast and lightweight',        '~1 GB',  'ollama', 'smollm2:1.7b',        0, 1);
