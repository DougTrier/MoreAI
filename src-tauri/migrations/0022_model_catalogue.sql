-- 0022_model_catalogue.sql
-- Dynamic model catalogue — replaces the hardcoded TypeScript MODEL_CATALOGUE.
-- Seeded with the current curated list; updated by refresh_catalogue_from_hf /
-- refresh_catalogue_from_ollama commands on demand.
--
-- pinned = 1 means the row was hand-curated and will not be removed during an
-- automated refresh (new rows may still be added alongside it).

CREATE TABLE IF NOT EXISTS model_catalogue (
    id           TEXT NOT NULL,        -- internal slug  e.g. 'flux1-schnell'
    category     TEXT NOT NULL,        -- section label  e.g. 'Image Generation'
    label        TEXT NOT NULL,        -- display name   e.g. 'FLUX.1 Schnell'
    description  TEXT NOT NULL DEFAULT '',
    size_label   TEXT NOT NULL DEFAULT '',
    source       TEXT NOT NULL,        -- 'ollama' | 'huggingface'
    hf_repo      TEXT,                 -- e.g. 'black-forest-labs/FLUX.1-schnell'
    ollama_name  TEXT,                 -- e.g. 'llama3.1:8b'
    downloads    INTEGER DEFAULT 0,    -- HF download count, used for sorting
    last_refreshed TEXT,               -- ISO-8601 timestamp of last API update
    pinned       INTEGER NOT NULL DEFAULT 0,  -- 1 = curated, never auto-removed
    PRIMARY KEY (id, category)
);

-- ── Seed: Image Generation ────────────────────────────────────────────────────
INSERT OR IGNORE INTO model_catalogue (id, category, label, description, size_label, source, hf_repo, pinned)
VALUES
  ('flux1-schnell',   'Image Generation', 'FLUX.1 Schnell',        'Black Forest Labs — fastest FLUX model, great for quick iterations. 12 steps.',             '~12 GB',  'huggingface', 'black-forest-labs/FLUX.1-schnell',          1),
  ('flux1-dev',       'Image Generation', 'FLUX.1 Dev',            'Higher-quality FLUX with guidance distillation. Best local image quality.',                  '~24 GB',  'huggingface', 'black-forest-labs/FLUX.1-dev',               1),
  ('sdxl-base',       'Image Generation', 'Stable Diffusion XL',   'Stability AI SDXL — versatile 1024×1024 generation, huge fine-tune library.',               '~7 GB',   'huggingface', 'stabilityai/stable-diffusion-xl-base-1.0',   1),
  ('sd3.5-medium',    'Image Generation', 'SD 3.5 Medium',         'Stable Diffusion 3.5 Medium — improved realism and text rendering over SDXL.',              '~5 GB',   'huggingface', 'stabilityai/stable-diffusion-3.5-medium',    1),
  ('dreamshaper-xl',  'Image Generation', 'DreamShaper XL',        'Popular SDXL fine-tune — photorealistic and artistic styles with great prompt adherence.',  '~7 GB',   'huggingface', 'Lykon/dreamshaper-xl-1-0',                   1);

-- ── Seed: Video Generation ────────────────────────────────────────────────────
INSERT OR IGNORE INTO model_catalogue (id, category, label, description, size_label, source, hf_repo, pinned)
VALUES
  ('cogvideox-5b',     'Video Generation', 'CogVideoX 5B',      'THUDM open-source text-to-video — 6 s clips at 480p. Good quality/size balance.',             '~9 GB',   'huggingface', 'THUDM/CogVideoX-5b',         1),
  ('wan2.1-t2v-1.3b',  'Video Generation', 'Wan 2.1 (1.3B)',    'Alibaba Wan 2.1 lightweight — fast text-to-video, runs on consumer GPUs.',                    '~3 GB',   'huggingface', 'Wan-AI/Wan2.1-T2V-1.3B',     1),
  ('wan2.1-t2v-14b',   'Video Generation', 'Wan 2.1 (14B)',     'Alibaba Wan 2.1 full model — higher fidelity, requires 16+ GB VRAM.',                         '~28 GB',  'huggingface', 'Wan-AI/Wan2.1-T2V-14B',      1),
  ('ltx-video',        'Video Generation', 'LTX-Video',         'Lightricks text-to-video — optimised for speed, generates 5 s clips quickly.',                 '~6 GB',   'huggingface', 'Lightricks/LTX-Video',       1),
  ('hunyuan-video',    'Video Generation', 'HunyuanVideo',      'Tencent — state-of-the-art open video quality. Requires 80 GB VRAM.',                         '~60 GB',  'huggingface', 'tencent/HunyuanVideo',       1);

