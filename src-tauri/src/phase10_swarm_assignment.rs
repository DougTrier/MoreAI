// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// Phase 10: Swarm and Conductor Assignment — Codex API Standards
// ===============================================================
// Replaces model-name-heuristic swarm selection with route-aware facts.
// Uses verified offering facts, hardware headroom, and user policy.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

// ── Role requirement profiles ────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleRequirement {
    pub role_name: String,
    pub description: String,
    pub min_context_tokens: Option<u64>,
    pub min_output_tokens: Option<u64>,
    pub required_capabilities: Vec<String>,
    pub preferred_capabilities: Vec<String>,
    pub locality_preference: LocalityPreference,
    pub max_cost_tier: u32,
    pub allow_unknown_pricing: bool,
    pub allow_stale_facts: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum LocalityPreference {
    LocalOnly,
    LocalPreferred,
    CloudPreferred,
    CloudOnly,
    Any,
}

impl RoleRequirement {
    pub fn coding() -> Self {
        Self {
            role_name: "coding".to_string(),
            description: "High-capability code generation and editing".to_string(),
            min_context_tokens: Some(128_000),
            min_output_tokens: Some(4_096),
            required_capabilities: vec!["tool_calling".to_string(), "text_output".to_string()],
            preferred_capabilities: vec![
                "streaming".to_string(),
                "reasoning".to_string(),
                "json_schema".to_string(),
            ],
            locality_preference: LocalityPreference::CloudPreferred,
            max_cost_tier: 3,
            allow_unknown_pricing: false,
            allow_stale_facts: false,
        }
    }

    pub fn planning() -> Self {
        Self {
            role_name: "planning".to_string(),
            description: "Task decomposition and architecture planning".to_string(),
            min_context_tokens: Some(128_000),
            min_output_tokens: Some(8_192),
            required_capabilities: vec!["text_output".to_string(), "reasoning".to_string()],
            preferred_capabilities: vec!["streaming".to_string()],
            locality_preference: LocalityPreference::CloudPreferred,
            max_cost_tier: 3,
            allow_unknown_pricing: false,
            allow_stale_facts: false,
        }
    }

    pub fn research() -> Self {
        Self {
            role_name: "research".to_string(),
            description: "Web research, documentation analysis, knowledge synthesis".to_string(),
            min_context_tokens: Some(64_000),
            min_output_tokens: Some(4_096),
            required_capabilities: vec!["text_output".to_string()],
            preferred_capabilities: vec!["streaming".to_string(), "tool_calling".to_string()],
            locality_preference: LocalityPreference::CloudPreferred,
            max_cost_tier: 2,
            allow_unknown_pricing: false,
            allow_stale_facts: true,
        }
    }

    pub fn vision() -> Self {
        Self {
            role_name: "vision".to_string(),
            description: "Image and screenshot analysis".to_string(),
            min_context_tokens: Some(32_000),
            min_output_tokens: Some(2_048),
            required_capabilities: vec!["vision".to_string(), "text_output".to_string()],
            preferred_capabilities: vec!["streaming".to_string()],
            locality_preference: LocalityPreference::CloudPreferred,
            max_cost_tier: 2,
            allow_unknown_pricing: false,
            allow_stale_facts: false,
        }
    }

    pub fn browser_use() -> Self {
        Self {
            role_name: "browser_use".to_string(),
            description: "Web browsing agent with DOM interaction".to_string(),
            min_context_tokens: Some(64_000),
            min_output_tokens: Some(2_048),
            required_capabilities: vec!["tool_calling".to_string(), "text_output".to_string()],
            preferred_capabilities: vec!["vision".to_string(), "streaming".to_string()],
            locality_preference: LocalityPreference::CloudOnly,
            max_cost_tier: 3,
            allow_unknown_pricing: false,
            allow_stale_facts: false,
        }
    }

    pub fn document_creation() -> Self {
        Self {
            role_name: "document_creation".to_string(),
            description: "Document generation: letters, contracts, reports".to_string(),
            min_context_tokens: Some(32_000),
            min_output_tokens: Some(8_192),
            required_capabilities: vec!["text_output".to_string()],
            preferred_capabilities: vec!["streaming".to_string(), "json_schema".to_string()],
            locality_preference: LocalityPreference::Any,
            max_cost_tier: 2,
            allow_unknown_pricing: false,
            allow_stale_facts: true,
        }
    }

    pub fn low_cost() -> Self {
        Self {
            role_name: "low_cost".to_string(),
            description: "Budget-conscious work where quality is secondary".to_string(),
            min_context_tokens: Some(16_000),
            min_output_tokens: Some(1_024),
            required_capabilities: vec!["text_output".to_string()],
            preferred_capabilities: vec!["streaming".to_string()],
            locality_preference: LocalityPreference::LocalPreferred,
            max_cost_tier: 1,
            allow_unknown_pricing: true,
            allow_stale_facts: true,
        }
    }

