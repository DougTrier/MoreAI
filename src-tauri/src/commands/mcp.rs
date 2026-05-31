// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/mcp.rs — Phase 19B MCP Server Integration
//! ====================================================
//! MCP Host mode: your agents call 2,000+ community MCP servers (PostgreSQL,
//! GitHub, Slack, filesystem, web search, etc.). Each connection is stored in
//! the mcp_connections table and governed by a per-connection tool allow-list.
//!
//! Transport: JSON-RPC 2.0 over HTTP POST (Streamable HTTP Transport, MCP 2024-11-05+).
//! Auth: none / Bearer token / x-api-key header.

use serde::{Deserialize, Serialize};

use crate::AppState;

// ── Data structures ───────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct McpConnection {
    pub id: String,
    pub name: String,
    pub url: String,
    pub auth_type: String,
    pub auth_token: Option<String>,
    pub allowed_tools: String,
    pub active: bool,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct McpTool {
    pub name: String,
    pub description: Option<String>,
    pub input_schema: Option<serde_json::Value>,
}

#[derive(Serialize)]
pub struct McpTestResult {
    pub reachable: bool,
    pub server_name: Option<String>,
    pub server_ver: Option<String>,
    pub tool_count: Option<usize>,
    pub latency_ms: u64,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct McpCallResult {
    pub content: serde_json::Value,
    pub is_error: bool,
}

// ── JSON-RPC helper ───────────────────────────────────────────────────────────

struct McpClient {
    url: String,
    auth_type: String,
    auth_token: Option<String>,
    client: reqwest::Client,
}

impl McpClient {
    fn new(url: &str, auth_type: &str, auth_token: Option<&str>) -> Self {
        McpClient {
            url: url.to_string(),
            auth_type: auth_type.to_string(),
            auth_token: auth_token.map(str::to_string),
            client: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .build()
                .unwrap_or_default(),
        }
    }

    async fn rpc(
        &self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let body = serde_json::json!({
            "jsonrpc": "2.0",
            "id": uuid::Uuid::new_v4().to_string(),
            "method": method,
            "params": params
        });

        let mut req = self.client.post(&self.url).json(&body);

        match self.auth_type.as_str() {
            "bearer" => {
                if let Some(tok) = &self.auth_token {
                    req = req.header("Authorization", format!("Bearer {}", tok));
                }
            }
            "api_key" => {
                if let Some(tok) = &self.auth_token {
                    req = req.header("x-api-key", tok.as_str());
                }
            }
            _ => {}
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("MCP request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }

        let json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid JSON response: {e}"))?;

        if let Some(err) = json.get("error") {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("MCP error");
            return Err(msg.to_string());
        }

        Ok(json
            .get("result")
            .cloned()
            .unwrap_or(serde_json::Value::Null))
    }

    async fn initialize(&self) -> Result<serde_json::Value, String> {
        self.rpc(
            "initialize",
            serde_json::json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "More AI", "version": "0.1.0" }
            }),
        )
        .await
    }

    async fn tools_list(&self) -> Result<Vec<McpTool>, String> {
        let result = self.rpc("tools/list", serde_json::json!({})).await?;
        let arr = result
            .get("tools")
            .and_then(|t| t.as_array())
            .cloned()
            .unwrap_or_default();

        Ok(arr
            .into_iter()
            .map(|t| McpTool {
                name: t
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                description: t
                    .get("description")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                input_schema: t.get("inputSchema").cloned(),
            })
            .collect())
    }

    async fn tools_call(
        &self,
        tool_name: &str,
        arguments: serde_json::Value,
    ) -> Result<McpCallResult, String> {
        let result = self
            .rpc(
                "tools/call",
                serde_json::json!({
                    "name": tool_name,
                    "arguments": arguments
                }),
            )
            .await?;

        let is_error = result
            .get("isError")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        Ok(McpCallResult {
            content: result,
            is_error,
        })
    }
}

// ── Commands — Connection Registry ───────────────────────────────────────────

#[tauri::command]
pub async fn list_mcp_connections(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<McpConnection>, String> {
    let pool = &*state.pool;
    let rows = sqlx::query(
        "SELECT id, name, url, auth_type, auth_token, allowed_tools, active, created_at
         FROM mcp_connections ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            use sqlx::Row;
            McpConnection {
                id: r.get("id"),
                name: r.get("name"),
                url: r.get("url"),
                auth_type: r.get("auth_type"),
                auth_token: r.get("auth_token"),
                allowed_tools: r.get("allowed_tools"),
                active: r.get::<i64, _>("active") != 0,
                created_at: r.get("created_at"),
            }
        })
        .collect())
}

