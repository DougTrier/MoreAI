// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
pub struct InvariantViolation {
    pub rule_id: String,
    pub severity: String,
    pub line_number: Option<usize>,
    pub message: String,
    pub matched_text: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct InvariantReport {
    pub file_path: String,
    pub violations: Vec<InvariantViolation>,
    pub passed: bool,
    pub error_count: usize,
    pub warning_count: usize,
}

struct Rule {
    id: &'static str,
    severity: &'static str,
    pattern: &'static str,
    message: &'static str,
    applies_to: FileType,
}

#[derive(PartialEq)]
enum FileType {
    TypeScript,
    Rust,
    Any,
}

const RULES: &[Rule] = &[
    Rule {
        id: "INV-001",
        severity: "error",
        pattern: r#"fetch\s*\(\s*['"`]https?://(api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.deepseek\.com)"#,
        message: "Direct provider API call in TypeScript/React. Route through Tauri command → Rust instead.",
        applies_to: FileType::TypeScript,
    },
    Rule {
        id: "INV-002",
        severity: "error",
        pattern: r#"(sk-[a-zA-Z0-9]{32,}|Bearer\s+sk-|x-api-key.*:.*['"]\S{20,}['"])"#,
        message: "Hardcoded API key or secret detected. Use keys.db via Tauri key_store commands.",
        applies_to: FileType::Any,
    },
    Rule {
        id: "INV-003",
        severity: "error",
        pattern: r#"setInterval\s*\(.*fetch|setInterval\s*\(.*invoke.*model|setInterval\s*\(.*invoke.*session"#,
        message: "HTTP polling detected where Tauri event streams should be used. Replace with Tauri listen().",
        applies_to: FileType::TypeScript,
    },
    Rule {
        id: "INV-004",
        severity: "error",
        pattern: r#"std::process::Command::new\s*\(|Command::new\s*\("(bash|sh|cmd|powershell|python)"#,
        message: "Inline shell execution in Rust command. Use dedicated subprocess modules, not raw Command::new.",
        applies_to: FileType::Rust,
    },
    Rule {
        id: "INV-005",
        severity: "error",
        pattern: r#"migrations/\d{4}_.*\.sql"#,
        message: "Reference to a specific migration file path. Never edit applied migrations — create a new one.",
        applies_to: FileType::Any,
    },
    Rule {
        id: "INV-006",
        severity: "error",
        pattern: r#"https://(api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.deepseek\.com|openrouter\.ai)"#,
        message: "Hardcoded provider base URL. Use model.endpoint_url from the DB, not a hardcoded string.",
        applies_to: FileType::Rust,
    },
    Rule {
        id: "INV-007",
        severity: "warning",
        pattern: r#"unwrap\s*\(\s*\)|expect\s*\(\s*"[^"]{0,20}"\s*\)"#,
        message: "Bare unwrap/expect in production Rust code. Use proper error propagation with ?.",
        applies_to: FileType::Rust,
    },
    Rule {
        id: "INV-008",
        severity: "warning",
        pattern: r#"console\.(log|warn|error)\s*\(.*key|console\.(log|warn|error)\s*\(.*token|console\.(log|warn|error)\s*\(.*secret"#,
        message: "Potential credential logging in console output.",
        applies_to: FileType::TypeScript,
    },
    Rule {
        id: "INV-009",
        severity: "error",
        pattern: r#"localStorage\.(set|get)Item\s*\(.*key|sessionStorage\.(set|get)Item\s*\(.*key"#,
        message: "API key stored in browser localStorage/sessionStorage. Use Tauri key_store commands only.",
        applies_to: FileType::TypeScript,
    },
    Rule {
        id: "INV-010",
        severity: "warning",
        pattern: r#"TODO|FIXME|HACK|XXX"#,
        message: "Unresolved TODO/FIXME marker left in code.",
        applies_to: FileType::Any,
    },
    Rule {
        id: "INV-011",
        severity: "error",
        pattern: r#"http://[^\s'"<>)\]]+"#,
        message: "Plain HTTP external URL detected. Use HTTPS, or keep HTTP limited to localhost/dev-only endpoints.",
        applies_to: FileType::Any,
    },
];

fn detect_file_type(file_path: &str) -> FileType {
    if file_path.ends_with(".ts") || file_path.ends_with(".tsx") {
        FileType::TypeScript
    } else if file_path.ends_with(".rs") {
        FileType::Rust
    } else {
        FileType::Any
    }
}

fn is_allowed_plain_http_match(matched: &str) -> bool {
    let lower = matched
        .trim_matches(|c: char| {
            c == '"' || c == '\'' || c == '`' || c == ',' || c == ';' || c == ')' || c == ']'
        })
        .to_ascii_lowercase();

    lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://localhost")
        || lower.starts_with("http://[::1]")
        || lower.starts_with("http://0.0.0.0")
        || lower == "http://"
        || lower.starts_with("http://{")
        || lower.starts_with("http://www.w3.org/")
}

/// Walk `workspace_root`, scan every .ts/.tsx/.rs file with the invariant rules,
/// persist all findings to `verification_results` (run_type='background_scan'),
/// and return the total number of error-severity violations found.
/// Called by the background job in lib.rs every 30 minutes.
pub(crate) async fn scan_workspace_for_violations(
    workspace_root: &std::path::Path,
    pool: &sqlx::SqlitePool,
) -> usize {
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let mut total_errors: usize = 0;

    // Collect files (limit depth to 6 to avoid scanning node_modules or target/)
    let mut stack: Vec<(std::path::PathBuf, u8)> = vec![(workspace_root.to_path_buf(), 0)];
    let mut files: Vec<std::path::PathBuf> = Vec::new();

    while let Some((dir, depth)) = stack.pop() {
        if depth > 6 {
            continue;
        }
        let rd = match std::fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            // Skip common heavy directories
            if matches!(
                name.as_str(),
                "node_modules" | "target" | ".git" | "dist" | ".next"
            ) {
                continue;
            }
            if path.is_dir() {
                stack.push((path, depth + 1));
            } else if path.is_file() {
                let ext = path
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string();
                if matches!(ext.as_str(), "ts" | "tsx" | "rs") {
                    files.push(path);
                }
            }
        }
    }

