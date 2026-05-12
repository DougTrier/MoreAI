-- Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

INSERT OR IGNORE INTO logic_registry (logic_id, domain, name, version, status, canonical_ir) VALUES
('LOGIC.STRING.TRIM_NULLSAFE@v1',       'STRING',     'TRIM_NULLSAFE',      'v1', 'approved', '{"name":"TRIM_NULLSAFE"}'),
('LOGIC.STRING.TRUNCATE_SAFE@v1',       'STRING',     'TRUNCATE_SAFE',      'v1', 'approved', '{"name":"TRUNCATE_SAFE"}'),
('LOGIC.VALIDATE.EMAIL@v1',             'VALIDATE',   'EMAIL',              'v1', 'approved', '{"name":"EMAIL"}'),
('LOGIC.VALIDATE.URL@v1',               'VALIDATE',   'URL',                'v1', 'approved', '{"name":"URL"}'),
('LOGIC.VALIDATE.UUID@v1',              'VALIDATE',   'UUID',               'v1', 'approved', '{"name":"UUID"}'),
('LOGIC.SQL.PARAMETERIZE@v1',           'SQL',        'PARAMETERIZE',       'v1', 'approved', '{"name":"PARAMETERIZE"}'),
('LOGIC.ERROR.STANDARD_RESULT@v1',      'ERROR',      'STANDARD_RESULT',    'v1', 'approved', '{"name":"STANDARD_RESULT"}'),
('LOGIC.COLLECTION.DEDUPE_STABLE@v1',   'COLLECTION', 'DEDUPE_STABLE',      'v1', 'approved', '{"name":"DEDUPE_STABLE"}'),
('LOGIC.COLLECTION.CHUNK@v1',           'COLLECTION', 'CHUNK',              'v1', 'approved', '{"name":"CHUNK"}'),
('LOGIC.SECURITY.SANITIZE_PATH@v1',     'SECURITY',   'SANITIZE_PATH',      'v1', 'approved', '{"name":"SANITIZE_PATH"}');

INSERT OR IGNORE INTO language_implementations (logic_id, language, source_code, hash) VALUES
('LOGIC.STRING.TRIM_NULLSAFE@v1', 'python',     'def trim_nullsafe(s): return s.strip() if s else ""', lower(hex(randomblob(16)))),
('LOGIC.STRING.TRIM_NULLSAFE@v1', 'typescript', 'export const trimNullsafe = (s: string | null) => s ? s.trim() : "";', lower(hex(randomblob(16)))),
('LOGIC.STRING.TRIM_NULLSAFE@v1', 'rust',       'pub fn trim_nullsafe(s: Option<&str>) -> &str { s.map(|x| x.trim()).unwrap_or("") }', lower(hex(randomblob(16)))),

('LOGIC.STRING.TRUNCATE_SAFE@v1', 'python',     'def truncate_safe(s, n): return s[:n] if s and len(s) > n else s', lower(hex(randomblob(16)))),
('LOGIC.STRING.TRUNCATE_SAFE@v1', 'typescript', 'export const truncateSafe = (s: string, n: number) => s.length > n ? s.slice(0, n) : s;', lower(hex(randomblob(16)))),
('LOGIC.STRING.TRUNCATE_SAFE@v1', 'rust',       'pub fn truncate_safe(s: &str, n: usize) -> &str { if s.len() > n { &s[..n] } else { s } }', lower(hex(randomblob(16)))),

('LOGIC.VALIDATE.EMAIL@v1', 'python',     'import re\ndef validate_email(e): return bool(re.match(r"^[^@]+@[^@]+\.[^@]+$", e))', lower(hex(randomblob(16)))),
('LOGIC.VALIDATE.EMAIL@v1', 'typescript', 'export const validateEmail = (e: string) => /^[^@]+@[^@]+\.[^@]+$/.test(e);', lower(hex(randomblob(16)))),
('LOGIC.VALIDATE.EMAIL@v1', 'rust',       'pub fn validate_email(e: &str) -> bool { e.contains("@") && e.contains(".") }', lower(hex(randomblob(16)))),

('LOGIC.VALIDATE.URL@v1', 'python',     'def validate_url(u): return u.startswith("https://")', lower(hex(randomblob(16)))),
('LOGIC.VALIDATE.URL@v1', 'typescript', 'export const validateUrl = (u: string) => u.startsWith("https://");', lower(hex(randomblob(16)))),
('LOGIC.VALIDATE.URL@v1', 'rust',       'pub fn validate_url(u: &str) -> bool { u.starts_with("https://") }', lower(hex(randomblob(16)))),

