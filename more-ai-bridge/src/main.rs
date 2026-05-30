//! More AI Bridge — secure HTTPS relay for local LLMs.
//!
//! Forwards OpenAI-compatible requests to a local Ollama / LM Studio instance.
//! Features: auto-TLS (self-signed, SHA-256 fingerprint printed on first run),
//! bearer-token auth, allowed-model enforcement, per-IP rate limiting,
//! 90 s upstream timeout, kill-on-drop streaming.

use axum::{
    body::Body,
    extract::{ConnectInfo, State},
    http::StatusCode,
    middleware::{self, Next},
    response::Response,
    routing::post,
    Router,
};
use axum::extract::Request;
use chrono::{NaiveDate, Utc};
use dirs::home_dir;
use rcgen::CertificateParams;
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

// ─── Config ──────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize, Clone)]
struct Limits {
    requests_per_minute: u32,
    max_tokens_per_request: u32,
    daily_tokens_cap: u64,
}

/// Subset of bridge_config.json that the relay actually enforces.
/// Extra fields (shareable, cost_tier, …) are silently ignored by serde.
#[derive(Debug, Deserialize, Clone)]
struct BridgeConfig {
    enabled: bool,
    host: String,
    port: u16,
    api_key: String,
    upstream_url: String,
    #[serde(default)]
    allowed_models: Vec<String>,
    limits: Limits,
}

fn bridge_dir() -> Result<PathBuf, Box<dyn std::error::Error>> {
    let home = home_dir().ok_or("Cannot determine home directory")?;
    let dir = home.join(".more_ai").join("bridge");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn load_config() -> Result<BridgeConfig, Box<dyn std::error::Error>> {
    let dir = bridge_dir()?;
    let path = dir.join("bridge_config.json");
    if !path.exists() {
        return Err(format!(
            "Config not found at {}. Copy bridge_config.example.json into that path and edit it.",
            path.display()
        )
        .into());
    }
    let content = std::fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&content)?)
}

// ─── Rate limiter ─────────────────────────────────────────────────────────────

struct RateLimiter {
    /// per-IP: (requests this minute, window start)
    req_windows: HashMap<IpAddr, (u32, Instant)>,
    /// per-IP: (tokens used today, calendar date)
    daily_tokens: HashMap<IpAddr, (u64, NaiveDate)>,
}

impl RateLimiter {
    fn new() -> Self {
        Self {
            req_windows: HashMap::new(),
            daily_tokens: HashMap::new(),
        }
    }

    fn allow_request(&mut self, ip: IpAddr, limit: u32) -> bool {
        let now = Instant::now();
        let entry = self.req_windows.entry(ip).or_insert((0, now));
        if now.duration_since(entry.1) >= Duration::from_secs(60) {
            *entry = (1, now);
            return true;
        }
        if entry.0 >= limit {
            return false;
        }
        entry.0 += 1;
        true
    }

    fn allow_tokens(&mut self, ip: IpAddr, tokens: u64, cap: u64) -> bool {
        let today = Utc::now().date_naive();
        let entry = self.daily_tokens.entry(ip).or_insert((0, today));
        if entry.1 != today {
            *entry = (tokens, today);
            return true;
        }
        if entry.0.saturating_add(tokens) > cap {
            return false;
        }
        entry.0 += tokens;
        true
    }
}

// ─── Shared state ─────────────────────────────────────────────────────────────

struct AppState {
    config: BridgeConfig,
    client: Client,
    rate_limiter: Mutex<RateLimiter>,
}

// ─── TLS ─────────────────────────────────────────────────────────────────────

/// Load or generate a self-signed TLS cert.  Returns (cert_pem, key_pem, sha256_fingerprint).
fn setup_tls(dir: &PathBuf) -> Result<(Vec<u8>, Vec<u8>, String), Box<dyn std::error::Error>> {
    let cert_path = dir.join("cert.pem");
    let key_path = dir.join("key.pem");

    if cert_path.exists() && key_path.exists() {
        let cert_pem = std::fs::read(&cert_path)?;
        let key_pem = std::fs::read(&key_path)?;
        let fp = sha256_fingerprint_pem(&cert_pem)?;
        return Ok((cert_pem, key_pem, fp));
    }

    println!("INFO  Generating new self-signed certificate...");
    let params = CertificateParams::new(vec!["localhost".to_string()])?;
    let key_pair = rcgen::KeyPair::generate()?;
    let cert = params.self_signed(&key_pair)?;

    let cert_pem = cert.pem().into_bytes();
    let key_pem = key_pair.serialize_pem().into_bytes();
    std::fs::write(&cert_path, &cert_pem)?;
    std::fs::write(&key_path, &key_pem)?;
    println!("INFO  Certificate saved to {}", cert_path.display());

    let fp = sha256_fingerprint_pem(&cert_pem)?;
    Ok((cert_pem, key_pem, fp))
}

fn sha256_fingerprint_pem(pem: &[u8]) -> Result<String, Box<dyn std::error::Error>> {
    let mut cursor = std::io::Cursor::new(pem);
    let der = rustls_pemfile::certs(&mut cursor)
        .next()
        .ok_or("No certificate found in PEM data")?
        .map_err(|e| format!("PEM decode error: {e}"))?;
    let hash = Sha256::digest(der.as_ref());
    Ok(hex::encode(hash))
}

// ─── Auth middleware ──────────────────────────────────────────────────────────

