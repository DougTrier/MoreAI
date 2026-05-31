// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use crate::key_store;
use crate::AppState;
use chrono::Utc;
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, ToSocketAddrs};
use tauri::State;
use url::Url;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct Connector {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub auth_type: String,
    pub credential_key_ref: String,
    pub headers_json: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct ConnectorCallResult {
    pub id: String,
    pub connector_id: String,
    pub method: String,
    pub path: String,
    pub payload_json: String,
    pub response_status: i64,
    pub response_json: String,
    pub called_at: String,
}

#[tauri::command]
pub async fn create_connector(
    name: String,
    base_url: String,
    auth_type: String,
    credential_key_ref: String,
    headers_json: String,
    state: State<'_, AppState>,
) -> Result<Connector, String> {
    let url = Url::parse(&base_url).map_err(|_| "Invalid base URL")?;
    if url.scheme() != "https" {
        return Err("Only HTTPS URLs are allowed".to_string());
    }

    let id = Uuid::new_v4().to_string();
    let created_at = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO connectors (id, name, base_url, auth_type, credential_key_ref, headers_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(&name)
    .bind(&base_url)
    .bind(&auth_type)
    .bind(&credential_key_ref)
    .bind(&headers_json)
    .bind(&created_at)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(Connector {
        id,
        name,
        base_url,
        auth_type,
        credential_key_ref,
        headers_json,
        created_at,
    })
}

#[tauri::command]
pub async fn list_connectors(state: State<'_, AppState>) -> Result<Vec<Connector>, String> {
    let rows = sqlx::query_as::<_, Connector>("SELECT * FROM connectors")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn delete_connector(
    connector_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query("DELETE FROM connectors WHERE id = ?")
        .bind(connector_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn is_internal_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(ipv4) => ipv4.is_loopback() || ipv4.is_private() || ipv4.is_link_local(),
        IpAddr::V6(ipv6) => ipv6.is_loopback() || (ipv6.segments()[0] & 0xfe00) == 0xfc00,
    }
}

#[tauri::command]
pub async fn test_connector(
    connector_id: String,
    method: String,
    path: String,
    payload_json: String,
    state: State<'_, AppState>,
) -> Result<ConnectorCallResult, String> {
    let connector = sqlx::query_as::<_, Connector>("SELECT * FROM connectors WHERE id = ?")
        .bind(&connector_id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|_| "Connector not found".to_string())?;

    if path.contains("..") {
        return Err("Path traversal detected".to_string());
    }

    let full_url_str = format!(
        "{}{}",
        connector.base_url.trim_end_matches('/'),
        if path.starts_with('/') {
            path.clone()
        } else {
            format!("/{}", path)
        }
    );
    let url = Url::parse(&full_url_str).map_err(|_| "Invalid full URL")?;

    if url.scheme() != "https" {
        return Err("Only HTTPS URLs are allowed".to_string());
    }

    if let Some(host) = url.host_str() {
        // Block literal IP addresses that are internal
        if let Ok(ip) = host.parse::<IpAddr>() {
            if is_internal_ip(&ip) {
                return Err("Internal IP addresses are not allowed".to_string());
            }
        }
        if host == "localhost" {
            return Err("Localhost is not allowed".to_string());
        }
        // Resolve hostname and re-check all resolved IPs to prevent DNS rebinding / SSRF via
        // public domain names that resolve to private addresses (e.g. 127.0.0.1, 10.x.x.x)
        let addr_str = format!("{}:443", host);
        match addr_str.to_socket_addrs() {
            Ok(addrs) => {
                for addr in addrs {
                    if is_internal_ip(&addr.ip()) {
                        return Err(format!(
                            "Host '{}' resolves to an internal IP address — blocked for security",
                            host
                        ));
                    }
                }
            }
            Err(_) => {
                return Err(format!("Could not resolve host '{}'", host));
            }
        }
    }

    let mut api_key = String::new();
    if !connector.credential_key_ref.is_empty() {
        api_key = key_store::retrieve_key(&connector.credential_key_ref)
            .await
            .unwrap_or_default();
    }

    let client = Client::builder().build().map_err(|e| e.to_string())?;

    let method_obj = Method::from_bytes(method.to_uppercase().as_bytes())
        .map_err(|_| "Invalid HTTP method".to_string())?;

    let mut req = client.request(method_obj.clone(), url.clone());

    if let Ok(headers) = serde_json::from_str::<serde_json::Value>(&connector.headers_json) {
        if let Some(obj) = headers.as_object() {
            for (k, v) in obj {
                if let Some(vs) = v.as_str() {
                    req = req.header(k, vs);
                }
            }
        }
    }

    match connector.auth_type.as_str() {
        "bearer" => {
            req = req.bearer_auth(&api_key);
        }
        "basic" => {
            req = req.basic_auth(&api_key, None::<&str>);
        }
        "header" => {
            req = req.header("Authorization", &api_key);
        }
        _ => {}
    }

    if method_obj == Method::POST || method_obj == Method::PUT || method_obj == Method::PATCH {
        if !payload_json.is_empty() {
            req = req.header("Content-Type", "application/json");
            req = req.body(payload_json.clone());
        }
    }

    let mut res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16() as i64;

    let mut text_bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        text_bytes.extend_from_slice(&chunk);
        if text_bytes.len() > 1_048_576 {
            return Err("Response too large (>1MB) — truncated for safety".to_string());
        }
    }
    let text = String::from_utf8(text_bytes).unwrap_or_else(|_| "[Invalid UTF-8]".to_string());

    let call_id = Uuid::new_v4().to_string();
    let called_at = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO connector_calls (id, connector_id, method, path, payload_json, response_status, response_json, called_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&call_id)
    .bind(&connector_id)
    .bind(&method)
    .bind(&path)
    .bind(&payload_json)
    .bind(status)
    .bind(&text)
    .bind(&called_at)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ConnectorCallResult {
        id: call_id,
        connector_id,
        method,
        path,
        payload_json,
        response_status: status,
        response_json: text,
        called_at,
    })
}
