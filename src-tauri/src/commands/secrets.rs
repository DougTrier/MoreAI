// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/secrets.rs — Phase 8 Secret Detection
//! ==========================================================
//! Scans files and text content for hardcoded secrets, API keys,
//! and passwords to prevent accidental injection into models.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs;

#[derive(Clone, Serialize, Deserialize)]
pub struct SecretMatch {
    pub file_path: String,
    pub line_number: usize,
    pub match_type: String,
    pub severity: String, // "critical", "warning"
}

// Check for AWS keys, Generic API keys, and private keys
pub fn scan_text(content: &str, file_path: &str) -> Vec<SecretMatch> {
    let mut matches = Vec::new();

    let aws_regex = Regex::new(r"(?i)AKIA[0-9A-Z]{16}").expect("invalid regex literal");
    let generic_key = Regex::new(
        r#"(?i)(api[_-]?key|secret|password|token)\s*[:=]\s*['"][a-zA-Z0-9_\-]{16,}['"]"#,
    )
    .expect("invalid regex literal");
    let private_key = Regex::new(r"-----BEGIN (?:RSA |OPENSSH )?PRIVATE KEY-----")
        .expect("invalid regex literal");

    for (i, line) in content.lines().enumerate() {
        if aws_regex.is_match(line) {
            matches.push(SecretMatch {
                file_path: file_path.to_string(),
                line_number: i + 1,
                match_type: "AWS Access Key".to_string(),
                severity: "critical".to_string(),
            });
        }
        if private_key.is_match(line) {
            matches.push(SecretMatch {
                file_path: file_path.to_string(),
                line_number: i + 1,
                match_type: "Private Key".to_string(),
                severity: "critical".to_string(),
            });
        }
        if generic_key.is_match(line) {
            matches.push(SecretMatch {
                file_path: file_path.to_string(),
                line_number: i + 1,
                match_type: "Generic Secret / API Key".to_string(),
                severity: "warning".to_string(),
            });
        }
    }

    matches
}

#[tauri::command]
pub fn scan_for_secrets(content: String, file_path: String) -> Vec<SecretMatch> {
    scan_text(&content, &file_path)
}

#[tauri::command]
pub fn scan_file_for_secrets(file_path: String) -> Result<Vec<SecretMatch>, String> {
    let content = fs::read_to_string(&file_path).map_err(|e| e.to_string())?;
    Ok(scan_text(&content, &file_path))
}
