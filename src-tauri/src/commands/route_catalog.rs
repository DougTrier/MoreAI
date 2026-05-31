// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// route_catalog.rs — Tauri commands for the Phase 6 / 0300 normalized catalog schema.
// Provides read access to vendors, provider_accounts, routes, and model_offerings
// so the RouteAwareModelSelect frontend component can display grouped offerings.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;

#[tauri::command]
pub fn cancel_gateway_execution(cancellation_token: String) -> bool {
    crate::phase6_execution_gateway::ModelExecutionGateway::cancel(&cancellation_token)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct VendorRow {
    pub vendor_id: String,
    pub vendor_name: String,
    pub vendor_slug: String,
    pub homepage_url: Option<String>,
    pub docs_url: Option<String>,
    pub pricing_url: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ProviderAccountRow {
    pub account_id: String,
    pub vendor_id: Option<String>,
    pub account_label: String,
    pub account_type: String,
    pub enabled: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RouteRow {
    pub route_id: String,
    pub provider_account_id: String,
    pub route_kind: String,
    pub transport_adapter: String,
    pub base_url: String,
    pub locality: String,
    pub billing_class: String,
    pub enabled: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OfferingRow {
    pub offering_id: String,
    pub route_id: String,
    pub upstream_model_id: String,
    pub display_name: String,
    pub modality_class: String,
    pub enabled: bool,
    pub availability_status: String,
    pub description: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CredentialRefRow {
    pub ref_id: String,
    pub ref_namespace: String,
    pub ref_key: String,
    pub account_label: String,
    pub key_hint: Option<String>,
    pub is_local: bool,
}

#[tauri::command]
pub async fn list_vendors(state: State<'_, AppState>) -> Result<Vec<VendorRow>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT vendor_id, vendor_name, vendor_slug, homepage_url, docs_url, pricing_url
         FROM vendors ORDER BY vendor_name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| VendorRow {
            vendor_id: r.try_get("vendor_id").unwrap_or_default(),
            vendor_name: r.try_get("vendor_name").unwrap_or_default(),
            vendor_slug: r.try_get("vendor_slug").unwrap_or_default(),
            homepage_url: r.try_get("homepage_url").ok(),
            docs_url: r.try_get("docs_url").ok(),
            pricing_url: r.try_get("pricing_url").ok(),
        })
        .collect())
}

#[tauri::command]
pub async fn list_provider_accounts(
    state: State<'_, AppState>,
) -> Result<Vec<ProviderAccountRow>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT account_id, vendor_id, account_label, account_type, enabled
         FROM provider_accounts ORDER BY account_label",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| ProviderAccountRow {
            account_id: r.try_get("account_id").unwrap_or_default(),
            vendor_id: r.try_get("vendor_id").ok(),
            account_label: r.try_get("account_label").unwrap_or_default(),
            account_type: r.try_get("account_type").unwrap_or_default(),
            enabled: r
                .try_get::<i64, _>("enabled")
                .map(|v| v != 0)
                .unwrap_or(true),
        })
        .collect())
}

#[tauri::command]
pub async fn list_routes(state: State<'_, AppState>) -> Result<Vec<RouteRow>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT route_id, provider_account_id, route_kind, transport_adapter,
                base_url, locality, billing_class, enabled
         FROM routes ORDER BY route_kind, provider_account_id",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| RouteRow {
            route_id: r.try_get("route_id").unwrap_or_default(),
            provider_account_id: r.try_get("provider_account_id").unwrap_or_default(),
            route_kind: r.try_get("route_kind").unwrap_or_default(),
            transport_adapter: r.try_get("transport_adapter").unwrap_or_default(),
            base_url: r.try_get("base_url").unwrap_or_default(),
            locality: r.try_get("locality").unwrap_or_default(),
            billing_class: r.try_get("billing_class").unwrap_or_default(),
            enabled: r
                .try_get::<i64, _>("enabled")
                .map(|v| v != 0)
                .unwrap_or(true),
        })
        .collect())
}

#[tauri::command]
pub async fn list_model_offerings(state: State<'_, AppState>) -> Result<Vec<OfferingRow>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT offering_id, route_id, upstream_model_id, display_name,
                modality_class, enabled, availability_status, description
         FROM model_offerings
         ORDER BY display_name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| OfferingRow {
            offering_id: r.try_get("offering_id").unwrap_or_default(),
            route_id: r.try_get("route_id").unwrap_or_default(),
            upstream_model_id: r.try_get("upstream_model_id").unwrap_or_default(),
            display_name: r.try_get("display_name").unwrap_or_default(),
            modality_class: r.try_get("modality_class").unwrap_or_default(),
            enabled: r
                .try_get::<i64, _>("enabled")
                .map(|v| v != 0)
                .unwrap_or(true),
            availability_status: r
                .try_get("availability_status")
                .unwrap_or_else(|_| "unknown".to_string()),
            description: r.try_get("description").ok(),
        })
        .collect())
}

#[tauri::command]
pub async fn list_credential_refs(
    state: State<'_, AppState>,
) -> Result<Vec<CredentialRefRow>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT ref_id, ref_namespace, ref_key, account_label, key_hint, is_local
         FROM credential_refs ORDER BY ref_namespace, ref_key, account_label",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| CredentialRefRow {
            ref_id: r.try_get("ref_id").unwrap_or_default(),
            ref_namespace: r.try_get("ref_namespace").unwrap_or_default(),
            ref_key: r.try_get("ref_key").unwrap_or_default(),
            account_label: r.try_get("account_label").unwrap_or_default(),
            key_hint: r.try_get("key_hint").ok(),
            is_local: r
                .try_get::<i64, _>("is_local")
                .map(|v| v != 0)
                .unwrap_or(false),
        })
        .collect())
}

/// Return the model_selection_view_v2 rows for use by RouteAwareModelSelect.
/// This view joins offerings, routes, and the latest probe results.
#[tauri::command]
pub async fn get_route_aware_selection_view(
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    // model_selection_view_v2 is defined in migration 0300
    let rows = sqlx::query(
        "SELECT offering_id, display_name, enabled, availability_status,
                route_kind, locality, billing_class, transport_adapter,
                credential_status, liveness_status, offering_access_status,
                catalog_access_status, selection_status
         FROM model_selection_view_v2
         ORDER BY display_name",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.iter().map(|r| {
        serde_json::json!({
            "offering_id":         r.try_get::<String,_>("offering_id").unwrap_or_default(),
            "display_name":        r.try_get::<String,_>("display_name").unwrap_or_default(),
            "enabled":             r.try_get::<i64,_>("enabled").map(|v| v != 0).unwrap_or(true),
            "availability_status": r.try_get::<String,_>("availability_status").unwrap_or_default(),
            "route_kind":          r.try_get::<String,_>("route_kind").unwrap_or_default(),
            "locality":            r.try_get::<String,_>("locality").unwrap_or_default(),
            "billing_class":       r.try_get::<String,_>("billing_class").unwrap_or_default(),
            "transport_adapter":   r.try_get::<String,_>("transport_adapter").unwrap_or_default(),
            "selection_status":    r.try_get::<String,_>("selection_status").unwrap_or_default(),
        })
    }).collect())
}
