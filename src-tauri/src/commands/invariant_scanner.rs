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
    let warning_count = violations.iter().filter(|v| v.severity == "warning").count();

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
