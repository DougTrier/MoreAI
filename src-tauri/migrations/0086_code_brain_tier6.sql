-- Code Brain Tier 6 — Coder-Facing Search Interface
-- 6A: patterns, solutions, contexts tables + FTS5 full-text index

CREATE TABLE IF NOT EXISTS patterns (
  id               TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  language         TEXT NOT NULL,
  framework        TEXT,
  error_signature  TEXT,
  code_fingerprint TEXT,
  tags             TEXT,         -- JSON array
  description      TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS solutions (
  id            TEXT PRIMARY KEY,
  pattern_id    TEXT NOT NULL REFERENCES patterns(id),
  solution_type TEXT NOT NULL,   -- 'quick_fix' | 'durable_fix' | 'variant'
  code_patch    TEXT,
  explanation   TEXT NOT NULL,
  usage_count   INTEGER DEFAULT 0,
  success_count INTEGER DEFAULT 0,
  failure_count INTEGER DEFAULT 0,
  last_verified INTEGER,
  risk_level    TEXT NOT NULL    -- 'low' | 'medium' | 'high'
);

CREATE TABLE IF NOT EXISTS contexts (
  id                TEXT PRIMARY KEY,
  solution_id       TEXT NOT NULL REFERENCES solutions(id),
  runtime           TEXT,
  framework_version TEXT,
  os                TEXT,
  package_versions  TEXT,        -- JSON object
  project_type      TEXT
);

-- FTS5 full-text index over patterns
CREATE VIRTUAL TABLE IF NOT EXISTS patterns_fts USING fts5(
  id UNINDEXED,
  title,
  description,
  error_signature,
  tags
);

-- Keep FTS5 in sync with patterns table
CREATE TRIGGER IF NOT EXISTS patterns_fts_insert AFTER INSERT ON patterns BEGIN
  INSERT INTO patterns_fts(rowid, id, title, description, error_signature, tags)
  VALUES (new.rowid, new.id, new.title, new.description,
          COALESCE(new.error_signature, ''), COALESCE(new.tags, ''));
END;

CREATE TRIGGER IF NOT EXISTS patterns_fts_update AFTER UPDATE ON patterns BEGIN
  DELETE FROM patterns_fts WHERE rowid = old.rowid;
  INSERT INTO patterns_fts(rowid, id, title, description, error_signature, tags)
  VALUES (new.rowid, new.id, new.title, new.description,
          COALESCE(new.error_signature, ''), COALESCE(new.tags, ''));
END;

CREATE TRIGGER IF NOT EXISTS patterns_fts_delete AFTER DELETE ON patterns BEGIN
  DELETE FROM patterns_fts WHERE rowid = old.rowid;
END;

-- Seed 10 bootstrap patterns for the search to be immediately useful
INSERT OR IGNORE INTO patterns (id, title, language, framework, error_signature, code_fingerprint, tags, description, created_at, updated_at) VALUES
  ('p_001', 'Infinite render loop from effect/state feedback', 'javascript', 'react', 'Maximum update depth exceeded', 'useEffect-setState-feedback', '["react","hooks","render","infinite-loop"]', 'A useEffect hook updates state that is listed in its own dependency array, causing endless re-renders.', strftime('%s','now'), strftime('%s','now')),
  ('p_002', 'Missing module or import not found', 'javascript', null, 'Cannot find module', 'missing-import', '["import","module","node","webpack"]', 'A required module cannot be resolved at runtime or build time.', strftime('%s','now'), strftime('%s','now')),
  ('p_003', 'Memory leak from uncleared async effect', 'javascript', 'react', 'Can''t perform a React state update on an unmounted component', 'async-fetch-no-cleanup', '["react","hooks","memory-leak","async"]', 'An async fetch inside useEffect resolves after component unmounts, attempting to set state on a dead component.', strftime('%s','now'), strftime('%s','now')),
  ('p_004', 'Race condition from concurrent async calls', 'javascript', null, 'race condition', 'concurrent-async-no-lock', '["async","race-condition","concurrency"]', 'Multiple async operations write to shared state without coordination, producing non-deterministic results.', strftime('%s','now'), strftime('%s','now')),
  ('p_005', 'ECONNREFUSED — service not reachable', 'javascript', 'node', 'ECONNREFUSED', 'fetch-econnrefused', '["network","node","http","connection"]', 'A network request fails because the target service is not listening on the expected host/port.', strftime('%s','now'), strftime('%s','now')),
  ('p_006', 'TypeScript type mismatch at runtime', 'typescript', null, 'TypeError: Cannot read properties', 'ts-type-mismatch', '["typescript","type-error","null-check"]', 'A value typed as T is actually null or undefined at runtime, causing a property access crash.', strftime('%s','now'), strftime('%s','now')),
  ('p_007', 'Rust borrow checker — value used after move', 'rust', null, 'use of moved value', 'rust-use-after-move', '["rust","borrow","ownership"]', 'A value is moved into a function or binding and then accessed again in the original scope.', strftime('%s','now'), strftime('%s','now')),
  ('p_008', 'SQLite UNIQUE constraint violation', 'sql', 'sqlite', 'UNIQUE constraint failed', 'sqlite-unique-violation', '["sqlite","database","constraint","upsert"]', 'An INSERT fails because a row with the same primary key or unique column value already exists.', strftime('%s','now'), strftime('%s','now')),
  ('p_009', 'async/await missing in effect — no cleanup returned', 'javascript', 'react', 'useEffect must not return a value other than a cleanup function', 'useEffect-async-direct', '["react","hooks","async","cleanup"]', 'An async function is passed directly to useEffect instead of being called inside a sync wrapper.', strftime('%s','now'), strftime('%s','now')),
  ('p_010', 'Unhandled promise rejection', 'javascript', null, 'UnhandledPromiseRejectionWarning', 'unhandled-promise-rejection', '["promise","async","error-handling","node"]', 'A Promise rejects but no .catch() or try/catch block handles the error.', strftime('%s','now'), strftime('%s','now'));

-- Seed quick-fix and durable-fix solutions for each pattern
INSERT OR IGNORE INTO solutions (id, pattern_id, solution_type, code_patch, explanation, usage_count, success_count, failure_count, risk_level) VALUES
  ('s_001_qf', 'p_001', 'quick_fix',    'useEffect(() => { /* your effect */ }, []);', 'Remove the state variable from the dependency array or pass an empty array to run the effect only once.', 0, 0, 0, 'low'),
  ('s_001_df', 'p_001', 'durable_fix',  'const stableRef = useRef(value);\nuseEffect(() => { stableRef.current = value; });', 'Store the value in a ref that does not trigger re-renders, then read from the ref inside the effect.', 0, 0, 0, 'low'),
  ('s_002_qf', 'p_002', 'quick_fix',    'npm install <missing-package>', 'Install the missing package or verify the import path is correct.', 0, 0, 0, 'low'),
  ('s_003_qf', 'p_003', 'quick_fix',    'let cancelled = false;\nuseEffect(() => {\n  fetchData().then(d => { if (!cancelled) setState(d); });\n  return () => { cancelled = true; };\n}, []);', 'Use a cancellation flag in the cleanup function to prevent state updates after unmount.', 0, 0, 0, 'low'),
  ('s_003_df', 'p_003', 'durable_fix',  'useEffect(() => {\n  const controller = new AbortController();\n  fetch(url, { signal: controller.signal }).then(...);\n  return () => controller.abort();\n}, [url]);', 'Use AbortController to cancel the in-flight request on cleanup, which is the idiomatic modern approach.', 0, 0, 0, 'low'),
  ('s_004_qf', 'p_004', 'quick_fix',    'let latest = 0;\nasync function run() {\n  const id = ++latest;\n  const result = await fetch(...);\n  if (id === latest) setState(result);\n}', 'Track the latest call ID and discard stale responses.', 0, 0, 0, 'medium'),
  ('s_005_qf', 'p_005', 'quick_fix',    'curl http://localhost:PORT/health', 'Verify the service is running and listening on the expected port before connecting.', 0, 0, 0, 'low'),
  ('s_006_qf', 'p_006', 'quick_fix',    'if (value !== null && value !== undefined) { /* use value */ }', 'Add a null/undefined guard before accessing properties.', 0, 0, 0, 'low'),
  ('s_006_df', 'p_006', 'durable_fix',  'value?.property ?? defaultValue', 'Use optional chaining and nullish coalescing to safely access nested values.', 0, 0, 0, 'low'),
  ('s_007_qf', 'p_007', 'quick_fix',    'let val = value.clone();', 'Clone the value before moving it so both bindings remain valid.', 0, 0, 0, 'low'),
  ('s_008_qf', 'p_008', 'quick_fix',    'INSERT OR IGNORE INTO table (...) VALUES (...);', 'Use INSERT OR IGNORE to silently skip duplicate rows.', 0, 0, 0, 'low'),
  ('s_008_df', 'p_008', 'durable_fix',  'INSERT INTO table (...) VALUES (...)\nON CONFLICT(id) DO UPDATE SET col = excluded.col;', 'Use INSERT ... ON CONFLICT ... DO UPDATE (upsert) to handle conflicts explicitly.', 0, 0, 0, 'low'),
  ('s_009_qf', 'p_009', 'quick_fix',    'useEffect(() => {\n  const run = async () => { await myAsyncFn(); };\n  run();\n}, []);', 'Wrap the async call in a named sync function and call it immediately inside the effect.', 0, 0, 0, 'low'),
  ('s_010_qf', 'p_010', 'quick_fix',    'promise.catch(err => console.error(err));', 'Attach a .catch() handler to every promise chain.', 0, 0, 0, 'low'),
  ('s_010_df', 'p_010', 'durable_fix',  'try {\n  const result = await promise;\n} catch (err) {\n  handleError(err);\n}', 'Use async/await with try/catch for clearer error handling than chained .catch().', 0, 0, 0, 'low');
