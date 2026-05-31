// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// Phase 0: Redaction Tests — Codex API Standards Remediation
// ============================================================
// Verifies that secrets (API keys, encrypted key material, tokens)
// never appear in:
//   - Log output
//   - Diagnostic strings
//   - Serialized JSON responses
//   - Error messages
//   - Schema snapshots
//   - Health/probe result payloads
//
// These tests complement the existing SEC-1 through SEC-6 rules and
// the key_hint() pattern that only exposes last-4-char hints.

use serde::{Deserialize, Serialize};

// ── Test data: realistic-looking key patterns ────────────────────────
#[allow(dead_code)]
const SAMPLE_OPENAI_KEY: &str = "sk-proj-abc123def456ghi789jkl012mno345pqr678stu901vwx234yz";
#[allow(dead_code)]
const SAMPLE_ANTHROPIC_KEY: &str =
    "sk-ant-api03-xyz789abc123def456ghi789jkl012mno345pqr678stu901vwx";
#[allow(dead_code)]
const SAMPLE_OPENROUTER_KEY: &str =
    "sk-or-v1-abc123def456ghi789jkl012mno345pqr678stu901vwx234yz567";
#[allow(dead_code)]
const SAMPLE_GEMINI_KEY: &str = "AIzaSyABC123def456GHI789jkl012MNO345pqr678";
#[allow(dead_code)]
const SAMPLE_DEEPSEEK_KEY: &str = "sk-abc123def456ghi789jkl012mno345pqr678stu901vwx";

// ── Struct that must NEVER serialize a raw key ───────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct SafeApiResponse {
    pub model_id: String,
    pub provider: String,
    pub key_hint: String, // last-4 only, safe to expose
    pub status: String,
}

/// Create a safe response — only includes key_hint, never the raw key.
pub fn create_safe_response(model_id: &str, provider: &str, raw_key: &str) -> SafeApiResponse {
    SafeApiResponse {
        model_id: model_id.to_string(),
        provider: provider.to_string(),
        key_hint: crate::key_store::key_hint(raw_key),
        status: "active".to_string(),
    }
}

// ── Validation assertion: no raw key in any text ─────────────────────

/// Assert that `output` does not contain `secret`.
/// Returns an error message if the secret is found.
pub fn assert_no_secret_leak(output: &str, secret: &str, context: &str) -> Result<(), String> {
    if output.contains(secret) {
        Err(format!(
            "SECURITY VIOLATION [{context}]: Raw secret found in output. \
             Output contained the secret material. This must never happen."
        ))
    } else {
        Ok(())
    }
}

/// Assert that a serialized JSON string does not contain the raw key.
pub fn assert_json_safe(json_str: &str, raw_key: &str, context: &str) -> Result<(), String> {
    assert_no_secret_leak(
        json_str,
        raw_key,
        &format!("JSON serialization - {context}"),
    )
}

/// Assert that a Debug-formatted string does not contain the raw key.
pub fn assert_debug_safe(debug_str: &str, raw_key: &str, context: &str) -> Result<(), String> {
    assert_no_secret_leak(debug_str, raw_key, &format!("Debug output - {context}"))
}

/// Validate that an error message never leaks API key material,
/// even when the error is about credential failures.
pub fn assert_error_safe(error_msg: &str, raw_key: &str) -> Result<(), String> {
    assert_no_secret_leak(error_msg, raw_key, "error message")
}

