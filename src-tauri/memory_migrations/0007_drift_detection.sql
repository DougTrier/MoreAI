-- Task 4.2: Negotiated Memory Drift
CREATE TABLE memory_drift_events (
    id TEXT PRIMARY KEY NOT NULL,
    dimension TEXT NOT NULL,
    baseline_value REAL NOT NULL,
    current_value REAL NOT NULL,
    shift_percentage REAL NOT NULL,
    status TEXT NOT NULL, -- 'pending' | 'accepted' | 'rejected' | 'deferred'
    annotation TEXT,
    timestamp TEXT NOT NULL
);

CREATE TABLE memory_session_narratives (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    narrative TEXT NOT NULL,
    viewed BOOLEAN DEFAULT 0,
    timestamp TEXT NOT NULL
);