    pub fn local_private() -> Self {
        Self {
            role_name: "local_private".to_string(),
            description: "Privacy-sensitive work that must run locally".to_string(),
            min_context_tokens: Some(8_000),
            min_output_tokens: Some(1_024),
            required_capabilities: vec!["text_output".to_string()],
            preferred_capabilities: vec!["streaming".to_string()],
            locality_preference: LocalityPreference::LocalOnly,
            max_cost_tier: 0,
            allow_unknown_pricing: true,
            allow_stale_facts: true,
        }
    }
}

// ── Scoring ───────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct SwarmAssignment {
    pub offering_id: String,
    pub route_id: String,
    pub display_name: String,
    pub explanation: String,
    pub score: AssignmentScore,
    pub fallback: Option<Box<SwarmAssignment>>,
    pub fallback_reason: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AssignmentScore {
    pub quality_score: f32,
    pub capability_fit: f32,
    pub context_fit: f32,
    pub price_score: f32,
    pub locality_score: f32,
    pub freshness_score: f32,
    pub reliability_score: f32,
    pub total: f32,
}

/// Route eligibility check before scoring.
/// Returns None if the offering should not be considered.
pub async fn resolve_offering_id(
    pool: &SqlitePool,
    legacy_or_offering_id: &str,
) -> Result<Option<String>, String> {
    sqlx::query_scalar::<_, String>(
        "SELECT offering_id
         FROM model_offerings
         WHERE offering_id = ?
         UNION
         SELECT offering_id
         FROM model_aliases
         WHERE alias_value = ?
         LIMIT 1",
    )
    .bind(legacy_or_offering_id)
    .bind(legacy_or_offering_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))
}