async fn require_bearer(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Result<Response, (StatusCode, &'static str)> {
    let auth = request
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    // GCAT-9: Constant-time token comparison — compare SHA-256 digests to avoid timing leakage
    let expected = format!("Bearer {}", state.config.api_key);
    let digest_actual   = Sha256::digest(auth.as_bytes());
    let digest_expected = Sha256::digest(expected.as_bytes());
    if digest_actual != digest_expected {
        return Err((StatusCode::UNAUTHORIZED, "Invalid API key"));
    }
    Ok(next.run(request).await)
}

// ─── Proxy handler ────────────────────────────────────────────────────────────

async fn proxy(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    body: axum::body::Bytes,
) -> Result<Response, (StatusCode, String)> {
    // Kill switch
    if !state.config.enabled {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "Bridge is disabled".into()));
    }

    let ip = addr.ip();

    // Per-minute request cap
    {
        let mut rl = state
            .rate_limiter
            .lock()
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Rate-limiter lock error".into()))?;
        if !rl.allow_request(ip, state.config.limits.requests_per_minute) {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                "Rate limit exceeded (requests/min)".into(),
            ));
        }
    }

    // Parse JSON body — needed to enforce model + token limits
    let req_json: serde_json::Value = serde_json::from_slice(&body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Request body must be valid JSON".into()))?;

    // Allowed-model gate
    if !state.config.allowed_models.is_empty() {
        let model = req_json
            .get("model")
            .and_then(|m| m.as_str())
            .unwrap_or("");
        if !state.config.allowed_models.iter().any(|a| a == model) {
            return Err((
                StatusCode::FORBIDDEN,
                format!("Model '{model}' is not in the allowed list"),
            ));
        }
    }

    // max_tokens cap
    if let Some(mt) = req_json.get("max_tokens").and_then(|t| t.as_u64()) {
        let cap = state.config.limits.max_tokens_per_request as u64;
        if mt > cap {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("max_tokens {mt} exceeds bridge cap {cap}"),
            ));
        }
    }

    // Daily token budget (rough estimate)
    let est_tokens = {
        let body_chars = body.len() as u64 / 4;
        let max_out = req_json
            .get("max_tokens")
            .and_then(|t| t.as_u64())
            .unwrap_or(256);
        body_chars.saturating_add(max_out)
    };
    {
        let mut rl = state
            .rate_limiter
            .lock()
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Rate-limiter lock error".into()))?;
        if !rl.allow_tokens(ip, est_tokens, state.config.limits.daily_tokens_cap) {
            return Err((StatusCode::TOO_MANY_REQUESTS, "Daily token cap exceeded".into()));
        }
    }

    // Forward to upstream — 90 s hard timeout, kill-on-drop streaming
    let send_fut = state
        .client
        .post(&state.config.upstream_url)
        .header("content-type", "application/json")
        .header("accept", "text/event-stream, application/json")
        .body(body)
        .send();

    let upstream = match tokio::time::timeout(Duration::from_secs(90), send_fut).await {
        Err(_) => {
            return Err((
                StatusCode::GATEWAY_TIMEOUT,
                "Upstream timed out after 90 s".into(),
            ))
        }
        Ok(Err(e)) => return Err((StatusCode::BAD_GATEWAY, format!("Upstream error: {e}"))),
        Ok(Ok(r)) => r,
    };

    let status = StatusCode::from_u16(upstream.status().as_u16())
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);

    let mut builder = Response::builder().status(status);
    if let Some(ct) = upstream.headers().get("content-type") {
        if let Ok(s) = ct.to_str() {
            builder = builder.header("content-type", s);
        }
    }

    // Stream bytes back; dropping this Body cancels the upstream connection (kill-on-drop).
    let stream = upstream.bytes_stream();
    let resp_body = Body::from_stream(stream);

    builder
        .body(resp_body)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

// ─── Main ─────────────────────────────────────────────────────────────────────

#[tokio::main]
async fn main() {
    let config = match load_config() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("ERROR  {e}");
            std::process::exit(1);
        }
    };

    let dir = match bridge_dir() {
        Ok(d) => d,
        Err(e) => {
            eprintln!("ERROR  {e}");
            std::process::exit(1);
        }
    };

    let (cert_pem, key_pem, fingerprint) = match setup_tls(&dir) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("ERROR  TLS setup failed: {e}");
            std::process::exit(1);
        }
    };

    println!("INFO  Certificate SHA-256 Fingerprint: {fingerprint}");

    let client = Client::builder()
        .timeout(Duration::from_secs(90))
        .build()
        .expect("Failed to build HTTP client");

    let state = Arc::new(AppState {
        config: config.clone(),
        client,
        rate_limiter: Mutex::new(RateLimiter::new()),
    });

    let app = Router::new()
        .route("/v1/chat/completions", post(proxy))
        .route("/v1/completions", post(proxy))
        .layer(middleware::from_fn_with_state(state.clone(), require_bearer))
        .with_state(state)
        .into_make_service_with_connect_info::<SocketAddr>();

    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .expect("Invalid host:port in config");

    println!("INFO  Starting HTTPS server on {addr}");
    println!("INFO  Upstream: {}", config.upstream_url);

    let tls = axum_server::tls_rustls::RustlsConfig::from_pem(cert_pem, key_pem)
        .await
        .expect("Failed to build TLS config");

    axum_server::bind_rustls(addr, tls)
        .serve(app)
        .await
        .expect("Server error");
}
