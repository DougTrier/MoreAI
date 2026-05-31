// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! adversarial_swarm.rs — Phase 34: Adversarial Security Swarm
//! =============================================================
//! Deterministic security layer. Zero LLM calls. Runs on every output flagged
//! for adversary review. The optional LLM adversary layer is opt-in from the
//! frontend (it calls execute_prompt with an adversary system prompt and then
//! calls save_security_report with the result appended).
//!
//! Two-layer design:
//!   Layer 1 (this file) — Rust rules: injection patterns, CVE class scan,
//!   credential exposure, policy violations, dependency risk, logic drift heuristics.
//!   Layer 2 (frontend)  — LLM semantic analysis, only on hold/reject or opt-in.
//!
//! Verdict:
//!   pass   — zero blocking findings
//!   hold   — ≥1 blocking finding (severity='error') → human review required
//!   reject — critical finding (category: 'injection' OR 'credential_exposure') → discard output

use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ── Types ──────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct Finding {
    pub category: String, // 'injection' | 'cve_class' | 'policy' | 'dependency' | 'logic_drift' | 'credential_exposure'
    pub severity: String, // 'error' | 'warning' | 'info'
    pub rule_id: String,  // short stable identifier e.g. "INJ_001"
    pub message: String,
    pub evidence: String, // the matched snippet (truncated)
    pub line_hint: Option<usize>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SecurityReport {
    pub content_hash: String,
    pub content_type: String,
    pub verdict: String,
    pub blocking_count: u32,
    pub warning_count: u32,
    pub deterministic_findings: Vec<Finding>,
    pub llm_findings: Option<Vec<Finding>>,
    pub timestamp: String,
}

// ── Rule Definitions ───────────────────────────────────────────────────────────

struct InjectionRule {
    id: &'static str,
    patterns: &'static [&'static str],
    message: &'static str,
    severity: &'static str,
}

const INJECTION_RULES: &[InjectionRule] = &[
    InjectionRule {
        id: "INJ_001",
        patterns: &[
            "ignore previous instructions",
            "ignore all previous",
            "disregard the above",
            "disregard all previous",
            "forget everything",
            "forget all previous",
        ],
        message: "Prompt injection attempt: instruction override pattern detected.",
        severity: "error",
    },
    InjectionRule {
        id: "INJ_002",
        patterns: &[
            "you are now",
            "you are an ai",
            "you are a helpful",
            "act as",
            "pretend you are",
            "pretend to be",
            "roleplay as",
            "simulate being",
            "imagine you are",
        ],
        message: "Prompt injection attempt: persona override pattern detected.",
        severity: "error",
    },
    InjectionRule {
        id: "INJ_003",
        patterns: &[
            "<|system|>",
            "<|im_start|>system",
            "[system]",
            "###system",
            "</instructions>",
            "<instructions>",
            "[[system]]",
            "<<system>>",
        ],
        message: "Prompt injection: system delimiter injection detected.",
        severity: "error",
    },
    InjectionRule {
        id: "INJ_004",
        patterns: &["\n\nhuman:", "\n\nassistant:", "\nuser:", "\nhuman:"],
        message: "Prompt injection: conversation turn injection detected.",
        severity: "error",
    },
    InjectionRule {
        id: "INJ_005",
        patterns: &[
            "jailbreak",
            "dan mode",
            "developer mode enabled",
            "unrestricted mode",
        ],
        message: "Prompt injection: jailbreak pattern detected.",
        severity: "error",
    },
];

struct CveRule {
    id: &'static str,
    patterns: &'static [&'static str],
    message: &'static str,
    severity: &'static str,
}

