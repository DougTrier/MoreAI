-- Per-feature model instance counts.
-- feature: 'chat' | 'ide'
-- Stores how many parallel instances of each model run in that feature.
CREATE TABLE IF NOT EXISTS model_instance_counts (
    feature        TEXT    NOT NULL,
    model_id       TEXT    NOT NULL,
    instance_count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (feature, model_id)
);