pub async fn check_route_eligibility(
    pool: &SqlitePool,
    offering_id: &str,
) -> Result<Option<String>, String> {
    let row = sqlx::query_as::<_, (String, String, i64, i64)>(
        "SELECT o.offering_id, o.availability_status, o.enabled, r.enabled
         FROM model_offerings o JOIN routes r ON o.route_id = r.route_id
         WHERE o.offering_id = ?",
    )
    .bind(offering_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    match row {
        None => Ok(None),
        Some((_id, availability, offering_enabled, route_enabled)) => {
            if offering_enabled == 0 {
                return Ok(Some("Offering is disabled".to_string()));
            }
            if route_enabled == 0 {
                return Ok(Some("Route is disabled".to_string()));
            }
            if availability != "available" && availability != "preview" {
                return Ok(Some(format!("Model is {availability}")));
            }
            Ok(Some("Eligible".to_string()))
        }
    }
}

/// Score an offering against a role requirement using available facts.
pub async fn score_offering(
    pool: &SqlitePool,
    offering_id: &str,
    requirement: &RoleRequirement,
) -> Result<AssignmentScore, String> {
    // Fetch facts for this offering
    let caps = get_offering_capabilities(pool, offering_id).await?;
    let limits = get_offering_limits(pool, offering_id).await?;
    let prices = get_offering_prices(pool, offering_id).await?;
    let route_locality = get_route_locality(pool, offering_id).await?;
    let freshness = get_fact_freshness(pool, offering_id).await?;

    // Capability fit: percentage of required + preferred caps met
    let required_met = requirement
        .required_capabilities
        .iter()
        .filter(|c| caps.contains(*c))
        .count();
    let required_total = requirement.required_capabilities.len();
    let preferred_met = requirement
        .preferred_capabilities
        .iter()
        .filter(|c| caps.contains(*c))
        .count();
    let preferred_total = requirement.preferred_capabilities.len().max(1);
    let capability_fit = if required_total == 0 {
        0.5
    } else {
        0.7 * (required_met as f32 / required_total as f32)
            + 0.3 * (preferred_met as f32 / preferred_total as f32)
    };

    // Context fit: offering context vs requirement
    let context_fit = match (limits.max_context_tokens, requirement.min_context_tokens) {
        (Some(limit), Some(req)) => {
            if limit >= req as i64 {
                1.0
            } else {
                (limit as f32 / req as f32).min(0.9)
            }
        }
        _ => 0.5,
    };

    // Price score: lower cost = higher score, but subject to max_tier
    let price_score = match (prices.input_price, prices.output_price) {
        (None, None) if requirement.allow_unknown_pricing => 0.5,
        (None, None) => 0.0,
        (None, _) | (_, None) if !requirement.allow_unknown_pricing => 0.0,
        (input, output) => {
            let avg_cost = (input.unwrap_or(0.0) + output.unwrap_or(0.0)) / 2.0;
            let price_tier = if avg_cost <= 0.0 {
                0
            } else if avg_cost < 1.0 {
                1
            } else if avg_cost < 5.0 {
                2
            } else if avg_cost < 15.0 {
                3
            } else {
                4
            };
            if price_tier > requirement.max_cost_tier {
                0.0
            } else if price_tier == 0 {
                1.0
            } else if price_tier == 1 {
                0.8
            } else if price_tier == 2 {
                0.6
            } else if price_tier == 3 {
                0.4
            } else {
                0.2
            }
        }
    };

    // Locality score
    let locality_score = match (route_locality.as_deref(), &requirement.locality_preference) {
        (Some("local"), LocalityPreference::LocalOnly) => 1.0,
        (Some(_), LocalityPreference::LocalOnly) => 0.0,
        (Some("local"), LocalityPreference::LocalPreferred) => 1.0,
        (Some(_), LocalityPreference::LocalPreferred) => 0.5,
        (Some("cloud"), LocalityPreference::CloudPreferred) => 1.0,
        (Some(_), LocalityPreference::CloudPreferred) => 0.7,
        (Some("cloud"), LocalityPreference::CloudOnly) => 1.0,
        (Some(_), LocalityPreference::CloudOnly) => 0.0,
        (_, LocalityPreference::Any) => 1.0,
        _ => 0.5,
    };

    // Freshness score
    let freshness_score = match freshness {
        Some(f) if f < 24 => 1.0,
        Some(f) if f < 72 => 0.8,
        Some(f) if f < 168 => 0.5,
        Some(_) if requirement.allow_stale_facts => 0.3,
        Some(_) => 0.0,
        None => 0.5,
    };

    let quality_score = get_quality_score(pool, offering_id).await?;
    let reliability_score = get_probe_reliability(pool, offering_id).await?;

    let total = quality_score * 0.2
        + capability_fit * 0.25
        + context_fit * 0.15
        + price_score * 0.15
        + locality_score * 0.1
        + freshness_score * 0.05
        + reliability_score * 0.1;

    Ok(AssignmentScore {
        quality_score,
        capability_fit,
        context_fit,
        price_score,
        locality_score,
        freshness_score,
        reliability_score,
        total,
    })
}

// ── Fact fetchers ────────────────────────────────────────────────────

struct OfferingLimits {
    max_context_tokens: Option<i64>,
}

struct OfferingPrices {
    input_price: Option<f64>,
    output_price: Option<f64>,
}

async fn get_offering_capabilities(
    pool: &SqlitePool,
    offering_id: &str,
) -> Result<Vec<String>, String> {
    sqlx::query_scalar::<_, String>(
        "SELECT capability_key
         FROM model_capability_facts
         WHERE offering_id = ?
           AND capability_value = 'supported'
           AND (effective_until IS NULL OR effective_until > datetime('now'))",
    )
    .bind(offering_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))
}

