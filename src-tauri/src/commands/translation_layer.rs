// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;

#[derive(Serialize, Deserialize, Clone)]
pub struct LogicEntry {
    pub logic_id: String,
    pub domain: String,
    pub name: String,
    pub version: String,
    pub status: String,
    pub canonical_ir: String,
    pub approved_at: Option<String>,
    pub approved_by: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Implementation {
    pub id: i64,
    pub logic_id: String,
    pub language: String,
    pub source_code: String,
    pub hash: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TestCase {
    pub id: i64,
    pub logic_id: String,
    pub label: String,
    pub input_json: String,
    pub expected_output: String,
    pub language: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct GateResult {
    pub allowed: bool,
    pub logic_id: String,
    pub reason: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ValidationReport {
    pub logic_id: String,
    pub rounds_passed: Vec<i64>,
    pub rounds_failed: Vec<i64>,
    pub overall_pass: bool,
    pub notes: Vec<String>,
}

fn content_hash(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    hex::encode(h.finalize())
}

#[tauri::command]
pub async fn register_logic_id(
    state: State<'_, AppState>,
    domain: String,
    name: String,
    canonical_ir: String,
) -> Result<LogicEntry, String> {
    // Validate canonical_ir is valid JSON
    serde_json::from_str::<serde_json::Value>(&canonical_ir)
        .map_err(|e| format!("canonical_ir must be valid JSON: {}", e))?;

    // logic_id format: LOGIC.DOMAIN.NAME@v1
    let logic_id = format!("LOGIC.{}.{}@v1", domain.to_uppercase(), name.to_uppercase());

    sqlx::query!(
        "INSERT INTO logic_registry (logic_id, domain, name, version, status, canonical_ir)
         VALUES (?, ?, ?, 'v1', 'draft', ?)
         ON CONFLICT(logic_id) DO NOTHING",
        logic_id,
        domain,
        name,
        canonical_ir
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let row = sqlx::query!(
        "SELECT logic_id, domain, name, version, status, canonical_ir, approved_at, approved_by, created_at
         FROM logic_registry WHERE logic_id = ?",
        logic_id
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(LogicEntry {
        logic_id: row.logic_id.unwrap_or_default(),
        domain: row.domain,
        name: row.name,
        version: row.version,
        status: row.status,
        canonical_ir: row.canonical_ir,
        approved_at: row.approved_at,
        approved_by: row.approved_by,
        created_at: row.created_at,
    })
}

#[tauri::command]
pub async fn approve_logic_id(
    state: State<'_, AppState>,
    logic_id: String,
    approver: String,
) -> Result<LogicEntry, String> {
    let row = sqlx::query!(
        "SELECT status FROM logic_registry WHERE logic_id = ?",
        logic_id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Logic ID '{}' not found", logic_id))?;

    if row.status == "approved" {
        return Err(format!(
            "'{}' is already approved — it is immutable. Increment to @v2 for changes.",
            logic_id
        ));
    }

    sqlx::query!(
        "UPDATE logic_registry SET status = 'approved', approved_at = datetime('now'), approved_by = ?
         WHERE logic_id = ?",
        approver, logic_id
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let r = sqlx::query!(
        "SELECT logic_id, domain, name, version, status, canonical_ir, approved_at, approved_by, created_at
         FROM logic_registry WHERE logic_id = ?",
        logic_id
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(LogicEntry {
        logic_id: r.logic_id.unwrap_or_default(),
        domain: r.domain,
        name: r.name,
        version: r.version,
        status: r.status,
        canonical_ir: r.canonical_ir,
        approved_at: r.approved_at,
        approved_by: r.approved_by,
        created_at: r.created_at,
    })
}

#[tauri::command]
pub async fn deprecate_logic_id(
    state: State<'_, AppState>,
    logic_id: String,
    successor_id: String,
) -> Result<(), String> {
    sqlx::query!(
        "UPDATE logic_registry SET status = 'deprecated', deprecated_by = ? WHERE logic_id = ?",
        successor_id,
        logic_id
    )
    .execute(&*state.pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_logic_id(
    state: State<'_, AppState>,
    logic_id: String,
) -> Result<LogicEntry, String> {
    let r = sqlx::query!(
        "SELECT logic_id, domain, name, version, status, canonical_ir, approved_at, approved_by, created_at
         FROM logic_registry WHERE logic_id = ?",
        logic_id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Logic ID '{}' not found", logic_id))?;

    Ok(LogicEntry {
        logic_id: r.logic_id.unwrap_or_default(),
        domain: r.domain,
        name: r.name,
        version: r.version,
        status: r.status,
        canonical_ir: r.canonical_ir,
        approved_at: r.approved_at,
        approved_by: r.approved_by,
        created_at: r.created_at,
    })
}

#[tauri::command]
pub async fn list_logic_ids(
    state: State<'_, AppState>,
    domain: Option<String>,
    status: Option<String>,
) -> Result<Vec<LogicEntry>, String> {
    let rows = sqlx::query!(
        "SELECT logic_id, domain, name, version, status, canonical_ir, approved_at, approved_by, created_at
         FROM logic_registry
         WHERE (? IS NULL OR domain = ?) AND (? IS NULL OR status = ?)
         ORDER BY domain, name",
        domain, domain, status, status
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| LogicEntry {
            logic_id: r.logic_id.unwrap_or_default(),
            domain: r.domain,
            name: r.name,
            version: r.version,
            status: r.status,
            canonical_ir: r.canonical_ir,
            approved_at: r.approved_at,
            approved_by: r.approved_by,
            created_at: r.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn add_implementation(
    state: State<'_, AppState>,
    logic_id: String,
    language: String,
    source_code: String,
) -> Result<Implementation, String> {
    // Block editing approved logic
    let entry = sqlx::query!(
        "SELECT status FROM logic_registry WHERE logic_id = ?",
        logic_id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Logic ID '{}' not found", logic_id))?;

    if entry.status == "approved" {
        return Err(format!(
            "'{}' is approved and immutable. Create '{}' to add a new implementation.",
            logic_id,
            logic_id.replace("@v1", "@v2")
        ));
    }

    let hash = content_hash(&source_code);

    sqlx::query!(
        "INSERT INTO language_implementations (logic_id, language, source_code, hash)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(logic_id, language) DO UPDATE SET
           source_code = excluded.source_code,
           hash = excluded.hash,
           created_at = datetime('now')",
        logic_id,
        language,
        source_code,
        hash
    )
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let r = sqlx::query!(
        "SELECT id, logic_id, language, source_code, hash, created_at
         FROM language_implementations WHERE logic_id = ? AND language = ?",
        logic_id,
        language
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(Implementation {
        id: r.id.unwrap_or(0),
        logic_id: r.logic_id,
        language: r.language,
        source_code: r.source_code,
        hash: r.hash,
        created_at: r.created_at,
    })
}

#[tauri::command]
pub async fn get_implementations(
    state: State<'_, AppState>,
    logic_id: String,
) -> Result<Vec<Implementation>, String> {
    let rows = sqlx::query!(
        "SELECT id, logic_id, language, source_code, hash, created_at
         FROM language_implementations WHERE logic_id = ? ORDER BY language",
        logic_id
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| Implementation {
            id: r.id.unwrap_or(0),
            logic_id: r.logic_id,
            language: r.language,
            source_code: r.source_code,
            hash: r.hash,
            created_at: r.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn add_test_case(
    state: State<'_, AppState>,
    logic_id: String,
    label: String,
    input_json: String,
    expected_output: String,
    language: Option<String>,
) -> Result<TestCase, String> {
    let r = sqlx::query!(
        "INSERT INTO logic_test_cases (logic_id, label, input_json, expected_output, language)
         VALUES (?, ?, ?, ?, ?)
         RETURNING id, logic_id, label, input_json, expected_output, language",
        logic_id,
        label,
        input_json,
        expected_output,
        language
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(TestCase {
        id: r.id.unwrap_or(0),
        logic_id: r.logic_id,
        label: r.label,
        input_json: r.input_json,
        expected_output: r.expected_output,
        language: r.language,
    })
}

#[tauri::command]
pub async fn get_test_cases(
    state: State<'_, AppState>,
    logic_id: String,
) -> Result<Vec<TestCase>, String> {
    let rows = sqlx::query!(
        "SELECT id, logic_id, label, input_json, expected_output, language
         FROM logic_test_cases WHERE logic_id = ? ORDER BY id",
        logic_id
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| TestCase {
            id: r.id.unwrap_or(0),
            logic_id: r.logic_id,
            label: r.label,
            input_json: r.input_json,
            expected_output: r.expected_output,
            language: r.language,
        })
        .collect())
}

#[tauri::command]
pub async fn check_logic_gate(
    state: State<'_, AppState>,
    logic_id: String,
) -> Result<GateResult, String> {
    let entry = sqlx::query!(
        "SELECT status FROM logic_registry WHERE logic_id = ?",
        logic_id
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let Some(e) = entry else {
        return Ok(GateResult {
            allowed: false,
            logic_id: logic_id.clone(),
            reason: format!("Logic ID '{}' does not exist in the registry.", logic_id),
        });
    };

    if e.status != "approved" {
        return Ok(GateResult {
            allowed: false,
            logic_id: logic_id.clone(),
            reason: format!(
                "Logic ID '{}' is '{}', not 'approved'. Only approved IDs may be used.",
                logic_id, e.status
            ),
        });
    }

    // Check at least one implementation and one test case exist
    let impl_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM language_implementations WHERE logic_id = ?",
        logic_id
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    if impl_count == 0 {
        return Ok(GateResult {
            allowed: false,
            logic_id: logic_id.clone(),
            reason: "No implementations registered for this logic ID.".to_string(),
        });
    }

    let test_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM logic_test_cases WHERE logic_id = ?",
        logic_id
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    if test_count == 0 {
        return Ok(GateResult {
            allowed: false,
            logic_id: logic_id.clone(),
            reason: "No test cases registered for this logic ID.".to_string(),
        });
    }

    Ok(GateResult {
        allowed: true,
        logic_id,
        reason: format!(
            "Gate passed: approved, {} implementation(s), {} test case(s).",
            impl_count, test_count
        ),
    })
}

#[tauri::command]
pub async fn record_failure(
    state: State<'_, AppState>,
    logic_id: String,
    language: String,
    failure_type: String,
    failure_detail: String,
) -> Result<(), String> {
    sqlx::query!(
        "INSERT INTO failure_memory (logic_id, language, failure_type, failure_detail)
         VALUES (?, ?, ?, ?)",
        logic_id,
        language,
        failure_type,
        failure_detail
    )
    .execute(&*state.pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_failure_history(
    state: State<'_, AppState>,
    logic_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let rows = sqlx::query!(
        "SELECT id, logic_id, language, failure_type, failure_detail, recorded_at
         FROM failure_memory WHERE logic_id = ? ORDER BY recorded_at DESC",
        logic_id
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.id,
                "logic_id": r.logic_id,
                "language": r.language,
                "failure_type": r.failure_type,
                "failure_detail": r.failure_detail,
                "recorded_at": r.recorded_at,
            })
        })
        .collect())
}

#[tauri::command]
pub async fn record_validation_run(
    state: State<'_, AppState>,
    logic_id: String,
    round: i64,
    result: String,
    notes: Option<String>,
) -> Result<(), String> {
    if ![1, 2, 3].contains(&round) {
        return Err("round must be 1, 2, or 3".to_string());
    }
    if !["pass", "fail", "pending"].contains(&result.as_str()) {
        return Err("result must be pass, fail, or pending".to_string());
    }

    sqlx::query!(
        "INSERT INTO validation_runs (logic_id, round, result, notes) VALUES (?, ?, ?, ?)",
        logic_id,
        round,
        result,
        notes
    )
    .execute(&*state.pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_validation_status(
    state: State<'_, AppState>,
    logic_id: String,
) -> Result<ValidationReport, String> {
    let rows = sqlx::query!(
        "SELECT round, result, notes FROM validation_runs WHERE logic_id = ? ORDER BY round, run_at DESC",
        logic_id
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut passed = Vec::new();
    let mut failed = Vec::new();
    let mut notes_out = Vec::new();

    for r in &rows {
        if r.result == "pass" && !passed.contains(&r.round) {
            passed.push(r.round);
        }
        if r.result == "fail" && !failed.contains(&r.round) {
            failed.push(r.round);
        }
        if let Some(n) = &r.notes {
            if !n.is_empty() {
                notes_out.push(format!("Round {}: {}", r.round, n));
            }
        }
    }

    let overall_pass = [1, 2, 3].iter().all(|r| passed.contains(r));

    Ok(ValidationReport {
        logic_id,
        rounds_passed: passed,
        rounds_failed: failed,
        overall_pass,
        notes: notes_out,
    })
}

// ─── Phase 3: Validation Protocol Runner ────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct ProtocolResult {
    pub logic_id: String,
    pub round1_pass: bool,
    pub round2_pass: bool,
    pub round3_pass: bool,
    pub approved: bool,
    pub notes: Vec<String>,
}

#[tauri::command]
pub async fn run_validation_protocol(
    state: State<'_, AppState>,
    logic_id: String,
) -> Result<ProtocolResult, String> {
    let pool = &*state.pool;
    let mut notes: Vec<String> = Vec::new();

    // Round 1 — Draft review: must exist + valid canonical_ir JSON + ≥1 implementation
    let entry = sqlx::query!(
        "SELECT status, canonical_ir FROM logic_registry WHERE logic_id = ?",
        logic_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    let round1_pass = if let Some(e) = entry {
        let ir_valid = serde_json::from_str::<serde_json::Value>(&e.canonical_ir).is_ok();
        if !ir_valid {
            notes.push("Round 1 FAIL: canonical_ir is not valid JSON".to_string());
        }
        if e.status == "deprecated" {
            notes.push("Round 1 FAIL: logic ID is deprecated".to_string());
        }
        ir_valid && e.status != "deprecated"
    } else {
        notes.push(format!(
            "Round 1 FAIL: '{}' not found in registry",
            logic_id
        ));
        false
    };

    let r1: i64 = if round1_pass { 1 } else { 0 };
    let r1_result = if round1_pass { "pass" } else { "fail" };
    let r1_note = notes.last().cloned();
    sqlx::query!(
        "INSERT INTO validation_runs (logic_id, round, result, notes) VALUES (?, 1, ?, ?)",
        logic_id,
        r1_result,
        r1_note
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    let _ = r1;

    // Round 2 — Adversarial: ≥1 implementation with non-empty hash + ≥1 test case with valid JSON input
    let round2_pass = if round1_pass {
        let impl_count: i64 = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM language_implementations WHERE logic_id = ? AND hash != ''",
            logic_id
        )
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        let test_count: i64 = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM logic_test_cases WHERE logic_id = ?",
            logic_id
        )
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        // Validate all test case input_json fields are parseable
        let test_rows = sqlx::query!(
            "SELECT input_json FROM logic_test_cases WHERE logic_id = ?",
            logic_id
        )
        .fetch_all(pool)
        .await
        .unwrap_or_default();

        let bad_json_count = test_rows
            .iter()
            .filter(|r| serde_json::from_str::<serde_json::Value>(&r.input_json).is_err())
            .count();

        if impl_count == 0 {
            notes.push("Round 2 FAIL: no implementations with hashes".to_string());
        }
        if test_count == 0 {
            notes.push("Round 2 FAIL: no test cases registered".to_string());
        }
        if bad_json_count > 0 {
            notes.push(format!(
                "Round 2 FAIL: {} test case(s) have invalid input_json",
                bad_json_count
            ));
        }

        impl_count > 0 && test_count > 0 && bad_json_count == 0
    } else {
        notes.push("Round 2 SKIP: round 1 failed".to_string());
        false
    };

    let r2_result = if round1_pass && round2_pass {
        "pass"
    } else if round1_pass {
        "fail"
    } else {
        "pending"
    };
    let r2_note = notes.last().cloned();
    sqlx::query!(
        "INSERT INTO validation_runs (logic_id, round, result, notes) VALUES (?, 2, ?, ?)",
        logic_id,
        r2_result,
        r2_note
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Round 3 — Commit/Reject: approve if rounds 1+2 pass, reject otherwise
    let round3_pass = round1_pass && round2_pass;

    if round3_pass {
        // Auto-approve: only if currently draft/pending
        let cur = sqlx::query_scalar!(
            "SELECT status FROM logic_registry WHERE logic_id = ?",
            logic_id
        )
        .fetch_optional(pool)
        .await
        .unwrap_or(None)
        .unwrap_or_default();

        if cur != "approved" {
            sqlx::query!(
                "UPDATE logic_registry SET status = 'approved', approved_at = datetime('now'), approved_by = 'validation_protocol'
                 WHERE logic_id = ?",
                logic_id
            )
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
        }
        notes.push("Round 3 PASS: logic ID approved".to_string());
    } else {
        notes.push("Round 3 FAIL: not approved — fix rounds 1 and 2 first".to_string());
    }

    let r3_result = if round3_pass { "pass" } else { "fail" };
    let r3_note = notes.last().cloned();
    sqlx::query!(
        "INSERT INTO validation_runs (logic_id, round, result, notes) VALUES (?, 3, ?, ?)",
        logic_id,
        r3_result,
        r3_note
    )
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ProtocolResult {
        logic_id,
        round1_pass,
        round2_pass,
        round3_pass,
        approved: round3_pass,
        notes,
    })
}

// ─── Phase 2: Seed First 10 Atomic Logic IDs ─────────────────────────────────

struct SeedEntry {
    domain: &'static str,
    name: &'static str,
    canonical_ir: &'static str,
    impls: &'static [(&'static str, &'static str)],
    test_cases: &'static [(&'static str, &'static str, &'static str)],
}

#[tauri::command]
pub async fn seed_atomic_logic_ids(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let pool = &*state.pool;
    let mut seeded: Vec<String> = Vec::new();

    let entries: &[SeedEntry] = &[
        SeedEntry {
            domain: "STRING", name: "TRIM_NULLSAFE",
            canonical_ir: r#"{"op":"trim","null_safe":true,"description":"Remove leading/trailing whitespace; empty string for null input"}"#,
            impls: &[
                ("typescript", "export function trimNullsafe(s: string | null | undefined): string { return (s ?? '').trim(); }"),
                ("python",     "def trim_nullsafe(s): return (s or '').strip()"),
                ("rust",       "pub fn trim_nullsafe(s: Option<&str>) -> String { s.unwrap_or(\"\").trim().to_string() }"),
                ("sql",        "COALESCE(TRIM(value), '')"),
            ],
            test_cases: &[
                ("null input",    r#"{"input":null}"#,         "\"\""),
                ("whitespace",    r#"{"input":"  hello  "}"#,  "\"hello\""),
                ("empty string",  r#"{"input":""}"#,           "\"\""),
            ],
        },
        SeedEntry {
            domain: "STRING", name: "TRUNCATE",
            canonical_ir: r#"{"op":"truncate","max_len":"integer","ellipsis":"...","description":"Truncate string to max_len chars, append ellipsis if truncated"}"#,
            impls: &[
                ("typescript", "export function truncate(s: string, max: number): string { return s.length <= max ? s : s.slice(0, max) + '...'; }"),
                ("python",     "def truncate(s, max_len): return s if len(s) <= max_len else s[:max_len] + '...'"),
                ("rust",       "pub fn truncate(s: &str, max: usize) -> String { if s.len() <= max { s.to_string() } else { format!(\"{}\", &s[..max]) + \"...\" } }"),
            ],
            test_cases: &[
                ("short string",   r#"{"input":"hi","max":10}"#,         "\"hi\""),
                ("exact length",   r#"{"input":"hello","max":5}"#,       "\"hello\""),
                ("truncated",      r#"{"input":"hello world","max":5}"#, "\"hello...\""),
            ],
        },
        SeedEntry {
            domain: "STRING", name: "SLUGIFY",
            canonical_ir: r#"{"op":"slugify","description":"Lowercase, replace spaces/special chars with hyphens, strip leading/trailing hyphens"}"#,
            impls: &[
                ("typescript", "export function slugify(s: string): string { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }"),
                ("python",     "import re\ndef slugify(s): return re.sub(r'-+', '-', re.sub(r'[^a-z0-9]+', '-', s.lower())).strip('-')"),
                ("rust",       "pub fn slugify(s: &str) -> String { let r = s.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '-' }).collect::<String>(); r.trim_matches('-').to_string() }"),
            ],
            test_cases: &[
                ("basic",        r#"{"input":"Hello World"}"#,           "\"hello-world\""),
                ("special chars",r#"{"input":"Foo & Bar!"}"#,            "\"foo-bar\""),
                ("numbers",      r#"{"input":"Top 10 Picks"}"#,          "\"top-10-picks\""),
            ],
        },
        SeedEntry {
            domain: "NUMBER", name: "CLAMP",
            canonical_ir: r#"{"op":"clamp","args":["value","min","max"],"description":"Return value clamped between min and max inclusive"}"#,
            impls: &[
                ("typescript", "export function clamp(n: number, min: number, max: number): number { return Math.min(Math.max(n, min), max); }"),
                ("python",     "def clamp(n, lo, hi): return max(lo, min(hi, n))"),
                ("rust",       "pub fn clamp(n: f64, lo: f64, hi: f64) -> f64 { n.max(lo).min(hi) }"),
                ("sql",        "MAX(min_val, MIN(max_val, value))"),
            ],
            test_cases: &[
                ("below min",  r#"{"value":-5,"min":0,"max":10}"#, "0"),
                ("above max",  r#"{"value":15,"min":0,"max":10}"#, "10"),
                ("in range",   r#"{"value":5,"min":0,"max":10}"#,  "5"),
            ],
        },
        SeedEntry {
            domain: "NUMBER", name: "ROUND_DP",
            canonical_ir: r#"{"op":"round_dp","args":["value","decimal_places"],"description":"Round a float to N decimal places using half-even rounding"}"#,
            impls: &[
                ("typescript", "export function roundDp(n: number, dp: number): number { const f = Math.pow(10, dp); return Math.round(n * f) / f; }"),
                ("python",     "def round_dp(n, dp): return round(n, dp)"),
                ("rust",       "pub fn round_dp(n: f64, dp: u32) -> f64 { let f = 10f64.powi(dp as i32); (n * f).round() / f }"),
            ],
            test_cases: &[
                ("two decimals",  r#"{"value":3.14159,"dp":2}"#, "3.14"),
                ("zero decimals", r#"{"value":2.7,"dp":0}"#,     "3"),
                ("no rounding",   r#"{"value":1.5,"dp":2}"#,     "1.5"),
            ],
        },
        SeedEntry {
            domain: "ARRAY", name: "DEDUPE",
            canonical_ir: r#"{"op":"dedupe","description":"Remove duplicate elements from an array, preserving first-occurrence order"}"#,
            impls: &[
                ("typescript", "export function dedupe<T>(arr: T[]): T[] { return [...new Set(arr)]; }"),
                ("python",     "def dedupe(arr): seen = set(); return [x for x in arr if not (x in seen or seen.add(x))]"),
                ("rust",       "pub fn dedupe<T: Eq + std::hash::Hash + Clone>(v: Vec<T>) -> Vec<T> { let mut seen = std::collections::HashSet::new(); v.into_iter().filter(|x| seen.insert(x.clone())).collect() }"),
            ],
            test_cases: &[
                ("no dupes",    r#"{"input":[1,2,3]}"#,       "[1,2,3]"),
                ("with dupes",  r#"{"input":[1,2,2,3,1]}"#,   "[1,2,3]"),
                ("empty",       r#"{"input":[]}"#,             "[]"),
            ],
        },
        SeedEntry {
            domain: "ARRAY", name: "CHUNK",
            canonical_ir: r#"{"op":"chunk","args":["array","size"],"description":"Split an array into chunks of given size; last chunk may be smaller"}"#,
            impls: &[
                ("typescript", "export function chunk<T>(arr: T[], size: number): T[][] { const r: T[][] = []; for (let i = 0; i < arr.length; i += size) r.push(arr.slice(i, i + size)); return r; }"),
                ("python",     "def chunk(arr, size): return [arr[i:i+size] for i in range(0, len(arr), size)]"),
                ("rust",       "pub fn chunk<T: Clone>(v: &[T], size: usize) -> Vec<Vec<T>> { v.chunks(size).map(|c| c.to_vec()).collect() }"),
            ],
            test_cases: &[
                ("even split",  r#"{"input":[1,2,3,4],"size":2}"#,   "[[1,2],[3,4]]"),
                ("odd split",   r#"{"input":[1,2,3,4,5],"size":2}"#, "[[1,2],[3,4],[5]]"),
                ("empty",       r#"{"input":[],"size":3}"#,           "[]"),
            ],
        },
        SeedEntry {
            domain: "BOOL", name: "COERCE",
            canonical_ir: r#"{"op":"coerce_bool","truthy":["true","1","yes","on"],"falsy":["false","0","no","off",""],"description":"Coerce string/int/null to boolean"}"#,
            impls: &[
                ("typescript", "export function coerceBool(v: unknown): boolean { if (typeof v === 'boolean') return v; const s = String(v).toLowerCase().trim(); return ['true','1','yes','on'].includes(s); }"),
                ("python",     "def coerce_bool(v): if isinstance(v, bool): return v; return str(v).lower().strip() in ('true','1','yes','on')"),
                ("rust",       "pub fn coerce_bool(s: &str) -> bool { matches!(s.to_lowercase().trim(), \"true\" | \"1\" | \"yes\" | \"on\") }"),
            ],
            test_cases: &[
                ("true string",  r#"{"input":"yes"}"#,   "true"),
                ("false string", r#"{"input":"off"}"#,   "false"),
                ("number 1",     r#"{"input":"1"}"#,     "true"),
            ],
        },
        SeedEntry {
            domain: "MAP", name: "MERGE_DEEP",
            canonical_ir: r#"{"op":"merge_deep","description":"Recursively merge two objects; right-hand values override left; nested objects are merged not replaced"}"#,
            impls: &[
                ("typescript", "export function mergeDeep(a: Record<string,unknown>, b: Record<string,unknown>): Record<string,unknown> { const r = {...a}; for (const k of Object.keys(b)) { if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object') { r[k] = mergeDeep(a[k] as any, b[k] as any); } else { r[k] = b[k]; } } return r; }"),
                ("python",     "def merge_deep(a, b):\n    r = dict(a)\n    for k, v in b.items():\n        if isinstance(v, dict) and isinstance(r.get(k), dict):\n            r[k] = merge_deep(r[k], v)\n        else:\n            r[k] = v\n    return r"),
            ],
            test_cases: &[
                ("flat merge",  r#"{"a":{"x":1},"b":{"y":2}}"#,              "{\"x\":1,\"y\":2}"),
                ("override",    r#"{"a":{"x":1},"b":{"x":2}}"#,              "{\"x\":2}"),
                ("nested",      r#"{"a":{"n":{"a":1}},"b":{"n":{"b":2}}}"#,  "{\"n\":{\"a\":1,\"b\":2}}"),
            ],
        },
        SeedEntry {
            domain: "DATE", name: "FORMAT_ISO",
            canonical_ir: r#"{"op":"format_iso8601","description":"Format a Unix timestamp (seconds) or date string as ISO 8601 UTC string (YYYY-MM-DDTHH:MM:SSZ)"}"#,
            impls: &[
                ("typescript", "export function formatIso(ts: number | string): string { return new Date(typeof ts === 'number' ? ts * 1000 : ts).toISOString().replace('.000Z','Z'); }"),
                ("python",     "from datetime import datetime, timezone\ndef format_iso(ts):\n    if isinstance(ts, (int, float)):\n        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')\n    return datetime.fromisoformat(str(ts)).strftime('%Y-%m-%dT%H:%M:%SZ')"),
                ("rust",       "pub fn format_iso(ts: i64) -> String { chrono::DateTime::<chrono::Utc>::from_timestamp(ts, 0).map(|dt| dt.format(\"%Y-%m-%dT%H:%M:%SZ\").to_string()).unwrap_or_default() }"),
            ],
            test_cases: &[
                ("unix zero",   r#"{"input":0}"#,          "\"1970-01-01T00:00:00Z\""),
                ("known ts",    r#"{"input":1000000000}"#, "\"2001-09-09T01:46:40Z\""),
            ],
        },
    ];

    for e in entries {
        let logic_id = format!("LOGIC.{}.{}@v1", e.domain, e.name);
        let domain = e.domain.to_string();
        let name = e.name.to_string();

        // Register
        sqlx::query!(
            "INSERT INTO logic_registry (logic_id, domain, name, version, status, canonical_ir)
             VALUES (?, ?, ?, 'v1', 'draft', ?)
             ON CONFLICT(logic_id) DO NOTHING",
            logic_id,
            domain,
            name,
            e.canonical_ir
        )
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

        // Add implementations
        for (lang, code) in e.impls {
            let hash = content_hash(code);
            let language = lang.to_string();
            let source_code = code.to_string();
            sqlx::query!(
                "INSERT INTO language_implementations (logic_id, language, source_code, hash)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(logic_id, language) DO NOTHING",
                logic_id,
                language,
                source_code,
                hash
            )
            .execute(pool)
            .await
            .map_err(|e| e.to_string())?;
        }

        // Add test cases (skip if already have test cases for this logic_id)
        let existing_tests: i64 = sqlx::query_scalar!(
            "SELECT COUNT(*) FROM logic_test_cases WHERE logic_id = ?",
            logic_id
        )
        .fetch_one(pool)
        .await
        .unwrap_or(0);

        if existing_tests == 0 {
            for (label, input_json, expected) in e.test_cases {
                let label_s = label.to_string();
                let input_s = input_json.to_string();
                let expected_s = expected.to_string();
                sqlx::query!(
                    "INSERT INTO logic_test_cases (logic_id, label, input_json, expected_output)
                     VALUES (?, ?, ?, ?)",
                    logic_id,
                    label_s,
                    input_s,
                    expected_s
                )
                .execute(pool)
                .await
                .map_err(|e| e.to_string())?;
            }
        }

        seeded.push(logic_id);
    }

    Ok(seeded)
}
