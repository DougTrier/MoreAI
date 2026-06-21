// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// Phase 2: Credential Resolver — Codex API Standards Remediation
// ===============================================================
// Centralizes all credential resolution into one typed service.
// Eliminates the current fragmented references where model UUIDs,
// `direct_key_{provider}`, `openrouter_api_key`, and legacy aliases
// are passed through the same `model_id` parameter.
//
// DESIGN:
// - CredentialRef is an opaque, typed reference string (e.g. "credential:vendor:openai:default")
// - The CredentialResolver maps refs to secret material via the isolated keys.db
// - Provider accounts own credentials; offerings inherit unless overridden
// - Legacy aliases are resolved at the resolver boundary, not at call sites

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::collections::HashMap;

// ── Canonical credential namespace ────────────────────────────────────

/// The three credential namespaces.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CredentialNamespace {
    /// Direct vendor API: credential:vendor:{vendor}:{account_label}
    Vendor {
        vendor: String,
        account_label: String,
    },
    /// Marketplace API: credential:marketplace:{marketplace}:{account_label}
    Marketplace {
        marketplace: String,
        account_label: String,
    },
    /// Studio/Media service: credential:studio:{service}:{account_label}
    Studio {
        service: String,
        account_label: String,
    },
    /// Local runtime (no credential needed): credential:local:{runtime}:{label}
    Local { runtime: String, label: String },
}

impl CredentialNamespace {
    /// Format as a canonical string reference.
    pub fn to_ref_string(&self) -> String {
        match self {
            CredentialNamespace::Vendor {
                vendor,
                account_label,
            } => {
                format!("credential:vendor:{}:{}", vendor, account_label)
            }
            CredentialNamespace::Marketplace {
                marketplace,
                account_label,
            } => {
                format!("credential:marketplace:{}:{}", marketplace, account_label)
            }
            CredentialNamespace::Studio {
                service,
                account_label,
            } => {
                format!("credential:studio:{}:{}", service, account_label)
            }
            CredentialNamespace::Local { runtime, label } => {
                format!("credential:local:{}:{}", runtime, label)
            }
        }
    }

    /// Parse from a canonical reference string.
    pub fn parse(ref_str: &str) -> Option<Self> {
        let parts: Vec<&str> = ref_str.split(':').collect();
        if parts.len() < 4 || parts[0] != "credential" {
            return None;
        }
        match parts[1] {
            "vendor" if parts.len() >= 4 => Some(CredentialNamespace::Vendor {
                vendor: parts[2].to_string(),
                account_label: parts[3..].join(":"),
            }),
            "marketplace" if parts.len() >= 4 => Some(CredentialNamespace::Marketplace {
                marketplace: parts[2].to_string(),
                account_label: parts[3..].join(":"),
            }),
            "studio" if parts.len() >= 4 => Some(CredentialNamespace::Studio {
                service: parts[2].to_string(),
                account_label: parts[3..].join(":"),
            }),
            "local" if parts.len() >= 4 => Some(CredentialNamespace::Local {
                runtime: parts[2].to_string(),
                label: parts[3..].join(":"),
            }),
            _ => None,
        }
    }
}

// ── Known canonical references (pre-defined) ──────────────────────────

/// Pre-defined canonical credential references.
pub struct CanonicalRefs;

impl CanonicalRefs {
    pub const OPENAI_DEFAULT: &str = "credential:vendor:openai:default";
    pub const ANTHROPIC_DEFAULT: &str = "credential:vendor:anthropic:default";
    pub const GOOGLE_DEFAULT: &str = "credential:vendor:google:default";
    pub const DEEPSEEK_DEFAULT: &str = "credential:vendor:deepseek:default";
    pub const OPENROUTER_DEFAULT: &str = "credential:marketplace:openrouter:default";
    pub const OLLAMA_DESKTOP: &str = "credential:local:ollama:desktop";
    pub const LLAMA_CPP_DESKTOP: &str = "credential:local:llama_cpp:desktop";
    pub const LM_STUDIO_DESKTOP: &str = "credential:local:lm_studio:desktop";
    pub const VLLM_DESKTOP: &str = "credential:local:vllm:desktop";
}

// ── Legacy alias mapping ──────────────────────────────────────────────

