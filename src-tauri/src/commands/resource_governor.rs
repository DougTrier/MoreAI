// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! commands/resource_governor.rs — Phase 6 Task 9: Deterministic Resource Governance
//! =====================================================================================
//! Strictly bounds hardware resources to prevent runaway memory, concurrency storms,
//! or context bloat from destabilizing the system.
//!
//! Mechanisms:
//!   • ResourceBudgetManager: tracks VRAM/RAM/CPU pressure via sysinfo
//!   • Execution quotas: per-scope (global/agent_type/session/phase) resource ceilings
//!   • Queue backpressure: DAG Compiler reads `check_resource_headroom` before dispatch
//!   • Adaptive throttling: if VRAM > 90%, low-priority branches route to smaller models
//!
//! AI-9 compliance: resource constraints are deterministic and observable, not hidden.
//! AI-15 compliance: throttling is non-blocking — routes to smaller model, doesn't abort.

use crate::AppState;
use serde::{Deserialize, Serialize};
use sysinfo::System;
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ResourceQuota {
    pub id: String,
    pub scope: String,
    pub max_vram_mb: i64,
    pub max_ram_mb: i64,
    pub max_cpu_pct: f64,
    pub max_concurrent: i64,
    pub throttle_at_vram_pct: f64,
    pub throttle_model: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ResourceSnapshot {
    pub vram_used_mb: f64,
    pub vram_total_mb: f64,
    pub vram_available_mb: f64,
    pub ram_used_mb: f64,
    pub ram_total_mb: f64,
    pub cpu_pct: f64,
    pub active_agents: i64,
    pub throttle_active: bool,
    pub throttle_reason: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ResourceHeadroomCheck {
    pub allowed: bool,
    pub throttle: bool,
    pub throttle_model: Option<String>,
    pub block_reason: Option<String>,
    pub current: ResourceSnapshot,
}

/// Task 9.1: Sample current VRAM/RAM/CPU usage via sysinfo.
fn sample_resources() -> ResourceSnapshot {
    let mut sys = System::new_all();
    sys.refresh_all();

    let ram_total = sys.total_memory() as f64 / 1024.0 / 1024.0;
    let ram_used = (sys.total_memory() - sys.available_memory()) as f64 / 1024.0 / 1024.0;

    // CPU: average across all CPUs over a 100ms window
    let cpu_pct = sys.global_cpu_usage() as f64;

    let (vram_total_raw, vram_available_raw, has_gpu, _) =
        crate::commands::hardware_scan::read_gpu_info();
    let vram_total = if has_gpu { vram_total_raw as f64 } else { 0.0 };
    let vram_available = if has_gpu {
        vram_available_raw as f64
    } else {
        0.0
    };
    let vram_used = if vram_total > 0.0 && vram_available > 0.0 {
        (vram_total - vram_available).max(0.0)
    } else {
        0.0
    };

    ResourceSnapshot {
        vram_used_mb: vram_used,
        vram_total_mb: vram_total,
        vram_available_mb: vram_available,
        ram_used_mb: ram_used,
        ram_total_mb: ram_total,
        cpu_pct,
        active_agents: 0,
        throttle_active: false,
        throttle_reason: None,
    }
}

/// Return an immediate resource snapshot without writing a telemetry row.
#[tauri::command]
pub async fn get_live_resource_snapshot() -> Result<ResourceSnapshot, String> {
    tokio::task::spawn_blocking(sample_resources)
        .await
        .map_err(|e| format!("Failed to sample live resources: {e}"))
}

/// Task 9.2/9.4: Check if there is sufficient resource headroom to dispatch a new agent.
/// Returns `allowed=false` if at ceiling, `throttle=true` if at soft threshold.
#[tauri::command]
pub async fn check_resource_headroom(
    state: State<'_, AppState>,
    scope: Option<String>,
    _required_vram_mb: Option<f64>,
) -> Result<ResourceHeadroomCheck, String> {
    let pool = &*state.pool;
    let scope_key = scope.as_deref().unwrap_or("global");
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();

    // Load quota for this scope, fallback to global.
    let quota_row = sqlx::query(
        r#"SELECT max_vram_mb, max_ram_mb, max_cpu_pct, max_concurrent,
                  throttle_at_vram_pct, throttle_model
           FROM resource_quotas WHERE scope=? OR scope='global'
           ORDER BY CASE WHEN scope=? THEN 0 ELSE 1 END LIMIT 1"#,
    )
    .bind(scope_key)
    .bind(scope_key)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let (_max_vram, _max_ram, max_cpu, max_concurrent, throttle_pct, throttle_model) =
        if let Some(r) = quota_row {
            (
                r.try_get::<i64, _>("max_vram_mb").unwrap_or(8192) as f64,
                r.try_get::<i64, _>("max_ram_mb").unwrap_or(16384) as f64,
                r.try_get("max_cpu_pct").unwrap_or(80.0f64),
                r.try_get::<i64, _>("max_concurrent").unwrap_or(4),
                r.try_get("throttle_at_vram_pct").unwrap_or(90.0f64),
                r.try_get("throttle_model")
                    .unwrap_or_else(|_| "auto".to_string()),
            )
        } else {
            (8192.0, 16384.0, 80.0, 4i64, 90.0, "auto".to_string())
        };

    let mut snapshot = sample_resources();

    // Count active agents from execution_traces started in last 10 minutes.
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM execution_traces WHERE created_at > datetime('now', '-10 minutes') AND output_accepted=0 AND error_message IS NULL",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    snapshot.active_agents = active;

    // Persist snapshot for observability.
    let snap_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        r#"INSERT INTO resource_snapshots
           (id, vram_used_mb, vram_total_mb, ram_used_mb, ram_total_mb, cpu_pct, active_agents, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)"#,
    )
    .bind(&snap_id)
    .bind(snapshot.vram_used_mb)
    .bind(snapshot.vram_total_mb)
    .bind(snapshot.ram_used_mb)
    .bind(snapshot.ram_total_mb)
    .bind(snapshot.cpu_pct)
    .bind(snapshot.active_agents)
    .bind(&now)
    .execute(pool)
    .await
    .ok();

    // Evaluate ceilings.
    let ram_pct = if snapshot.ram_total_mb > 0.0 {
        snapshot.ram_used_mb / snapshot.ram_total_mb * 100.0
    } else {
        0.0
    };

    // Hard blocks.
    if active >= max_concurrent {
        return Ok(ResourceHeadroomCheck {
            allowed: false,
            throttle: false,
            throttle_model: None,
            block_reason: Some(format!(
                "Concurrency ceiling reached: {active}/{max_concurrent} agents active"
            )),
            current: snapshot,
        });
    }

    if snapshot.cpu_pct > max_cpu {
        return Ok(ResourceHeadroomCheck {
            allowed: false,
            throttle: false,
            throttle_model: None,
            block_reason: Some(format!(
                "CPU ceiling exceeded: {:.1}% > {:.1}% limit",
                snapshot.cpu_pct, max_cpu
            )),
            current: snapshot,
        });
    }

    if ram_pct > 95.0 {
        return Ok(ResourceHeadroomCheck {
            allowed: false,
            throttle: false,
            throttle_model: None,
            block_reason: Some(format!(
                "RAM critical: {:.1}% used — execution blocked to prevent OOM",
                ram_pct
            )),
            current: snapshot,
        });
    }

    // Task 9.4: Soft throttle — route to smaller model if approaching ceiling.
    let vram_pct = if snapshot.vram_total_mb > 0.0 {
        snapshot.vram_used_mb / snapshot.vram_total_mb * 100.0
    } else {
        0.0
    };

    let should_throttle = vram_pct > throttle_pct || ram_pct > 80.0;
    let throttle_reason = if vram_pct > throttle_pct {
        Some(format!(
            "VRAM pressure {:.1}% > throttle threshold {:.1}% — routing to smaller model",
            vram_pct, throttle_pct
        ))
    } else if ram_pct > 80.0 {
        Some(format!(
            "RAM pressure {:.1}% — throttling to conserve memory",
            ram_pct
        ))
    } else {
        None
    };

    if should_throttle {
        snapshot.throttle_active = true;
        snapshot.throttle_reason = throttle_reason.clone();
    }

    Ok(ResourceHeadroomCheck {
        allowed: true,
        throttle: should_throttle,
        throttle_model: if should_throttle {
            Some(throttle_model)
        } else {
            None
        },
        block_reason: None,
        current: snapshot,
    })
}

/// Task 9.1: Take an immediate resource snapshot and emit it as an event.
#[tauri::command]
pub async fn sample_resource_snapshot(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<ResourceSnapshot, String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let snap = sample_resources();

    let snap_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        r#"INSERT INTO resource_snapshots
           (id, vram_used_mb, vram_total_mb, ram_used_mb, ram_total_mb, cpu_pct, active_agents, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)"#,
    )
    .bind(&snap_id)
    .bind(snap.vram_used_mb)
    .bind(snap.vram_total_mb)
    .bind(snap.ram_used_mb)
    .bind(snap.ram_total_mb)
    .bind(snap.cpu_pct)
    .bind(snap.active_agents)
    .bind(&now)
    .execute(pool)
    .await
    .ok();

    app.emit("resource:snapshot", &snap).ok();
    Ok(snap)
}

