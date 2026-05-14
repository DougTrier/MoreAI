// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/pricing.rs — Provider Pricing Scraper
//! ================================================
//! Fetches a provider's public pricing page, extracts $/1M input token price
//! via regex, and updates cost_tier + input_cost_per_mtok for all models that
//! share the same provider_type (or a single model by ID).
//!
//! Cost tier thresholds:
//!   free    = $0/MTok
//!   cheap   < $1/MTok
//!   mid     $1–$5/MTok
//!   premium > $5/MTok

use crate::AppState;
use regex::Regex;
use serde::Serialize;
use tauri::State;

// ── Result type returned to frontend ─────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct PricingRefreshResult {
    pub model_id:          String,
    pub display_name:      String,
    pub input_cost_per_mtok: Option<f64>,
    pub cost_tier:         String,
    pub source_url:        String,
    pub error:             Option<String>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn cost_tier_from_price(price: f64) -> &'static str {
    if price == 0.0        { "free"    }
    else if price < 1.0    { "cheap"   }
    else if price <= 5.0   { "mid"     }
    else                   { "premium" }
}

/// Strip HTML tags, decode common HTML entities, collapse whitespace.
fn html_to_text(html: &str) -> String {
    // Remove script/style blocks first
    let re_script = Regex::new(r"(?is)<(script|style)[^>]*>.*?</\s*(script|style)\s*>").expect("invalid regex literal");
    let stripped = re_script.replace_all(html, " ");
    // Remove remaining tags
    let re_tags = Regex::new(r"<[^>]+>").expect("invalid regex literal");
    let text = re_tags.replace_all(&stripped, " ");
    // Decode common entities
    let text = text
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&#36;", "$")
        .replace("&dollar;", "$");
    // Collapse whitespace
    let re_ws = Regex::new(r"\s+").expect("invalid regex literal");
    re_ws.replace_all(&text, " ").trim().to_string()
}

/// Extract the smallest input-token price per 1M tokens from plain text.
/// Looks for patterns like "$1.25" near "1M" / "million" / "1,000,000" / "input".
fn extract_min_input_price(text: &str) -> Option<f64> {
    // Match "$X", "$X.X", "$X.XX", "$X.XXX" — captures the numeric part
    let re = Regex::new(r"\$(\d+(?:\.\d{1,4})?)\s*(?:/\s*(?:1M|million|1,000,000)|[^a-zA-Z]{0,30}(?:per\s+)?(?:1M|million|1,000,000|million)\s*(?:input\s+)?tokens?)").expect("invalid regex literal");

    let mut prices: Vec<f64> = re
        .captures_iter(text)
        .filter_map(|c| c.get(1)?.as_str().parse::<f64>().ok())
        .filter(|&p| p > 0.0 && p < 500.0)   // sanity bounds
        .collect();

    if prices.is_empty() {
        // Fallback: any "$X" that looks like a token price (< $100)
        let re2 = Regex::new(r"\$(\d+(?:\.\d{1,4})?)").expect("invalid regex literal");
        prices = re2
            .captures_iter(text)
            .filter_map(|c| c.get(1)?.as_str().parse::<f64>().ok())
            .filter(|&p| p > 0.0 && p < 100.0)
            .collect();
    }

    prices.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    // Return the lowest positive price found (usually input < output)
    prices.into_iter().find(|&p| p > 0.0)
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// Refresh pricing for a single model: fetch its pricing_url, parse cost,
/// then update input_cost_per_mtok / cost_tier for all models sharing the
/// same provider_type (since pricing pages cover whole provider families).
#[tauri::command]
pub async fn refresh_model_pricing(
    state:    State<'_, AppState>,
    model_id: String,
) -> Result<PricingRefreshResult, String> {
    let pool = &*state.pool;

    let row = sqlx::query!(
        "SELECT display_name, provider_type, pricing_url FROM models WHERE id = ?",
        model_id
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .ok_or_else(|| "Model not found".to_string())?;

    let url = row.pricing_url.clone().unwrap_or_default();
    if url.is_empty() {
        return Ok(PricingRefreshResult {
            model_id,
            display_name: row.display_name,
            input_cost_per_mtok: None,
            cost_tier: String::new(),
            source_url: url,
            error: Some("No pricing URL configured for this model".to_string()),
        });
    }

    let _provider = row.provider_type.clone();

    // Fetch pricing page
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("Mozilla/5.0 More-AI-by-Trier-OS/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let html = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Fetch failed: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Read failed: {e}"))?;

    let text = html_to_text(&html);
    let extracted_price = extract_min_input_price(&text);
    let tier = extracted_price
        .map(|p| cost_tier_from_price(p).to_string())
        .unwrap_or_default();

    // Update ALL models for this provider (pricing page covers the whole family).
    // We store the extracted price on this model; other models in the same
    // provider keep their individual prices from the backfill migrations.
    if let Some(price) = extracted_price {
        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query!(
            "UPDATE models SET input_cost_per_mtok = ?, cost_tier = ?, pricing_url = ?, updated_at = ?
             WHERE id = ?",
            price, tier, url, now, model_id
        )
        .execute(pool)
        .await
        .map_err(|e| format!("DB update error: {e}"))?;
    }

    Ok(PricingRefreshResult {
        model_id,
        display_name: row.display_name,
        input_cost_per_mtok: extracted_price,
        cost_tier: tier,
        source_url: url,
        error: if extracted_price.is_none() {
            Some("Could not extract a price from the pricing page — check the URL or update manually".to_string())
        } else {
            None
        },
    })
}

/// Save a custom pricing URL for a model and immediately scrape it.
#[tauri::command]
pub async fn set_pricing_url(
    state:    State<'_, AppState>,
    model_id: String,
    url:      String,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now  = chrono::Utc::now().to_rfc3339();
    sqlx::query!(
        "UPDATE models SET pricing_url = ?, updated_at = ? WHERE id = ?",
        url, now, model_id
    )
    .execute(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?;
    Ok(())
}

/// Refresh pricing for all models that have a pricing_url set.
/// Returns one result per model processed (skips models with no URL).
#[tauri::command]
pub async fn refresh_all_pricing(
    state: State<'_, AppState>,
) -> Result<Vec<PricingRefreshResult>, String> {
    let pool = &*state.pool;
    let ids: Vec<String> = sqlx::query!(
        "SELECT id FROM models WHERE pricing_url IS NOT NULL AND pricing_url != '' GROUP BY pricing_url"
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("DB error: {e}"))?
    .into_iter()
    .map(|r| r.id)
    .collect();

    let mut results = Vec::new();
    for id in ids {
        match refresh_model_pricing(state.clone(), id).await {
            Ok(r)  => results.push(r),
            Err(e) => eprintln!("[pricing] refresh error: {e}"),
        }
        // Small delay to avoid hammering provider sites
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    Ok(results)
}
