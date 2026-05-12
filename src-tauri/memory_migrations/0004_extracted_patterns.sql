-- Task 2.2: Extracted Patterns Table

CREATE TABLE extracted_patterns (
    id TEXT PRIMARY KEY NOT NULL,
    pattern_type TEXT NOT NULL, -- naming_convention, routing_preference, etc.
    description TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.3,
    trigger_events TEXT NOT NULL, -- JSON array of event IDs
    acknowledged BOOLEAN NOT NULL DEFAULT 0,
    rejected BOOLEAN NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
