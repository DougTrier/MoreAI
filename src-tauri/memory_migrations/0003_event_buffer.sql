-- Task 2.1: Workflow Event Capture Buffer

CREATE TABLE event_buffer (
    id TEXT PRIMARY KEY NOT NULL,
    surface TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload TEXT NOT NULL,
    timestamp TEXT NOT NULL
);