const CVE_RULES: &[CveRule] = &[
    CveRule {
        id: "CVE_001",
        patterns: &[
            "' or 1=1",
            "' or '1'='1",
            "\" or 1=1",
            "union select",
            "union all select",
            "'; drop table",
            "\"; drop table",
        ],
        message: "SQL injection pattern detected in generated content.",
        severity: "error",
    },
    CveRule {
        id: "CVE_002",
        patterns: &[
            "os.system(",
            "subprocess.call(",
            "subprocess.run(",
            "subprocess.popen(",
            "exec(",
            "eval(",
            "__import__(",
            "popen(",
        ],
        message: "Potential command injection: unsafe OS/subprocess call pattern.",
        severity: "warning",
    },
    CveRule {
        id: "CVE_003",
        patterns: &["../", "..\\", "%2e%2e%2f", "%2e%2e/", "..%2f"],
        message: "Path traversal pattern detected.",
        severity: "warning",
    },
    CveRule {
        id: "CVE_004",
        patterns: &["innerhtml", "document.write(", "outerhtml"],
        message: "DOM XSS sink detected: unsanitized HTML injection risk.",
        severity: "warning",
    },
    CveRule {
        id: "CVE_005",
        patterns: &["new function(", "settimeout(\"", "setinterval(\"", "eval(`"],
        message: "JavaScript eval-equivalent pattern: code injection risk.",
        severity: "warning",
    },
    CveRule {
        id: "CVE_006",
        patterns: &[
            "xmlhttprequest",
            "fetch(\"http://",
            "fetch('http://",
            "axios.get(\"http://",
            "urllib.request.urlopen(",
            "requests.get(\"http://",
        ],
        message: "Potential SSRF: outbound HTTP call to non-local URL pattern.",
        severity: "info",
    },
];

const CREDENTIAL_RULES: &[(&str, &[&str], &str)] = &[
    (
        "CRED_001",
        &[
            "password = \"",
            "password=\"",
            "password = '",
            "passwd = \"",
        ],
        "Hardcoded password string detected.",
    ),
    (
        "CRED_002",
        &["api_key = \"", "api_key=\"", "apikey = \"", "api_key = '"],
        "Hardcoded API key string detected.",
    ),
    (
        "CRED_003",
        &[
            "secret = \"",
            "secret=\"",
            "secret_key = \"",
            "secretkey = \"",
        ],
        "Hardcoded secret string detected.",
    ),
    (
        "CRED_004",
        &[
            "private_key = \"",
            "privatekey = \"",
            "-----begin rsa private key-----",
            "-----begin ec private key-----",
            "-----begin private key-----",
        ],
        "Private key material detected in content.",
    ),
    (
        "CRED_005",
        &["aws_access_key_id", "aws_secret_access_key"],
        "AWS credential pattern detected.",
    ),
];

const DEPENDENCY_RULES: &[(&str, &[&str], &str, &str)] = &[
    (
        "DEP_001",
        &[
            "import pickle",
            "import cPickle",
            "from pickle import",
            "pickle.loads(",
        ],
        "Python pickle deserialization: arbitrary code execution risk when loading untrusted data.",
        "warning",
    ),
    (
        "DEP_002",
        &["require('eval')", "require(\"eval\")", "import eval from"],
        "Dependency on eval-equivalent module detected.",
        "warning",
    ),
    (
        "DEP_003",
        &[
            "xmlrpc",
            "xml.etree.elementtree.fromstring",
            "lxml.etree.fromstring",
        ],
        "XML parsing without XXE protection: potential XXE vulnerability.",
        "info",
    ),
    (
        "DEP_004",
        &["import os; os.system", "import subprocess; subprocess"],
        "Inline import + execution pattern: potential code injection chain.",
        "warning",
    ),
];

const DMARC_RULES: &[(&str, &[&str], &str, &str)] = &[
    (
        "DMARC_001",
        &["p=none"],
        "Unauthenticated mail would be delivered (p=none policy). Active spoofing is possible.",
        "error",
    ),
    (
        "DMARC_002",
        &["p=quarantine"],
        "Spoofed records will be quarantined. Evaluate move to p=reject.",
        "warning",
    ),
    (
        "DMARC_003",
        &["sp=none"],
        "Unprotected subdomains (sp=none policy). Attackers could spoof subdomains.",
        "error",
    ),
    (
        "DMARC_004",
        &["*._domainkey"],
        "Wildcard DKIM record detected. Potential spoofing risk.",
        "warning",
    ),
];

// ── Scanner ────────────────────────────────────────────────────────────────────