-- ── Seed: Music Generation ────────────────────────────────────────────────────
INSERT OR IGNORE INTO model_catalogue (id, category, label, description, size_label, source, hf_repo, pinned)
VALUES
  ('musicgen-small',    'Music Generation', 'MusicGen Small',    'Meta AudioCraft — fast text-to-music, 300 M params. Great for quick loops.',                   '~300 MB', 'huggingface', 'facebook/musicgen-small',               1),
  ('musicgen-medium',   'Music Generation', 'MusicGen Medium',   'Meta AudioCraft medium — better quality stereo music at 32 kHz.',                              '~1.5 GB', 'huggingface', 'facebook/musicgen-medium',              1),
  ('musicgen-large',    'Music Generation', 'MusicGen Large',    'Meta AudioCraft large — highest quality, full-range music generation.',                         '~3.3 GB', 'huggingface', 'facebook/musicgen-large',               1),
  ('musicgen-melody',   'Music Generation', 'MusicGen Melody',   'Melody-conditioned variant — hum or upload a reference track to guide output.',                '~1.5 GB', 'huggingface', 'facebook/musicgen-melody',              1),
  ('stable-audio-open', 'Music Generation', 'Stable Audio Open', 'Stability AI — generates stereo audio up to 47 s. Strong on sound effects and stems.',        '~1 GB',   'huggingface', 'stabilityai/stable-audio-open-1.0',    1);

-- ── Seed: Document Creation ───────────────────────────────────────────────────
INSERT OR IGNORE INTO model_catalogue (id, category, label, description, size_label, source, ollama_name, pinned)
VALUES
  ('llama3.1-8b',      'Document Creation', 'Llama 3.1 8B',       'Meta flagship small model — great for writing, summarisation, and Q&A.',             '~4.7 GB', 'ollama', 'llama3.1:8b',      1),
  ('llama3.1-70b',     'Document Creation', 'Llama 3.1 70B',      'Highest-quality Llama for long-form writing. Requires 40+ GB VRAM.',                 '~40 GB',  'ollama', 'llama3.1:70b',     1),
  ('mistral-7b',       'Document Creation', 'Mistral 7B',         'Efficient 7B model with strong instruction following.',                              '~4.1 GB', 'ollama', 'mistral:7b',       1),
  ('mistral-nemo-12b', 'Document Creation', 'Mistral Nemo 12B',   'Mistral + Nvidia — strong multilingual writing.',                                   '~7.1 GB', 'ollama', 'mistral-nemo:12b', 1),
  ('gemma2-9b',        'Document Creation', 'Gemma 2 9B',         'Google Gemma 2 — accurate, concise, safe.',                                         '~5.4 GB', 'ollama', 'gemma2:9b',        1),
  ('gemma2-27b',       'Document Creation', 'Gemma 2 27B',        'Largest Gemma 2 — near GPT-4 quality on writing tasks.',                            '~16 GB',  'ollama', 'gemma2:27b',       1),
  ('phi3-medium',      'Document Creation', 'Phi-3 Medium',       'Microsoft Phi-3 — excellent reasoning per parameter count.',                        '~7.9 GB', 'ollama', 'phi3:medium',      1);

-- ── Seed: Code Creation ───────────────────────────────────────────────────────
INSERT OR IGNORE INTO model_catalogue (id, category, label, description, size_label, source, ollama_name, pinned)
VALUES
  ('deepseek-coder-v2-16b', 'Code Creation', 'DeepSeek Coder V2 16B', 'Top-ranked open-source coding model — outperforms GPT-4 on HumanEval.',    '~8.9 GB', 'ollama', 'deepseek-coder-v2:16b', 1),
  ('qwen2.5-coder-7b',      'Code Creation', 'Qwen 2.5 Coder 7B',     'Alibaba best code model at 7B — fast and accurate.',                        '~4.7 GB', 'ollama', 'qwen2.5-coder:7b',     1),
  ('qwen2.5-coder-14b',     'Code Creation', 'Qwen 2.5 Coder 14B',    'Larger Qwen Coder with better multi-language support.',                     '~9.0 GB', 'ollama', 'qwen2.5-coder:14b',    1),
  ('codellama-7b',           'Code Creation', 'Code Llama 7B',         'Meta code-specialised Llama — solid for most languages.',                   '~3.8 GB', 'ollama', 'codellama:7b',         1),
  ('codellama-13b',          'Code Creation', 'Code Llama 13B',        'Stronger Code Llama with better context retention.',                        '~7.4 GB', 'ollama', 'codellama:13b',        1),
  ('starcoder2-7b',          'Code Creation', 'StarCoder2 7B',         'HuggingFace BigCode — trained on 600+ programming languages.',              '~4.0 GB', 'ollama', 'starcoder2:7b',        1);
