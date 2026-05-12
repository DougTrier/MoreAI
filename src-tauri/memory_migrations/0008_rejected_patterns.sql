-- AOIL Subsystem 16: Counterfactual / Rejected Pattern Tracking
CREATE TABLE rejected_patterns (
    id TEXT PRIMARY KEY NOT NULL,
    pattern_key TEXT NOT NULL,
    pattern_value TEXT NOT NULL,
    rejection_reason TEXT,
    rejected_by TEXT NOT NULL, -- 'user' | 'governance' | 'agent'
    rejection_context TEXT, -- JSON snapshot of active context
    conditions_at_rejection TEXT, -- JSON snapshot of governance rules, project ID, etc
    reconsider_after INTEGER, -- timestamp
    reaccepted_at INTEGER, -- timestamp when user un-rejects
    created_at INTEGER NOT NULL
);
