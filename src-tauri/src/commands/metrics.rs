use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TimeBucket {
    pub time_label: String,
    pub total: i64,
    pub success: i64,
    pub error: i64,
    pub blocked: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SourceBreakdown {
    pub source_class: String,
    pub count: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LatencyStats {
    pub p50: f64,
    pub p95: f64,
    pub p99: f64,
    pub max: f64,
    pub history: Vec<f64>, // For the chart
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModelStat {
    pub model_id: String,
    pub executions: i64,
    pub success_rate: f64,
    pub avg_latency: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StatusStat {
    pub status: String,
    pub count: i64,
    pub percentage: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ExecutionRow {
    pub id: String,
    pub time: String,
    pub session_id: String,
    pub model_id: String,
    pub source_class: String,
    pub status: String,
    pub latency_ms: Option<i64>,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub context_bytes: i64,
    pub retries: i64,
    pub boundary_decision: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct P2pPeerStat {
    pub peer_id: String,
    pub peer_name: String,
    pub requests: i64,
    pub tokens_est: i64,
    pub blocked_attempts: i64,
    pub rate_limit_hits: i64,
    pub revocations: i64,
    pub last_success_ts: Option<String>,
    pub last_failure_reason: Option<String>,
    pub cost_tier: String,
    pub shareable: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MetricsDashboardData {
    pub total_executions: i64,
    pub success_rate: f64,
    pub avg_latency_ms: f64,
    pub total_tokens_est: i64,

    pub executions_over_time: Vec<TimeBucket>,
    pub source_class_breakdown: Vec<SourceBreakdown>,
    pub latency_stats: LatencyStats,
    pub top_models: Vec<ModelStat>,
    pub status_breakdown: Vec<StatusStat>,
    pub recent_executions: Vec<ExecutionRow>,
    pub p2p_usage: Vec<P2pPeerStat>,
}

#[tauri::command]
pub async fn get_metrics_dashboard(
    state: State<'_, AppState>,
) -> Result<MetricsDashboardData, String> {
    // 1. Overall KPIs
    let total_row = sqlx::query(
        "SELECT 
            COUNT(*) as total,
            SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_count,
            AVG(latency_ms) as avg_latency,
            SUM(token_estimate_in + token_estimate_out) as total_tokens
         FROM execution_metrics",
    )
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let total: i64 = total_row.get("total");
    let success_count: i64 = total_row.get("success_count");
    let success_rate = if total > 0 {
        (success_count as f64 / total as f64) * 100.0
    } else {
        0.0
    };
    let avg_latency_i64: Option<i64> = total_row.try_get("avg_latency").unwrap_or(Some(0));
    let avg_latency = avg_latency_i64.unwrap_or(0) as f64;
    let total_tokens_est: i64 = total_row
        .try_get("total_tokens")
        .unwrap_or(Some(0))
        .unwrap_or(0);

    // 2. Executions over time
    let time_rows = sqlx::query(
        "SELECT 
            substr(start_ts, 1, 13) as time_label,
            COUNT(*) as total,
            SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success,
            SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error,
            SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) as blocked
         FROM execution_metrics
         GROUP BY substr(start_ts, 1, 13)
         ORDER BY time_label ASC
         LIMIT 24",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut executions_over_time = Vec::new();
    for row in time_rows {
        executions_over_time.push(TimeBucket {
            time_label: row.try_get("time_label").unwrap_or_default(),
            total: row.try_get("total").unwrap_or(0),
            success: row.try_get("success").unwrap_or(0),
            error: row.try_get("error").unwrap_or(0),
            blocked: row.try_get("blocked").unwrap_or(0),
        });
    }

    // 3. Source Class Breakdown
    let source_rows = sqlx::query!(
        "SELECT source_class, COUNT(*) as count 
         FROM execution_metrics 
         GROUP BY source_class 
         ORDER BY count DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut source_class_breakdown = Vec::new();
    for row in source_rows {
        source_class_breakdown.push(SourceBreakdown {
            source_class: row.source_class,
            count: row.count as i64,
        });
    }

    // 4. Latency Stats (simplified without real percentiles in sqlite)
    // We fetch all latencies, sort them in rust and calculate
    let latency_rows =
        sqlx::query!("SELECT latency_ms FROM execution_metrics WHERE latency_ms IS NOT NULL")
            .fetch_all(&*state.pool)
            .await
            .map_err(|e| e.to_string())?;

    let mut latencies: Vec<f64> = latency_rows
        .into_iter()
        .filter_map(|r| r.latency_ms.map(|v| v as f64))
        .collect();
    latencies.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));

    let p50 = if latencies.is_empty() {
        0.0
    } else {
        latencies[(latencies.len() as f64 * 0.50) as usize]
    };
    let p95 = if latencies.is_empty() {
        0.0
    } else {
        latencies[(latencies.len() as f64 * 0.95) as usize]
    };
    let p99 = if latencies.is_empty() {
        0.0
    } else {
        latencies[(latencies.len() as f64 * 0.99) as usize]
    };
    let max = latencies.last().copied().unwrap_or(0.0);

    // Decimate for chart (take up to 100 points)
    let step = if latencies.len() > 100 {
        latencies.len() / 100
    } else {
        1
    };
    let history: Vec<f64> = latencies.iter().step_by(step).copied().collect();

    let latency_stats = LatencyStats {
        p50,
        p95,
        p99,
        max,
        history,
    };

    // 5. Top Models
    let model_rows = sqlx::query(
        "SELECT 
            m.model_name as name, 
            COUNT(e.id) as executions,
            SUM(CASE WHEN e.status = 'success' THEN 1 ELSE 0 END) as success_count,
            AVG(e.latency_ms) as avg_latency
         FROM execution_metrics e
         JOIN models m ON e.model_id = m.id
         GROUP BY e.model_id
         ORDER BY executions DESC
         LIMIT 5",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut top_models = Vec::new();
    for row in model_rows {
        let execs: i64 = row.try_get("executions").unwrap_or(0);
        let succ: i64 = row.try_get("success_count").unwrap_or(0);
        let rate = if execs > 0 {
            (succ as f64 / execs as f64) * 100.0
        } else {
            0.0
        };
        let al_i64: Option<i64> = row.try_get("avg_latency").unwrap_or(Some(0));
        top_models.push(ModelStat {
            model_id: row.try_get("name").unwrap_or_default(),
            executions: execs,
            success_rate: rate,
            avg_latency: al_i64.unwrap_or(0) as f64,
        });
    }

    // 6. Status Breakdown
    let status_rows = sqlx::query!(
        "SELECT status, COUNT(*) as count 
         FROM execution_metrics 
         GROUP BY status 
         ORDER BY count DESC"
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut status_breakdown = Vec::new();
    for row in status_rows {
        status_breakdown.push(StatusStat {
            status: row.status,
            count: row.count as i64,
            percentage: if total > 0 {
                (row.count as f64 / total as f64) * 100.0
            } else {
                0.0
            },
        });
    }

    // 7. Recent Executions
    let recent_rows = sqlx::query!(
        "SELECT e.id, e.start_ts, e.session_id, m.model_name, e.source_class, e.status, e.latency_ms, e.token_estimate_in, e.token_estimate_out, e.context_bytes, e.retry_count, e.boundary_decision
         FROM execution_metrics e
         JOIN models m ON e.model_id = m.id
         ORDER BY e.start_ts DESC
         LIMIT 20"
    ).fetch_all(&*state.pool).await.map_err(|e| e.to_string())?;

    let mut recent_executions = Vec::new();
    for row in recent_rows {
        recent_executions.push(ExecutionRow {
            id: row.id,
            time: row.start_ts,
            session_id: row.session_id,
            model_id: row.model_name,
            source_class: row.source_class,
            status: row.status,
            latency_ms: row.latency_ms,
            tokens_in: row.token_estimate_in.unwrap_or(0),
            tokens_out: row.token_estimate_out.unwrap_or(0),
            context_bytes: row.context_bytes.unwrap_or(0),
            retries: row.retry_count.unwrap_or(0),
            boundary_decision: row.boundary_decision,
        });
    }

    // 8. P2P Usage
    let p2p_rows = sqlx::query(
        "SELECT 
            m.id as peer_id,
            m.display_name as peer_name,
            m.cost_tier,
            m.shareable,
            (SELECT COUNT(*) FROM execution_metrics e WHERE e.model_id = m.id) as requests,
            (SELECT SUM(token_estimate_in + token_estimate_out) FROM execution_metrics e WHERE e.model_id = m.id) as tokens_est,
            (SELECT COUNT(*) FROM execution_metrics e WHERE e.model_id = m.id AND e.status = 'blocked') as blocked_attempts,
            (SELECT COUNT(*) FROM execution_metrics e WHERE e.model_id = m.id AND (e.status = 'rate_limit' OR e.error_code = '429')) as rate_limit_hits,
            (CASE WHEN m.enabled = 0 THEN 1 ELSE 0 END) as revocations,
            (SELECT MAX(start_ts) FROM execution_metrics e WHERE e.model_id = m.id AND e.status = 'success') as last_success_ts,
            (SELECT error_code FROM execution_metrics e WHERE e.model_id = m.id AND e.status = 'error' ORDER BY start_ts DESC LIMIT 1) as last_failure_reason
         FROM models m
         WHERE m.source_class LIKE '%bridge%' OR m.source_class LIKE '%p2p%'"
    ).fetch_all(&*state.pool).await.map_err(|e| e.to_string())?;

    let mut p2p_usage = Vec::new();
    for row in p2p_rows {
        p2p_usage.push(P2pPeerStat {
            peer_id: row.try_get("peer_id").unwrap_or_default(),
            peer_name: row.try_get("peer_name").unwrap_or_default(),
            requests: row
                .try_get::<Option<i64>, _>("requests")
                .unwrap_or(Some(0))
                .unwrap_or(0),
            tokens_est: row
                .try_get::<Option<i64>, _>("tokens_est")
                .unwrap_or(Some(0))
                .unwrap_or(0),
            blocked_attempts: row
                .try_get::<Option<i64>, _>("blocked_attempts")
                .unwrap_or(Some(0))
                .unwrap_or(0),
            rate_limit_hits: row
                .try_get::<Option<i64>, _>("rate_limit_hits")
                .unwrap_or(Some(0))
                .unwrap_or(0),
            revocations: row
                .try_get::<Option<i64>, _>("revocations")
                .unwrap_or(Some(0))
                .unwrap_or(0),
            last_success_ts: row.try_get("last_success_ts").unwrap_or(None),
            last_failure_reason: row.try_get("last_failure_reason").unwrap_or(None),
            cost_tier: row
                .try_get("cost_tier")
                .unwrap_or_else(|_| "free".to_string()),
            shareable: row
                .try_get::<Option<i64>, _>("shareable")
                .unwrap_or(Some(0))
                .unwrap_or(0)
                != 0,
        });
    }

    Ok(MetricsDashboardData {
        total_executions: total,
        success_rate,
        avg_latency_ms: avg_latency,
        total_tokens_est,
        executions_over_time,
        source_class_breakdown,
        latency_stats,
        top_models,
        status_breakdown,
        recent_executions,
        p2p_usage,
    })
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModelIntelligence {
    pub model_id: String,
    pub model_name: String,
    pub source_class: String,
    pub health_status: Option<String>,
    pub last_latency_ms: Option<i64>,

    pub total_executions: i64,
    pub success_rate: f64,
    pub error_rate: f64,
    pub blocked_rate: f64,
    pub retry_rate: f64,
    pub avg_latency_ms: f64,
    pub throughput_tokens_sec: f64,

    pub performance_score: f64,
    pub reliability_score: f64,
    pub locality_score: f64,
    pub cost_score: f64,
    pub total_score: f64,
}

#[tauri::command]
pub async fn get_model_intelligence(
    state: State<'_, AppState>,
) -> Result<Vec<ModelIntelligence>, String> {
    let rows = sqlx::query(
        "SELECT 
            m.id as model_id,
            m.model_name,
            m.source_class,
            m.health_status,
            m.last_latency_ms,
            COUNT(e.id) as total_executions,
            SUM(CASE WHEN e.status = 'success' THEN 1 ELSE 0 END) as success_count,
            SUM(CASE WHEN e.status = 'error' THEN 1 ELSE 0 END) as error_count,
            SUM(CASE WHEN e.status = 'blocked' THEN 1 ELSE 0 END) as blocked_count,
            SUM(e.retry_count) as total_retries,
            AVG(e.latency_ms) as avg_latency,
            SUM(e.token_estimate_in + e.token_estimate_out) as total_tokens
         FROM models m
         LEFT JOIN execution_metrics e ON m.id = e.model_id
         GROUP BY m.id",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    use sqlx::Row;
    let mut intelligence_list = Vec::new();

    for row in rows {
        let model_id: String = row.try_get("model_id").unwrap_or_default();
        let model_name: String = row.try_get("model_name").unwrap_or_default();
        let source_class: String = row.try_get("source_class").unwrap_or_default();
        let health_status: Option<String> = row.try_get("health_status").unwrap_or(None);
        let last_latency_ms: Option<i64> = row.try_get("last_latency_ms").unwrap_or(None);

        let total: i64 = row.try_get("total_executions").unwrap_or(0);
        let success: i64 = row.try_get("success_count").unwrap_or(0);
        let error: i64 = row.try_get("error_count").unwrap_or(0);
        let blocked: i64 = row.try_get("blocked_count").unwrap_or(0);
        let retries: i64 = row.try_get("total_retries").unwrap_or(0);

        let al_i64: Option<i64> = row.try_get("avg_latency").unwrap_or(Some(0));

        // For bridge nodes, heavily weight the real-time health latency over historical avg
        let avg_latency = if source_class == "bridge_node" && last_latency_ms.is_some() {
            let hl = last_latency_ms.unwrap_or(0) as f64;
            if al_i64.unwrap_or(0) > 0 {
                (al_i64.unwrap_or(0) as f64 * 0.3) + (hl * 0.7) // 70% weight to current live ping
            } else {
                hl
            }
        } else if al_i64.unwrap_or(0) > 0 {
            al_i64.unwrap_or(0) as f64
        } else {
            0.0
        };

        let total_tokens: i64 = row.try_get("total_tokens").unwrap_or(0);

        let success_rate = if total > 0 {
            (success as f64 / total as f64) * 100.0
        } else {
            0.0
        };
        let error_rate = if total > 0 {
            (error as f64 / total as f64) * 100.0
        } else {
            0.0
        };
        let blocked_rate = if total > 0 {
            (blocked as f64 / total as f64) * 100.0
        } else {
            0.0
        };
        let retry_rate = if total > 0 {
            (retries as f64 / total as f64) * 100.0
        } else {
            0.0
        };

        let throughput_tokens_sec = if avg_latency > 0.0 {
            (total_tokens as f64) / (avg_latency / 1000.0)
        } else {
            0.0
        };

        // Score formulas (v1)
        // Reliability: Starts at 100, drops by error_rate and retry_rate. Blocked is neutral (governance working).
        let reliability_score = (100.0 - error_rate - (retry_rate * 0.5)).clamp(0.0, 100.0);

        // Performance: 100 for very fast (< 500ms), 0 for > 10s. Bonus for throughput.
        let latency_score = if avg_latency == 0.0 {
            0.0
        } else {
            (100.0 - (avg_latency / 100.0)).clamp(0.0, 100.0)
        };
        let tps_score = (throughput_tokens_sec / 10.0).clamp(0.0, 100.0); // e.g. 1000 tps = 100
        let performance_score = (latency_score * 0.6 + tps_score * 0.4).clamp(0.0, 100.0);

        // Locality: 100 for local, 0 for online. (Data boundary friendly)
        let locality_score = match source_class.as_str() {
            "local_llm" => 100.0,
            "bridge_node" => 50.0,
            "headless_agent" => 50.0, // Could be local or cloud
            "local_api" => 100.0,
            _ => 0.0, // online_api
        };

        // Cost: 100 for free, 0 for paid. Assume local is free.
        let cost_score = match source_class.as_str() {
            "local_llm" => 100.0,
            "local_api" => 100.0,
            "bridge_node" => 80.0, // Usually free p2p
            _ => 0.0,
        };

        // Total weighted score
        // Only give scores if there is enough data, OR if it's a bridge node with health status
        let mut total_score = if total == 0 && source_class != "bridge_node" {
            0.0
        } else {
            (reliability_score * 0.4)
                + (performance_score * 0.3)
                + (locality_score * 0.2)
                + (cost_score * 0.1)
        };

        // Apply Bridge Health modifiers
        if source_class == "bridge_node" {
            if let Some(status) = &health_status {
                match status.as_str() {
                    "online" => { /* normal score */ }
                    "degraded" => {
                        total_score *= 0.5;
                    } // Penalty
                    _ => {
                        total_score = 0.0;
                    } // offline, auth_failed, cert_mismatch
                }
            } else {
                total_score = 0.0; // No health data yet -> do not recommend
            }
        }

        intelligence_list.push(ModelIntelligence {
            model_id,
            model_name,
            source_class,
            health_status,
            last_latency_ms,
            total_executions: total,
            success_rate,
            error_rate,
            blocked_rate,
            retry_rate,
            avg_latency_ms: avg_latency,
            throughput_tokens_sec,
            performance_score,
            reliability_score,
            locality_score,
            cost_score,
            total_score,
        });
    }

    // Sort by total score descending
    intelligence_list.sort_by(|a, b| {
        b.total_score
            .partial_cmp(&a.total_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    Ok(intelligence_list)
}