    for file_path in &files {
        let content = match std::fs::read_to_string(file_path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let path_str = file_path.to_string_lossy().to_string();
        let file_type = detect_file_type(&path_str);

        for rule in RULES {
            if rule.applies_to != FileType::Any && rule.applies_to != file_type {
                continue;
            }
            let re = match regex::Regex::new(rule.pattern) {
                Ok(r) => r,
                Err(_) => continue,
            };

            for (line_idx, line) in content.lines().enumerate() {
                if let Some(m) = re.find(line) {
                    if rule.id == "INV-011" && is_allowed_plain_http_match(m.as_str()) {
                        continue;
                    }
                    let result_id = uuid::Uuid::new_v4().to_string();
                    let detail = format!(
                        "[{}:{}] {}: {:?}",
                        path_str,
                        line_idx + 1,
                        rule.message,
                        m.as_str().chars().take(60).collect::<String>()
                    );
                    let _ = sqlx::query(
                        r#"INSERT INTO verification_results
                           (id, run_id, run_type, rule_id, rule_name, passed, severity, violation_detail, checked_at)
                           VALUES (?, 'background_scan', 'background_scan', ?, ?, 0, ?, ?, ?)"#,
                    )
                    .bind(&result_id)
                    .bind(rule.id)
                    .bind(rule.message)
                    .bind(&rule.severity)
                    .bind(&detail)
                    .bind(&now)
                    .execute(pool)
                    .await;

                    if rule.severity == "error" {
                        total_errors += 1;
                    }
                }
            }
        }
    }

    total_errors
}

#[tauri::command]
pub async fn scan_file_invariants(
    file_path: String,
    content: String,
) -> Result<InvariantReport, String> {
    let file_type = detect_file_type(&file_path);
    let mut violations = Vec::new();

    for rule in RULES {
        if rule.applies_to != FileType::Any && rule.applies_to != file_type {
            continue;
        }

        let re = regex::Regex::new(rule.pattern)
            .map_err(|e| format!("Rule {} regex error: {}", rule.id, e))?;

        for (line_idx, line) in content.lines().enumerate() {
            if let Some(m) = re.find(line) {
                if rule.id == "INV-011" && is_allowed_plain_http_match(m.as_str()) {
                    continue;
                }
                violations.push(InvariantViolation {
                    rule_id: rule.id.to_string(),
                    severity: rule.severity.to_string(),
                    line_number: Some(line_idx + 1),
                    message: rule.message.to_string(),
                    matched_text: Some(m.as_str().chars().take(80).collect()),
                });
            }
        }
    }

    let error_count = violations.iter().filter(|v| v.severity == "error").count();
    let warning_count = violations
        .iter()
        .filter(|v| v.severity == "warning")
        .count();

    Ok(InvariantReport {
        file_path,
        violations,
        passed: error_count == 0,
        error_count,
        warning_count,
    })
}

#[tauri::command]
pub async fn scan_multiple_files(
    files: Vec<serde_json::Value>,
) -> Result<Vec<InvariantReport>, String> {
    let mut reports = Vec::new();
    for file in files {
        let path = file["path"]
            .as_str()
            .ok_or("Each file entry must have a 'path' field")?
            .to_string();
        let content = file["content"]
            .as_str()
            .ok_or("Each file entry must have a 'content' field")?
            .to_string();
        let report = scan_file_invariants(path, content).await?;
        reports.push(report);
    }
    Ok(reports)
}