#[tauri::command]
pub async fn add_mcp_connection(
    state: tauri::State<'_, AppState>,
    name: String,
    url: String,
    auth_type: String,
    auth_token: Option<String>,
    allowed_tools: Vec<String>,
) -> Result<McpConnection, String> {
    let pool = &*state.pool;
    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let tools_json = serde_json::to_string(&allowed_tools).unwrap_or_else(|_| "[]".to_string());

    sqlx::query(
        "INSERT INTO mcp_connections (id, name, url, auth_type, auth_token, allowed_tools, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)"
    )
    .bind(&id).bind(&name).bind(&url).bind(&auth_type).bind(&auth_token)
    .bind(&tools_json).bind(&now)
    .execute(pool).await.map_err(|e| e.to_string())?;

    Ok(McpConnection {
        id,
        name,
        url,
        auth_type,
        auth_token,
        allowed_tools: tools_json,
        active: true,
        created_at: now,
    })
}

#[tauri::command]
pub async fn remove_mcp_connection(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM mcp_connections WHERE id = ?")
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn toggle_mcp_connection(
    state: tauri::State<'_, AppState>,
    id: String,
    active: bool,
) -> Result<(), String> {
    sqlx::query("UPDATE mcp_connections SET active = ? WHERE id = ?")
        .bind(if active { 1i64 } else { 0i64 })
        .bind(&id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ── Commands — MCP Protocol ───────────────────────────────────────────────────

#[tauri::command]
pub async fn test_mcp_connection(
    url: String,
    auth_type: String,
    auth_token: Option<String>,
) -> Result<McpTestResult, String> {
    let mc = McpClient::new(&url, &auth_type, auth_token.as_deref());
    let start = std::time::Instant::now();

    match mc.initialize().await {
        Ok(info) => {
            let server_info = info.get("serverInfo");
            let server_name = server_info
                .and_then(|s| s.get("name"))
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let server_ver = server_info
                .and_then(|s| s.get("version"))
                .and_then(|v| v.as_str())
                .map(str::to_string);

            // Try to list tools to get count
            let tool_count = mc.tools_list().await.ok().map(|t| t.len());

            Ok(McpTestResult {
                reachable: true,
                server_name,
                server_ver,
                tool_count,
                latency_ms: start.elapsed().as_millis() as u64,
                error: None,
            })
        }
        Err(e) => Ok(McpTestResult {
            reachable: false,
            server_name: None,
            server_ver: None,
            tool_count: None,
            latency_ms: start.elapsed().as_millis() as u64,
            error: Some(e),
        }),
    }
}

#[tauri::command]
pub async fn list_mcp_tools(
    url: String,
    auth_type: String,
    auth_token: Option<String>,
) -> Result<Vec<McpTool>, String> {
    let mc = McpClient::new(&url, &auth_type, auth_token.as_deref());
    mc.tools_list().await
}

/// AUDIT-CRIT-003: `call_mcp_tool` now requires a `connection_id` instead of accepting
/// caller-supplied url/auth. The active connection is fetched from the DB; its
/// `allowed_tools` list is enforced before dispatching. Callers cannot bypass the
/// allow-list by supplying a different URL or a different tool name.
#[tauri::command]
pub async fn call_mcp_tool(
    state: tauri::State<'_, AppState>,
    connection_id: String,
    tool_name: String,
    arguments: serde_json::Value,
) -> Result<McpCallResult, String> {
    use sqlx::Row;
    let pool = &*state.pool;

    // 1. Fetch the registered connection — reject if not found or inactive.
    let row = sqlx::query(
        "SELECT url, auth_type, auth_token, allowed_tools, active
         FROM mcp_connections WHERE id = ?",
    )
    .bind(&connection_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("DB error fetching MCP connection: {e}"))?
    .ok_or_else(|| format!("MCP connection '{}' not found.", connection_id))?;

    let active: i64 = row.try_get("active").unwrap_or(0);
    if active == 0 {
        return Err(format!("MCP connection '{}' is not active.", connection_id));
    }

    let url: String = row.try_get("url").unwrap_or_default();
    let auth_type: String = row.try_get("auth_type").unwrap_or_default();
    let auth_token: Option<String> = row.try_get("auth_token").ok();
    let allowed_tools: String = row.try_get("allowed_tools").unwrap_or_default();

    // 2. Enforce allowed_tools — if the list is non-empty, tool_name must be in it.
    if !allowed_tools.trim().is_empty() {
        let allowed: Vec<&str> = allowed_tools.split(',').map(|s| s.trim()).collect();
        if !allowed.iter().any(|t| t.eq_ignore_ascii_case(&tool_name)) {
            return Err(format!(
                "Tool '{}' is not in the allow-list for connection '{}'. Allowed: {}",
                tool_name, connection_id, allowed_tools
            ));
        }
    }

    // 3. Call the tool using the stored credentials — not caller-supplied credentials.
    let mc = McpClient::new(&url, &auth_type, auth_token.as_deref());
    mc.tools_call(&tool_name, arguments).await
}
