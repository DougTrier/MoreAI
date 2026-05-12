CREATE TABLE IF NOT EXISTS folder_watcher_logs (
    id TEXT PRIMARY KEY,
    watcher_id TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fwl_watcher ON folder_watcher_logs(watcher_id);
CREATE INDEX IF NOT EXISTS idx_fwl_created ON folder_watcher_logs(created_at DESC);