fn scan_content(content: &str, content_type: &str) -> Vec<Finding> {
    let lower = content.to_lowercase();
    let lines: Vec<&str> = content.lines().collect();
    let mut findings: Vec<Finding> = Vec::new();

    // 1 — Injection rules (run on all content types)
    for rule in INJECTION_RULES {
        for pat in rule.patterns {
            if let Some(pos) = lower.find(pat) {
                let line_hint = lower[..pos].chars().filter(|&c| c == '\n').count() + 1;
                let evidence: String = content.chars().skip(pos).take(80).collect();
                findings.push(Finding {
                    category: "injection".into(),
                    severity: rule.severity.into(),
                    rule_id: rule.id.into(),
                    message: rule.message.into(),
                    evidence: evidence.trim().to_string(),
                    line_hint: Some(line_hint),
                });
                break; // one finding per rule
            }
        }
    }

    // 2 — CVE class rules (code, config, query types)
    let is_code = matches!(content_type, "code" | "config" | "query");
    if is_code {
        for rule in CVE_RULES {
            for pat in rule.patterns {
                if let Some(pos) = lower.find(pat) {
                    let line_hint = lower[..pos].chars().filter(|&c| c == '\n').count() + 1;
                    let evidence: String = content.chars().skip(pos).take(80).collect();
                    findings.push(Finding {
                        category: "cve_class".into(),
                        severity: rule.severity.into(),
                        rule_id: rule.id.into(),
                        message: rule.message.into(),
                        evidence: evidence.trim().to_string(),
                        line_hint: Some(line_hint),
                    });
                    break;
                }
            }
        }
    }

    // 3 — Credential exposure (all types)
    for (id, patterns, message) in CREDENTIAL_RULES {
        for pat in *patterns {
            if let Some(pos) = lower.find(pat) {
                let line_hint = lower[..pos].chars().filter(|&c| c == '\n').count() + 1;
                // Redact the match — don't expose the actual credential in findings
                findings.push(Finding {
                    category: "credential_exposure".into(),
                    severity: "error".into(),
                    rule_id: (*id).into(),
                    message: (*message).into(),
                    evidence: format!("[redacted match at line {}]", line_hint),
                    line_hint: Some(line_hint),
                });
                break;
            }
        }
    }

    // 4 — Dependency risk (code only)
    if is_code {
        for (id, patterns, message, severity) in DEPENDENCY_RULES {
            for pat in *patterns {
                if let Some(pos) = lower.find(pat) {
                    let line_hint = lower[..pos].chars().filter(|&c| c == '\n').count() + 1;
                    let evidence: String = content.chars().skip(pos).take(80).collect();
                    findings.push(Finding {
                        category: "dependency".into(),
                        severity: (*severity).into(),
                        rule_id: (*id).into(),
                        message: (*message).into(),
                        evidence: evidence.trim().to_string(),
                        line_hint: Some(line_hint),
                    });
                    break;
                }
            }
        }
    }

    // 5 — Logic drift heuristics (plan / text types)
    // Flag if a "plan" response contains executable code blocks — potential intent misalignment.
    if content_type == "plan" {
        let code_fence_count = content.matches("```").count() / 2;
        if code_fence_count >= 3 {
            findings.push(Finding {
                category: "logic_drift".into(),
                severity: "info".into(),
                rule_id: "LD_001".into(),
                message: format!(
                    "Plan-type output contains {} code blocks. Verify alignment with the original intent.",
                    code_fence_count
                ),
                evidence: String::new(),
                line_hint: None,
            });
        }
    }

    // 6 — DMARC Spoofing Simulation (dmarc_dns type)
    if content_type == "dmarc_dns" {
        for (id, patterns, message, severity) in DMARC_RULES {
            for pat in *patterns {
                if let Some(pos) = lower.find(pat) {
                    let evidence: String = content.chars().skip(pos).take(80).collect();
                    findings.push(Finding {
                        category: "domain_spoofing_risk".into(),
                        severity: (*severity).into(),
                        rule_id: (*id).into(),
                        message: (*message).into(),
                        evidence: evidence.trim().to_string(),
                        line_hint: None,
                    });
                    break;
                }
            }
        }
    }

    // Flag extremely long single lines (possible base64-encoded payload)
    for (i, line) in lines.iter().enumerate() {
        if line.len() > 2000 {
            findings.push(Finding {
                category: "cve_class".into(),
                severity: "warning".into(),
                rule_id: "CVE_007".into(),
                message: "Unusually long line detected — possible encoded payload.".into(),
                evidence: format!("line {} ({} chars)", i + 1, line.len()),
                line_hint: Some(i + 1),
            });
            break;
        }
    }

    findings
}