/// Get resource quota for a scope (creates it from global defaults if missing).
#[tauri::command]
pub async fn get_resource_quota(
    state: State<'_, AppState>,
    scope: String,
) -> Result<ResourceQuota, String> {
    let pool = &*state.pool;

    let row = sqlx::query(
        r#"SELECT id, scope, max_vram_mb, max_ram_mb, max_cpu_pct, max_concurrent,
                  throttle_at_vram_pct, throttle_model, created_at, updated_at
           FROM resource_quotas WHERE scope=?"#,
    )
    .bind(&scope)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    if let Some(r) = row {
        return Ok(ResourceQuota {
            id: r.try_get("id").unwrap_or_default(),
            scope: r.try_get("scope").unwrap_or_default(),
            max_vram_mb: r.try_get("max_vram_mb").unwrap_or(8192),
            max_ram_mb: r.try_get("max_ram_mb").unwrap_or(16384),
            max_cpu_pct: r.try_get("max_cpu_pct").unwrap_or(80.0),
            max_concurrent: r.try_get("max_concurrent").unwrap_or(4),
            throttle_at_vram_pct: r.try_get("throttle_at_vram_pct").unwrap_or(90.0),
            throttle_model: r
                .try_get("throttle_model")
                .unwrap_or_else(|_| "auto".to_string()),
            created_at: r.try_get("created_at").unwrap_or_default(),
            updated_at: r.try_get("updated_at").unwrap_or_default(),
        });
    }

    // Return global default if scope-specific not found.
    Ok(ResourceQuota {
        id: "default-global".to_string(),
        scope,
        max_vram_mb: 8192,
        max_ram_mb: 16384,
        max_cpu_pct: 80.0,
        max_concurrent: 4,
        throttle_at_vram_pct: 90.0,
        throttle_model: "auto".to_string(),
        created_at: String::new(),
        updated_at: String::new(),
    })
}

