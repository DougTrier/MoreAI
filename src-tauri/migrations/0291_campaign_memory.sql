-- 0291_campaign_memory.sql
-- D7: Governed Social Campaign Automation — campaign + post tracking
--
-- Two tables:
--   social_campaigns — one row per campaign (topic, platform, frequency, trust level)
--   campaign_posts   — one row per post draft or published post
--
-- Trust levels: draft_only | assisted | trusted | autonomous
-- Status for campaigns: active | paused | completed | cancelled
-- Status for posts: draft | pending_approval | approved | scheduled | posted | rejected

CREATE TABLE IF NOT EXISTS social_campaigns (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,              -- user-supplied campaign name
    platform        TEXT NOT NULL,              -- 'linkedin' | 'twitter' | 'reddit'
    topic_seed      TEXT NOT NULL,              -- what to post about ("More AI features")
    target_audience TEXT,                       -- optional audience context
    frequency_hours INTEGER NOT NULL DEFAULT 4, -- post every N hours
    max_posts       INTEGER NOT NULL DEFAULT 10,-- stop after N posts (0 = unlimited)
    trust_level     TEXT NOT NULL DEFAULT 'draft_only',
                                                -- 'draft_only' | 'assisted' | 'trusted' | 'autonomous'
    max_words       INTEGER NOT NULL DEFAULT 50,-- word limit per post
    posts_drafted   INTEGER NOT NULL DEFAULT 0,
    posts_published INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'active',
                                                -- 'active' | 'paused' | 'completed' | 'cancelled'
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    next_post_at    TEXT,                       -- UTC timestamp for next scheduled post
    completed_at    TEXT
);

CREATE TABLE IF NOT EXISTS campaign_posts (
    id              TEXT PRIMARY KEY,
    campaign_id     TEXT NOT NULL REFERENCES social_campaigns(id),
    sequence_num    INTEGER NOT NULL,           -- post #1, #2, #3... within the campaign
    platform        TEXT NOT NULL,
    topic_used      TEXT NOT NULL,              -- which topic angle was used (prevents repetition)
    post_text       TEXT NOT NULL,              -- the drafted post content
    word_count      INTEGER,
    char_count      INTEGER,
    compliance_ok   INTEGER NOT NULL DEFAULT 0, -- 1 = passed all compliance checks
    compliance_notes TEXT,                      -- notes from compliance verifier
    status          TEXT NOT NULL DEFAULT 'draft',
                                                -- 'draft' | 'pending_approval' | 'approved'
                                                -- | 'scheduled' | 'posted' | 'rejected'
    approved_by     TEXT,                       -- 'user' | 'auto' (autonomous mode only)
    approved_at     TEXT,
    scheduled_for   TEXT,                       -- UTC timestamp when this post should go out
    posted_at       TEXT,
    rejection_reason TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_campaign_status    ON social_campaigns (status);
CREATE INDEX IF NOT EXISTS idx_campaign_platform  ON social_campaigns (platform);
CREATE INDEX IF NOT EXISTS idx_post_campaign      ON campaign_posts (campaign_id, sequence_num);
CREATE INDEX IF NOT EXISTS idx_post_status        ON campaign_posts (status);
CREATE INDEX IF NOT EXISTS idx_post_scheduled     ON campaign_posts (scheduled_for);
