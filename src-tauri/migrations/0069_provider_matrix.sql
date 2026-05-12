-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
-- Migration 0069 — Provider Matrix & Model Health Verification
-- =============================================================
-- Records per-key per-model verification results so the model picker
-- only surfaces models the user actually has access to. Stored in
-- more_ai.db; keys.db is untouched.
--
-- key_fingerprint is SHA-256 of the raw API key, NEVER the key itself.
-- This survives if the user re-enters the same key and lets us prune
-- stale rows when keys rotate.

CREATE TABLE IF NOT EXISTS provider_model_health (
    provider          TEXT    NOT NULL,
    key_fingerprint   TEXT    NOT NULL,
    model_id          TEXT    NOT NULL,
    capability        TEXT    NOT NULL,
    status            TEXT    NOT NULL CHECK (status IN (
                          'verified',
                          'untested',
                          'access_denied',
                          'tier_required',
                          'region_blocked',
                          'deprecated',
                          'errored'
                      )),
    error_message     TEXT,
    context_window    INTEGER,
    pricing_input     TEXT,
    pricing_output    TEXT,
    pricing_unit      TEXT,
    last_verified_at  TEXT    NOT NULL,
    PRIMARY KEY (provider, key_fingerprint, model_id, capability)
);

CREATE INDEX IF NOT EXISTS idx_pmh_provider_key
    ON provider_model_health(provider, key_fingerprint);
CREATE INDEX IF NOT EXISTS idx_pmh_capability
    ON provider_model_health(capability);

-- Studio capability mapping — which capabilities each studio surfaces.
CREATE TABLE IF NOT EXISTS studio_capabilities (
    studio_id    TEXT NOT NULL,
    capability   TEXT NOT NULL,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (studio_id, capability)
);

INSERT OR IGNORE INTO studio_capabilities (studio_id, capability, sort_order) VALUES
  ('threed', 'text-to-3d',    10),
  ('threed', 'image-to-3d',   20),
  ('threed', 'photo-to-3d',   30),
  ('game',   'image-gen',     10),
  ('game',   'image-edit',    20),
  ('game',   'sprite-gen',    30),
  ('game',   'texture-gen',   40),
  ('avatar', 'face-gen',      10),
  ('avatar', 'talking-head',  20),
  ('avatar', 'face-swap',     30),
  ('avatar', 'motion-gen',    40),
  ('music',  'music-gen',     10),
  ('music',  'tts',           20),
  ('music',  'voice-clone',   30),
  ('music',  'sfx',           40);
