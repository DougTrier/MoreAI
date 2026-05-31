// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! health.rs — Bridge Model Health Poller
//! ========================================
//! Polls enabled bridge models every 30 s. Models that are consistently
//! offline back off exponentially (up to 5 min) to avoid wasting network
//! traffic on unreachable endpoints.

use sqlx::SqlitePool;
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::time::sleep;

const BASE_INTERVAL_SECS: u64 = 30;
const MAX_INTERVAL_SECS: u64 = 300; // 5 minutes

#[derive(serde::Serialize, Clone)]
pub struct BridgeHealthUpdate {
    pub model_id: String,
    pub health_status: String,
    pub last_seen_at: Option<String>,
    pub last_latency_ms: Option<i64>,
}

pub fn start_health_poller(app_handle: AppHandle, pool: SqlitePool) {
    tokio::spawn(async move {
        // Install ring crypto provider for direct rustls usage (cert pinning, custom verifiers).
        // Reqwest manages its own TLS; this only affects rustls::ClientConfig::builder() calls here.
        let _ = rustls::crypto::ring::default_provider().install_default();

        // consecutive_failures[model_id] = count; determines next-poll delay
        let mut consecutive_failures: HashMap<String, u32> = HashMap::new();
        // skip_cycles[model_id] = remaining cycles to skip
        let mut skip_cycles: HashMap<String, u32> = HashMap::new();

        loop {
            sleep(Duration::from_secs(BASE_INTERVAL_SECS)).await;

            let models = match sqlx::query!(
                "SELECT id, endpoint_url, cert_fingerprint FROM models WHERE provider_type = 'bridge' AND enabled = 1"
            )
            .fetch_all(&pool)
            .await {
                Ok(m) => m,
                Err(_) => continue,
            };

            if models.is_empty() {
                continue;
            }

            let mut updates = Vec::new();

            for row in models {
                let id = row.id;
                let endpoint_url = row.endpoint_url;
                let cert_fingerprint = row.cert_fingerprint;

                // Backoff: decrement skip counter; skip polling if still backing off.
                let skip = skip_cycles.entry(id.clone()).or_insert(0);
                if *skip > 0 {
                    *skip -= 1;
                    continue;
                }

                let mut client_builder = reqwest::Client::builder()
                    .connect_timeout(Duration::from_secs(5))
                    .timeout(Duration::from_secs(10));

                if endpoint_url.starts_with("https://") {
                    if let Some(pinned) = cert_fingerprint.clone() {
                        let config = rustls::ClientConfig::builder()
                            .dangerous()
                            .with_custom_certificate_verifier(std::sync::Arc::new(
                                crate::tls::PinnedCertVerifier {
                                    expected_fingerprint: pinned,
                                },
                            ))
                            .with_no_client_auth();
                        client_builder = client_builder.use_preconfigured_tls(config);
                    } else {
                        // No pinned cert yet — accept any cert (self-signed bridge) but still
                        // verify the TLS handshake signature. test_model_connection pins the cert.
                        let fp = std::sync::Arc::new(std::sync::Mutex::new(None));
                        let config = rustls::ClientConfig::builder()
                            .dangerous()
                            .with_custom_certificate_verifier(std::sync::Arc::new(
                                crate::tls::ExtractCertVerifier { fingerprint: fp },
                            ))
                            .with_no_client_auth();
                        client_builder = client_builder.use_preconfigured_tls(config);
                    }
                }

                let client = match client_builder.build() {
                    Ok(c) => c,
                    Err(_) => {
                        updates.push((id.clone(), "offline".to_string(), None, None));
                        apply_backoff(&id, &mut consecutive_failures, &mut skip_cycles);
                        continue;
                    }
                };

                let health_url = if endpoint_url.ends_with("/v1/chat/completions") {
                    endpoint_url.replace("/v1/chat/completions", "/health")
                } else {
                    let mut base = endpoint_url.clone();
                    if base.ends_with('/') {
                        base.pop();
                    }
                    format!("{base}/health")
                };

                let start = std::time::Instant::now();
                let mut status = "offline".to_string();
                let mut latency: Option<i64> = None;
                let mut seen: Option<String> = None;

                match client.get(&health_url).send().await {
                    Ok(health_res) => {
                        if health_res.status().is_success() {
                            latency = Some(start.elapsed().as_millis() as i64);
                            seen = Some(chrono::Utc::now().to_rfc3339());

                            let api_key = crate::key_store::retrieve_key(&id)
                                .await
                                .unwrap_or_default();
                            let chat_url = if endpoint_url.ends_with("/v1/chat/completions") {
                                endpoint_url.clone()
                            } else {
                                let mut base = endpoint_url.clone();
                                if base.ends_with('/') {
                                    base.pop();
                                }
                                format!("{base}/v1/chat/completions")
                            };

                            match client
                                .post(&chat_url)
                                .bearer_auth(&api_key)
                                .json(&serde_json::json!({}))
                                .send()
                                .await
                            {
                                Ok(auth_res) => {
                                    if auth_res.status() == reqwest::StatusCode::UNAUTHORIZED
                                        || auth_res.status() == reqwest::StatusCode::FORBIDDEN
                                    {
                                        status = "auth_failed".to_string();
                                    } else {
                                        status = "online".to_string();
                                    }
                                }
                                Err(e) => {
                                    let msg = e.to_string();
                                    if msg.contains("certificate") || msg.contains("tls") {
                                        status = "cert_mismatch".to_string();
                                    } else {
                                        status = "offline".to_string();
                                    }
                                }
                            }
                        } else {
                            status = "degraded".to_string();
                        }
                    }
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("certificate") || msg.contains("tls") {
                            status = "cert_mismatch".to_string();
                        }
                    }
                }

                let is_healthy = status == "online";
                if is_healthy {
                    consecutive_failures.insert(id.clone(), 0);
                    skip_cycles.insert(id.clone(), 0);
                } else {
                    apply_backoff(&id, &mut consecutive_failures, &mut skip_cycles);
                }

                updates.push((id, status, seen, latency));
            }

            // Persist to DB and emit events
            for (id, status, seen, latency) in updates {
                let _ = sqlx::query!(
                    "UPDATE models SET health_status = ?, last_seen_at = COALESCE(?, last_seen_at), last_latency_ms = COALESCE(?, last_latency_ms) WHERE id = ?",
                    status, seen, latency, id
                ).execute(&pool).await;

                let _ = app_handle.emit(
                    "bridge:health_updated",
                    BridgeHealthUpdate {
                        model_id: id,
                        health_status: status,
                        last_seen_at: seen,
                        last_latency_ms: latency,
                    },
                );
            }
        }
    });
}

/// After a failure, double the skip count (exponential backoff), capped at MAX_INTERVAL_SECS / BASE_INTERVAL_SECS cycles.
fn apply_backoff(
    id: &str,
    consecutive_failures: &mut HashMap<String, u32>,
    skip_cycles: &mut HashMap<String, u32>,
) {
    let failures = consecutive_failures.entry(id.to_string()).or_insert(0);
    *failures = failures.saturating_add(1);
    let max_skips = (MAX_INTERVAL_SECS / BASE_INTERVAL_SECS) as u32;
    let skips = (1u32 << (*failures).min(8)).min(max_skips);
    skip_cycles.insert(id.to_string(), skips);
}
