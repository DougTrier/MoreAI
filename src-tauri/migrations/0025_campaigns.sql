-- 0025_campaigns.sql
-- Persists campaign plans and execution state for the Marketing & Campaign Center.
-- Each row is one campaign run; plan_json holds the validated CampaignPlan as-is.

CREATE TABLE IF NOT EXISTS campaigns (
    campaign_id       TEXT    PRIMARY KEY,
    objective         TEXT    NOT NULL,
    plan_json         TEXT    NOT NULL,          -- full CampaignPlan JSON (version 1.0)
    status            TEXT    NOT NULL DEFAULT 'pending',  -- pending|running|success|failed
    created_at        TEXT    NOT NULL,
    started_at        TEXT,
    completed_at      TEXT,
    cost_cents_actual INTEGER                    -- filled in on completion
);
