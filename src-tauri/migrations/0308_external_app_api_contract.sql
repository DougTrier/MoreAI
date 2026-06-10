-- 0308: External app inbound/API contract fields
-- Lets users register an application endpoint, auth style, scopes, and test request
-- without overloading the notes field.

ALTER TABLE external_apps ADD COLUMN endpoint_url TEXT;
ALTER TABLE external_apps ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'none';
ALTER TABLE external_apps ADD COLUMN api_key_ref TEXT;
ALTER TABLE external_apps ADD COLUMN scopes_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE external_apps ADD COLUMN rate_limit_per_min INTEGER NOT NULL DEFAULT 60;
ALTER TABLE external_apps ADD COLUMN test_path TEXT NOT NULL DEFAULT '/health';
ALTER TABLE external_apps ADD COLUMN last_test_status TEXT;
ALTER TABLE external_apps ADD COLUMN last_test_at TEXT;

CREATE INDEX IF NOT EXISTS idx_external_apps_endpoint ON external_apps(endpoint_url);
