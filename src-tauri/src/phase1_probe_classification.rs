// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// Phase 1: Probe Result Classification — Codex API Standards Remediation
// =======================================================================
// Replaces the current ambiguous probe logic with explicit, separate
// status dimensions per API-CRIT-001 finding.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProbeResult {
    pub credential_status: CredentialStatus,
    pub catalog_access_status: CatalogAccessStatus,
    pub offering_access_status: OfferingAccessStatus,
    pub liveness_status: LivenessStatus,
    pub capability_verification_status: CapabilityVerificationStatus,
    pub http_status: Option<u16>,
    pub provider_error_code: Option<String>,
    pub response_excerpt_hash: Option<String>,
    pub probe_adapter: String,
    pub probed_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CredentialStatus {
    Valid,
    Invalid,
    Missing,
    Unknown,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CatalogAccessStatus {
    Accessible,
    PaymentRequired,
    Denied,
    NotFound,
    RateLimited,
    Unknown,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum OfferingAccessStatus {
    Accessible,
    InvalidCredential,
    PaymentRequired,
    Forbidden,
    NotFound,
    RateLimited,
    ServerError,
    Unknown,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum LivenessStatus {
    Healthy,
    Timeout,
    Error,
    Offline,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CapabilityVerificationStatus {
    Verified,
    Failed,
    Unverified,
    Unsupported,
}

pub fn classify_probe_response(
    http_status: Option<u16>,
    provider_error_code: Option<&str>,
    response_body_excerpt: Option<&str>,
    probe_adapter: &str,
) -> ProbeResult {
    let now = chrono::Utc::now().to_rfc3339();
    let excerpt_hash = response_body_excerpt.map(|body| {
        use sha2::{Digest, Sha256};
        let digest = Sha256::digest(body.as_bytes());
        hex::encode(digest)
    });

    let (credential, catalog, offering, liveness) = match http_status {
        None => (
            CredentialStatus::Unreachable,
            CatalogAccessStatus::Unreachable,
            OfferingAccessStatus::Unreachable,
            LivenessStatus::Offline,
        ),
        Some(200..=299) => (
            CredentialStatus::Valid,
            CatalogAccessStatus::Accessible,
            OfferingAccessStatus::Accessible,
            LivenessStatus::Healthy,
        ),
        Some(400) => (
            CredentialStatus::Unknown,
            CatalogAccessStatus::Unknown,
            OfferingAccessStatus::Unknown,
            LivenessStatus::Error,
        ),
        Some(401) => (
            CredentialStatus::Invalid,
            CatalogAccessStatus::Denied,
            OfferingAccessStatus::InvalidCredential,
            LivenessStatus::Error,
        ),
        Some(402) => (
            CredentialStatus::Valid,
            CatalogAccessStatus::PaymentRequired,
            OfferingAccessStatus::PaymentRequired,
            LivenessStatus::Error,
        ),
        Some(403) => (
            CredentialStatus::Unknown,
            CatalogAccessStatus::Denied,
            OfferingAccessStatus::Forbidden,
            LivenessStatus::Error,
        ),
        Some(404) => (
            CredentialStatus::Unknown,
            CatalogAccessStatus::NotFound,
            OfferingAccessStatus::NotFound,
            LivenessStatus::Error,
        ),
        Some(422) => (
            CredentialStatus::Valid,
            CatalogAccessStatus::Accessible,
            OfferingAccessStatus::Unknown,
            LivenessStatus::Healthy,
        ),
        Some(429) => (
            CredentialStatus::Unknown,
            CatalogAccessStatus::RateLimited,
            OfferingAccessStatus::RateLimited,
            LivenessStatus::Healthy,
        ),
        Some(500..=599) => (
            CredentialStatus::Unknown,
            CatalogAccessStatus::Unknown,
            OfferingAccessStatus::ServerError,
            LivenessStatus::Error,
        ),
        Some(_) => (
            CredentialStatus::Unknown,
            CatalogAccessStatus::Unknown,
            OfferingAccessStatus::Unknown,
            LivenessStatus::Error,
        ),
    };

    let credential = if let Some(err_code) = provider_error_code {
        let err_lower = err_code.to_lowercase();
        if err_lower.contains("invalid_api_key")
            || err_lower.contains("invalid_key")
            || err_lower.contains("unauthorized")
            || err_lower.contains("authentication_failed")
        {
            CredentialStatus::Invalid
        } else if err_lower.contains("insufficient_quota")
            || err_lower.contains("billing")
            || err_lower.contains("payment_required")
        {
            CredentialStatus::Valid
        } else {
            credential
        }
    } else {
        credential
    };

    ProbeResult {
        credential_status: credential,
        catalog_access_status: catalog,
        offering_access_status: offering,
        liveness_status: liveness,
        capability_verification_status: CapabilityVerificationStatus::Unverified,
        http_status,
        provider_error_code: provider_error_code.map(|s| s.to_string()),
        response_excerpt_hash: excerpt_hash,
        probe_adapter: probe_adapter.to_string(),
        probed_at: now,
    }
}

pub fn derive_selection_status(probe: &ProbeResult) -> &'static str {
    match &probe.credential_status {
        CredentialStatus::Invalid | CredentialStatus::Missing => return "blocked",
        CredentialStatus::Unreachable => return "temporarily_unavailable",
        _ => {}
    }
    match &probe.liveness_status {
        LivenessStatus::Timeout | LivenessStatus::Error | LivenessStatus::Offline => {
            return "blocked"
        }
        _ => {}
    }
    match &probe.offering_access_status {
        OfferingAccessStatus::InvalidCredential
        | OfferingAccessStatus::PaymentRequired
        | OfferingAccessStatus::Forbidden => return "blocked",
        OfferingAccessStatus::RateLimited | OfferingAccessStatus::ServerError => {
            return "temporarily_unavailable"
        }
        _ => {}
    }
    "selectable"
}

pub fn status_summary(probe: &ProbeResult) -> String {
    if probe.credential_status == CredentialStatus::Valid
        && probe.liveness_status == LivenessStatus::Healthy
        && probe.offering_access_status == OfferingAccessStatus::Accessible
    {
        return "Healthy".to_string();
    }

    let mut parts = Vec::new();
    match &probe.credential_status {
        CredentialStatus::Valid => parts.push("Key: Valid".to_string()),
        CredentialStatus::Invalid => parts.push("Key: Invalid".to_string()),
        CredentialStatus::Missing => parts.push("Key: Not configured".to_string()),
        CredentialStatus::Unreachable => parts.push("Key: Offline".to_string()),
        _ => {}
    }
    match &probe.liveness_status {
        LivenessStatus::Timeout => parts.push("Timeout".to_string()),
        LivenessStatus::Error => parts.push("Error".to_string()),
        LivenessStatus::Offline => parts.push("Offline".to_string()),
        LivenessStatus::Unknown => parts.push("Not checked".to_string()),
        _ => {}
    }
    match &probe.offering_access_status {
        OfferingAccessStatus::InvalidCredential => parts.push("Invalid key".to_string()),
        OfferingAccessStatus::PaymentRequired => parts.push("Payment required".to_string()),
        OfferingAccessStatus::Forbidden => parts.push("Denied".to_string()),
        OfferingAccessStatus::NotFound => parts.push("Not found".to_string()),
        OfferingAccessStatus::RateLimited => parts.push("Rate limited".to_string()),
        OfferingAccessStatus::ServerError => parts.push("Server error".to_string()),
        _ => {}
    }
    if parts.is_empty() {
        "Healthy".to_string()
    } else {
        parts.join(" | ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_401_is_not_healthy() {
        let result = classify_probe_response(Some(401), None, None, "openai_chat_completions");
        assert_eq!(result.credential_status, CredentialStatus::Invalid);
        assert_ne!(derive_selection_status(&result), "selectable");
    }

    #[test]
    fn test_200_is_healthy() {
        let result = classify_probe_response(Some(200), None, None, "openai_chat_completions");
        assert_eq!(result.credential_status, CredentialStatus::Valid);
        assert_eq!(derive_selection_status(&result), "selectable");
    }

    #[test]
    fn test_all_error_codes_not_healthy() {
        for code in [400u16, 401, 402, 403, 404, 422, 429, 500, 502, 503] {
            let result = classify_probe_response(Some(code), None, None, "test");
            assert!(
                derive_selection_status(&result) != "selectable" || code == 422,
                "HTTP {code} incorrectly classified as selectable"
            );
        }
    }

    #[test]
    fn test_response_hash_generated() {
        let result = classify_probe_response(Some(200), None, Some(r#"{"id":"test"}"#), "adapter");
        assert!(result.response_excerpt_hash.is_some());
        assert_eq!(result.response_excerpt_hash.unwrap().len(), 64);
    }

    #[test]
    fn test_status_summary_healthy() {
        let result = classify_probe_response(Some(200), None, None, "test");
        assert_eq!(status_summary(&result), "Healthy");
    }

    #[test]
    fn test_status_summary_invalid_key() {
        let result = classify_probe_response(Some(401), Some("invalid_api_key"), None, "test");
        assert!(status_summary(&result).contains("Invalid"));
    }
}