/// Maps legacy key reference strings to canonical credential references.
/// This table is used ONLY during migration — once aliases are backfilled,
/// call sites should use canonical refs directly.
pub struct LegacyAliasMap;

impl LegacyAliasMap {
    pub fn resolve(legacy_ref: &str) -> Option<&'static str> {
        // OpenRouter aliases
        if legacy_ref == "openrouter_api_key" || legacy_ref == "openrouter_key" {
            return Some(CanonicalRefs::OPENROUTER_DEFAULT);
        }

        // Direct vendor key patterns: "direct_key_{provider}"
        if let Some(provider) = legacy_ref.strip_prefix("direct_key_") {
            return match provider {
                "openai" => Some(CanonicalRefs::OPENAI_DEFAULT),
                "anthropic" => Some(CanonicalRefs::ANTHROPIC_DEFAULT),
                "google" => Some(CanonicalRefs::GOOGLE_DEFAULT),
                "deepseek" => Some(CanonicalRefs::DEEPSEEK_DEFAULT),
                "openrouter" => Some(CanonicalRefs::OPENROUTER_DEFAULT),
                _ => None,
            };
        }

        // Studio global keys: "{provider}_global"
        if let Some(provider) = legacy_ref.strip_suffix("_global") {
            return match provider {
                "openai" => Some(CanonicalRefs::OPENAI_DEFAULT),
                "anthropic" => Some(CanonicalRefs::ANTHROPIC_DEFAULT),
                "google" => Some(CanonicalRefs::GOOGLE_DEFAULT),
                "deepseek" => Some(CanonicalRefs::DEEPSEEK_DEFAULT),
                "openrouter" => Some(CanonicalRefs::OPENROUTER_DEFAULT),
                _ => None,
            };
        }

        // Model UUID references: these are per-model key overrides
        // They need to be migrated individually; we can't resolve them generically
        if legacy_ref.len() == 36 && legacy_ref.contains('-') {
            return None; // Must be migrated per-model
        }

        None
    }

    /// Check if a legacy ref is an alias that needs migration.
    pub fn is_legacy_alias(ref_str: &str) -> bool {
        // UUID-style keys are legacy
        if ref_str.len() == 36 && ref_str.contains('-') {
            return true;
        }
        // Known legacy patterns
        ref_str == "openrouter_key"
            || ref_str == "openrouter_api_key"
            || ref_str.starts_with("direct_key_")
            || ref_str.ends_with("_global")
    }
}

// ── Credential Resolution Result ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedCredential {
    /// The canonical reference string that was ultimately used
    pub canonical_ref: String,
    /// The decrypted API key (lives only in memory for the duration of the call)
    pub secret: String,
    /// Key hint for UI display (last 4 chars)
    pub key_hint: String,
    /// Whether this was resolved from a legacy alias
    pub was_legacy_alias: bool,
    /// Original ref that was passed in (for audit)
    pub original_ref: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CredentialStatus {
    pub canonical_ref: String,
    pub has_key: bool,
    pub key_hint: Option<String>,
    pub is_legacy: bool,
}

// ── The Credential Resolver ────────────────────────────────────────────

/// Central credential resolution service.
/// All credential lookups MUST go through this resolver after Phase 2 migration.
pub struct CredentialResolver;

