
PRAGMA foreign_keys=off;

CREATE TABLE models_new (
    id               TEXT PRIMARY KEY NOT NULL,
    display_name     TEXT NOT NULL,
    provider_type    TEXT NOT NULL,
    endpoint_url     TEXT NOT NULL,
    api_key_ref      TEXT NOT NULL DEFAULT '',
    model_name       TEXT NOT NULL,
    enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    supports_streaming INTEGER NOT NULL DEFAULT 1 CHECK (supports_streaming IN (0, 1)),
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

INSERT INTO models_new SELECT * FROM models;
DROP TABLE models;
ALTER TABLE models_new RENAME TO models;

CREATE INDEX idx_models_enabled ON models(enabled);
CREATE INDEX idx_models_provider_type ON models(provider_type);

PRAGMA foreign_keys=on;