('LOGIC.VALIDATE.UUID@v1', 'python',     'import uuid\ndef validate_uuid(u):\n try:\n  uuid.UUID(u, version=4)\n  return True\n except: return False', lower(hex(randomblob(16)))),
('LOGIC.VALIDATE.UUID@v1', 'typescript', 'export const validateUuid = (u: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(u);', lower(hex(randomblob(16)))),
('LOGIC.VALIDATE.UUID@v1', 'rust',       'pub fn validate_uuid(u: &str) -> bool { uuid::Uuid::parse_str(u).is_ok() }', lower(hex(randomblob(16)))),

('LOGIC.SQL.PARAMETERIZE@v1', 'python',     'def parameterize(q, p): return q, p', lower(hex(randomblob(16)))),
('LOGIC.SQL.PARAMETERIZE@v1', 'typescript', 'export const parameterize = (q: string, p: any[]) => ({query: q, params: p});', lower(hex(randomblob(16)))),
('LOGIC.SQL.PARAMETERIZE@v1', 'rust',       'pub fn parameterize(q: &str, p: Vec<String>) -> (&str, Vec<String>) { (q, p) }', lower(hex(randomblob(16)))),

('LOGIC.ERROR.STANDARD_RESULT@v1', 'python',     'def standard_result(ok, data=None, error=None): return {"ok": ok, "data": data, "error": error}', lower(hex(randomblob(16)))),
('LOGIC.ERROR.STANDARD_RESULT@v1', 'typescript', 'export const standardResult = (ok: boolean, data?: any, error?: string) => ({ok, data, error});', lower(hex(randomblob(16)))),
('LOGIC.ERROR.STANDARD_RESULT@v1', 'rust',       'pub fn standard_result<T, E>(r: Result<T, E>) -> Result<T, E> { r }', lower(hex(randomblob(16)))),

('LOGIC.COLLECTION.DEDUPE_STABLE@v1', 'python',     'def dedupe_stable(seq): return list(dict.fromkeys(seq))', lower(hex(randomblob(16)))),
('LOGIC.COLLECTION.DEDUPE_STABLE@v1', 'typescript', 'export const dedupeStable = (arr: any[]) => [...new Set(arr)];', lower(hex(randomblob(16)))),
('LOGIC.COLLECTION.DEDUPE_STABLE@v1', 'rust',       'pub fn dedupe_stable<T: Eq + std::hash::Hash + Clone>(arr: Vec<T>) -> Vec<T> { let mut set = std::collections::HashSet::new(); arr.into_iter().filter(|x| set.insert(x.clone())).collect() }', lower(hex(randomblob(16)))),

('LOGIC.COLLECTION.CHUNK@v1', 'python',     'def chunk(seq, n): return [seq[i:i+n] for i in range(0, len(seq), n)]', lower(hex(randomblob(16)))),
('LOGIC.COLLECTION.CHUNK@v1', 'typescript', 'export const chunk = (arr: any[], n: number) => Array.from({length: Math.ceil(arr.length / n)}, (v, i) => arr.slice(i * n, i * n + n));', lower(hex(randomblob(16)))),
('LOGIC.COLLECTION.CHUNK@v1', 'rust',       'pub fn chunk<T>(arr: Vec<T>, n: usize) -> Vec<Vec<T>> { arr.chunks(n).map(|c| c.to_vec()).collect() }', lower(hex(randomblob(16)))),

('LOGIC.SECURITY.SANITIZE_PATH@v1', 'python',     'def sanitize_path(p): return p.replace("..", "").replace("\\0", "").lstrip("/")', lower(hex(randomblob(16)))),
('LOGIC.SECURITY.SANITIZE_PATH@v1', 'typescript', 'export const sanitizePath = (p: string) => p.replace(/\\.\\./g, "").replace(/\\0/g, "").replace(/^\\//, "");', lower(hex(randomblob(16)))),
('LOGIC.SECURITY.SANITIZE_PATH@v1', 'rust',       'pub fn sanitize_path(p: &str) -> String { p.replace("..", "").replace("\\0", "").trim_start_matches("/").to_string() }', lower(hex(randomblob(16))));
