-- Social Context Hub (Phase 26)
-- social_accounts: connected platforms with token key reference (token itself lives in keys.db)
-- social_posts: normalized post content ingested read-only from each platform
-- style_profiles: versioned AI-derived writing style profiles

CREATE TABLE IF NOT EXISTS social_accounts (
    id           TEXT PRIMARY KEY,
    platform     TEXT NOT NULL,          -- 'twitter', 'manual'
    display_name TEXT NOT NULL,
    handle       TEXT,
    token_key    TEXT NOT NULL,          -- key name in keys.db (service = 'social')
    last_synced_at TEXT,
    post_count   INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS social_posts (
    id               TEXT PRIMARY KEY,
    account_id       TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    platform_post_id TEXT,
    content          TEXT NOT NULL,
    posted_at        TEXT,
    engagement_score INTEGER NOT NULL DEFAULT 0,
    imported_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS style_profiles (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL DEFAULT 'My Style Profile',
    account_ids  TEXT NOT NULL DEFAULT '[]',   -- JSON array of social_account IDs used
    source_hash  TEXT NOT NULL,                -- SHA-256 of source post content
    version      INTEGER NOT NULL DEFAULT 1,
    is_active    INTEGER NOT NULL DEFAULT 0,
    profile_json TEXT NOT NULL,                -- StyleProfile JSON blob
    user_notes   TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_social_posts_account ON social_posts(account_id);
CREATE INDEX IF NOT EXISTS idx_style_profiles_active ON style_profiles(is_active);
