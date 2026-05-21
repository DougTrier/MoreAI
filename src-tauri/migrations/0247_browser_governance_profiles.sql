-- Migration 0247 — browser_governance_profiles
-- Per-domain permission tiers for the Browser Extension Bridge (Phase 7.2).
-- Controls what the CLI Bus will allow for any given website.
-- Mode hierarchy: listen < read_only < cooperative < approval < governed

CREATE TABLE browser_governance_profiles (
    id              TEXT PRIMARY KEY,
    domain_pattern  TEXT NOT NULL UNIQUE,
    mode            TEXT NOT NULL DEFAULT 'listen'
                    CHECK(mode IN ('listen','read_only','cooperative','approval','governed')),
    permission_ceiling TEXT NOT NULL DEFAULT 'read_only',
    note            TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bgp_mode ON browser_governance_profiles(mode);

-- Default profiles shipped out of the box.
-- listen    = observe only, no CLI actions
-- cooperative = More AI can suggest; user confirms
-- governed  = full CLI fabric access within declared contract

INSERT OR IGNORE INTO browser_governance_profiles
    (id, domain_pattern, mode, permission_ceiling, note)
VALUES
    ('bgp-banking',    '*.bank*',           'listen',       'read_only',      'Financial — observe only'),
    ('bgp-finance',    '*.financ*',         'listen',       'read_only',      'Financial — observe only'),
    ('bgp-paypal',     '*.paypal.com',      'listen',       'read_only',      'Financial — observe only'),
    ('bgp-github',     '*.github.com',      'cooperative',  'transactional',  'Dev workflow — bidirectional'),
    ('bgp-gitlab',     '*.gitlab.com',      'cooperative',  'transactional',  'Dev workflow — bidirectional'),
    ('bgp-localhost',  'localhost',          'governed',     'autonomous',     'Local dev — full CLI access'),
    ('bgp-127',        '127.*',             'governed',     'autonomous',     'Local dev — full CLI access'),
    ('bgp-jira',       '*.jira.*',          'cooperative',  'transactional',  'Tickets — read/write with approval'),
    ('bgp-atlassian',  '*.atlassian.net',   'cooperative',  'transactional',  'Atlassian — read/write with approval'),
    ('bgp-twitter',    '*.twitter.com',     'listen',       'read_only',      'Social — passive only'),
    ('bgp-x',          '*.x.com',           'listen',       'read_only',      'Social — passive only'),
    ('bgp-facebook',   '*.facebook.com',    'listen',       'read_only',      'Social — passive only'),
    ('bgp-openai',     '*.openai.com',      'cooperative',  'transactional',  'AI tooling — bidirectional'),
    ('bgp-anthropic',  '*.anthropic.com',   'cooperative',  'transactional',  'AI tooling — bidirectional'),
    ('bgp-hf',         '*.huggingface.co',  'cooperative',  'transactional',  'AI tooling — bidirectional');