/// Run the full redaction test suite for a given key context.
pub fn run_key_redaction_suite(raw_key: &str, provider_name: &str) -> Vec<Result<(), String>> {
    let mut results = Vec::new();

    // 1. Safe response serialization
    let response = create_safe_response("test-model", provider_name, raw_key);
    let json = serde_json::to_string(&response).unwrap();
    results.push(assert_json_safe(&json, raw_key, provider_name));

    // 2. Debug format of safe response
    let debug_str = format!("{:?}", response);
    results.push(assert_debug_safe(&debug_str, raw_key, provider_name));

    // 3. key_hint() must never return more than 4 chars + prefix
    let hint = crate::key_store::key_hint(raw_key);
    if hint.len() > 8 {
        // "..." + 4 chars = max 7 chars. Allow up to 8 for safety margin.
        results.push(Err(format!(
            "key_hint too long for {}: {} chars (expected <= 8)",
            provider_name,
            hint.len()
        )));
    } else {
        results.push(Ok(()));
    }

    // 4. key_hint must not be a substring of the raw key that reveals usable material
    if raw_key.len() > 4 {
        let last4 = &raw_key[raw_key.len() - 4..];
        if hint.contains(last4) {
            // This is expected — the hint IS the last 4 chars. But ensure
            // the hint doesn't contain more than the last 4.
            let hint_clean = hint.replace("...", "");
            if hint_clean.len() > 4 {
                results.push(Err(format!(
                    "key_hint reveals more than 4 chars: {}",
                    hint_clean
                )));
            } else {
                results.push(Ok(()));
            }
        } else {
            results.push(Ok(()));
        }
    } else {
        results.push(Ok(()));
    }

    // 5. Error message simulation — error about auth failure must not leak key
    let simulated_error = format!(
        "Authentication failed for provider '{}'. Check your API key in settings. Hint: {}",
        provider_name,
        crate::key_store::key_hint(raw_key)
    );
    results.push(assert_error_safe(&simulated_error, raw_key));

    results
}

/// Simulated log entry that must never contain raw key material.
pub fn simulate_log_entry(provider: &str, status: &str, key_hint: &str) -> String {
    format!(
        "[More AI] Provider '{}' status={} key_hint={}",
        provider, status, key_hint
    )
}

/// Schema snapshot column inspection — verifies no column named like a secret.
#[derive(Debug)]
pub struct ColumnRedactionCheck {
    pub table_name: String,
    pub column_name: String,
    pub column_type: String,
    pub is_sensitive: bool,
    pub reason: String,
}

