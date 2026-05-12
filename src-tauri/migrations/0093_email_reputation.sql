-- Migration 0093: Email Reputation / DMARC Monitor

CREATE TABLE IF NOT EXISTS dmarc_domains (
    id TEXT PRIMARY KEY,
    domain TEXT NOT NULL UNIQUE,
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    notes TEXT,
    active BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS dmarc_reports (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL REFERENCES dmarc_domains(id) ON DELETE CASCADE,
    report_org TEXT,
    report_id TEXT,
    begin_date DATETIME,
    end_date DATETIME,
    policy_p TEXT,
    policy_sp TEXT,
    policy_pct INTEGER,
    policy_adkim TEXT,
    policy_aspf TEXT,
    raw_file_path TEXT,
    ingested_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(domain_id, report_id, report_org)
);

CREATE TABLE IF NOT EXISTS dmarc_records (
    id TEXT PRIMARY KEY,
    report_id TEXT NOT NULL REFERENCES dmarc_reports(id) ON DELETE CASCADE,
    domain_id TEXT NOT NULL REFERENCES dmarc_domains(id) ON DELETE CASCADE,
    source_ip TEXT,
    count INTEGER DEFAULT 0,
    disposition TEXT,
    dkim_result TEXT,
    spf_result TEXT,
    dmarc_pass BOOLEAN,
    header_from TEXT,
    envelope_from TEXT,
    dkim_domain TEXT,
    spf_domain TEXT,
    UNIQUE(report_id, source_ip, header_from)
);

CREATE TABLE IF NOT EXISTS dmarc_sources (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL REFERENCES dmarc_domains(id) ON DELETE CASCADE,
    source_ip TEXT NOT NULL,
    reverse_dns TEXT,
    asn TEXT,
    asn_org TEXT,
    vendor_name TEXT,
    is_authorized BOOLEAN DEFAULT FALSE,
    first_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
    total_count INTEGER DEFAULT 0,
    pass_count INTEGER DEFAULT 0,
    fail_count INTEGER DEFAULT 0,
    UNIQUE(domain_id, source_ip)
);

CREATE TABLE IF NOT EXISTS dmarc_dns_snapshots (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL REFERENCES dmarc_domains(id) ON DELETE CASCADE,
    snapshot_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    spf_record TEXT,
    dkim_selectors_json TEXT,
    dmarc_record TEXT,
    mx_records_json TEXT,
    bimi_record TEXT,
    mta_sts_policy TEXT,
    tls_rpt_record TEXT,
    health_score REAL
);

CREATE TABLE IF NOT EXISTS dmarc_alerts (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL REFERENCES dmarc_domains(id) ON DELETE CASCADE,
    alert_type TEXT,
    severity TEXT,
    message TEXT,
    source_ip TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    dismissed_at DATETIME
);

CREATE TABLE IF NOT EXISTS dmarc_summaries (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL REFERENCES dmarc_domains(id) ON DELETE CASCADE,
    period_start DATETIME,
    period_end DATETIME,
    total_messages INTEGER DEFAULT 0,
    pass_count INTEGER DEFAULT 0,
    fail_count INTEGER DEFAULT 0,
    dkim_pass_rate REAL,
    spf_pass_rate REAL,
    dmarc_pass_rate REAL,
    new_sources INTEGER DEFAULT 0,
    suspicious_sources INTEGER DEFAULT 0,
    reputation_score REAL,
    ai_summary TEXT,
    ai_recommendations TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_dmarc_reports_domain_id ON dmarc_reports(domain_id);
CREATE INDEX IF NOT EXISTS idx_dmarc_records_report_id ON dmarc_records(report_id);
CREATE INDEX IF NOT EXISTS idx_dmarc_records_domain_id ON dmarc_records(domain_id);
CREATE INDEX IF NOT EXISTS idx_dmarc_records_source_ip ON dmarc_records(source_ip);
CREATE INDEX IF NOT EXISTS idx_dmarc_sources_domain_id ON dmarc_sources(domain_id);
CREATE INDEX IF NOT EXISTS idx_dmarc_dns_domain_id ON dmarc_dns_snapshots(domain_id);
CREATE INDEX IF NOT EXISTS idx_dmarc_alerts_domain_id ON dmarc_alerts(domain_id);
CREATE INDEX IF NOT EXISTS idx_dmarc_summaries_domain_id ON dmarc_summaries(domain_id);
