-- 0307: Pricing provenance and freshness metadata for the legacy models table.
-- These columns let the UI distinguish live provider/marketplace pricing from
-- curated official-doc pricing and unknown/unverified prices.

ALTER TABLE models ADD COLUMN pricing_source_kind TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE models ADD COLUMN pricing_source_url TEXT;
ALTER TABLE models ADD COLUMN pricing_checked_at TEXT;
ALTER TABLE models ADD COLUMN pricing_observed_at TEXT;
ALTER TABLE models ADD COLUMN pricing_confidence TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE models ADD COLUMN pricing_note TEXT;

CREATE INDEX IF NOT EXISTS idx_models_pricing_freshness
    ON models(pricing_source_kind, pricing_checked_at);