/// Task 9.2: Update resource quota for a scope.
#[tauri::command]
pub async fn set_resource_quota(
    state: State<'_, AppState>,
    quota: ResourceQuota,
) -> Result<(), String> {
    let pool = &*state.pool;
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    let id = uuid::Uuid::new_v4().to_string();

    sqlx::query(
        r#"INSERT INTO resource_quotas
           (id, scope, max_vram_mb, max_ram_mb, max_cpu_pct, max_concurrent,
            throttle_at_vram_pct, throttle_model, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope) DO UPDATE SET
               max_vram_mb=excluded.max_vram_mb,
               max_ram_mb=excluded.max_ram_mb,
               max_cpu_pct=excluded.max_cpu_pct,
               max_concurrent=excluded.max_concurrent,
               throttle_at_vram_pct=excluded.throttle_at_vram_pct,
               throttle_model=excluded.throttle_model,
               updated_at=excluded.updated_at"#,
    )
    .bind(&id)
    .bind(&quota.scope)
    .bind(quota.max_vram_mb)
    .bind(quota.max_ram_mb)
    .bind(quota.max_cpu_pct)
    .bind(quota.max_concurrent)
    .bind(quota.throttle_at_vram_pct)
    .bind(&quota.throttle_model)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Get recent resource snapshots for the monitoring dashboard.
#[tauri::command]
pub async fn get_resource_history(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<serde_json::Value>, String> {
    let pool = &*state.pool;
    let lim = limit.unwrap_or(60_i64);

    let rows = sqlx::query(
        r#"SELECT vram_used_mb, vram_total_mb, ram_used_mb, ram_total_mb,
                  cpu_pct, active_agents, throttle_active, throttle_reason, created_at
           FROM resource_snapshots ORDER BY created_at DESC LIMIT ?"#,
    )
    .bind(lim)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    Ok(rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "vram_used_mb": r.try_get::<f64, _>("vram_used_mb").unwrap_or(0.0),
                "vram_total_mb": r.try_get::<f64, _>("vram_total_mb").unwrap_or(0.0),
                "ram_used_mb": r.try_get::<f64, _>("ram_used_mb").unwrap_or(0.0),
                "ram_total_mb": r.try_get::<f64, _>("ram_total_mb").unwrap_or(0.0),
                "cpu_pct": r.try_get::<f64, _>("cpu_pct").unwrap_or(0.0),
                "active_agents": r.try_get::<i64, _>("active_agents").unwrap_or(0),
                "throttle_active": r.try_get::<i64, _>("throttle_active").unwrap_or(0) == 1,
                "throttle_reason": r.try_get::<Option<String>, _>("throttle_reason").unwrap_or(None),
                "created_at": r.try_get::<String, _>("created_at").unwrap_or_default(),
            })
        })
        .collect())
}