impl CredentialResolver {
    /// Resolve a credential reference (canonical or legacy) to a decrypted key.
    ///
    /// Resolves in this order:
    /// 1. If it's already a canonical ref, look it up directly
    /// 2. If it's a known legacy alias, map it to canonical and resolve
    /// 3. If it's a UUID (model-specific key), try direct lookup
    /// 4. Return empty if no key found (local runtime)
    pub async fn resolve(pool: &SqlitePool, ref_str: &str) -> Result<ResolvedCredential, String> {
        // Local runtimes never need keys
        if ref_str.starts_with("credential:local:") || ref_str == "local" {
            return Ok(ResolvedCredential {
                canonical_ref: ref_str.to_string(),
                secret: String::new(),
                key_hint: "local".to_string(),
                was_legacy_alias: false,
                original_ref: ref_str.to_string(),
            });
        }

        // Try direct resolution (canonical refs use the ref string as the model_id in keys.db)
        let direct = Self::lookup_key(pool, ref_str).await?;
        if !direct.is_empty() {
            return Ok(ResolvedCredential {
                canonical_ref: ref_str.to_string(),
                secret: direct.clone(),
                key_hint: crate::key_store::key_hint(&direct),
                was_legacy_alias: false,
                original_ref: ref_str.to_string(),
            });
        }

        // Try legacy alias resolution
        if let Some(canonical) = LegacyAliasMap::resolve(ref_str) {
            let secret = Self::lookup_key(pool, canonical).await?;
            if !secret.is_empty() {
                return Ok(ResolvedCredential {
                    canonical_ref: canonical.to_string(),
                    secret: secret.clone(),
                    key_hint: crate::key_store::key_hint(&secret),
                    was_legacy_alias: true,
                    original_ref: ref_str.to_string(),
                });
            }
        }

        // No key found — this is valid for unconfigured providers
        Ok(ResolvedCredential {
            canonical_ref: ref_str.to_string(),
            secret: String::new(),
            key_hint: String::new(),
            was_legacy_alias: LegacyAliasMap::is_legacy_alias(ref_str),
            original_ref: ref_str.to_string(),
        })
    }

    /// Resolve a credential specifically for a provider account.
    /// The canonical ref for the provider account is the lookup key.
    pub async fn resolve_for_provider(
        pool: &SqlitePool,
        provider: &str,
        account_label: &str,
    ) -> Result<ResolvedCredential, String> {
        let canonical = format!("credential:vendor:{}:{}", provider, account_label);
        Self::resolve(pool, &canonical).await
    }

    /// Resolve the OpenRouter default credential.
    pub async fn resolve_openrouter(pool: &SqlitePool) -> Result<ResolvedCredential, String> {
        Self::resolve(pool, CanonicalRefs::OPENROUTER_DEFAULT).await
    }

    /// Get credential status without decrypting the key.
    pub async fn status(_pool: &SqlitePool, ref_str: &str) -> CredentialStatus {
        // Handle local runtimes
        if ref_str.starts_with("credential:local:") {
            return CredentialStatus {
                canonical_ref: ref_str.to_string(),
                has_key: true, // local runtimes don't need keys
                key_hint: Some("local".to_string()),
                is_legacy: false,
            };
        }

        // Try canonical ref first
        let hint = crate::key_store::get_key_hint(ref_str).await;
        if !hint.is_empty() {
            return CredentialStatus {
                canonical_ref: ref_str.to_string(),
                has_key: true,
                key_hint: Some(hint),
                is_legacy: false,
            };
        }

        // Try legacy alias
        if let Some(canonical) = LegacyAliasMap::resolve(ref_str) {
            let hint = crate::key_store::get_key_hint(canonical).await;
            return CredentialStatus {
                canonical_ref: canonical.to_string(),
                has_key: !hint.is_empty(),
                key_hint: if hint.is_empty() { None } else { Some(hint) },
                is_legacy: true,
            };
        }

        CredentialStatus {
            canonical_ref: ref_str.to_string(),
            has_key: false,
            key_hint: None,
            is_legacy: LegacyAliasMap::is_legacy_alias(ref_str),
        }
    }

    /// Check credential status for multiple refs at once.
    pub async fn status_bulk(
        pool: &SqlitePool,
        refs: &[String],
    ) -> HashMap<String, CredentialStatus> {
        let mut results = HashMap::new();
        for r in refs {
            results.insert(r.clone(), Self::status(pool, r).await);
        }
        results
    }

    // ── Private ────────────────────────────────────────────────────────

    /// Look up a key by its reference string in keys.db.
    /// Returns empty string if not found (no error).
    async fn lookup_key(_pool: &SqlitePool, ref_str: &str) -> Result<String, String> {
        crate::key_store::retrieve_key(ref_str).await
    }
}

// ── Migration helpers ─────────────────────────────────────────────────

