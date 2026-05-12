CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    brand_voice TEXT,
    style_preferences TEXT,
    file_locations_json TEXT NOT NULL DEFAULT '[]',
    preferred_models_json TEXT NOT NULL DEFAULT '[]',
    budget_usd REAL NOT NULL DEFAULT 0.0,
    publishing_channels_json TEXT NOT NULL DEFAULT '[]',
    client_constraints_json TEXT NOT NULL DEFAULT '[]',
    reusable_prompts_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
