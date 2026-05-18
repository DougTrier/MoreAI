-- Phase 1 - Health Fields
ALTER TABLE models ADD COLUMN availability_status TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE models ADD COLUMN auth_status         TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE models ADD COLUMN last_verified_at    TEXT;
ALTER TABLE models ADD COLUMN deprecated_at       TEXT;
ALTER TABLE models ADD COLUMN deprecated_reason   TEXT;
ALTER TABLE models ADD COLUMN discovered_at       TEXT;
ALTER TABLE models ADD COLUMN runtime_source      TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE models ADD COLUMN model_snapshot_hash TEXT;

-- Phase 6B - Context Fields
ALTER TABLE models ADD COLUMN effective_context_tokens  INTEGER;
ALTER TABLE models ADD COLUMN context_tested_at         TEXT;
ALTER TABLE models ADD COLUMN context_retention_score   REAL;
ALTER TABLE models ADD COLUMN context_cliff_pct         REAL;
ALTER TABLE models ADD COLUMN context_safety_margin_pct REAL;