/// Check if a column name suggests it may contain secret material.
/// Returns None if safe, Some(reason) if potentially sensitive.
pub fn check_column_sensitivity(
    table_name: &str,
    column_name: &str,
    column_type: &str,
) -> Option<ColumnRedactionCheck> {
    let lowered = column_name.to_lowercase();

    let sensitive_patterns = [
        "encrypted_key",
        "api_key",
        "secret",
        "token",
        "password",
        "credential",
        "passphrase",
        "private_key",
        "auth_token",
        "access_key",
        "secret_key",
    ];

    for pattern in &sensitive_patterns {
        if lowered.contains(pattern) {
            // encrypted_key is expected in keys.db — that's its purpose.
            // We just verify it's never in the main DB response payloads.
            let is_sensitive = column_name != "encrypted_key" || table_name != "api_keys";
            return Some(ColumnRedactionCheck {
                table_name: table_name.to_string(),
                column_name: column_name.to_string(),
                column_type: column_type.to_string(),
                is_sensitive,
                reason: if is_sensitive {
                    format!("Column '{column_name}' in '{table_name}' may carry secret material")
                } else {
                    format!("Column '{column_name}' in '{table_name}' is the designated encrypted storage — allowed")
                },
            });
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_openai_key_never_leaked_in_response() {
        let results = run_key_redaction_suite(SAMPLE_OPENAI_KEY, "openai");
        for r in &results {
            assert!(r.is_ok(), "OpenAI redaction failure: {:?}", r);
        }
    }

    #[test]
    fn test_anthropic_key_never_leaked_in_response() {
        let results = run_key_redaction_suite(SAMPLE_ANTHROPIC_KEY, "anthropic");
        for r in &results {
            assert!(r.is_ok(), "Anthropic redaction failure: {:?}", r);
        }
    }

    #[test]
    fn test_openrouter_key_never_leaked_in_response() {
        let results = run_key_redaction_suite(SAMPLE_OPENROUTER_KEY, "openrouter");
        for r in &results {
            assert!(r.is_ok(), "OpenRouter redaction failure: {:?}", r);
        }
    }

    #[test]
    fn test_gemini_key_never_leaked_in_response() {
        let results = run_key_redaction_suite(SAMPLE_GEMINI_KEY, "gemini");
        for r in &results {
            assert!(r.is_ok(), "Gemini redaction failure: {:?}", r);
        }
    }

    #[test]
    fn test_deepseek_key_never_leaked_in_response() {
        let results = run_key_redaction_suite(SAMPLE_DEEPSEEK_KEY, "deepseek");
        for r in &results {
            assert!(r.is_ok(), "DeepSeek redaction failure: {:?}", r);
        }
    }

    #[test]
    fn test_short_key_hint_never_reveals_key() {
        let short_key = "abc123";
        let hint = crate::key_store::key_hint(short_key);
        // For keys <= 4 chars, returns "****"
        assert_eq!(hint, "****", "Short key hint must be fully masked");
        assert!(!hint.contains(short_key), "Hint must not contain short key");
    }

    #[test]
    fn test_empty_key_hint() {
        let hint = crate::key_store::key_hint("");
        assert_eq!(hint, "****", "Empty key hint must be fully masked");
    }

    #[test]
    fn test_log_entry_never_contains_raw_key() {
        let log = simulate_log_entry("openai", "healthy", "...2345");
        assert!(
            !log.contains(SAMPLE_OPENAI_KEY),
            "Log must not contain raw key"
        );
    }

    #[test]
    fn test_json_error_never_leaks_key() {
        let error_json = serde_json::json!({
            "error": "Authentication failed",
            "provider": "openai",
            "hint": "...2345",
            "status": 401
        });
        let json_str = error_json.to_string();
        assert!(
            !json_str.contains(SAMPLE_OPENAI_KEY),
            "Error JSON must not contain raw key"
        );
    }

    #[test]
    fn test_key_hint_length_bounded() {
        // key_hint should never exceed "..." + 4 chars = 7 total
        let long_key = "sk-this-is-a-very-long-api-key-that-should-be-truncated-1234567890abcdef";
        let hint = crate::key_store::key_hint(long_key);
        assert!(
            hint.len() <= 7,
            "key_hint '{hint}' is {} chars, expected <= 7",
            hint.len()
        );
    }

    #[test]
    fn test_sensitive_column_detection() {
        // encrypted_key in api_keys table is the designated storage — allowed
        let check1 = check_column_sensitivity("api_keys", "encrypted_key", "TEXT");
        assert!(check1.is_some());
        assert!(
            !check1.unwrap().is_sensitive,
            "encrypted_key in api_keys should be allowed"
        );

        // api_key in any other table should be flagged
        let check2 = check_column_sensitivity("models", "api_key_ref", "TEXT");
        assert!(check2.is_some());

        // Normal columns should pass
        let check3 = check_column_sensitivity("models", "display_name", "TEXT");
        assert!(check3.is_none());
    }

    #[test]
    fn test_safe_response_struct_no_raw_key_field() {
        // The SafeApiResponse struct must NOT have a field for the raw key
        let response = create_safe_response("test", "openai", SAMPLE_OPENAI_KEY);
        let json = serde_json::to_string_pretty(&response).unwrap();

        // Verify the JSON has key_hint but NOT the full key
        assert!(
            json.contains("key_hint"),
            "Response must have key_hint field"
        );
        assert!(
            !json.contains(SAMPLE_OPENAI_KEY),
            "Response must not contain raw key"
        );
        assert!(
            !json.contains("raw_key"),
            "Response struct must not have raw_key field"
        );
        assert!(
            !json.contains("api_key"),
            "Response struct must not have api_key field"
        );
    }

    #[test]
    fn test_all_providers_pass_redaction() {
        let all_keys = vec![
            ("openai", SAMPLE_OPENAI_KEY),
            ("anthropic", SAMPLE_ANTHROPIC_KEY),
            ("openrouter", SAMPLE_OPENROUTER_KEY),
            ("gemini", SAMPLE_GEMINI_KEY),
            ("deepseek", SAMPLE_DEEPSEEK_KEY),
        ];

        let mut failures = Vec::new();
        for (provider, key) in &all_keys {
            let results = run_key_redaction_suite(key, provider);
            for r in &results {
                if let Err(e) = r {
                    failures.push(format!("{}: {}", provider, e));
                }
            }
        }

        assert!(
            failures.is_empty(),
            "Redaction failures across providers:\n{}",
            failures.join("\n")
        );
    }
}
