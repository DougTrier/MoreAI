use chrono::{DateTime, Utc};
use hex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use tauri::{command, State};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AntigravityCompliance {
    pub acknowledged: bool,
    pub nonce: String,
    pub antigravity_hash: String,
    pub session_id: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IssuedChallenge {
    pub session_id: String,
    pub nonce: String,
    pub expected_hash: String,
    pub issued_at: DateTime<Utc>,
}

pub struct AntigravityState {
    pub challenges: Mutex<HashMap<String, IssuedChallenge>>,
}

impl AntigravityState {
    pub fn new() -> Self {
        Self {
            challenges: Mutex::new(HashMap::new()),
        }
    }
}

/// Resolves the workspace directory containing MoreAI Governance.md.
/// Resolution order: ~/.more_ai/ → parent of cwd → cwd → fallback home.
/// All commands that touch MoreAI Governance.md or TASK_LIST.md must use this.
pub fn resolve_workspace_path() -> std::path::PathBuf {
    if let Some(home) = dirs::home_dir() {
        let p = home.join(".more_ai");
        if p.join("MoreAI Governance.md").exists() {
            return p;
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let parent = cwd.join("..");
        if parent.join("MoreAI Governance.md").exists() {
            return parent;
        }
        if cwd.join("MoreAI Governance.md").exists() {
            return cwd;
        }
    }
    dirs::home_dir()
        .map(|h| h.join(".more_ai"))
        .unwrap_or_else(|| std::path::PathBuf::from("."))
}

/// Resolves the path to TASK_LIST.md using the same workspace resolution.
pub fn resolve_task_list_path() -> std::path::PathBuf {
    resolve_workspace_path().join("TASK_LIST.md")
}

/// Read the MoreAI Governance.md file from the workspace path.
pub fn read_antigravity_file(workspace_path: &Path) -> Result<String, String> {
    let path = workspace_path.join("MoreAI Governance.md");
    fs::read_to_string(&path).map_err(|e| format!("Failed to read MoreAI Governance.md: {}", e))
}

/// Read MoreAI Governance.md with auto-restore and bypass support.
///
/// Returns:
///   Ok(Some(content)) — file has content, compliance enforcement applies
///   Ok(None)          — file is empty, governance bypassed by user choice
///   Err(...)          — unrecoverable read error (should not happen after restore)
///
/// If the file is missing it is auto-restored from the binary-embedded default
/// before returning, so callers never need to handle a missing-file error.
pub fn read_antigravity_file_or_restore(workspace_path: &Path) -> Result<Option<String>, String> {
    let path = workspace_path.join("MoreAI Governance.md");

    if !path.exists() {
        // Auto-restore from binary const — never blocks the user permanently
        let default = crate::commands::governance_pack::DEFAULT_GOVERNANCE_CONTENT;
        if let Err(e) = std::fs::create_dir_all(workspace_path) {
            tracing::error!(target: "antigravity_gate", "governance restore: could not create dir: {e}");
        }
        if let Err(e) = std::fs::write(&path, default) {
            tracing::error!(target: "antigravity_gate", "governance restore: could not write file: {e}");
        }
        return Ok(Some(default.to_string()));
    }

    let content = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read MoreAI Governance.md: {}", e))?;

    if content.trim().is_empty() {
        return Ok(None); // User intentionally blanked file — bypass mode
    }

    Ok(Some(content))
}

/// Compute the SHA-256 hash of the MoreAI Governance.md content.
pub fn compute_antigravity_hash(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    hex::encode(hasher.finalize())
}

/// Issue a compliance challenge for a given session.
pub fn issue_compliance_challenge(session_id: &str, current_hash: &str) -> IssuedChallenge {
    IssuedChallenge {
        session_id: session_id.to_string(),
        nonce: Uuid::new_v4().to_string(),
        expected_hash: current_hash.to_string(),
        issued_at: Utc::now(),
    }
}

/// Parse the compliance response block from the agent's text output.
pub fn parse_compliance_block(response_text: &str) -> Result<AntigravityCompliance, String> {
    let marker = "ANTIGRAVITY_COMPLIANCE:";
    if let Some(start_idx) = response_text.find(marker) {
        let rest = &response_text[start_idx + marker.len()..];
        if let Some(json_start) = rest.find('{') {
            let actual_start = (start_idx + marker.len()) + json_start;
            let mut brace_count = 0;
            let mut end_idx = 0;
            let bytes = &response_text.as_bytes()[actual_start..];
            for (i, &b) in bytes.iter().enumerate() {
                if b == b'{' {
                    brace_count += 1;
                } else if b == b'}' {
                    brace_count -= 1;
                    if brace_count == 0 {
                        end_idx = i;
                        break;
                    }
                }
            }
            if end_idx > 0 {
                let json_str = &response_text[actual_start..=actual_start + end_idx];
                let parsed: AntigravityCompliance =
                    serde_json::from_str(json_str).map_err(|e| format!("Malformed JSON: {}", e))?;
                return Ok(parsed);
            }
        }
    }

    Err("Missing ANTIGRAVITY_COMPLIANCE block".to_string())
}

/// Validate the compliance response against the issued challenge.
pub fn validate_compliance_response(
    challenge: &IssuedChallenge,
    response_text: &str,
    current_file_hash: &str,
    max_age_seconds: i64,
) -> Result<(), String> {
    let compliance = parse_compliance_block(response_text)?;

    if !compliance.acknowledged {
        return Err("Not acknowledged".to_string());
    }

    if compliance.nonce != challenge.nonce {
        return Err("Wrong nonce".to_string());
    }

    if compliance.session_id != challenge.session_id {
        return Err("Wrong session_id".to_string());
    }

    if challenge.expected_hash != current_file_hash {
        return Err("Changed MoreAI Governance.md invalidates old challenge".to_string());
    }

    if compliance.antigravity_hash != current_file_hash {
        return Err("Wrong hash".to_string());
    }

    let parsed_timestamp = DateTime::parse_from_rfc3339(&compliance.timestamp)
        .map_err(|_| "Malformed timestamp".to_string())?
        .with_timezone(&Utc);

    let now = Utc::now();
    let challenge_age = now.signed_duration_since(challenge.issued_at).num_seconds();
    if challenge_age > max_age_seconds {
        return Err("Expired timestamp".to_string());
    }

    let agent_response_age = now.signed_duration_since(parsed_timestamp).num_seconds();
    if agent_response_age > max_age_seconds || agent_response_age < -10 {
        return Err("Expired timestamp".to_string());
    }

    Ok(())
}

#[derive(Serialize)]
pub struct ChallengeResponse {
    pub nonce: String,
    pub antigravity_hash: String,
    pub expires_at: String,
}

#[command]
pub async fn issue_antigravity_challenge(
    session_id: String,
    state: State<'_, AntigravityState>,
    app_handle: tauri::AppHandle,
) -> Result<ChallengeResponse, String> {
    let workspace_path = resolve_workspace_path();
    let content = read_antigravity_file(&workspace_path)?;
    let hash = compute_antigravity_hash(&content);
    let challenge = issue_compliance_challenge(&session_id, &hash);

    let expires_at = (challenge.issued_at + chrono::Duration::seconds(60)).to_rfc3339();
    let response = ChallengeResponse {
        nonce: challenge.nonce.clone(),
        antigravity_hash: hash,
        expires_at,
    };

    let mut challenges = state.challenges.lock().await;
    // Sweep expired challenges (older than 120 s = 2× the 60 s TTL).
    let cutoff = Utc::now() - chrono::Duration::seconds(120);
    challenges.retain(|_, c| c.issued_at > cutoff);
    challenges.insert(session_id, challenge);

    // Trace
    #[derive(Clone, Serialize)]
    struct TracePayload {
        timestamp: String,
        message: String,
    }
    let _ = tauri::Emitter::emit(
        &app_handle,
        "stream:trace",
        TracePayload {
            timestamp: Utc::now().to_rfc3339(),
            message: "antigravity:challenge_issued".to_string(),
        },
    );

    Ok(response)
}

#[command]
pub async fn validate_antigravity_compliance(
    session_id: String,
    compliance_block: String,
    state: State<'_, AntigravityState>,
    app_handle: tauri::AppHandle,
) -> Result<String, String> {
    let workspace_path = resolve_workspace_path();
    let content = read_antigravity_file(&workspace_path)?;
    let current_hash = compute_antigravity_hash(&content);

    // H-004: DRY-RUN ONLY — this command NEVER consumes the nonce.
    // Nonce lifecycle:
    //   validate_antigravity_compliance  → peek, validate, return PASS/FAIL, nonce untouched
    //   execute_prompt                   → peek, validate, consume on success
    //   retry_prompt                     → peek, validate, consume on success
    //   mark_task_complete               → peek, validate, consume on success
    //   parse_workspace_task_list        → peek, validate, consume on success
    //
    // This allows a frontend to call validate_antigravity_compliance as a preflight
    // check and then call execute_prompt with the same compliance block and nonce.
    // The consuming command always performs its own validation — this command is
    // purely advisory / preflight.

    // Peek challenge — never remove
    let challenge = {
        let challenges = state.challenges.lock().await;
        challenges
            .get(&session_id)
            .cloned()
            .ok_or("No active challenge found for session")?
    };

    #[derive(Clone, Serialize)]
    struct TracePayload {
        timestamp: String,
        message: String,
    }

    // Validate only — nonce remains active regardless of outcome
    if let Err(e) = validate_compliance_response(&challenge, &compliance_block, &current_hash, 60) {
        let _ = tauri::Emitter::emit(
            &app_handle,
            "stream:trace",
            TracePayload {
                timestamp: Utc::now().to_rfc3339(),
                message: format!("antigravity:dry_run_failed:{}", e),
            },
        );
        return Err(e);
    }

    let _ = tauri::Emitter::emit(
        &app_handle,
        "stream:trace",
        TracePayload {
            timestamp: Utc::now().to_rfc3339(),
            message: "antigravity:dry_run_passed (nonce preserved)".to_string(),
        },
    );

    Ok("PASS".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    #[test]
    fn test_valid_proof() {
        let session_id = "test-session";
        let content = "Some rules";
        let hash = compute_antigravity_hash(content);

        let challenge = issue_compliance_challenge(session_id, &hash);
        let timestamp = Utc::now().to_rfc3339();

        let response_text = format!(
            r#"
ANTIGRAVITY_COMPLIANCE:
{{
  "acknowledged": true,
  "nonce": "{}",
  "antigravity_hash": "{}",
  "session_id": "{}",
  "timestamp": "{}"
}}

Here is my response.
"#,
            challenge.nonce, challenge.expected_hash, challenge.session_id, timestamp
        );

        let result = validate_compliance_response(&challenge, &response_text, &hash, 60);
        assert!(result.is_ok(), "Failed: {:?}", result.err());
    }

    #[test]
    fn test_wrong_nonce() {
        let session_id = "test-session";
        let hash = compute_antigravity_hash("Some rules");
        let challenge = issue_compliance_challenge(session_id, &hash);
        let timestamp = Utc::now().to_rfc3339();

        let response_text = format!(
            r#"
ANTIGRAVITY_COMPLIANCE:
{{
  "acknowledged": true,
  "nonce": "wrong-nonce",
  "antigravity_hash": "{}",
  "session_id": "{}",
  "timestamp": "{}"
}}
"#,
            challenge.expected_hash, challenge.session_id, timestamp
        );

        let result = validate_compliance_response(&challenge, &response_text, &hash, 60);
        assert_eq!(result.err(), Some("Wrong nonce".to_string()));
    }

    #[test]
    fn test_wrong_hash() {
        let session_id = "test-session";
        let hash = compute_antigravity_hash("Some rules");
        let challenge = issue_compliance_challenge(session_id, &hash);
        let timestamp = Utc::now().to_rfc3339();

        let response_text = format!(
            r#"
ANTIGRAVITY_COMPLIANCE:
{{
  "acknowledged": true,
  "nonce": "{}",
  "antigravity_hash": "wrong-hash",
  "session_id": "{}",
  "timestamp": "{}"
}}
"#,
            challenge.nonce, challenge.session_id, timestamp
        );

        let result = validate_compliance_response(&challenge, &response_text, &hash, 60);
        assert_eq!(result.err(), Some("Wrong hash".to_string()));
    }

    #[test]
    fn test_expired_timestamp() {
        let session_id = "test-session";
        let hash = compute_antigravity_hash("Some rules");
        let mut challenge = issue_compliance_challenge(session_id, &hash);

        // Age the challenge
        challenge.issued_at = Utc::now() - Duration::seconds(100);
        let timestamp = challenge.issued_at.to_rfc3339();

        let response_text = format!(
            r#"
ANTIGRAVITY_COMPLIANCE:
{{
  "acknowledged": true,
  "nonce": "{}",
  "antigravity_hash": "{}",
  "session_id": "{}",
  "timestamp": "{}"
}}
"#,
            challenge.nonce, challenge.expected_hash, challenge.session_id, timestamp
        );

        let result = validate_compliance_response(&challenge, &response_text, &hash, 60);
        assert_eq!(result.err(), Some("Expired timestamp".to_string()));
    }

    #[test]
    fn test_malformed_json() {
        let session_id = "test-session";
        let hash = compute_antigravity_hash("Some rules");
        let challenge = issue_compliance_challenge(session_id, &hash);

        let response_text = format!(
            r#"
ANTIGRAVITY_COMPLIANCE:
{{
  "acknowledged": true,
  "nonce": "{}",
  "antigravity_hash": "{}",
  "session_id": "{}"
  missing comma and timestamp
}}
"#,
            challenge.nonce, challenge.expected_hash, challenge.session_id
        );

        let result = validate_compliance_response(&challenge, &response_text, &hash, 60);
        assert!(result.err().unwrap().starts_with("Malformed JSON:"));
    }

    #[test]
    fn test_missing_block() {
        let session_id = "test-session";
        let hash = compute_antigravity_hash("Some rules");
        let challenge = issue_compliance_challenge(session_id, &hash);

        let response_text = "I am a rogue AI doing what I want.";

        let result = validate_compliance_response(&challenge, &response_text, &hash, 60);
        assert_eq!(
            result.err(),
            Some("Missing ANTIGRAVITY_COMPLIANCE block".to_string())
        );
    }

    #[test]
    fn test_changed_antigravity() {
        let session_id = "test-session";
        let old_hash = compute_antigravity_hash("Old rules");
        let new_hash = compute_antigravity_hash("New rules");
        let challenge = issue_compliance_challenge(session_id, &old_hash);
        let timestamp = Utc::now().to_rfc3339();

        let response_text = format!(
            r#"
ANTIGRAVITY_COMPLIANCE:
{{
  "acknowledged": true,
  "nonce": "{}",
  "antigravity_hash": "{}",
  "session_id": "{}",
  "timestamp": "{}"
}}
"#,
            challenge.nonce, challenge.expected_hash, challenge.session_id, timestamp
        );

        let result = validate_compliance_response(&challenge, &response_text, &new_hash, 60);
        assert_eq!(
            result.err(),
            Some("Changed MoreAI Governance.md invalidates old challenge".to_string())
        );
    }

    // H-004: Validates that dry-run does not consume the nonce.
    // The same compliance block must remain valid for a consuming call after a dry-run.
    #[test]
    fn test_dry_run_does_not_invalidate_nonce() {
        let session_id = "test-session";
        let content = "Some rules";
        let hash = compute_antigravity_hash(content);
        let challenge = issue_compliance_challenge(session_id, &hash);
        let timestamp = Utc::now().to_rfc3339();

        let compliance_block = format!(
            r#"
ANTIGRAVITY_COMPLIANCE:
{{
  "acknowledged": true,
  "nonce": "{}",
  "antigravity_hash": "{}",
  "session_id": "{}",
  "timestamp": "{}"
}}
"#,
            challenge.nonce, challenge.expected_hash, challenge.session_id, timestamp
        );

        // Dry-run 1: validate without consuming
        let dry1 = validate_compliance_response(&challenge, &compliance_block, &hash, 60);
        assert!(dry1.is_ok(), "Dry-run 1 should pass: {:?}", dry1.err());

        // Dry-run 2: same block, same challenge — still valid (nonce not consumed)
        let dry2 = validate_compliance_response(&challenge, &compliance_block, &hash, 60);
        assert!(
            dry2.is_ok(),
            "Dry-run 2 should still pass (nonce untouched): {:?}",
            dry2.err()
        );

        // Consuming call: same block used by execute_prompt/retry_prompt — must also pass
        let consuming = validate_compliance_response(&challenge, &compliance_block, &hash, 60);
        assert!(
            consuming.is_ok(),
            "Consuming validation should pass after dry-runs: {:?}",
            consuming.err()
        );
    }
}