/// Return all key refs that may legitimately back a model row, ordered from
/// most specific to broad provider fallback.
pub fn candidate_key_refs_for_model(
    provider_type: &str,
    api_key_ref: &str,
    model_id: &str,
) -> Vec<String> {
    fn push_unique(refs: &mut Vec<String>, value: impl Into<String>) {
        let value = value.into();
        if value.trim().is_empty() || refs.iter().any(|existing| existing == &value) {
            return;
        }
        refs.push(value);
    }

    let mut refs = Vec::new();
    push_unique(&mut refs, api_key_ref.trim().to_string());

    match provider_type {
        "openai" | "azure_openai" => push_unique(&mut refs, "direct_key_openai"),
        "anthropic" => push_unique(&mut refs, "direct_key_anthropic"),
        "google" => push_unique(&mut refs, "direct_key_google"),
        "deepseek" => push_unique(&mut refs, "direct_key_deepseek"),
        "mistral" | "mistralai" => push_unique(&mut refs, "direct_key_mistral"),
        "xai" => push_unique(&mut refs, "direct_key_xai"),
        "groq" => push_unique(&mut refs, "direct_key_groq"),
        "openrouter" | "custom_openai" => {
            push_unique(&mut refs, "openrouter_api_key");
            push_unique(&mut refs, "direct_key_openrouter");
        }
        "ollama" | "llama_cpp" | "bitnet" | "lm_studio" | "vllm" | "bridge" => {}
        other if !other.trim().is_empty() => {
            push_unique(&mut refs, format!("direct_key_{other}"));
        }
        _ => {}
    }

    push_unique(&mut refs, model_id.to_string());
    refs
}

/// Resolve the usable secret for a concrete model row.
///
/// This is intentionally tolerant of older rows where `api_key_ref` is blank:
/// catalog/provider-sync models use stable refs like `direct_key_openai`,
/// while manually-added legacy rows may still use their own model UUID.
pub async fn resolve_model_credential(
    pool: &SqlitePool,
    provider_type: &str,
    api_key_ref: &str,
    model_id: &str,
) -> Result<ResolvedCredential, String> {
    let refs = candidate_key_refs_for_model(provider_type, api_key_ref, model_id);
    for key_ref in &refs {
        let credential = CredentialResolver::resolve(pool, key_ref).await?;
        if !credential.secret.trim().is_empty() {
            return Ok(credential);
        }
    }

    let original_ref = refs.first().cloned().unwrap_or_default();
    Ok(ResolvedCredential {
        canonical_ref: original_ref.clone(),
        secret: String::new(),
        key_hint: String::new(),
        was_legacy_alias: LegacyAliasMap::is_legacy_alias(&original_ref),
        original_ref,
    })
}

