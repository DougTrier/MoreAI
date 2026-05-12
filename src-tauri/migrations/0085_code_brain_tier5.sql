-- 27. Deadline Mode tracking (can just use existing usage logs but we'll add a specific table for retrospective metrics)
CREATE TABLE IF NOT EXISTS code_brain_deadline_decisions (
    id TEXT PRIMARY KEY,
    pattern_fingerprint TEXT NOT NULL,
    project_path TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 28. Followed Patterns (for Drift Alerts and Run Intel)
CREATE TABLE IF NOT EXISTS code_brain_followed_patterns (
    id TEXT PRIMARY KEY,
    pattern_fingerprint TEXT NOT NULL,
    project_path TEXT NOT NULL,
    file_path TEXT NOT NULL,
    last_drift_alert_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(pattern_fingerprint, project_path, file_path)
);
