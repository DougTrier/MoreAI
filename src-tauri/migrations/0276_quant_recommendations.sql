-- O12 — Adaptive Quantization Advisor
-- Stores per-model quantization recommendations derived from acceptance rates
-- in dna_model_outcomes + VRAM projections from Ollama /api/tags model sizes.

CREATE TABLE IF NOT EXISTS quant_recommendations (
    id                    TEXT    PRIMARY KEY,
    model_base            TEXT    NOT NULL,   -- e.g. 'qwen2.5:7b-instruct' (no quant suffix)
    current_quant         TEXT    NOT NULL,   -- e.g. 'q4_k_m'
    recommended_quant     TEXT    NOT NULL,   -- e.g. 'q5_k_m'
    current_size_bytes    INTEGER,            -- from Ollama /api/tags
    current_acceptance    REAL    NOT NULL DEFAULT 0.0,  -- from dna_model_outcomes
    predicted_acceptance  REAL    NOT NULL DEFAULT 0.0,
    acceptance_delta      REAL    NOT NULL DEFAULT 0.0,  -- predicted - current
    vram_delta_bytes      INTEGER NOT NULL DEFAULT 0,    -- negative = savings
    inference_speed_delta REAL    NOT NULL DEFAULT 0.0,  -- negative = faster
    recommendation_type   TEXT    NOT NULL DEFAULT 'optimal', -- 'upgrade'|'downgrade'|'optimal'
    reason                TEXT    NOT NULL DEFAULT '',
    dismissed             INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- One row per (model_base, current_quant, recommended_quant) — upserted on each analysis run
CREATE UNIQUE INDEX IF NOT EXISTS idx_qr_model
    ON quant_recommendations(model_base, current_quant, recommended_quant);
CREATE INDEX IF NOT EXISTS idx_qr_type
    ON quant_recommendations(recommendation_type, dismissed);
CREATE INDEX IF NOT EXISTS idx_qr_delta
    ON quant_recommendations(acceptance_delta DESC);