/// Scan all models in the database and catalog the credential references found.
/// Returns a map of legacy ref -> canonical ref for each discovered pattern.
pub async fn scan_credential_references(
    pool: &SqlitePool,
) -> Result<HashMap<String, String>, String> {
    let mut mappings = HashMap::new();

    let rows = sqlx::query_as::<_, (String, String)>(
        "SELECT id, COALESCE(api_key_ref, '') FROM models
         WHERE COALESCE(user_deleted, 0) = 0
         AND api_key_ref IS NOT NULL AND api_key_ref != ''",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Failed to scan credential refs: {e}"))?;

    for (model_id, api_key_ref) in &rows {
        if api_key_ref.is_empty() {
            continue;
        }

        // If it's already canonical, skip
        if api_key_ref.starts_with("credential:") {
            continue;
        }

        // Try to map legacy -> canonical
        if let Some(canonical) = LegacyAliasMap::resolve(api_key_ref) {
            mappings.insert(api_key_ref.clone(), canonical.to_string());
        } else if api_key_ref.len() == 36 && api_key_ref.contains('-') {
            // UUID-style ref — this model needs its key migrated to the provider account
            mappings.insert(api_key_ref.clone(), format!("model_uuid:{model_id}"));
        }
    }

    Ok(mappings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_canonical_ref_parse_roundtrip() {
        let refs = vec![
            CanonicalRefs::OPENAI_DEFAULT,
            CanonicalRefs::ANTHROPIC_DEFAULT,
            CanonicalRefs::GOOGLE_DEFAULT,
            CanonicalRefs::DEEPSEEK_DEFAULT,
            CanonicalRefs::OPENROUTER_DEFAULT,
            CanonicalRefs::OLLAMA_DESKTOP,
        ];

        for r in refs {
            let parsed = CredentialNamespace::parse(r);
            assert!(parsed.is_some(), "Failed to parse: {r}");
            let roundtrip = parsed.unwrap().to_ref_string();
            assert_eq!(roundtrip, r, "Roundtrip mismatch for {r}");
        }
    }

    #[test]
    fn test_legacy_alias_openrouter() {
        assert_eq!(
            LegacyAliasMap::resolve("openrouter_api_key"),
            Some(CanonicalRefs::OPENROUTER_DEFAULT)
        );
        assert_eq!(
            LegacyAliasMap::resolve("openrouter_key"),
            Some(CanonicalRefs::OPENROUTER_DEFAULT)
        );
    }

    #[test]
    fn test_legacy_alias_direct_keys() {
        assert_eq!(
            LegacyAliasMap::resolve("direct_key_openai"),
            Some(CanonicalRefs::OPENAI_DEFAULT)
        );
        assert_eq!(
            LegacyAliasMap::resolve("direct_key_anthropic"),
            Some(CanonicalRefs::ANTHROPIC_DEFAULT)
        );
        assert_eq!(
            LegacyAliasMap::resolve("direct_key_google"),
            Some(CanonicalRefs::GOOGLE_DEFAULT)
        );
        assert_eq!(
            LegacyAliasMap::resolve("direct_key_deepseek"),
            Some(CanonicalRefs::DEEPSEEK_DEFAULT)
        );
    }

    #[test]
    fn test_legacy_alias_global_studio() {
        assert_eq!(
            LegacyAliasMap::resolve("anthropic_global"),
            Some(CanonicalRefs::ANTHROPIC_DEFAULT)
        );
        assert_eq!(LegacyAliasMap::resolve("studio_global"), None);
    }

    #[test]
    fn test_uuid_not_resolvable_generically() {
        let result = LegacyAliasMap::resolve("550e8400-e29b-41d4-a716-446655440000");
        assert!(result.is_none(), "UUID refs should not resolve generically");
    }

    #[test]
    fn test_is_legacy_alias() {
        assert!(LegacyAliasMap::is_legacy_alias("openrouter_key"));
        assert!(LegacyAliasMap::is_legacy_alias("openrouter_api_key"));
        assert!(LegacyAliasMap::is_legacy_alias("direct_key_openai"));
        assert!(LegacyAliasMap::is_legacy_alias("studio_global"));
        assert!(LegacyAliasMap::is_legacy_alias(
            "550e8400-e29b-41d4-a716-446655440000"
        ));
        assert!(!LegacyAliasMap::is_legacy_alias(
            "credential:vendor:openai:default"
        ));
        assert!(!LegacyAliasMap::is_legacy_alias(
            "credential:local:ollama:desktop"
        ));
    }

    #[test]
    fn test_local_runtime_no_key() {
        // Local runtimes should always return empty key
        assert!(LegacyAliasMap::resolve("credential:local:ollama:desktop").is_none());
    }

    #[test]
    fn test_model_candidate_refs_include_stable_provider_fallback() {
        assert_eq!(
            candidate_key_refs_for_model("openai", "", "model-row-1"),
            vec!["direct_key_openai", "model-row-1"]
        );
        assert_eq!(
            candidate_key_refs_for_model("anthropic", "custom-ref", "model-row-2"),
            vec!["custom-ref", "direct_key_anthropic", "model-row-2"]
        );
        assert_eq!(
            candidate_key_refs_for_model("openrouter", "", "model-row-3"),
            vec!["openrouter_api_key", "direct_key_openrouter", "model-row-3"]
        );
    }

    #[test]
    fn test_to_ref_string_formats() {
        let vendor = CredentialNamespace::Vendor {
            vendor: "openai".to_string(),
            account_label: "personal".to_string(),
        };
        assert_eq!(vendor.to_ref_string(), "credential:vendor:openai:personal");

        let marketplace = CredentialNamespace::Marketplace {
            marketplace: "openrouter".to_string(),
            account_label: "default".to_string(),
        };
        assert_eq!(
            marketplace.to_ref_string(),
            "credential:marketplace:openrouter:default"
        );

        let local = CredentialNamespace::Local {
            runtime: "ollama".to_string(),
            label: "desktop".to_string(),
        };
        assert_eq!(local.to_ref_string(), "credential:local:ollama:desktop");
    }
}
