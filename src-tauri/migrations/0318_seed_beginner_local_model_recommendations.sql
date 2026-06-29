-- 0318_seed_beginner_local_model_recommendations.sql
-- Adds current beginner-facing local recommendations without mutating older seeds.

INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, ollama_name, downloads, pinned)
VALUES
    ('granite4.1-8b', 'Code Creation', 'Granite 4.1 8B',
     'IBM Granite 4.1 8B - recommended local IDE Agent model for 16 GB VRAM systems after More AI tool-calling validation.',
     '~5 GB', 'ollama', 'granite4.1:8b', 0, 1);

INSERT OR IGNORE INTO model_catalogue
    (id, category, label, description, size_label, source, hf_repo, downloads, pinned)
VALUES
    ('wan2.2-ti2v-5b', 'Video Generation', 'Wan 2.2 TI2V 5B',
     'Wan 2.2 lightweight text/image-to-video model for consumer GPUs and beginner video tests.',
     '~10 GB', 'huggingface', 'Wan-AI/Wan2.2-TI2V-5B', 0, 1);