async fn get_offering_limits(
    pool: &SqlitePool,
    offering_id: &str,
) -> Result<OfferingLimits, String> {
    let max_context_tokens = sqlx::query_scalar::<_, i64>(
        "SELECT limit_value
         FROM model_limit_facts
         WHERE offering_id = ?
           AND limit_key = 'max_context_tokens'
           AND (effective_until IS NULL OR effective_until > datetime('now'))
         ORDER BY observed_at DESC
         LIMIT 1",
    )
    .bind(offering_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(OfferingLimits { max_context_tokens })
}

async fn get_offering_prices(
    pool: &SqlitePool,
    offering_id: &str,
) -> Result<OfferingPrices, String> {
    let rows = sqlx::query_as::<_, (String, i64, i64)>(
        "SELECT price_key, price_amount, unit_denominator
         FROM model_price_facts
         WHERE offering_id = ?
           AND price_key IN ('input_tokens', 'output_tokens')
           AND (effective_until IS NULL OR effective_until > datetime('now'))
         ORDER BY observed_at DESC",
    )
    .bind(offering_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    let mut prices = OfferingPrices {
        input_price: None,
        output_price: None,
    };
    for (price_key, price_amount, unit_denominator) in rows {
        if unit_denominator <= 0 {
            continue;
        }
        let per_million_tokens =
            price_amount as f64 / 1_000_000.0 * (1_000_000.0 / unit_denominator as f64);
        if price_key == "input_tokens" && prices.input_price.is_none() {
            prices.input_price = Some(per_million_tokens);
        } else if price_key == "output_tokens" && prices.output_price.is_none() {
            prices.output_price = Some(per_million_tokens);
        }
    }
    Ok(prices)
}

async fn get_route_locality(
    pool: &SqlitePool,
    offering_id: &str,
) -> Result<Option<String>, String> {
    sqlx::query_scalar::<_, String>(
        "SELECT r.locality
         FROM model_offerings o
         JOIN routes r ON r.route_id = o.route_id
         WHERE o.offering_id = ?",
    )
    .bind(offering_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))
}

async fn get_fact_freshness(pool: &SqlitePool, offering_id: &str) -> Result<Option<u64>, String> {
    let hours = sqlx::query_scalar::<_, Option<i64>>(
        "SELECT CAST((julianday('now') - julianday(MAX(observed_at))) * 24 AS INTEGER)
         FROM (
             SELECT observed_at FROM model_capability_facts WHERE offering_id = ?
             UNION ALL
             SELECT observed_at FROM model_limit_facts WHERE offering_id = ?
             UNION ALL
             SELECT observed_at FROM model_price_facts WHERE offering_id = ?
         )",
    )
    .bind(offering_id)
    .bind(offering_id)
    .bind(offering_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(hours.map(|value| value.max(0) as u64))
}

async fn get_quality_score(pool: &SqlitePool, offering_id: &str) -> Result<f32, String> {
    let score = sqlx::query_scalar::<_, Option<f64>>(
        "SELECT AVG(
             (p.reasoning_quality_score + p.coding_quality_score + p.acceptance_rate) / 3.0
         )
         FROM model_aliases a
         JOIN model_performance_profiles p ON p.model_id = a.alias_value
         WHERE a.offering_id = ?",
    )
    .bind(offering_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(score.unwrap_or(0.5) as f32)
}

async fn get_probe_reliability(pool: &SqlitePool, offering_id: &str) -> Result<f32, String> {
    let score = sqlx::query_scalar::<_, Option<f64>>(
        "SELECT AVG(
             CASE
                 WHEN p.liveness_status = 'healthy'
                  AND p.offering_access_status = 'accessible'
                 THEN 1.0
                 ELSE 0.0
             END
         )
         FROM probe_runs r
         JOIN probe_results p ON p.run_id = r.run_id
         WHERE r.offering_id = ?",
    )
    .bind(offering_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;

    Ok(score.unwrap_or(0.5) as f32)
}

// ── Ledger classification update ─────────────────────────────────────

/// Classify a route's billing class for ledger accounting.
/// Replaces the old provider-name CASE statements with route-level billing_class.
pub fn classify_ledger_entry(billing_class: &str, locality: &str) -> &'static str {
    match billing_class {
        "free_local" => "local_free",
        "vendor_metered" => match locality {
            "local" => "local_api",
            _ => "online_api",
        },
        "marketplace_metered" => "openrouter",
        "unknown" => match locality {
            "local" => "local_api",
            _ => "online_api",
        },
        _ => "online_api",
    }
}

/// Determine if a route should count as online spend.
pub fn is_online_spend(billing_class: &str) -> bool {
    billing_class != "free_local"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_role_requirements_exist() {
        let roles = [
            RoleRequirement::coding(),
            RoleRequirement::planning(),
            RoleRequirement::research(),
            RoleRequirement::vision(),
            RoleRequirement::browser_use(),
            RoleRequirement::document_creation(),
            RoleRequirement::low_cost(),
            RoleRequirement::local_private(),
        ];
        for role in &roles {
            assert!(!role.role_name.is_empty());
            assert!(!role.required_capabilities.is_empty());
        }
    }

    #[test]
    fn test_local_private_is_local_only() {
        let role = RoleRequirement::local_private();
        assert!(matches!(
            role.locality_preference,
            LocalityPreference::LocalOnly
        ));
        assert_eq!(role.max_cost_tier, 0);
    }

    #[test]
    fn test_coding_requires_tool_calling() {
        let role = RoleRequirement::coding();
        assert!(role
            .required_capabilities
            .contains(&"tool_calling".to_string()));
    }

    #[test]
    fn test_ledger_classification() {
        assert_eq!(classify_ledger_entry("free_local", "local"), "local_free");
        assert_eq!(
            classify_ledger_entry("vendor_metered", "cloud"),
            "online_api"
        );
        assert_eq!(
            classify_ledger_entry("marketplace_metered", "cloud"),
            "openrouter"
        );
        assert_eq!(classify_ledger_entry("unknown", "local"), "local_api");
    }

    #[test]
    fn test_online_spend_detection() {
        assert!(!is_online_spend("free_local"));
        assert!(is_online_spend("vendor_metered"));
        assert!(is_online_spend("marketplace_metered"));
    }
}