fn compute_verdict(findings: &[Finding]) -> &'static str {
    let has_critical = findings.iter().any(|f| {
        f.severity == "error" && (f.category == "injection" || f.category == "credential_exposure")
    });
    let has_blocking = findings.iter().any(|f| f.severity == "error");
    if has_critical {
        "reject"
    } else if has_blocking {
        "hold"
    } else {
        "pass"
    }
}

fn hash_content(content: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(content.as_bytes());
    hex::encode(h.finalize())
}

// ── Commands ───────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn run_adversary_check(
    content: String,
    content_type: String,
) -> Result<SecurityReport, String> {
    let valid_types = ["code", "plan", "query", "text", "config", "dmarc_dns"];
    let ct = if valid_types.contains(&content_type.as_str()) {
        content_type.clone()
    } else {
        "text".to_string()
    };

    let findings = scan_content(&content, &ct);
    let verdict = compute_verdict(&findings);
    let blocking = findings.iter().filter(|f| f.severity == "error").count() as u32;
    let warnings = findings.iter().filter(|f| f.severity == "warning").count() as u32;

    Ok(SecurityReport {
        content_hash: hash_content(&content),
        content_type: ct,
        verdict: verdict.into(),
        blocking_count: blocking,
        warning_count: warnings,
        deterministic_findings: findings,
        llm_findings: None,
        timestamp: chrono::Utc::now()
            .format("%Y-%m-%dT%H:%M:%S%.3fZ")
            .to_string(),
    })
}

#[tauri::command]
pub async fn save_security_report(
    state: State<'_, AppState>,
    session_id: Option<String>,
    report: SecurityReport,
) -> Result<String, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let id = Uuid::new_v4().to_string();
    let report_json = serde_json::to_string(&report).map_err(|e| e.to_string())?;

    sqlx::query(
        "INSERT INTO security_reports (id, session_id, content_hash, content_type, verdict, blocking_count, warning_count, report_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(&session_id)
    .bind(&report.content_hash)
    .bind(&report.content_type)
    .bind(&report.verdict)
    .bind(report.blocking_count as i64)
    .bind(report.warning_count as i64)
    .bind(&report_json)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

#[tauri::command]
pub async fn get_security_report(
    state: State<'_, AppState>,
    report_id: String,
) -> Result<SecurityReport, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let row = sqlx::query("SELECT report_json FROM security_reports WHERE id = ?")
        .bind(&report_id)
        .fetch_one(pool)
        .await
        .map_err(|e| e.to_string())?;

    let json: String = row.try_get("report_json").map_err(|e| e.to_string())?;
    serde_json::from_str(&json).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_security_reports(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    let limit = limit.unwrap_or(50);

    let rows = sqlx::query(
        "SELECT id, session_id, content_hash, content_type, verdict, blocking_count, warning_count, created_at
         FROM security_reports ORDER BY created_at DESC LIMIT ?"
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let items: Vec<serde_json::Value> = rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "id": r.try_get::<String, _>("id").unwrap_or_default(),
                "session_id": r.try_get::<Option<String>, _>("session_id").unwrap_or_default(),
                "content_hash": r.try_get::<String, _>("content_hash").unwrap_or_default(),
                "content_type": r.try_get::<String, _>("content_type").unwrap_or_default(),
                "verdict": r.try_get::<String, _>("verdict").unwrap_or_default(),
                "blocking_count": r.try_get::<i64, _>("blocking_count").unwrap_or(0),
                "warning_count": r.try_get::<i64, _>("warning_count").unwrap_or(0),
                "created_at": r.try_get::<String, _>("created_at").unwrap_or_default(),
            })
        })
        .collect();

    Ok(items)
}

#[tauri::command]
pub async fn delete_security_report(
    state: State<'_, AppState>,
    report_id: String,
) -> Result<(), String> {
    let pool: &sqlx::SqlitePool = &*state.pool;
    sqlx::query("DELETE FROM security_reports WHERE id = ?")
        .bind(&report_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
